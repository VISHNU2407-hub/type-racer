const express = require('express');
const http = require('http');
const path = require('path');
const fs = require('fs');
const { Server } = require('socket.io');
const cors = require('cors');
const { generateTypingText } = require('./utils/textGenerator');

const app = express();
const server = http.createServer(app);

const CLIENT_DIST = path.join(__dirname, '..', 'client', 'dist');

app.use(cors());
app.use(express.json());

app.get('/health', (req, res) => {
  res.json({ status: 'ok', uptime: process.uptime() });
});

const io = new Server(server, {
  cors: {
    origin: '*',
    methods: ['GET', 'POST']
  }
});

// In-memory room & leaderboard storage
const rooms = {};
const roomCodes = new Set();
let quickMatchQueue = []; // [{ socket, name }]
const globalLeaderboard = {
  race: [], // { name, wpm, accuracy, mode, date }
  az: []    // { name, timeMs, accuracy, date }
};

function recordRaceScore({ name, wpm, accuracy, mode }) {
  if (!wpm || wpm <= 0) return;
  globalLeaderboard.race.push({
    name: sanitizeName(name),
    wpm: Math.round(wpm),
    accuracy: Math.round((Number(accuracy) || 0) * 10) / 10,
    mode: mode || 'race',
    date: Date.now()
  });
  globalLeaderboard.race.sort((a, b) => b.wpm - a.wpm || b.accuracy - a.accuracy);
  globalLeaderboard.race = globalLeaderboard.race.slice(0, 15);
}

function recordAzScore({ name, timeMs, accuracy }) {
  if (!timeMs || timeMs <= 0) return;
  globalLeaderboard.az.push({
    name: sanitizeName(name),
    timeMs: Math.round(timeMs),
    accuracy: Math.round((Number(accuracy) || 100) * 10) / 10,
    date: Date.now()
  });
  globalLeaderboard.az.sort((a, b) => a.timeMs - b.timeMs || b.accuracy - a.accuracy);
  globalLeaderboard.az = globalLeaderboard.az.slice(0, 15);
}

const DEFAULT_SETTINGS = {
  mode: 'word',
  wordCount: 25,
  difficulty: 'easy',
  category: 'tech',
  timeLimit: 30
};

function sanitizeName(name) {
  const cleaned = String(name || '').trim().slice(0, 20);
  return cleaned || 'Player';
}

function generateRoomCode() {
  const characters = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let code;
  do {
    code = '';
    for (let i = 0; i < 6; i++) {
      code += characters.charAt(Math.floor(Math.random() * characters.length));
    }
  } while (roomCodes.has(code));
  roomCodes.add(code);
  return code;
}

function buildLeaderboard(room) {
  const startTime = room.startedAt || Date.now();
  return [...room.players]
    .sort((a, b) => {
      if (a.finished && b.finished) {
        return (a.finishedAt || 0) - (b.finishedAt || 0);
      }
      if (a.finished !== b.finished) return a.finished ? -1 : 1;
      if (b.progress !== a.progress) return b.progress - a.progress;
      return b.wpm - a.wpm;
    })
    .map((p, index) => ({
      position: index + 1,
      id: p.id,
      name: p.name,
      wpm: p.wpm,
      accuracy: p.accuracy,
      progress: p.progress,
      finished: p.finished,
      timeTaken: p.finishedAt ? Math.max(1, Math.round((p.finishedAt - startTime) / 1000)) : null
    }));
}

function cleanupRoomTimers(room) {
  if (room && room.botTimer) {
    clearInterval(room.botTimer);
    room.botTimer = null;
  }
}

function removePlayerFromRoom(socket, roomCode, action = 'leave') {
  const room = rooms[roomCode];
  if (!room) return;

  const wasInRoom = room.players.some(p => p.id === socket.id);
  if (!wasInRoom) return;

  room.players = room.players.filter(p => p.id !== socket.id);
  socket.leave(roomCode);
  if (socket.roomCode === roomCode) {
    socket.roomCode = null;
  }

  const hasHuman = room.players.some(p => !p.isBot);
  if (room.players.length === 0 || !hasHuman) {
    cleanupRoomTimers(room);
    delete rooms[roomCode];
    roomCodes.delete(roomCode);
    return;
  }

  if (room.hostId === socket.id) {
    const nextHuman = room.players.find(p => !p.isBot) || room.players[0];
    room.hostId = nextHuman.id;
  }

  io.to(roomCode).emit('room_update', { room, action });
}

// Socket.io connection handling
io.on('connection', (socket) => {
  console.log('User connected:', socket.id);

  socket.on('create_room', (rawName) => {
    const name = sanitizeName(rawName);
    const roomCode = generateRoomCode();
    const room = {
      id: roomCode,
      hostId: socket.id,
      players: [
        {
          id: socket.id,
          name,
          ready: false,
          wpm: 0,
          accuracy: 100,
          progress: 0,
          finished: false,
          finishedAt: null
        }
      ],
      settings: { ...DEFAULT_SETTINGS },
      gameStatus: 'lobby',
      startedAt: null,
      typingText: ''
    };
    rooms[roomCode] = room;
    socket.join(roomCode);
    socket.roomCode = roomCode;
    socket.playerName = name;
    socket.emit('room_created', { roomCode, room });
  });

  socket.on('join_room', ({ name: rawName, roomCode: rawCode } = {}) => {
    const roomCode = String(rawCode || '').trim().toUpperCase();
    const name = sanitizeName(rawName);
    const room = rooms[roomCode];

    if (!room) {
      socket.emit('room_error', 'Room not found. Check the code and try again.');
      return;
    }
    if (room.players.length >= 8) {
      socket.emit('room_error', 'Room is full (max 8 players).');
      return;
    }
    if (room.gameStatus !== 'lobby') {
      socket.emit('room_error', 'Cannot join - game is already in progress.');
      return;
    }

    // Avoid duplicate entry if same socket rejoins
    if (!room.players.some(p => p.id === socket.id)) {
      room.players.push({
        id: socket.id,
        name,
        ready: false,
        wpm: 0,
        accuracy: 100,
        progress: 0,
        finished: false,
        finishedAt: null
      });
    }

    socket.join(roomCode);
    socket.roomCode = roomCode;
    socket.playerName = name;

    socket.emit('room_joined', { roomCode, room });
    io.to(roomCode).emit('room_update', { room, action: 'join' });
  });

  socket.on('leave_room', (roomCode) => {
    quickMatchQueue = quickMatchQueue.filter(entry => {
      if (entry.socket.id === socket.id) {
        if (entry.botFallbackTimer) clearTimeout(entry.botFallbackTimer);
        return false;
      }
      return true;
    });
    removePlayerFromRoom(socket, String(roomCode || socket.roomCode || '').trim().toUpperCase(), 'leave');
  });

  socket.on('quick_match', (rawName) => {
    const name = sanitizeName(rawName);

    // Find an existing public matchmaking room in lobby with < 8 players
    const openRoom = Object.values(rooms).find(
      r =>
        r.isPublicMatchmaking &&
        r.gameStatus === 'lobby' &&
        r.players.length < 8 &&
        !r.players.some(p => p.id === socket.id)
    );

    if (openRoom) {
      openRoom.players.push({
        id: socket.id,
        name,
        ready: false,
        wpm: 0,
        accuracy: 100,
        progress: 0,
        finished: false,
        finishedAt: null
      });

      socket.join(openRoom.id);
      socket.roomCode = openRoom.id;
      socket.playerName = name;

      socket.emit('room_joined', { roomCode: openRoom.id, room: openRoom });
      io.to(openRoom.id).emit('room_update', { room: openRoom, action: 'join' });
      return;
    }

    // Otherwise create a new public matchmaking room and put player in lobby waiting
    const roomCode = generateRoomCode();
    const room = {
      id: roomCode,
      hostId: socket.id,
      isPublicMatchmaking: true,
      players: [
        {
          id: socket.id,
          name,
          ready: false,
          wpm: 0,
          accuracy: 100,
          progress: 0,
          finished: false,
          finishedAt: null
        }
      ],
      settings: { ...DEFAULT_SETTINGS },
      gameStatus: 'lobby',
      startedAt: null,
      typingText: ''
    };

    rooms[roomCode] = room;
    socket.join(roomCode);
    socket.roomCode = roomCode;
    socket.playerName = name;

    socket.emit('room_joined', { roomCode, room });
  });

  socket.on('cancel_quick_match', () => {
    quickMatchQueue = quickMatchQueue.filter(entry => {
      if (entry.socket.id === socket.id) {
        if (entry.botFallbackTimer) clearTimeout(entry.botFallbackTimer);
        return false;
      }
      return true;
    });
    socket.emit('quick_match_cancelled');
  });

  socket.on('player_ready', (rawCode) => {
    const roomCode = String(rawCode || socket.roomCode || '').trim().toUpperCase();
    const room = rooms[roomCode];
    if (!room || room.gameStatus !== 'lobby') return;

    const player = room.players.find(p => p.id === socket.id);
    if (!player) return;

    player.ready = !player.ready;
    io.to(roomCode).emit('room_update', { room, action: 'ready_change' });
  });

  socket.on('update_settings', ({ roomCode: rawCode, settings } = {}) => {
    const roomCode = String(rawCode || socket.roomCode || '').trim().toUpperCase();
    const room = rooms[roomCode];
    if (!room || room.hostId !== socket.id || room.gameStatus !== 'lobby') return;

    room.settings = {
      ...room.settings,
      ...settings,
      wordCount: Number(settings?.wordCount) || room.settings.wordCount,
      timeLimit: Number(settings?.timeLimit) || room.settings.timeLimit
    };
    io.to(roomCode).emit('room_update', { room, action: 'settings_change' });
  });

  socket.on('start_game', (rawCode, settings) => {
    const roomCode = String(rawCode || socket.roomCode || '').trim().toUpperCase();
    const room = rooms[roomCode];
    if (!room || room.hostId !== socket.id || room.gameStatus !== 'lobby') return;

    const allReady = room.players.every(p => p.ready);
    if (!allReady) {
      socket.emit('room_error', 'All players must be ready before starting.');
      return;
    }

    const mergedSettings = {
      ...DEFAULT_SETTINGS,
      ...room.settings,
      ...settings,
      wordCount: Number(settings?.wordCount || room.settings?.wordCount) || 25,
      timeLimit: Number(settings?.timeLimit || room.settings?.timeLimit) || 30
    };

    room.settings = mergedSettings;
    room.gameStatus = 'playing';
    room.startedAt = Date.now() + 3000; // 3 second countdown

    const text = generateTypingText(mergedSettings);
    room.typingText = text;

    room.players.forEach(p => {
      p.progress = 0;
      p.wpm = 0;
      p.accuracy = 100;
      p.finished = false;
      p.finishedAt = null;
    });

    io.to(roomCode).emit('game_start', { room, settings: mergedSettings, text });

    // Simulate any AI bot players in the room after the 3s countdown
    cleanupRoomTimers(room);
    const botPlayers = room.players.filter(p => p.isBot);
    if (botPlayers.length > 0) {
      room.botTimer = setInterval(() => {
        if (!rooms[roomCode] || room.gameStatus !== 'playing') {
          cleanupRoomTimers(room);
          return;
        }
        const now = Date.now();
        if (now < room.startedAt) return;

        const elapsedSec = (now - room.startedAt) / 1000;
        let updated = false;
        botPlayers.forEach(bot => {
          if (bot.finished) return;
          const charsTyped = (bot.targetWpm * 5 * elapsedSec) / 60;
          const pct = Math.min(100, Math.round((charsTyped / Math.max(1, text.length)) * 100));
          bot.progress = pct;
          bot.wpm = bot.targetWpm;
          updated = true;

          if (pct >= 100 && !bot.finished) {
            bot.finished = true;
            bot.finishedAt = now;
            io.to(roomCode).emit('player_finished', {
              room,
              finishedPlayerId: bot.id,
              leaderboard: buildLeaderboard(room)
            });
          }
        });

        if (updated) {
          io.to(roomCode).emit('progress_update', { room });
        }
        if (room.players.every(p => p.finished)) {
          room.gameStatus = 'finished';
          cleanupRoomTimers(room);
          io.to(roomCode).emit('game_over', {
            room,
            leaderboard: buildLeaderboard(room)
          });
        }
      }, 300);
    }
  });

  socket.on('typing_progress', ({ roomCode: rawCode, progress, wpm, accuracy } = {}) => {
    const roomCode = String(rawCode || socket.roomCode || '').trim().toUpperCase();
    const room = rooms[roomCode];
    if (!room || room.gameStatus !== 'playing') return;

    const player = room.players.find(p => p.id === socket.id);
    if (!player) return;

    player.progress = Math.min(100, Math.max(0, Number(progress) || 0));
    player.wpm = Math.max(0, Math.round(Number(wpm) || 0));
    player.accuracy = Math.min(100, Math.max(0, Number(accuracy) || 0));

    if (player.progress >= 100 && !player.finished) {
      player.finished = true;
      player.finishedAt = Date.now();
      recordRaceScore({
        name: player.name,
        wpm: player.wpm,
        accuracy: player.accuracy,
        mode: room.settings?.mode === 'time' ? 'multiplayer-time' : 'multiplayer'
      });
      io.to(roomCode).emit('player_finished', {
        room,
        finishedPlayerId: player.id,
        leaderboard: buildLeaderboard(room)
      });
    }

    io.to(roomCode).emit('progress_update', { room, player });

    if (room.players.every(p => p.finished)) {
      room.gameStatus = 'finished';
      io.to(roomCode).emit('game_over', {
        room,
        leaderboard: buildLeaderboard(room)
      });
    }
  });

  socket.on('time_up', (rawCode) => {
    const roomCode = String(rawCode || socket.roomCode || '').trim().toUpperCase();
    const room = rooms[roomCode];
    if (!room || room.gameStatus !== 'playing') return;
    if (room.hostId !== socket.id) return;

    room.gameStatus = 'finished';
    io.to(roomCode).emit('game_over', {
      room,
      leaderboard: buildLeaderboard(room)
    });
  });

  socket.on('play_again', (rawCode) => {
    const roomCode = String(rawCode || socket.roomCode || '').trim().toUpperCase();
    const room = rooms[roomCode];
    if (!room) return;

    cleanupRoomTimers(room);
    room.gameStatus = 'lobby';
    room.startedAt = null;
    room.typingText = '';
    room.players.forEach(p => {
      p.ready = Boolean(p.isBot);
      p.progress = 0;
      p.wpm = 0;
      p.accuracy = p.isBot ? 97.5 : 100;
      p.finished = false;
      p.finishedAt = null;
    });

    io.to(roomCode).emit('return_to_lobby', { room });
  });

  socket.on('disconnect', () => {
    console.log('User disconnected:', socket.id);
    quickMatchQueue = quickMatchQueue.filter(entry => {
      if (entry.socket.id === socket.id) {
        if (entry.botFallbackTimer) clearTimeout(entry.botFallbackTimer);
        return false;
      }
      return true;
    });
    if (socket.roomCode) {
      removePlayerFromRoom(socket, socket.roomCode, 'disconnect');
      return;
    }
    for (const roomCode of Object.keys(rooms)) {
      removePlayerFromRoom(socket, roomCode, 'disconnect');
    }
  });
});

// API: Get active rooms summary
app.get('/api/rooms', (req, res) => {
  const safeRooms = Object.fromEntries(
    Object.entries(rooms).map(([k, v]) => [
      k,
      {
        id: v.id,
        gameStatus: v.gameStatus,
        playerCount: v.players.length,
        players: v.players.map(p => ({ id: p.id, name: p.name, ready: p.ready }))
      }
    ])
  );
  res.json({ rooms: safeRooms });
});

// API: Leaderboard (Global Race/Practice & A-Z Sprint)
app.get('/api/leaderboard', (req, res) => {
  res.json(globalLeaderboard);
});

app.post('/api/leaderboard', (req, res) => {
  const { type, name, wpm, accuracy, mode, timeMs } = req.body || {};
  if (type === 'az') {
    recordAzScore({ name, timeMs, accuracy });
  } else {
    recordRaceScore({ name, wpm, accuracy, mode });
  }
  res.json(globalLeaderboard);
});

// Serve the built React client (single-service deployment)
if (fs.existsSync(CLIENT_DIST)) {
  app.use(express.static(CLIENT_DIST));
  app.use((req, res, next) => {
    if (req.method !== 'GET' || req.path.startsWith('/api')) return next();
    res.sendFile(path.join(CLIENT_DIST, 'index.html'));
  });
} else {
  console.warn('client/dist not found - run `npm run build` first');
}

const PORT = process.env.PORT || 3001;
server.listen(PORT, () => console.log(`Server running on port ${PORT}`));

module.exports = { server, io };
