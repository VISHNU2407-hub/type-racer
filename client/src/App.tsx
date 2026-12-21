import React from 'react';
import { io, Socket } from 'socket.io-client';
import { ConfettiCanvas } from './ConfettiCanvas';
import { generateLocalText } from './localTextGenerator';
import './index.css';

const SOCKET_URL =
  import.meta.env.VITE_SOCKET_URL ||
  (import.meta.env.DEV ? 'http://localhost:3001' : window.location.origin);

const API_BASE =
  import.meta.env.VITE_SOCKET_URL ||
  (import.meta.env.DEV ? 'http://localhost:3001' : '');

const PAGE_HOME = 'home';
const PAGE_LOBBY = 'lobby';
const PAGE_GAME = 'game';
const PAGE_RESULTS = 'results';
const PAGE_PRACTICE = 'practice';
const PAGE_AZ = 'az';
const PAGE_PROFILE = 'profile';

const WORD_COUNT_OPTIONS = [25, 50, 100];
const TIME_MODE_OPTIONS = [15, 30, 60, 120];
const ALPHABET = 'abcdefghijklmnopqrstuvwxyz'.split('');
const QWERTY_ROWS = [
  ['q', 'w', 'e', 'r', 't', 'y', 'u', 'i', 'o', 'p'],
  ['a', 's', 'd', 'f', 'g', 'h', 'j', 'k', 'l'],
  ['z', 'x', 'c', 'v', 'b', 'n', 'm'],
];

type ThemeMode = 'zen' | 'daylight';

interface Player {
  id: string;
  name: string;
  ready: boolean;
  wpm: number;
  accuracy: number;
  progress: number;
  finished: boolean;
  finishedAt?: number | null;
}

interface GameSettings {
  mode: 'word' | 'time';
  wordCount: number;
  difficulty: string;
  category: string;
  timeLimit: number;
}

interface LeaderboardEntry {
  position: number;
  id: string;
  name: string;
  wpm: number;
  accuracy: number;
  progress: number;
  finished: boolean;
  timeTaken: number | null;
}

interface GlobalRaceScore {
  name: string;
  wpm: number;
  accuracy: number;
  mode: string;
  date: number;
}

interface GlobalAzScore {
  name: string;
  timeMs: number;
  accuracy: number;
  date: number;
}

interface PersonalRecord {
  bestWpm: number;
  bestAccuracy: number;
  bestAzMs: number | null;
  sessions: number;
  wins: number;
  losses: number;
  totalWpmSum: number;
  wpmCount: number;
  totalAccSum: number;
  accCount: number;
  practiceCount: number;
  azCount: number;
  keyMistakes: Record<string, number>;
  history: Array<{
    mode: string;
    wpm?: number;
    timeMs?: number;
    accuracy: number;
    result?: 'win' | 'loss';
    date: number;
  }>;
}

const DEFAULT_PERSONAL: PersonalRecord = {
  bestWpm: 0,
  bestAccuracy: 0,
  bestAzMs: null,
  sessions: 0,
  wins: 0,
  losses: 0,
  totalWpmSum: 0,
  wpmCount: 0,
  totalAccSum: 0,
  accCount: 0,
  practiceCount: 0,
  azCount: 0,
  keyMistakes: {},
  history: [],
};

function loadPersonalRecords(): PersonalRecord {
  try {
    const raw = localStorage.getItem('typeracer_records');
    if (!raw) return DEFAULT_PERSONAL;
    return { ...DEFAULT_PERSONAL, ...JSON.parse(raw) };
  } catch {
    return DEFAULT_PERSONAL;
  }
}

function savePersonalRecords(records: PersonalRecord) {
  try {
    localStorage.setItem('typeracer_records', JSON.stringify(records));
  } catch {
    // Ignore storage quota errors
  }
}

function playBeep(frequency: number, durationMs: number) {
  try {
    if (localStorage.getItem('typeracer_sound') === 'off') return;
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.frequency.value = frequency;
    osc.type = 'sine';
    gain.gain.setValueAtTime(0.06, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + durationMs / 1000);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + durationMs / 1000);
  } catch {
    // Ignore audio errors
  }
}

export default function App() {
  const [theme, setTheme] = React.useState<ThemeMode>(() => {
    const saved = localStorage.getItem('typeracer_theme');
    return saved === 'daylight' ? 'daylight' : 'zen';
  });
  const [soundEnabled, setSoundEnabled] = React.useState<boolean>(
    () => localStorage.getItem('typeracer_sound') !== 'off'
  );
  const [isSearchingMatch, setIsSearchingMatch] = React.useState(false);
  const [isPublicMatchmaking, setIsPublicMatchmaking] = React.useState(false);
  const [ghostProgress, setGhostProgress] = React.useState(0);

  const [page, setPage] = React.useState(PAGE_HOME);
  const [homeTab, setHomeTab] = React.useState<'multiplayer' | 'practice' | 'az'>('multiplayer');
  const [lbTab, setLbTab] = React.useState<'race' | 'az' | 'personal'>('race');

  const [playerName, setPlayerName] = React.useState(
    () => localStorage.getItem('typeracer_name') || ''
  );
  const [joinCode, setJoinCode] = React.useState('');
  const [roomCode, setRoomCode] = React.useState('');
  const [hostId, setHostId] = React.useState('');
  const [socketId, setSocketId] = React.useState('');
  const [isConnected, setIsConnected] = React.useState(false);
  const [errorMessage, setErrorMessage] = React.useState('');
  const [copied, setCopied] = React.useState(false);

  const [personal, setPersonal] = React.useState<PersonalRecord>(loadPersonalRecords);
  const [globalLb, setGlobalLb] = React.useState<{
    race: GlobalRaceScore[];
    az: GlobalAzScore[];
  }>({ race: [], az: [] });

  const [players, setPlayers] = React.useState<Player[]>([]);
  const [settings, setSettings] = React.useState<GameSettings>({
    mode: 'word',
    wordCount: 25,
    difficulty: 'easy',
    category: 'tech',
    timeLimit: 30,
  });

  // Multiplayer Game state
  const [currentText, setCurrentText] = React.useState('');
  const [countdown, setCountdown] = React.useState<number | null>(null);
  const [gameStarted, setGameStarted] = React.useState(false);
  const [gameEnded, setGameEnded] = React.useState(false);
  const [timeRemaining, setTimeRemaining] = React.useState<number | null>(null);
  const [finishTime, setFinishTime] = React.useState<number | null>(null);
  const [typedText, setTypedText] = React.useState('');
  const [wpm, setWPM] = React.useState(0);
  const [accuracy, setAccuracy] = React.useState(100);
  const [startTime, setStartTime] = React.useState<number | null>(null);
  const [iFinished, setIFinished] = React.useState(false);
  const [leaderboard, setLeaderboard] = React.useState<LeaderboardEntry[]>([]);

  // Solo Practice state
  const [practiceSettings, setPracticeSettings] = React.useState<GameSettings>({
    mode: 'word',
    wordCount: 25,
    difficulty: 'easy',
    category: 'tech',
    timeLimit: 30,
  });
  const [practiceText, setPracticeText] = React.useState('');
  const [practiceTyped, setPracticeTyped] = React.useState('');
  const [practiceStart, setPracticeStart] = React.useState<number | null>(null);
  const [practiceWpm, setPracticeWpm] = React.useState(0);
  const [practiceAcc, setPracticeAcc] = React.useState(100);
  const [practiceTimeLeft, setPracticeTimeLeft] = React.useState<number | null>(null);
  const [practiceDone, setPracticeDone] = React.useState(false);
  const [practiceNewBest, setPracticeNewBest] = React.useState(false);

  // A-Z Sprint state
  const [azIndex, setAzIndex] = React.useState(0);
  const [azMistakes, setAzMistakes] = React.useState(0);
  const [azWrongFlash, setAzWrongFlash] = React.useState(false);
  const [azStartMs, setAzStartMs] = React.useState<number | null>(null);
  const [azElapsedMs, setAzElapsedMs] = React.useState(0);
  const [azDone, setAzDone] = React.useState(false);
  const [azNewBest, setAzNewBest] = React.useState(false);

  const socketRef = React.useRef<Socket | null>(null);
  const inputRef = React.useRef<HTMLInputElement | null>(null);
  const practiceInputRef = React.useRef<HTMLInputElement | null>(null);
  const countdownTimerRef = React.useRef<number | null>(null);
  const gameTimerRef = React.useRef<number | null>(null);
  const practiceTimerRef = React.useRef<number | null>(null);
  const azRafRef = React.useRef<number | null>(null);
  const errorTimerRef = React.useRef<number | null>(null);

  // Sync theme attribute & localStorage
  React.useEffect(() => {
    document.documentElement.dataset.theme = theme;
    try {
      localStorage.setItem('typeracer_theme', theme);
    } catch {
      // Ignore
    }
  }, [theme]);

  const fetchLeaderboard = React.useCallback(async () => {
    try {
      const res = await fetch(`${API_BASE}/api/leaderboard`);
      if (res.ok) {
        const data = await res.json();
        setGlobalLb(data);
      }
    } catch {
      // Ignore
    }
  }, []);

  const submitGlobalScore = React.useCallback(
    async (payload: Record<string, unknown>) => {
      try {
        const res = await fetch(`${API_BASE}/api/leaderboard`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        });
        if (res.ok) {
          const data = await res.json();
          setGlobalLb(data);
        }
      } catch {
        // Ignore
      }
    },
    []
  );

  const recordKeyMistake = React.useCallback((expectedChar: string) => {
    const k = expectedChar.toLowerCase();
    if (k < 'a' || k > 'z') return;
    setPersonal((prev) => {
      const next: PersonalRecord = {
        ...prev,
        keyMistakes: {
          ...(prev.keyMistakes || {}),
          [k]: ((prev.keyMistakes || {})[k] || 0) + 1,
        },
      };
      savePersonalRecords(next);
      return next;
    });
  }, []);

  const recordLocalSession = React.useCallback(
    (entry: {
      mode: string;
      wpm?: number;
      timeMs?: number;
      accuracy: number;
      result?: 'win' | 'loss';
    }) => {
      setPersonal((prev) => {
        const next: PersonalRecord = {
          bestWpm: entry.wpm ? Math.max(prev.bestWpm, entry.wpm) : prev.bestWpm,
          bestAccuracy: Math.max(prev.bestAccuracy, entry.accuracy),
          bestAzMs: entry.timeMs
            ? prev.bestAzMs === null
              ? entry.timeMs
              : Math.min(prev.bestAzMs, entry.timeMs)
            : prev.bestAzMs,
          sessions: prev.sessions + 1,
          wins: prev.wins + (entry.result === 'win' ? 1 : 0),
          losses: prev.losses + (entry.result === 'loss' ? 1 : 0),
          totalWpmSum: prev.totalWpmSum + (entry.wpm || 0),
          wpmCount: prev.wpmCount + (entry.wpm ? 1 : 0),
          totalAccSum: prev.totalAccSum + entry.accuracy,
          accCount: prev.accCount + 1,
          practiceCount: prev.practiceCount + (entry.mode === 'practice' ? 1 : 0),
          azCount: prev.azCount + (entry.mode === 'a-z' ? 1 : 0),
          history: [{ ...entry, date: Date.now() }, ...prev.history].slice(0, 20),
        };
        savePersonalRecords(next);
        return next;
      });
    },
    []
  );

  const showError = React.useCallback((msg: string) => {
    setErrorMessage(msg);
    if (errorTimerRef.current) window.clearTimeout(errorTimerRef.current);
    errorTimerRef.current = window.setTimeout(() => setErrorMessage(''), 4000);
  }, []);

  const formatTime = React.useCallback((seconds: number) => {
    const mins = Math.floor(seconds / 60);
    const secs = Math.max(0, seconds % 60);
    return `${mins}:${secs < 10 ? '0' : ''}${secs}`;
  }, []);

  const calculateWPM = React.useCallback((correctChars: number, elapsedSeconds: number) => {
    if (elapsedSeconds <= 0.4) return 0;
    return Math.round((correctChars / 5 / elapsedSeconds) * 60);
  }, []);

  const calculateAccuracy = React.useCallback((typed: string, target: string) => {
    if (typed.length === 0) return 100;
    let correct = 0;
    for (let i = 0; i < typed.length; i++) {
      if (typed[i] === target[i]) correct++;
    }
    return Math.round((correct / typed.length) * 1000) / 10;
  }, []);

  React.useEffect(() => {
    try {
      localStorage.setItem('typeracer_name', playerName);
    } catch {
      // Ignore
    }
  }, [playerName]);

  React.useEffect(() => {
    fetchLeaderboard();

    const socket = io(SOCKET_URL, {
      transports: ['websocket', 'polling'],
    });
    socketRef.current = socket;

    socket.on('connect', () => {
      setIsConnected(true);
      setSocketId(socket.id || '');
    });

    socket.on('disconnect', () => {
      setIsConnected(false);
    });

    socket.on('room_error', (msg: string) => {
      showError(msg);
    });

    socket.on('room_created', ({ roomCode: code, room }) => {
      setIsPublicMatchmaking(Boolean(room.isPublicMatchmaking));
      setRoomCode(code);
      setHostId(room.hostId);
      setPlayers(room.players);
      if (room.settings) setSettings(room.settings);
      setErrorMessage('');
      setPage(PAGE_LOBBY);
    });

    socket.on('room_joined', ({ roomCode: code, room }) => {
      setIsSearchingMatch(false);
      setIsPublicMatchmaking(Boolean(room.isPublicMatchmaking));
      setRoomCode(code);
      setHostId(room.hostId);
      setPlayers(room.players);
      if (room.settings) setSettings(room.settings);
      setErrorMessage('');
      setPage(PAGE_LOBBY);
    });

    socket.on('quick_match_waiting', () => {
      setIsSearchingMatch(true);
    });

    socket.on('quick_match_cancelled', () => {
      setIsSearchingMatch(false);
    });

    socket.on('room_update', ({ room }) => {
      setHostId(room.hostId);
      setPlayers(room.players);
      if (room.settings) setSettings(room.settings);
    });

    socket.on('return_to_lobby', ({ room }) => {
      if (countdownTimerRef.current) window.clearInterval(countdownTimerRef.current);
      if (gameTimerRef.current) window.clearInterval(gameTimerRef.current);
      setHostId(room.hostId);
      setPlayers(room.players);
      if (room.settings) setSettings(room.settings);
      setGameStarted(false);
      setGameEnded(false);
      setIFinished(false);
      setTypedText('');
      setWPM(0);
      setAccuracy(100);
      setStartTime(null);
      setFinishTime(null);
      setLeaderboard([]);
      setPage(PAGE_LOBBY);
    });

    socket.on('game_start', ({ room, settings: gameSettings, text }) => {
      if (countdownTimerRef.current) window.clearInterval(countdownTimerRef.current);
      if (gameTimerRef.current) window.clearInterval(gameTimerRef.current);

      setPlayers(room.players);
      setSettings(gameSettings);
      setCurrentText(text);
      setTypedText('');
      setWPM(0);
      setAccuracy(100);
      setStartTime(null);
      setFinishTime(null);
      setIFinished(false);
      setGameEnded(false);
      setGameStarted(false);
      setLeaderboard([]);
      setTimeRemaining(gameSettings.mode === 'time' ? Number(gameSettings.timeLimit) : null);
      setCountdown(3);
      setPage(PAGE_GAME);

      playBeep(440, 140);
      let count = 3;
      countdownTimerRef.current = window.setInterval(() => {
        count -= 1;
        if (count <= 0) {
          if (countdownTimerRef.current) window.clearInterval(countdownTimerRef.current);
          setCountdown(null);
          setGameStarted(true);
          setStartTime(Date.now());
          playBeep(660, 220);
          window.setTimeout(() => inputRef.current?.focus(), 50);
        } else {
          setCountdown(count);
          playBeep(440 + (3 - count) * 80, 140);
        }
      }, 1000);
    });

    socket.on('progress_update', ({ room }) => {
      setPlayers(room.players);
    });

    socket.on('player_finished', ({ room, leaderboard: lb }) => {
      setPlayers(room.players);
      if (lb) setLeaderboard(lb);
    });

    socket.on('game_over', ({ room, leaderboard: lb }) => {
      if (gameTimerRef.current) window.clearInterval(gameTimerRef.current);
      setPlayers(room.players);
      setLeaderboard(lb || []);
      setGameEnded(true);
      setFinishTime(Date.now());
      playBeep(784, 320);
      fetchLeaderboard();

      const myEntry = (lb || []).find((e: LeaderboardEntry) => e.id === socket.id);
      if (myEntry) {
        const isMultiplayer = (lb || []).length >= 2;
        const result = isMultiplayer
          ? lb[0]?.id === socket.id
            ? 'win'
            : 'loss'
          : undefined;
        recordLocalSession({
          mode: isMultiplayer ? 'multiplayer' : 'solo-race',
          wpm: myEntry.wpm,
          accuracy: myEntry.accuracy,
          result,
        });
      }
    });

    return () => {
      if (countdownTimerRef.current) window.clearInterval(countdownTimerRef.current);
      if (gameTimerRef.current) window.clearInterval(gameTimerRef.current);
      if (practiceTimerRef.current) window.clearInterval(practiceTimerRef.current);
      if (azRafRef.current) cancelAnimationFrame(azRafRef.current);
      if (errorTimerRef.current) window.clearTimeout(errorTimerRef.current);
      socket.disconnect();
    };
  }, [showError, fetchLeaderboard]);

  React.useEffect(() => {
    if (!gameStarted || gameEnded || settings.mode !== 'time') return;

    gameTimerRef.current = window.setInterval(() => {
      setTimeRemaining((prev) => {
        if (prev === null) return null;
        if (prev <= 1) {
          if (gameTimerRef.current) window.clearInterval(gameTimerRef.current);
          if (hostId === socketId) {
            socketRef.current?.emit('time_up', roomCode);
          }
          return 0;
        }
        return prev - 1;
      });
    }, 1000);

    return () => {
      if (gameTimerRef.current) window.clearInterval(gameTimerRef.current);
    };
  }, [gameStarted, gameEnded, settings.mode, hostId, socketId, roomCode]);

  React.useEffect(() => {
    if (
      page !== PAGE_PRACTICE ||
      practiceSettings.mode !== 'time' ||
      !practiceStart ||
      practiceDone
    ) {
      return;
    }

    practiceTimerRef.current = window.setInterval(() => {
      setPracticeTimeLeft((prev) => {
        if (prev === null) return null;
        if (prev <= 1) {
          if (practiceTimerRef.current) window.clearInterval(practiceTimerRef.current);
          setPracticeDone(true);
          playBeep(784, 300);
          return 0;
        }
        return prev - 1;
      });
    }, 1000);

    return () => {
      if (practiceTimerRef.current) window.clearInterval(practiceTimerRef.current);
    };
  }, [page, practiceSettings.mode, practiceStart, practiceDone]);

  // Ghost Pacemaker in Solo Practice
  React.useEffect(() => {
    if (
      page !== PAGE_PRACTICE ||
      !practiceStart ||
      practiceDone ||
      personal.bestWpm <= 0 ||
      !practiceText
    ) {
      return;
    }
    const id = window.setInterval(() => {
      const elapsedSec = (Date.now() - practiceStart) / 1000;
      const ghostChars = (personal.bestWpm * 5 * elapsedSec) / 60;
      setGhostProgress(Math.min(100, Math.round((ghostChars / practiceText.length) * 100)));
    }, 150);
    return () => window.clearInterval(id);
  }, [page, practiceStart, practiceDone, personal.bestWpm, practiceText]);

  React.useEffect(() => {
    if (page !== PAGE_AZ || azDone) return;

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      const key = e.key.toLowerCase();
      if (key.length !== 1 || key < 'a' || key > 'z') return;
      e.preventDefault();

      const expected = ALPHABET[azIndex];
      if (key === expected) {
        const now = performance.now();
        let start = azStartMs;
        if (azIndex === 0) {
          start = now;
          setAzStartMs(now);
        }

        const nextIndex = azIndex + 1;
        setAzIndex(nextIndex);

        if (nextIndex === ALPHABET.length && start !== null) {
          const totalMs = Math.round(now - start);
          setAzElapsedMs(totalMs);
          setAzDone(true);
          if (azRafRef.current) cancelAnimationFrame(azRafRef.current);
          playBeep(784, 300);

          const totalKeystrokes = ALPHABET.length + azMistakes;
          const acc = Math.round((ALPHABET.length / totalKeystrokes) * 1000) / 10;
          const isNewBest = personal.bestAzMs === null || totalMs < personal.bestAzMs;
          setAzNewBest(isNewBest);

          recordLocalSession({ mode: 'a-z', timeMs: totalMs, accuracy: acc });
          submitGlobalScore({
            type: 'az',
            name: playerName.trim() || 'Anonymous',
            timeMs: totalMs,
            accuracy: acc,
          });
        }
      } else {
        setAzMistakes((m) => m + 1);
        recordKeyMistake(expected);
        setAzWrongFlash(true);
        window.setTimeout(() => setAzWrongFlash(false), 180);
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [
    page,
    azDone,
    azIndex,
    azStartMs,
    azMistakes,
    personal.bestAzMs,
    playerName,
    recordLocalSession,
    submitGlobalScore,
  ]);

  React.useEffect(() => {
    if (page !== PAGE_AZ || azStartMs === null || azDone) return;

    const tick = () => {
      setAzElapsedMs(Math.round(performance.now() - azStartMs));
      azRafRef.current = requestAnimationFrame(tick);
    };
    azRafRef.current = requestAnimationFrame(tick);

    return () => {
      if (azRafRef.current) cancelAnimationFrame(azRafRef.current);
    };
  }, [page, azStartMs, azDone]);

  const handleCreateRoom = () => {
    if (!playerName.trim()) {
      showError('Please enter your nickname first.');
      return;
    }
    socketRef.current?.emit('create_room', playerName.trim());
  };

  const handleJoinRoom = (e: React.FormEvent) => {
    e.preventDefault();
    if (!playerName.trim()) {
      showError('Please enter your nickname first.');
      return;
    }
    if (!joinCode.trim()) {
      showError('Please enter a 6-character room code.');
      return;
    }
    socketRef.current?.emit('join_room', {
      name: playerName.trim(),
      roomCode: joinCode.trim().toUpperCase(),
    });
  };

  const startPracticeSession = (customSettings = practiceSettings) => {
    if (practiceTimerRef.current) window.clearInterval(practiceTimerRef.current);
    const weakKeys = Object.entries(personal.keyMistakes || {})
      .sort((a, b) => b[1] - a[1])
      .slice(0, 5)
      .map(([k]) => k);
    const text = generateLocalText({ ...customSettings, weakKeys });
    setPracticeText(text);
    setPracticeTyped('');
    setPracticeStart(null);
    setPracticeWpm(0);
    setPracticeAcc(100);
    setGhostProgress(0);
    setPracticeDone(false);
    setPracticeNewBest(false);
    setPracticeTimeLeft(customSettings.mode === 'time' ? customSettings.timeLimit : null);
    setPage(PAGE_PRACTICE);
    window.setTimeout(() => practiceInputRef.current?.focus(), 60);
  };

  const startAzSprint = () => {
    if (azRafRef.current) cancelAnimationFrame(azRafRef.current);
    setAzIndex(0);
    setAzMistakes(0);
    setAzWrongFlash(false);
    setAzStartMs(null);
    setAzElapsedMs(0);
    setAzDone(false);
    setAzNewBest(false);
    setPage(PAGE_AZ);
  };

  const handlePracticeChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    if (practiceDone || !practiceText) return;
    const value = e.target.value.slice(0, practiceText.length);
    if (value.length > practiceTyped.length) {
      const idx = value.length - 1;
      if (value[idx] !== practiceText[idx]) {
        recordKeyMistake(practiceText[idx]);
      }
    }
    setPracticeTyped(value);

    const now = Date.now();
    const effectiveStart = practiceStart || now;
    if (!practiceStart) setPracticeStart(now);

    let correctChars = 0;
    for (let i = 0; i < value.length; i++) {
      if (value[i] === practiceText[i]) correctChars++;
    }

    const elapsedSeconds = Math.max(0.4, (now - effectiveStart) / 1000);
    const newWpm = calculateWPM(correctChars, elapsedSeconds);
    const newAcc = calculateAccuracy(value, practiceText);

    setPracticeWpm(newWpm);
    setPracticeAcc(newAcc);

    if (value === practiceText) {
      if (practiceTimerRef.current) window.clearInterval(practiceTimerRef.current);
      setPracticeDone(true);
      playBeep(784, 300);
      setPracticeNewBest(newWpm > personal.bestWpm);
      recordLocalSession({ mode: 'practice', wpm: newWpm, accuracy: newAcc });
      submitGlobalScore({
        type: 'race',
        name: playerName.trim() || 'Anonymous',
        wpm: newWpm,
        accuracy: newAcc,
        mode: 'practice',
      });
    }
  };

  const handleTypingChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    if (!gameStarted || gameEnded || iFinished || !currentText) return;
    const value = e.target.value.slice(0, currentText.length);
    if (value.length > typedText.length) {
      const idx = value.length - 1;
      if (value[idx] !== currentText[idx]) {
        recordKeyMistake(currentText[idx]);
      }
    }
    setTypedText(value);

    const now = Date.now();
    const effectiveStart = startTime || now;
    if (!startTime) setStartTime(now);

    let correctChars = 0;
    for (let i = 0; i < value.length; i++) {
      if (value[i] === currentText[i]) correctChars++;
    }

    const elapsedSeconds = Math.max(0.4, (now - effectiveStart) / 1000);
    const newWPM = calculateWPM(correctChars, elapsedSeconds);
    const newAcc = calculateAccuracy(value, currentText);
    const isComplete = value === currentText;
    const progress = isComplete
      ? 100
      : Math.min(99, Math.round((correctChars / currentText.length) * 100));

    setWPM(newWPM);
    setAccuracy(newAcc);

    if (isComplete) {
      setIFinished(true);
      setFinishTime(now);
      playBeep(784, 300);
    }

    socketRef.current?.emit('typing_progress', {
      roomCode,
      progress,
      wpm: newWPM,
      accuracy: newAcc,
    });
  };

  const handleReadyToggle = () => socketRef.current?.emit('player_ready', roomCode);

  const handleSettingChange = (e: React.ChangeEvent<HTMLSelectElement>) => {
    const { name, value } = e.target;
    const parsedValue = name === 'wordCount' || name === 'timeLimit' ? Number(value) : value;
    const updated = { ...settings, [name]: parsedValue };
    setSettings(updated);
    socketRef.current?.emit('update_settings', { roomCode, settings: updated });
  };

  const handleStartGame = () => {
    if (!roomCode) return;
    socketRef.current?.emit('start_game', roomCode, settings);
  };

  const handleLeaveRoom = () => {
    socketRef.current?.emit('leave_room', roomCode);
    setRoomCode('');
    setPlayers([]);
    setPage(PAGE_HOME);
    fetchLeaderboard();
  };

  const handlePlayAgain = () => socketRef.current?.emit('play_again', roomCode);

  const handleCopyCode = () => {
    navigator.clipboard?.writeText(roomCode);
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1500);
  };

  const isHost = hostId === socketId;
  const me = players.find((p) => p.id === socketId);
  const allReady = players.length >= 1 && players.every((p) => p.ready);

  const renderHeader = () => (
    <header className="max-w-5xl mx-auto px-4 pt-5 pb-3 flex flex-wrap items-center justify-between gap-3">
      <button
        type="button"
        onClick={() => {
          if (page === PAGE_LOBBY || page === PAGE_GAME || page === PAGE_RESULTS) {
            handleLeaveRoom();
          } else {
            setPage(PAGE_HOME);
            fetchLeaderboard();
          }
        }}
        className="flex items-center gap-2.5 text-left group"
      >
        <div
          className="w-9 h-9 rounded-xl flex items-center justify-center font-extrabold text-lg shadow-sm"
          style={{ backgroundColor: 'var(--accent)', color: 'var(--accent-fg)' }}
        >
          T
        </div>
        <div>
          <span
            className="text-xl font-extrabold tracking-tight"
            style={{ color: 'var(--fg-strong)' }}
          >
            typeracer
          </span>
          <span
            className="hidden sm:inline-block ml-2 text-xs px-2 py-0.5 rounded-full border"
            style={{
              backgroundColor: 'var(--surface)',
              borderColor: 'var(--border)',
              color: 'var(--muted)',
            }}
          >
            {theme === 'zen' ? 'zen' : 'studio'}
          </span>
        </div>
      </button>

      <div className="flex items-center gap-2.5">
        {/* Theme Switcher: Zen (1) & Daylight Studio (3) */}
        <div
          className="flex items-center p-1 rounded-full border text-xs font-semibold"
          style={{ backgroundColor: 'var(--surface)', borderColor: 'var(--border)' }}
          role="group"
          aria-label="Theme switcher"
        >
          <button
            type="button"
            onClick={() => setTheme('zen')}
            className="px-2.5 py-1 rounded-full transition-colors"
            style={
              theme === 'zen'
                ? { backgroundColor: 'var(--accent)', color: 'var(--accent-fg)' }
                : { color: 'var(--muted)' }
            }
          >
            🌙 Zen
          </button>
          <button
            type="button"
            onClick={() => setTheme('daylight')}
            className="px-2.5 py-1 rounded-full transition-colors"
            style={
              theme === 'daylight'
                ? { backgroundColor: 'var(--accent)', color: 'var(--accent-fg)' }
                : { color: 'var(--muted)' }
            }
          >
            ☀️ Daylight
          </button>
        </div>

        {personal.bestWpm > 0 && (
          <div
            className="hidden md:flex items-center gap-3 px-3 py-1.5 rounded-full border text-xs"
            style={{
              backgroundColor: 'var(--surface)',
              borderColor: 'var(--border)',
              color: 'var(--muted)',
            }}
          >
            <span>
              Best: <strong style={{ color: 'var(--accent)' }}>{personal.bestWpm} WPM</strong>
            </span>
            {personal.bestAzMs !== null && (
              <span className="pl-3 border-l" style={{ borderColor: 'var(--border)' }}>
                A–Z:{' '}
                <strong style={{ color: 'var(--fg-strong)' }}>
                  {(personal.bestAzMs / 1000).toFixed(2)}s
                </strong>
              </span>
            )}
          </div>
        )}

        <button
          type="button"
          onClick={() => {
            const next = !soundEnabled;
            setSoundEnabled(next);
            try {
              localStorage.setItem('typeracer_sound', next ? 'on' : 'off');
            } catch {
              // Ignore
            }
          }}
          title={soundEnabled ? 'Mute sound effects' : 'Enable sound effects'}
          className="text-xs px-2.5 py-1.5 rounded-full border"
          style={{
            backgroundColor: 'var(--surface)',
            borderColor: 'var(--border)',
            color: 'var(--fg-strong)',
          }}
        >
          {soundEnabled ? '🔊' : '🔇'}
        </button>

        <button
          type="button"
          onClick={() => {
            if (page === PAGE_LOBBY || page === PAGE_GAME || page === PAGE_RESULTS) {
              handleLeaveRoom();
            }
            setPage(PAGE_PROFILE);
          }}
          className="text-xs px-3 py-1.5 rounded-full font-semibold border transition-colors"
          style={
            page === PAGE_PROFILE
              ? {
                  backgroundColor: 'var(--accent)',
                  borderColor: 'var(--accent)',
                  color: 'var(--accent-fg)',
                }
              : {
                  backgroundColor: 'var(--surface)',
                  borderColor: 'var(--border)',
                  color: 'var(--fg-strong)',
                }
          }
        >
          👤 {playerName.trim() ? playerName.trim() : 'Profile'}
        </button>

        <span
          className="text-xs px-3 py-1.5 rounded-full font-medium border"
          style={{
            backgroundColor: 'var(--surface)',
            borderColor: 'var(--border)',
            color: isConnected ? 'var(--good)' : 'var(--muted)',
          }}
        >
          {isConnected ? '● Online' : '○ Connecting'}
        </span>
      </div>
    </header>
  );

  // ---------------- HOME PAGE ----------------
  if (page === PAGE_HOME) {
    return (
      <div className="min-h-screen pb-12">
        {renderHeader()}

        <main className="max-w-5xl mx-auto px-4 mt-4 space-y-6">
          {/* Main Workspace Card */}
          <section
            className="rounded-2xl p-6 sm:p-8 border shadow-sm"
            style={{ backgroundColor: 'var(--surface)', borderColor: 'var(--border)' }}
          >
            <div className="flex flex-col md:flex-row md:items-center justify-between gap-5">
              <div>
                <h1
                  className="text-2xl sm:text-3xl font-extrabold tracking-tight"
                  style={{ color: 'var(--fg-strong)' }}
                >
                  Focus. Type.{' '}
                  <span style={{ color: 'var(--accent)' }}>Outpace Everyone.</span>
                </h1>
                <p className="mt-1.5 text-sm max-w-xl" style={{ color: 'var(--muted)' }}>
                  Race friends in real-time rooms, sharpen your accuracy in Solo Practice, or
                  clock your fastest A–Z sprint.
                </p>
              </div>

              <div className="w-full md:w-72">
                <label
                  className="block text-xs font-semibold uppercase tracking-wider mb-1.5"
                  style={{ color: 'var(--muted)' }}
                >
                  Your Nickname
                </label>
                <input
                  type="text"
                  value={playerName}
                  onChange={(e) => setPlayerName(e.target.value)}
                  maxLength={20}
                  className="w-full rounded-xl border px-4 py-2.5 text-sm focus:outline-none"
                  style={{
                    backgroundColor: 'var(--surface-2)',
                    borderColor: 'var(--border)',
                    color: 'var(--fg-strong)',
                  }}
                  placeholder="Enter nickname..."
                />
              </div>
            </div>

            {errorMessage && (
              <div
                className="mt-4 rounded-xl border px-4 py-2.5 text-sm"
                style={{
                  backgroundColor: 'var(--bad-bg)',
                  borderColor: 'var(--bad)',
                  color: 'var(--bad)',
                }}
              >
                {errorMessage}
              </div>
            )}

            {/* Mode Selector */}
            <div
              className="grid grid-cols-3 gap-2 mt-6 p-1.5 rounded-xl border"
              style={{ backgroundColor: 'var(--surface-2)', borderColor: 'var(--border)' }}
            >
              {[
                { id: 'multiplayer', label: '🏁 Multiplayer' },
                { id: 'practice', label: '🎯 Solo Practice' },
                { id: 'az', label: '⚡ Type A to Z' },
              ].map((tab) => {
                const active = homeTab === tab.id;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => setHomeTab(tab.id as 'multiplayer' | 'practice' | 'az')}
                    className="py-2.5 px-3 rounded-lg text-xs sm:text-sm font-semibold transition-all"
                    style={
                      active
                        ? { backgroundColor: 'var(--accent)', color: 'var(--accent-fg)' }
                        : { color: 'var(--muted)' }
                    }
                  >
                    {tab.label}
                  </button>
                );
              })}
            </div>

            {/* Multiplayer Tab */}
            {homeTab === 'multiplayer' && (
              <div className="mt-5 space-y-4">
                <div
                  className="rounded-xl border p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                  style={{ backgroundColor: 'var(--surface-2)', borderColor: 'var(--accent)' }}
                >
                  <div>
                    <div className="text-sm font-bold flex items-center gap-2" style={{ color: 'var(--fg-strong)' }}>
                      <span>⚡</span> Public Quick Match
                    </div>
                    <p className="text-xs mt-0.5" style={{ color: 'var(--muted)' }}>
                      Enter a public room immediately and wait for another player to click Find Match.
                    </p>
                  </div>
                  {isSearchingMatch ? (
                    <button
                      type="button"
                      onClick={() => socketRef.current?.emit('cancel_quick_match')}
                      className="px-5 py-2.5 rounded-xl text-xs font-bold border"
                      style={{
                        backgroundColor: 'var(--bad-bg)',
                        borderColor: 'var(--bad)',
                        color: 'var(--bad)',
                      }}
                    >
                      Cancel Search
                    </button>
                  ) : (
                    <button
                      type="button"
                      disabled={!isConnected}
                      onClick={() => {
                        if (!playerName.trim()) {
                          showError('Please enter your nickname first.');
                          return;
                        }
                        socketRef.current?.emit('quick_match', playerName.trim());
                      }}
                      className="px-6 py-2.5 rounded-xl text-sm font-bold whitespace-nowrap disabled:opacity-50"
                      style={{ backgroundColor: 'var(--accent)', color: 'var(--accent-fg)' }}
                    >
                      Find Match
                    </button>
                  )}
                </div>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div
                  className="rounded-xl border p-5 flex flex-col justify-between"
                  style={{ backgroundColor: 'var(--surface-2)', borderColor: 'var(--border)' }}
                >
                  <div>
                    <h2 className="text-base font-bold" style={{ color: 'var(--fg-strong)' }}>
                      Create a Private Room
                    </h2>
                    <p className="text-sm mt-1" style={{ color: 'var(--muted)' }}>
                      Host a race for up to 8 players with custom word count, difficulty, and
                      category.
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={handleCreateRoom}
                    disabled={!isConnected}
                    className="mt-5 w-full font-bold py-2.5 rounded-xl transition-opacity disabled:opacity-50"
                    style={{ backgroundColor: 'var(--accent)', color: 'var(--accent-fg)' }}
                  >
                    Create New Room
                  </button>
                </div>

                <form
                  onSubmit={handleJoinRoom}
                  className="rounded-xl border p-5 flex flex-col justify-between"
                  style={{ backgroundColor: 'var(--surface-2)', borderColor: 'var(--border)' }}
                >
                  <div>
                    <h2 className="text-base font-bold" style={{ color: 'var(--fg-strong)' }}>
                      Join Existing Room
                    </h2>
                    <p className="text-sm mt-1" style={{ color: 'var(--muted)' }}>
                      Enter a 6-character room code to join a friend&apos;s lobby.
                    </p>
                  </div>
                  <div className="mt-5 flex gap-2">
                    <input
                      type="text"
                      value={joinCode}
                      onChange={(e) => setJoinCode(e.target.value.toUpperCase())}
                      maxLength={6}
                      className="flex-1 rounded-xl border px-4 py-2.5 font-mono uppercase tracking-widest focus:outline-none"
                      style={{
                        backgroundColor: 'var(--bg)',
                        borderColor: 'var(--border)',
                        color: 'var(--fg-strong)',
                      }}
                      placeholder="CODE"
                    />
                    <button
                      type="submit"
                      disabled={!isConnected}
                      className="px-6 font-semibold rounded-xl border transition-opacity disabled:opacity-50"
                      style={{
                        backgroundColor: 'var(--surface)',
                        borderColor: 'var(--border)',
                        color: 'var(--fg-strong)',
                      }}
                    >
                      Join
                    </button>
                  </div>
                </form>
                </div>
              </div>
            )}

            {/* Solo Practice Tab */}
            {homeTab === 'practice' && (
              <div
                className="mt-5 rounded-xl border p-5"
                style={{ backgroundColor: 'var(--surface-2)', borderColor: 'var(--border)' }}
              >
                <h2 className="text-base font-bold" style={{ color: 'var(--fg-strong)' }}>
                  Solo Practice
                </h2>
                <p className="text-sm mb-4" style={{ color: 'var(--muted)' }}>
                  Instant start — the clock begins on your very first keystroke.
                </p>

                <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 mb-5">
                  <div>
                    <label className="block text-xs mb-1" style={{ color: 'var(--muted)' }}>
                      Mode
                    </label>
                    <select
                      value={practiceSettings.mode}
                      onChange={(e) =>
                        setPracticeSettings((p) => ({
                          ...p,
                          mode: e.target.value as 'word' | 'time',
                        }))
                      }
                      className="w-full rounded-lg border p-2.5 text-sm focus:outline-none"
                      style={{
                        backgroundColor: 'var(--bg)',
                        borderColor: 'var(--border)',
                        color: 'var(--fg-strong)',
                      }}
                    >
                      <option value="word">Word Count</option>
                      <option value="time">Timed</option>
                    </select>
                  </div>

                  {practiceSettings.mode === 'word' ? (
                    <div>
                      <label className="block text-xs mb-1" style={{ color: 'var(--muted)' }}>
                        Words
                      </label>
                      <select
                        value={practiceSettings.wordCount}
                        onChange={(e) =>
                          setPracticeSettings((p) => ({
                            ...p,
                            wordCount: Number(e.target.value),
                          }))
                        }
                        className="w-full rounded-lg border p-2.5 text-sm focus:outline-none"
                        style={{
                          backgroundColor: 'var(--bg)',
                          borderColor: 'var(--border)',
                          color: 'var(--fg-strong)',
                        }}
                      >
                        {WORD_COUNT_OPTIONS.map((c) => (
                          <option key={c} value={c}>
                            {c} words
                          </option>
                        ))}
                      </select>
                    </div>
                  ) : (
                    <div>
                      <label className="block text-xs mb-1" style={{ color: 'var(--muted)' }}>
                        Duration
                      </label>
                      <select
                        value={practiceSettings.timeLimit}
                        onChange={(e) =>
                          setPracticeSettings((p) => ({
                            ...p,
                            timeLimit: Number(e.target.value),
                          }))
                        }
                        className="w-full rounded-lg border p-2.5 text-sm focus:outline-none"
                        style={{
                          backgroundColor: 'var(--bg)',
                          borderColor: 'var(--border)',
                          color: 'var(--fg-strong)',
                        }}
                      >
                        {TIME_MODE_OPTIONS.map((t) => (
                          <option key={t} value={t}>
                            {t}s
                          </option>
                        ))}
                      </select>
                    </div>
                  )}

                  <div>
                    <label className="block text-xs mb-1" style={{ color: 'var(--muted)' }}>
                      Difficulty
                    </label>
                    <select
                      value={practiceSettings.difficulty}
                      onChange={(e) =>
                        setPracticeSettings((p) => ({ ...p, difficulty: e.target.value }))
                      }
                      className="w-full rounded-lg border p-2.5 text-sm focus:outline-none"
                      style={{
                        backgroundColor: 'var(--bg)',
                        borderColor: 'var(--border)',
                        color: 'var(--fg-strong)',
                      }}
                    >
                      <option value="easy">Easy</option>
                      <option value="medium">Medium</option>
                      <option value="hard">Hard</option>
                    </select>
                  </div>

                  <div>
                    <label className="block text-xs mb-1" style={{ color: 'var(--muted)' }}>
                      Category
                    </label>
                    <select
                      value={practiceSettings.category}
                      onChange={(e) =>
                        setPracticeSettings((p) => ({ ...p, category: e.target.value }))
                      }
                      className="w-full rounded-lg border p-2.5 text-sm focus:outline-none"
                      style={{
                        backgroundColor: 'var(--bg)',
                        borderColor: 'var(--border)',
                        color: 'var(--fg-strong)',
                      }}
                    >
                      <option value="tech">Tech Words</option>
                      <option value="code">Code Snippets</option>
                      <option value="quotes">Random Quotes</option>
                      <option value="general">General English</option>
                      <option value="weak">Weak Keys Drill</option>
                    </select>
                  </div>
                </div>

                <button
                  type="button"
                  onClick={() => startPracticeSession()}
                  className="w-full font-bold py-3 rounded-xl transition-opacity hover:opacity-95"
                  style={{ backgroundColor: 'var(--accent)', color: 'var(--accent-fg)' }}
                >
                  Start Practice Session
                </button>
              </div>
            )}

            {/* A-Z Sprint Tab */}
            {homeTab === 'az' && (
              <div
                className="mt-5 rounded-xl border p-5 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4"
                style={{ backgroundColor: 'var(--surface-2)', borderColor: 'var(--border)' }}
              >
                <div>
                  <h2 className="text-base font-bold" style={{ color: 'var(--fg-strong)' }}>
                    A to Z Speed Sprint
                  </h2>
                  <p className="text-sm mt-1" style={{ color: 'var(--muted)' }}>
                    Type <span className="font-mono font-bold" style={{ color: 'var(--accent)' }}>A</span>{' '}
                    through{' '}
                    <span className="font-mono font-bold" style={{ color: 'var(--accent)' }}>Z</span>{' '}
                    in order as fast as possible. Beat your millisecond record!
                  </p>
                </div>
                <button
                  type="button"
                  onClick={startAzSprint}
                  className="w-full sm:w-auto px-7 py-3 font-bold rounded-xl whitespace-nowrap transition-opacity hover:opacity-95"
                  style={{ backgroundColor: 'var(--accent)', color: 'var(--accent-fg)' }}
                >
                  Launch A–Z Sprint
                </button>
              </div>
            )}
          </section>

          {/* Hall of Fame & Records */}
          <section
            className="rounded-2xl p-6 sm:p-8 border shadow-sm"
            style={{ backgroundColor: 'var(--surface)', borderColor: 'var(--border)' }}
          >
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 mb-5">
              <div>
                <h2
                  className="text-lg font-bold flex items-center gap-2"
                  style={{ color: 'var(--fg-strong)' }}
                >
                  <span>🏆</span> Hall of Fame & Records
                </h2>
                <p className="text-xs mt-0.5" style={{ color: 'var(--muted)' }}>
                  Top speeds across multiplayer races, solo practice, and A–Z sprints
                </p>
              </div>

              <div
                className="flex gap-1 p-1 rounded-xl border"
                style={{ backgroundColor: 'var(--surface-2)', borderColor: 'var(--border)' }}
              >
                {[
                  { id: 'race', label: 'Top WPM' },
                  { id: 'az', label: 'Fastest A–Z' },
                  { id: 'personal', label: 'My Stats' },
                ].map((tab) => (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => setLbTab(tab.id as 'race' | 'az' | 'personal')}
                    className="px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors"
                    style={
                      lbTab === tab.id
                        ? { backgroundColor: 'var(--accent)', color: 'var(--accent-fg)' }
                        : { color: 'var(--muted)' }
                    }
                  >
                    {tab.label}
                  </button>
                ))}
              </div>
            </div>

            {lbTab === 'race' && (
              <div>
                {globalLb.race.length === 0 ? (
                  <div
                    className="text-center py-8 text-sm border border-dashed rounded-xl"
                    style={{ borderColor: 'var(--border)', color: 'var(--muted)' }}
                  >
                    No races recorded yet — complete a Solo Practice or Multiplayer Race to claim #1!
                  </div>
                ) : (
                  <div className="space-y-2">
                    {globalLb.race.slice(0, 8).map((entry, idx) => (
                      <div
                        key={`${entry.name}-${entry.date}-${idx}`}
                        className="flex items-center justify-between p-3.5 rounded-xl border"
                        style={{
                          backgroundColor: 'var(--surface-2)',
                          borderColor: idx === 0 ? 'var(--accent)' : 'var(--border)',
                        }}
                      >
                        <div className="flex items-center gap-3">
                          <span className="w-7 text-center font-bold text-sm">
                            {idx === 0 ? '🥇' : idx === 1 ? '🥈' : idx === 2 ? '🥉' : `#${idx + 1}`}
                          </span>
                          <div>
                            <div
                              className="font-semibold text-sm"
                              style={{ color: 'var(--fg-strong)' }}
                            >
                              {entry.name}
                            </div>
                            <div
                              className="text-[11px] uppercase"
                              style={{ color: 'var(--muted)' }}
                            >
                              {entry.mode}
                            </div>
                          </div>
                        </div>
                        <div className="text-right font-mono">
                          <div className="font-bold text-sm" style={{ color: 'var(--accent)' }}>
                            {entry.wpm} WPM
                          </div>
                          <div className="text-[11px]" style={{ color: 'var(--muted)' }}>
                            {entry.accuracy}% acc
                          </div>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}

            {lbTab === 'az' && (
              <div>
                {globalLb.az.length === 0 ? (
                  <div
                    className="text-center py-8 text-sm border border-dashed rounded-xl"
                    style={{ borderColor: 'var(--border)', color: 'var(--muted)' }}
                  >
                    No A–Z Sprint times yet — launch A–Z Sprint to set the first record!
                  </div>
                ) : (
                  <div className="space-y-2">
                    {globalLb.az.slice(0, 8).map((entry, idx) => (
                      <div
                        key={`${entry.name}-${entry.date}-${idx}`}
                        className="flex items-center justify-between p-3.5 rounded-xl border"
                        style={{
                          backgroundColor: 'var(--surface-2)',
                          borderColor: idx === 0 ? 'var(--accent)' : 'var(--border)',
                        }}
                      >
                        <div className="flex items-center gap-3">
                          <span className="w-7 text-center font-bold text-sm">
                            {idx === 0 ? '🥇' : idx === 1 ? '🥈' : idx === 2 ? '🥉' : `#${idx + 1}`}
                          </span>
                          <span
                            className="font-semibold text-sm"
                            style={{ color: 'var(--fg-strong)' }}
                          >
                            {entry.name}
                          </span>
                        </div>
                        <div className="text-right font-mono">
                          <div className="font-bold text-sm" style={{ color: 'var(--accent)' }}>
                            {(entry.timeMs / 1000).toFixed(2)}s
                          </div>
                          <div className="text-[11px]" style={{ color: 'var(--muted)' }}>
                            {entry.accuracy}% acc
                          </div>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}

            {lbTab === 'personal' && (
              <div className="space-y-4">
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                  {[
                    { label: 'Best WPM', value: personal.bestWpm, highlight: true },
                    { label: 'Best Accuracy', value: `${personal.bestAccuracy}%` },
                    {
                      label: 'Fastest A–Z',
                      value:
                        personal.bestAzMs !== null
                          ? `${(personal.bestAzMs / 1000).toFixed(2)}s`
                          : '—',
                    },
                    { label: 'Completed Runs', value: personal.sessions },
                  ].map((stat) => (
                    <div
                      key={stat.label}
                      className="rounded-xl border p-4"
                      style={{
                        backgroundColor: 'var(--surface-2)',
                        borderColor: 'var(--border)',
                      }}
                    >
                      <div className="text-xs" style={{ color: 'var(--muted)' }}>
                        {stat.label}
                      </div>
                      <div
                        className="text-2xl font-extrabold mt-1 font-mono"
                        style={{ color: stat.highlight ? 'var(--accent)' : 'var(--fg-strong)' }}
                      >
                        {stat.value}
                      </div>
                    </div>
                  ))}
                </div>

                {personal.history.length > 0 && (
                  <div className="space-y-2">
                    <div
                      className="text-xs font-semibold uppercase tracking-wider"
                      style={{ color: 'var(--muted)' }}
                    >
                      Recent Runs
                    </div>
                    {personal.history.slice(0, 5).map((item, i) => (
                      <div
                        key={i}
                        className="flex items-center justify-between px-4 py-2.5 rounded-lg border text-sm"
                        style={{
                          backgroundColor: 'var(--surface-2)',
                          borderColor: 'var(--border)',
                        }}
                      >
                        <span
                          className="uppercase text-xs font-semibold"
                          style={{ color: 'var(--muted)' }}
                        >
                          {item.mode}
                        </span>
                        <span className="font-mono" style={{ color: 'var(--fg-strong)' }}>
                          {item.wpm ? `${item.wpm} WPM` : `${((item.timeMs || 0) / 1000).toFixed(2)}s`}{' '}
                          · <span style={{ color: 'var(--muted)' }}>{item.accuracy}%</span>
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
          </section>
        </main>
      </div>
    );
  }

  // ---------------- SOLO PRACTICE PAGE ----------------
  if (page === PAGE_PRACTICE) {
    const progressPct = practiceText
      ? Math.min(100, Math.round((practiceTyped.length / practiceText.length) * 100))
      : 0;

    return (
      <div className="min-h-screen pb-12">
        {renderHeader()}
        <ConfettiCanvas
          finished={practiceDone}
          width={typeof window !== 'undefined' ? window.innerWidth : 1200}
          height={typeof window !== 'undefined' ? window.innerHeight : 800}
        />

        <main className="max-w-3xl mx-auto px-4 mt-6">
          <div
            className="rounded-2xl p-6 sm:p-8 border shadow-sm"
            style={{ backgroundColor: 'var(--surface)', borderColor: 'var(--border)' }}
          >
            <div className="flex flex-wrap items-center justify-between gap-3 mb-5">
              <div>
                <span
                  className="text-xs font-semibold uppercase tracking-wider"
                  style={{ color: 'var(--accent)' }}
                >
                  Solo Practice
                </span>
                <div className="flex items-center gap-4 mt-1">
                  <span
                    className="text-2xl font-extrabold font-mono"
                    style={{ color: 'var(--fg-strong)' }}
                  >
                    {practiceWpm}{' '}
                    <span className="text-xs font-sans" style={{ color: 'var(--muted)' }}>
                      WPM
                    </span>
                  </span>
                  <span className="text-lg font-bold font-mono" style={{ color: 'var(--good)' }}>
                    {practiceAcc}%{' '}
                    <span className="text-xs font-sans" style={{ color: 'var(--muted)' }}>
                      ACC
                    </span>
                  </span>
                  {practiceTimeLeft !== null && (
                    <span
                      className="text-lg font-bold font-mono"
                      style={{ color: 'var(--accent)' }}
                    >
                      {formatTime(practiceTimeLeft)}
                    </span>
                  )}
                </div>
              </div>

              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={() => startPracticeSession()}
                  className="px-4 py-2 rounded-lg border text-sm font-medium"
                  style={{
                    backgroundColor: 'var(--surface-2)',
                    borderColor: 'var(--border)',
                    color: 'var(--fg-strong)',
                  }}
                >
                  ↻ New Text
                </button>
                <button
                  type="button"
                  onClick={() => setPage(PAGE_HOME)}
                  className="px-4 py-2 rounded-lg border text-sm font-medium"
                  style={{
                    backgroundColor: 'var(--surface-2)',
                    borderColor: 'var(--border)',
                    color: 'var(--fg-strong)',
                  }}
                >
                  Home
                </button>
              </div>
            </div>

            <div className="space-y-2 mb-5">
              <div
                className="w-full h-2.5 rounded-full overflow-hidden"
                style={{ backgroundColor: 'var(--surface-2)' }}
              >
                <div
                  className="h-full transition-all duration-150"
                  style={{ width: `${progressPct}%`, backgroundColor: 'var(--accent)' }}
                />
              </div>
              {personal.bestWpm > 0 && (
                <div className="flex items-center gap-2 text-[11px]" style={{ color: 'var(--muted)' }}>
                  <span className="w-24">Ghost ({personal.bestWpm} WPM)</span>
                  <div
                    className="flex-1 h-1.5 rounded-full overflow-hidden"
                    style={{ backgroundColor: 'var(--surface-2)' }}
                  >
                    <div
                      className="h-full transition-all duration-150 opacity-70"
                      style={{ width: `${ghostProgress}%`, backgroundColor: 'var(--good)' }}
                    />
                  </div>
                  <span className="w-8 text-right font-mono">{ghostProgress}%</span>
                </div>
              )}
            </div>

            <div
              className="rounded-xl border p-5 mb-5 max-h-60 overflow-y-auto font-mono text-lg leading-relaxed select-none"
              style={{ backgroundColor: 'var(--bg)', borderColor: 'var(--border)' }}
            >
              {practiceText.split('').map((char, i) => {
                if (i < practiceTyped.length) {
                  const ok = practiceTyped[i] === char;
                  return (
                    <span
                      key={i}
                      style={
                        ok
                          ? { color: 'var(--fg-strong)' }
                          : { backgroundColor: 'var(--bad-bg)', color: 'var(--bad)' }
                      }
                    >
                      {char}
                    </span>
                  );
                }
                if (i === practiceTyped.length && !practiceDone) {
                  return (
                    <span
                      key={i}
                      className="border-b-2"
                      style={{ color: 'var(--fg-strong)', borderColor: 'var(--accent)' }}
                    >
                      {char}
                    </span>
                  );
                }
                return (
                  <span key={i} style={{ color: 'var(--muted)' }}>
                    {char}
                  </span>
                );
              })}
            </div>

            <input
              ref={practiceInputRef}
              type="text"
              value={practiceTyped}
              onChange={handlePracticeChange}
              onPaste={(e) => e.preventDefault()}
              disabled={practiceDone}
              autoComplete="off"
              autoCapitalize="off"
              autoCorrect="off"
              spellCheck={false}
              className="w-full rounded-xl border p-4 text-xl font-mono focus:outline-none disabled:opacity-50"
              style={{
                backgroundColor: 'var(--surface-2)',
                borderColor: 'var(--border)',
                color: 'var(--fg-strong)',
              }}
              placeholder={
                practiceDone ? 'Session complete!' : 'Start typing to begin the timer...'
              }
            />

            {practiceDone && (
              <div
                className="mt-6 rounded-xl border p-5 flex flex-col sm:flex-row items-center justify-between gap-4"
                style={{ backgroundColor: 'var(--surface-2)', borderColor: 'var(--accent)' }}
              >
                <div>
                  <div
                    className="text-lg font-bold flex items-center gap-2"
                    style={{ color: 'var(--fg-strong)' }}
                  >
                    Practice Complete!
                    {practiceNewBest && (
                      <span
                        className="text-xs px-2.5 py-0.5 rounded-full font-semibold"
                        style={{ backgroundColor: 'var(--accent)', color: 'var(--accent-fg)' }}
                      >
                        ★ New Best!
                      </span>
                    )}
                  </div>
                  <p className="text-sm mt-0.5" style={{ color: 'var(--muted)' }}>
                    Finished at <strong style={{ color: 'var(--accent)' }}>{practiceWpm} WPM</strong>{' '}
                    with <strong style={{ color: 'var(--fg-strong)' }}>{practiceAcc}%</strong>{' '}
                    accuracy.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => startPracticeSession()}
                  className="w-full sm:w-auto px-6 py-2.5 font-bold rounded-xl"
                  style={{ backgroundColor: 'var(--accent)', color: 'var(--accent-fg)' }}
                >
                  Practice Again
                </button>
              </div>
            )}
          </div>
        </main>
      </div>
    );
  }

  // ---------------- A-Z SPRINT PAGE ----------------
  if (page === PAGE_AZ) {
    const totalKeys = ALPHABET.length + azMistakes;
    const azAcc =
      totalKeys > 0 ? Math.round((ALPHABET.length / totalKeys) * 1000) / 10 : 100;

    return (
      <div className="min-h-screen pb-12">
        {renderHeader()}
        <ConfettiCanvas
          finished={azDone}
          width={typeof window !== 'undefined' ? window.innerWidth : 1200}
          height={typeof window !== 'undefined' ? window.innerHeight : 800}
        />

        <main className="max-w-3xl mx-auto px-4 mt-6">
          <div
            className="rounded-2xl p-6 sm:p-8 border shadow-sm"
            style={{ backgroundColor: 'var(--surface)', borderColor: 'var(--border)' }}
          >
            <div className="flex flex-wrap items-center justify-between gap-3 mb-6">
              <div>
                <span
                  className="text-xs font-semibold uppercase tracking-wider"
                  style={{ color: 'var(--accent)' }}
                >
                  A to Z Sprint
                </span>
                <h2 className="text-2xl font-extrabold mt-0.5" style={{ color: 'var(--fg-strong)' }}>
                  Type A through Z
                </h2>
              </div>

              <div className="flex items-center gap-4">
                <div className="text-right">
                  <div className="text-xs" style={{ color: 'var(--muted)' }}>
                    Stopwatch
                  </div>
                  <div className="text-3xl font-extrabold font-mono" style={{ color: 'var(--accent)' }}>
                    {(azElapsedMs / 1000).toFixed(2)}s
                  </div>
                </div>
                <button
                  type="button"
                  onClick={startAzSprint}
                  className="px-4 py-2 rounded-lg border text-sm font-medium"
                  style={{
                    backgroundColor: 'var(--surface-2)',
                    borderColor: 'var(--border)',
                    color: 'var(--fg-strong)',
                  }}
                >
                  ↻ Reset
                </button>
                <button
                  type="button"
                  onClick={() => setPage(PAGE_HOME)}
                  className="px-4 py-2 rounded-lg border text-sm font-medium"
                  style={{
                    backgroundColor: 'var(--surface-2)',
                    borderColor: 'var(--border)',
                    color: 'var(--fg-strong)',
                  }}
                >
                  Home
                </button>
              </div>
            </div>

            <div className="grid grid-cols-7 sm:grid-cols-9 lg:grid-cols-[repeat(13,minmax(0,1fr))] gap-2.5 mb-6">
              {ALPHABET.map((letter, idx) => {
                const isDone = idx < azIndex;
                const isCurrent = idx === azIndex && !azDone;
                let tileStyle: React.CSSProperties = {
                  backgroundColor: 'var(--surface-2)',
                  borderColor: 'var(--border)',
                  color: 'var(--muted)',
                };
                if (isDone) {
                  tileStyle = {
                    backgroundColor: 'var(--surface-2)',
                    borderColor: 'var(--good)',
                    color: 'var(--good)',
                  };
                } else if (isCurrent) {
                  tileStyle = azWrongFlash
                    ? {
                        backgroundColor: 'var(--bad-bg)',
                        borderColor: 'var(--bad)',
                        color: 'var(--bad)',
                      }
                    : {
                        backgroundColor: 'var(--accent)',
                        borderColor: 'var(--accent)',
                        color: 'var(--accent-fg)',
                      };
                }

                return (
                  <div
                    key={letter}
                    className={`h-12 rounded-xl font-mono text-lg font-bold uppercase flex items-center justify-center border transition-all ${
                      isCurrent ? 'scale-105' : isDone ? 'scale-95' : ''
                    }`}
                    style={tileStyle}
                  >
                    {letter}
                  </div>
                );
              })}
            </div>

            <div className="flex items-center justify-between text-sm" style={{ color: 'var(--muted)' }}>
              <span>
                {azDone
                  ? 'Sprint finished!'
                  : azIndex === 0
                  ? 'Press "A" on your keyboard to start the clock...'
                  : `Next key: ${ALPHABET[azIndex]?.toUpperCase()}`}
              </span>
              <span>Mistakes: {azMistakes}</span>
            </div>

            {azDone && (
              <div
                className="mt-6 rounded-xl border p-5 flex flex-col sm:flex-row items-center justify-between gap-4"
                style={{ backgroundColor: 'var(--surface-2)', borderColor: 'var(--accent)' }}
              >
                <div>
                  <div
                    className="text-lg font-bold flex items-center gap-2"
                    style={{ color: 'var(--fg-strong)' }}
                  >
                    Completed in {(azElapsedMs / 1000).toFixed(2)}s!
                    {azNewBest && (
                      <span
                        className="text-xs px-2.5 py-0.5 rounded-full font-semibold"
                        style={{ backgroundColor: 'var(--accent)', color: 'var(--accent-fg)' }}
                      >
                        ★ New Best!
                      </span>
                    )}
                  </div>
                  <p className="text-sm mt-0.5" style={{ color: 'var(--muted)' }}>
                    Accuracy: <strong style={{ color: 'var(--fg-strong)' }}>{azAcc}%</strong> (
                    {azMistakes} mistakes)
                  </p>
                </div>
                <button
                  type="button"
                  onClick={startAzSprint}
                  className="w-full sm:w-auto px-6 py-2.5 font-bold rounded-xl"
                  style={{ backgroundColor: 'var(--accent)', color: 'var(--accent-fg)' }}
                >
                  Sprint Again
                </button>
              </div>
            )}
          </div>
        </main>
      </div>
    );
  }

  // ---------------- MULTIPLAYER LOBBY ----------------
  if (page === PAGE_LOBBY) {
    return (
      <div className="min-h-screen pb-12">
        {renderHeader()}
        <main className="max-w-2xl mx-auto px-4 mt-4">
          <div
            className="rounded-2xl p-6 border shadow-sm"
            style={{ backgroundColor: 'var(--surface)', borderColor: 'var(--border)' }}
          >
            <div className="flex flex-wrap items-center justify-between gap-3 mb-6">
              <div>
                <p className="text-xs uppercase tracking-wider" style={{ color: 'var(--muted)' }}>
                  Room Code
                </p>
                <div className="flex items-center gap-3">
                  <h2
                    className="text-3xl font-extrabold font-mono tracking-wider"
                    style={{ color: 'var(--accent)' }}
                  >
                    {roomCode}
                  </h2>
                  <button
                    type="button"
                    onClick={handleCopyCode}
                    className="text-xs px-3 py-1.5 rounded-lg border"
                    style={{
                      backgroundColor: 'var(--surface-2)',
                      borderColor: 'var(--border)',
                      color: 'var(--fg-strong)',
                    }}
                  >
                    {copied ? 'Copied!' : 'Copy'}
                  </button>
                </div>
              </div>
              <button
                type="button"
                onClick={handleLeaveRoom}
                className="text-sm px-3.5 py-2 rounded-lg border"
                style={{
                  backgroundColor: 'var(--surface-2)',
                  borderColor: 'var(--border)',
                  color: 'var(--fg-strong)',
                }}
              >
                Leave Room
              </button>
            </div>

            {errorMessage && (
              <div
                className="mb-4 rounded-xl border px-4 py-2.5 text-sm"
                style={{
                  backgroundColor: 'var(--bad-bg)',
                  borderColor: 'var(--bad)',
                  color: 'var(--bad)',
                }}
              >
                {errorMessage}
              </div>
            )}

            <div className="mb-6">
              {isPublicMatchmaking && players.length < 2 && (
                <div
                  className="mb-4 rounded-xl border px-4 py-3 text-sm font-medium flex items-center gap-2"
                  style={{
                    backgroundColor: 'var(--surface-2)',
                    borderColor: 'var(--accent)',
                    color: 'var(--fg-strong)',
                  }}
                >
                  <span>🔍</span>
                  <span>
                    Waiting in public matchmaking room for another player to click{' '}
                    <strong style={{ color: 'var(--accent)' }}>Find Match</strong>...
                  </span>
                </div>
              )}

              <h3 className="text-sm font-medium mb-3" style={{ color: 'var(--muted)' }}>
                Players ({players.length}/8)
              </h3>
              <div className="space-y-2">
                {players.map((player) => (
                  <div
                    key={player.id}
                    className="flex items-center justify-between p-3.5 rounded-xl border"
                    style={{
                      backgroundColor: 'var(--surface-2)',
                      borderColor: player.ready ? 'var(--good)' : 'var(--border)',
                    }}
                  >
                    <div className="flex items-center gap-2.5">
                      <div
                        className="w-8 h-8 rounded-full flex items-center justify-center text-xs font-bold"
                        style={{ backgroundColor: 'var(--accent)', color: 'var(--accent-fg)' }}
                      >
                        {player.name.charAt(0).toUpperCase()}
                      </div>
                      <span className="font-semibold" style={{ color: 'var(--fg-strong)' }}>
                        {player.name}
                      </span>
                      {player.id === hostId && (
                        <span
                          className="text-[11px] px-2 py-0.5 rounded font-medium"
                          style={{ backgroundColor: 'var(--bg)', color: 'var(--accent)' }}
                        >
                          Host
                        </span>
                      )}
                      {player.id === socketId && (
                        <span
                          className="text-[11px] px-2 py-0.5 rounded"
                          style={{ backgroundColor: 'var(--bg)', color: 'var(--muted)' }}
                        >
                          You
                        </span>
                      )}
                    </div>
                    <span
                      className="text-xs font-semibold"
                      style={{ color: player.ready ? 'var(--good)' : 'var(--muted)' }}
                    >
                      {player.ready ? '✓ Ready' : 'Not Ready'}
                    </span>
                  </div>
                ))}
              </div>
            </div>

            <div className="mb-6">
              <h3 className="text-sm font-medium mb-3" style={{ color: 'var(--muted)' }}>
                Race Settings {!isHost && '(Controlled by Host)'}
              </h3>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs mb-1" style={{ color: 'var(--muted)' }}>
                    Mode
                  </label>
                  <select
                    value={settings.mode}
                    onChange={handleSettingChange}
                    disabled={!isHost}
                    name="mode"
                    className="w-full rounded-lg border p-2.5 focus:outline-none disabled:opacity-60"
                    style={{
                      backgroundColor: 'var(--bg)',
                      borderColor: 'var(--border)',
                      color: 'var(--fg-strong)',
                    }}
                  >
                    <option value="word">Word Count Mode</option>
                    <option value="time">Time Mode</option>
                  </select>
                </div>

                {settings.mode === 'word' ? (
                  <div>
                    <label className="block text-xs mb-1" style={{ color: 'var(--muted)' }}>
                      Word Count
                    </label>
                    <select
                      value={settings.wordCount}
                      onChange={handleSettingChange}
                      disabled={!isHost}
                      name="wordCount"
                      className="w-full rounded-lg border p-2.5 focus:outline-none disabled:opacity-60"
                      style={{
                        backgroundColor: 'var(--bg)',
                        borderColor: 'var(--border)',
                        color: 'var(--fg-strong)',
                      }}
                    >
                      {WORD_COUNT_OPTIONS.map((count) => (
                        <option key={count} value={count}>
                          {count} words
                        </option>
                      ))}
                    </select>
                  </div>
                ) : (
                  <div>
                    <label className="block text-xs mb-1" style={{ color: 'var(--muted)' }}>
                      Time Limit
                    </label>
                    <select
                      value={settings.timeLimit}
                      onChange={handleSettingChange}
                      disabled={!isHost}
                      name="timeLimit"
                      className="w-full rounded-lg border p-2.5 focus:outline-none disabled:opacity-60"
                      style={{
                        backgroundColor: 'var(--bg)',
                        borderColor: 'var(--border)',
                        color: 'var(--fg-strong)',
                      }}
                    >
                      {TIME_MODE_OPTIONS.map((time) => (
                        <option key={time} value={time}>
                          {time}s
                        </option>
                      ))}
                    </select>
                  </div>
                )}

                <div>
                  <label className="block text-xs mb-1" style={{ color: 'var(--muted)' }}>
                    Difficulty
                  </label>
                  <select
                    value={settings.difficulty}
                    onChange={handleSettingChange}
                    disabled={!isHost}
                    name="difficulty"
                    className="w-full rounded-lg border p-2.5 focus:outline-none disabled:opacity-60"
                    style={{
                      backgroundColor: 'var(--bg)',
                      borderColor: 'var(--border)',
                      color: 'var(--fg-strong)',
                    }}
                  >
                    <option value="easy">Easy</option>
                    <option value="medium">Medium</option>
                    <option value="hard">Hard</option>
                  </select>
                </div>

                <div>
                  <label className="block text-xs mb-1" style={{ color: 'var(--muted)' }}>
                    Text Category
                  </label>
                  <select
                    value={settings.category}
                    onChange={handleSettingChange}
                    disabled={!isHost}
                    name="category"
                    className="w-full rounded-lg border p-2.5 focus:outline-none disabled:opacity-60"
                    style={{
                      backgroundColor: 'var(--bg)',
                      borderColor: 'var(--border)',
                      color: 'var(--fg-strong)',
                    }}
                  >
                    <option value="tech">Tech Words</option>
                    <option value="code">Code Snippets</option>
                    <option value="quotes">Random Quotes</option>
                    <option value="general">General English</option>
                  </select>
                </div>
              </div>
            </div>

            <div className="space-y-3">
              <button
                type="button"
                onClick={handleReadyToggle}
                className="w-full py-3 rounded-xl font-semibold border transition-colors"
                style={
                  me?.ready
                    ? {
                        backgroundColor: 'var(--surface-2)',
                        borderColor: 'var(--good)',
                        color: 'var(--good)',
                      }
                    : {
                        backgroundColor: 'var(--surface-2)',
                        borderColor: 'var(--border)',
                        color: 'var(--fg-strong)',
                      }
                }
              >
                {me?.ready ? 'Ready! (Click to Unready)' : 'Mark as Ready'}
              </button>

              {isHost && allReady && (
                <button
                  type="button"
                  onClick={handleStartGame}
                  className="w-full font-bold py-3 rounded-xl"
                  style={{ backgroundColor: 'var(--accent)', color: 'var(--accent-fg)' }}
                >
                  {players.length === 1 ? 'Start Solo Race' : 'Start Race'}
                </button>
              )}

              {!allReady && (
                <p className="text-center text-xs" style={{ color: 'var(--muted)' }}>
                  Waiting for all players to mark ready...
                </p>
              )}
              {allReady && !isHost && (
                <p className="text-center text-xs" style={{ color: 'var(--muted)' }}>
                  All ready! Waiting for the host to start...
                </p>
              )}
            </div>
          </div>
        </main>
      </div>
    );
  }

  // ---------------- MULTIPLAYER GAME PAGE ----------------
  if (page === PAGE_GAME) {
    return (
      <div className="min-h-screen pb-12 relative">
        {renderHeader()}
        <ConfettiCanvas
          finished={iFinished || gameEnded}
          width={typeof window !== 'undefined' ? window.innerWidth : 1200}
          height={typeof window !== 'undefined' ? window.innerHeight : 800}
        />

        <main className="max-w-3xl mx-auto px-4 mt-4">
          {countdown !== null && (
            <div
              className="rounded-2xl p-12 text-center border shadow-sm"
              style={{ backgroundColor: 'var(--surface)', borderColor: 'var(--border)' }}
            >
              <div className="text-7xl font-extrabold mb-3" style={{ color: 'var(--accent)' }}>
                {countdown}
              </div>
              <div className="text-lg" style={{ color: 'var(--muted)' }}>
                Get ready to type!
              </div>
            </div>
          )}

          {countdown === null && (
            <div
              className="rounded-2xl p-6 border shadow-sm"
              style={{ backgroundColor: 'var(--surface)', borderColor: 'var(--border)' }}
            >
              <div className="flex items-center justify-between mb-4">
                <div className="flex items-center gap-4">
                  <span
                    className="font-extrabold text-xl font-mono"
                    style={{ color: 'var(--accent)' }}
                  >
                    {wpm} WPM
                  </span>
                  <span className="text-sm font-mono" style={{ color: 'var(--good)' }}>
                    {accuracy}% Acc
                  </span>
                  <span className="text-sm font-mono" style={{ color: 'var(--muted)' }}>
                    {typedText.length}/{currentText.length}
                  </span>
                </div>
                {timeRemaining !== null && (
                  <span
                    className="font-mono text-lg font-bold"
                    style={{ color: 'var(--accent)' }}
                  >
                    {formatTime(timeRemaining)}
                  </span>
                )}
              </div>

              <div
                className="rounded-xl border p-5 mb-6 max-h-60 overflow-y-auto font-mono text-lg leading-relaxed select-none"
                style={{ backgroundColor: 'var(--bg)', borderColor: 'var(--border)' }}
              >
                {currentText.split('').map((char, i) => {
                  if (i < typedText.length) {
                    const ok = typedText[i] === char;
                    return (
                      <span
                        key={i}
                        style={
                          ok
                            ? { color: 'var(--fg-strong)' }
                            : { backgroundColor: 'var(--bad-bg)', color: 'var(--bad)' }
                        }
                      >
                        {char}
                      </span>
                    );
                  }
                  if (i === typedText.length && !iFinished && !gameEnded) {
                    return (
                      <span
                        key={i}
                        className="border-b-2"
                        style={{ color: 'var(--fg-strong)', borderColor: 'var(--accent)' }}
                      >
                        {char}
                      </span>
                    );
                  }
                  return (
                    <span key={i} style={{ color: 'var(--muted)' }}>
                      {char}
                    </span>
                  );
                })}
              </div>

              <input
                ref={inputRef}
                type="text"
                value={typedText}
                onChange={handleTypingChange}
                onPaste={(e) => e.preventDefault()}
                onCopy={(e) => e.preventDefault()}
                onCut={(e) => e.preventDefault()}
                disabled={!gameStarted || gameEnded || iFinished}
                autoComplete="off"
                autoCapitalize="off"
                autoCorrect="off"
                spellCheck={false}
                className="w-full rounded-xl border p-4 text-xl font-mono focus:outline-none disabled:opacity-50"
                style={{
                  backgroundColor: 'var(--surface-2)',
                  borderColor: 'var(--border)',
                  color: 'var(--fg-strong)',
                }}
                placeholder={
                  iFinished
                    ? 'Finished! Waiting for other players...'
                    : 'Click here and start typing...'
                }
              />

              <div className="mt-6 space-y-3">
                {players.map((player) => {
                  const isMe = player.id === socketId;
                  return (
                    <div key={player.id} className="flex items-center gap-3">
                      <div
                        className="w-9 h-9 rounded-full flex items-center justify-center flex-shrink-0 font-bold text-sm"
                        style={
                          isMe
                            ? { backgroundColor: 'var(--accent)', color: 'var(--accent-fg)' }
                            : { backgroundColor: 'var(--surface-2)', color: 'var(--muted)' }
                        }
                      >
                        {player.name.charAt(0).toUpperCase()}
                      </div>
                      <div
                        className="w-24 truncate text-sm font-medium"
                        style={{ color: 'var(--fg-strong)' }}
                      >
                        {player.name}
                      </div>
                      <div
                        className="flex-1 h-4 rounded-full overflow-hidden"
                        style={{ backgroundColor: 'var(--surface-2)' }}
                      >
                        <div
                          className="h-full rounded-full transition-all duration-150"
                          style={{
                            width: `${player.progress}%`,
                            backgroundColor: isMe ? 'var(--accent)' : 'var(--good)',
                          }}
                        />
                      </div>
                      <div
                        className="w-28 text-right text-xs font-mono"
                        style={{ color: 'var(--muted)' }}
                      >
                        {player.wpm} WPM · {player.accuracy}%
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {gameEnded && (
            <div className="fixed inset-0 bg-black/60 backdrop-blur-sm flex items-center justify-center p-4 z-40">
              <div
                className="rounded-2xl p-8 text-center max-w-md w-full border shadow-2xl"
                style={{ backgroundColor: 'var(--surface)', borderColor: 'var(--border)' }}
              >
                <div className="text-3xl font-extrabold mb-1" style={{ color: 'var(--accent)' }}>
                  {leaderboard.length > 0 ? `🏆 ${leaderboard[0].name} wins!` : 'Race Complete!'}
                </div>
                {finishTime && startTime && (
                  <div className="text-sm mb-6" style={{ color: 'var(--muted)' }}>
                    Your time: {formatTime(Math.floor((finishTime - startTime) / 1000))}
                  </div>
                )}

                {leaderboard.length > 0 && (
                  <div className="space-y-2 mb-6 text-left">
                    {leaderboard.map((entry) => (
                      <div
                        key={entry.id}
                        className="flex items-center justify-between p-3 rounded-xl border"
                        style={{
                          backgroundColor: 'var(--surface-2)',
                          borderColor: entry.position === 1 ? 'var(--accent)' : 'var(--border)',
                        }}
                      >
                        <span
                          className="font-semibold text-sm"
                          style={{ color: 'var(--fg-strong)' }}
                        >
                          {entry.position === 1
                            ? '🥇'
                            : entry.position === 2
                            ? '🥈'
                            : entry.position === 3
                            ? '🥉'
                            : `#${entry.position}`}{' '}
                          {entry.name}
                        </span>
                        <span className="text-xs font-mono" style={{ color: 'var(--accent)' }}>
                          {entry.wpm} WPM · {entry.accuracy}%
                        </span>
                      </div>
                    ))}
                  </div>
                )}

                <button
                  type="button"
                  onClick={() => setPage(PAGE_RESULTS)}
                  className="w-full font-bold py-3 rounded-xl"
                  style={{ backgroundColor: 'var(--accent)', color: 'var(--accent-fg)' }}
                >
                  View Podium & Results
                </button>
              </div>
            </div>
          )}
        </main>
      </div>
    );
  }

  // ---------------- PODIUM RESULTS PAGE ----------------
  if (page === PAGE_RESULTS) {
    const topThree = leaderboard.slice(0, 3);

    return (
      <div className="min-h-screen pb-12">
        {renderHeader()}
        <main className="max-w-3xl mx-auto px-4 mt-4">
          <div
            className="rounded-2xl p-6 sm:p-8 border shadow-sm"
            style={{ backgroundColor: 'var(--surface)', borderColor: 'var(--border)' }}
          >
            <h2
              className="text-2xl font-extrabold mb-6 flex items-center gap-2"
              style={{ color: 'var(--fg-strong)' }}
            >
              <span>🏆</span> Race Podium & Results
            </h2>

            {topThree.length > 0 && (
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 mb-7">
                {topThree.map((entry) => (
                  <div
                    key={entry.id}
                    className="rounded-xl p-4 border text-center"
                    style={{
                      backgroundColor: 'var(--surface-2)',
                      borderColor: entry.position === 1 ? 'var(--accent)' : 'var(--border)',
                    }}
                  >
                    <div className="text-2xl mb-1">
                      {entry.position === 1 ? '🥇' : entry.position === 2 ? '🥈' : '🥉'}
                    </div>
                    <div className="font-bold truncate" style={{ color: 'var(--fg-strong)' }}>
                      {entry.name}
                    </div>
                    <div
                      className="text-xl font-extrabold font-mono mt-1"
                      style={{ color: 'var(--accent)' }}
                    >
                      {entry.wpm} WPM
                    </div>
                    <div className="text-xs" style={{ color: 'var(--muted)' }}>
                      {entry.accuracy}% accuracy
                    </div>
                  </div>
                ))}
              </div>
            )}

            {leaderboard.length > 0 ? (
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="border-b" style={{ borderColor: 'var(--border)', color: 'var(--muted)' }}>
                      <th className="text-left p-3">Rank</th>
                      <th className="text-left p-3">Player</th>
                      <th className="text-left p-3">WPM</th>
                      <th className="text-left p-3">Accuracy</th>
                      <th className="text-left p-3">Time</th>
                    </tr>
                  </thead>
                  <tbody>
                    {leaderboard.map((entry) => (
                      <tr key={entry.id} className="border-b" style={{ borderColor: 'var(--border)' }}>
                        <td className="p-3 font-bold" style={{ color: 'var(--accent)' }}>
                          #{entry.position}
                        </td>
                        <td className="p-3 font-medium" style={{ color: 'var(--fg-strong)' }}>
                          {entry.name}
                        </td>
                        <td className="p-3 font-mono">{entry.wpm}</td>
                        <td className="p-3 font-mono">{entry.accuracy}%</td>
                        <td className="p-3 font-mono">
                          {entry.timeTaken !== null ? `${entry.timeTaken}s` : `${entry.progress}%`}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <p className="text-sm" style={{ color: 'var(--muted)' }}>
                No results recorded.
              </p>
            )}

            <div className="mt-8 flex flex-col sm:flex-row gap-3">
              <button
                type="button"
                onClick={handlePlayAgain}
                className="flex-1 py-3 rounded-xl font-bold"
                style={{ backgroundColor: 'var(--accent)', color: 'var(--accent-fg)' }}
              >
                Play Again
              </button>
              <button
                type="button"
                onClick={handleLeaveRoom}
                className="flex-1 py-3 rounded-xl font-semibold border"
                style={{
                  backgroundColor: 'var(--surface-2)',
                  borderColor: 'var(--border)',
                  color: 'var(--fg-strong)',
                }}
              >
                Exit to Home
              </button>
            </div>
          </div>
        </main>
      </div>
    );
  }

  // ---------------- PROFILE PAGE ----------------
  if (page === PAGE_PROFILE) {
    const totalMatches = personal.wins + personal.losses;
    const winRate = totalMatches > 0 ? Math.round((personal.wins / totalMatches) * 100) : 0;
    const avgWpm =
      personal.wpmCount > 0 ? Math.round(personal.totalWpmSum / personal.wpmCount) : 0;
    const avgAcc =
      personal.accCount > 0
        ? Math.round((personal.totalAccSum / personal.accCount) * 10) / 10
        : 0;

    return (
      <div className="min-h-screen pb-12">
        {renderHeader()}
        <main className="max-w-4xl mx-auto px-4 mt-4 space-y-6">
          {/* Profile Header Card */}
          <section
            className="rounded-2xl p-6 sm:p-8 border shadow-sm"
            style={{ backgroundColor: 'var(--surface)', borderColor: 'var(--border)' }}
          >
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
              <div className="flex items-center gap-4">
                <div
                  className="w-16 h-16 rounded-2xl flex items-center justify-center text-2xl font-extrabold"
                  style={{ backgroundColor: 'var(--accent)', color: 'var(--accent-fg)' }}
                >
                  {(playerName.trim() || 'P').charAt(0).toUpperCase()}
                </div>
                <div>
                  <div className="text-xs uppercase tracking-wider font-semibold" style={{ color: 'var(--muted)' }}>
                    Player Profile
                  </div>
                  <h1 className="text-2xl font-extrabold" style={{ color: 'var(--fg-strong)' }}>
                    {playerName.trim() || 'Guest Racer'}
                  </h1>
                  <p className="text-xs mt-0.5" style={{ color: 'var(--muted)' }}>
                    {personal.sessions} total completed runs · {totalMatches} multiplayer matches
                  </p>
                </div>
              </div>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setPage(PAGE_HOME)}
                  className="px-4 py-2 rounded-xl border text-sm font-semibold"
                  style={{
                    backgroundColor: 'var(--surface-2)',
                    borderColor: 'var(--border)',
                    color: 'var(--fg-strong)',
                  }}
                >
                  ← Back Home
                </button>
                <button
                  type="button"
                  onClick={() => {
                    if (window.confirm('Reset all your local profile stats and history?')) {
                      setPersonal(DEFAULT_PERSONAL);
                      savePersonalRecords(DEFAULT_PERSONAL);
                    }
                  }}
                  className="px-4 py-2 rounded-xl border text-sm font-medium"
                  style={{
                    backgroundColor: 'var(--surface-2)',
                    borderColor: 'var(--border)',
                    color: 'var(--bad)',
                  }}
                >
                  Reset Stats
                </button>
              </div>
            </div>

            <div className="mt-5 max-w-xs">
              <label
                className="block text-xs font-semibold uppercase tracking-wider mb-1.5"
                style={{ color: 'var(--muted)' }}
              >
                Display Nickname
              </label>
              <input
                type="text"
                value={playerName}
                onChange={(e) => setPlayerName(e.target.value)}
                maxLength={20}
                className="w-full rounded-xl border px-3.5 py-2 text-sm focus:outline-none"
                style={{
                  backgroundColor: 'var(--surface-2)',
                  borderColor: 'var(--border)',
                  color: 'var(--fg-strong)',
                }}
                placeholder="Enter nickname..."
              />
            </div>
          </section>

          {/* Wins / Losses / Accuracy / Speed Grid */}
          <section className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            {[
              { label: 'Multiplayer Wins', value: personal.wins, color: 'var(--good)' },
              { label: 'Multiplayer Losses', value: personal.losses, color: 'var(--bad)' },
              { label: 'Win Rate', value: `${winRate}%`, color: 'var(--accent)' },
              { label: 'Average Accuracy', value: `${avgAcc}%`, color: 'var(--fg-strong)' },
              { label: 'Best WPM', value: personal.bestWpm, color: 'var(--accent)' },
              { label: 'Average WPM', value: avgWpm, color: 'var(--fg-strong)' },
              { label: 'Best Accuracy', value: `${personal.bestAccuracy}%`, color: 'var(--good)' },
              {
                label: 'Fastest A–Z',
                value:
                  personal.bestAzMs !== null ? `${(personal.bestAzMs / 1000).toFixed(2)}s` : '—',
                color: 'var(--accent)',
              },
            ].map((stat) => (
              <div
                key={stat.label}
                className="rounded-2xl p-4 border"
                style={{ backgroundColor: 'var(--surface)', borderColor: 'var(--border)' }}
              >
                <div className="text-xs" style={{ color: 'var(--muted)' }}>
                  {stat.label}
                </div>
                <div
                  className="text-2xl font-extrabold font-mono mt-1"
                  style={{ color: stat.color }}
                >
                  {stat.value}
                </div>
              </div>
            ))}
          </section>

          {/* WPM Trend Chart & Badges */}
          {(() => {
            const wpmRuns = personal.history
              .filter((h) => typeof h.wpm === 'number' && h.wpm > 0)
              .slice(0, 15)
              .reverse();
            const maxWpm = Math.max(60, ...wpmRuns.map((r) => r.wpm || 0));
            const badges = [
              { id: 'first-win', icon: '🏆', title: 'First Victory', unlocked: personal.wins >= 1 },
              { id: 'five-wins', icon: '👑', title: '5 Wins', unlocked: personal.wins >= 5 },
              { id: 'speed-60', icon: '⚡', title: '60+ WPM', unlocked: personal.bestWpm >= 60 },
              { id: 'speed-100', icon: '🚀', title: '100+ WPM', unlocked: personal.bestWpm >= 100 },
              { id: 'sniper', icon: '🎯', title: '98%+ Accuracy', unlocked: personal.bestAccuracy >= 98 },
              { id: 'az-fast', icon: '🔤', title: 'A–Z Under 5s', unlocked: personal.bestAzMs !== null && personal.bestAzMs < 5000 },
              { id: 'grinder', icon: '🔥', title: '10+ Runs', unlocked: personal.sessions >= 10 },
            ];
            const maxMistake = Math.max(1, ...Object.values(personal.keyMistakes || {}));

            return (
              <>
                <section className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  {/* WPM Trend SVG */}
                  <div
                    className="rounded-2xl p-6 border shadow-sm"
                    style={{ backgroundColor: 'var(--surface)', borderColor: 'var(--border)' }}
                  >
                    <h2 className="text-sm font-bold mb-3" style={{ color: 'var(--fg-strong)' }}>
                      📈 WPM Progression (Last {wpmRuns.length} Runs)
                    </h2>
                    {wpmRuns.length < 2 ? (
                      <div
                        className="h-32 flex items-center justify-center text-xs border border-dashed rounded-xl"
                        style={{ borderColor: 'var(--border)', color: 'var(--muted)' }}
                      >
                        Complete at least 2 WPM runs to see your trend chart.
                      </div>
                    ) : (
                      <svg viewBox="0 0 320 110" className="w-full h-32 overflow-visible">
                        <polyline
                          fill="none"
                          stroke="var(--accent)"
                          strokeWidth="2.5"
                          strokeLinecap="round"
                          strokeLinejoin="round"
                          points={wpmRuns
                            .map((r, i) => {
                              const x = (i / (wpmRuns.length - 1)) * 300 + 10;
                              const y = 95 - ((r.wpm || 0) / maxWpm) * 80;
                              return `${x},${y}`;
                            })
                            .join(' ')}
                        />
                        {wpmRuns.map((r, i) => {
                          const x = (i / (wpmRuns.length - 1)) * 300 + 10;
                          const y = 95 - ((r.wpm || 0) / maxWpm) * 80;
                          return (
                            <circle key={i} cx={x} cy={y} r="3.5" fill="var(--accent)">
                              <title>{`${r.wpm} WPM (${r.accuracy}%)`}</title>
                            </circle>
                          );
                        })}
                      </svg>
                    )}
                  </div>

                  {/* Badges */}
                  <div
                    className="rounded-2xl p-6 border shadow-sm"
                    style={{ backgroundColor: 'var(--surface)', borderColor: 'var(--border)' }}
                  >
                    <h2 className="text-sm font-bold mb-3" style={{ color: 'var(--fg-strong)' }}>
                      🎖️ Milestones & Badges
                    </h2>
                    <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                      {badges.map((b) => (
                        <div
                          key={b.id}
                          className="p-2.5 rounded-xl border text-center transition-opacity"
                          style={{
                            backgroundColor: 'var(--surface-2)',
                            borderColor: b.unlocked ? 'var(--accent)' : 'var(--border)',
                            opacity: b.unlocked ? 1 : 0.4,
                          }}
                        >
                          <div className="text-lg">{b.icon}</div>
                          <div
                            className="text-[11px] font-semibold mt-0.5"
                            style={{ color: 'var(--fg-strong)' }}
                          >
                            {b.title}
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                </section>

                {/* QWERTY Weakness Heatmap */}
                <section
                  className="rounded-2xl p-6 border shadow-sm"
                  style={{ backgroundColor: 'var(--surface)', borderColor: 'var(--border)' }}
                >
                  <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
                    <div>
                      <h2 className="text-sm font-bold" style={{ color: 'var(--fg-strong)' }}>
                        ⌨️ Key Weakness Heatmap
                      </h2>
                      <p className="text-xs mt-0.5" style={{ color: 'var(--muted)' }}>
                        Highlights letters you mistype most often
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        const updated = { ...practiceSettings, category: 'weak' };
                        setPracticeSettings(updated);
                        startPracticeSession(updated);
                      }}
                      className="px-4 py-2 rounded-xl text-xs font-bold"
                      style={{ backgroundColor: 'var(--accent)', color: 'var(--accent-fg)' }}
                    >
                      🎯 Practice Weak Keys
                    </button>
                  </div>

                  <div className="space-y-1.5">
                    {QWERTY_ROWS.map((row, rIdx) => (
                      <div key={rIdx} className="flex justify-center gap-1.5">
                        {row.map((key) => {
                          const misses = (personal.keyMistakes || {})[key] || 0;
                          const intensity = misses / maxMistake;
                          return (
                            <div
                              key={key}
                              title={`${key.toUpperCase()}: ${misses} mistakes`}
                              className="w-8 h-9 sm:w-10 sm:h-10 rounded-lg border flex flex-col items-center justify-center font-mono text-xs font-bold uppercase"
                              style={{
                                backgroundColor:
                                  misses > 0 && intensity > 0.4
                                    ? 'var(--bad-bg)'
                                    : 'var(--surface-2)',
                                borderColor: misses > 0 ? 'var(--bad)' : 'var(--border)',
                                color: misses > 0 ? 'var(--bad)' : 'var(--fg)',
                              }}
                            >
                              <span>{key}</span>
                              {misses > 0 && (
                                <span className="text-[9px] leading-none">{misses}</span>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    ))}
                  </div>
                </section>
              </>
            );
          })()}

          {/* Match & Training History */}
          <section
            className="rounded-2xl p-6 sm:p-8 border shadow-sm"
            style={{ backgroundColor: 'var(--surface)', borderColor: 'var(--border)' }}
          >
            <h2 className="text-lg font-bold mb-4" style={{ color: 'var(--fg-strong)' }}>
              Recent Match & Training History
            </h2>

            {personal.history.length === 0 ? (
              <div
                className="text-center py-8 text-sm border border-dashed rounded-xl"
                style={{ borderColor: 'var(--border)', color: 'var(--muted)' }}
              >
                No runs yet. Play a Multiplayer Race, Solo Practice, or A–Z Sprint to build your
                profile!
              </div>
            ) : (
              <div className="space-y-2">
                {personal.history.map((item, idx) => (
                  <div
                    key={idx}
                    className="flex flex-wrap items-center justify-between gap-2 p-3.5 rounded-xl border text-sm"
                    style={{ backgroundColor: 'var(--surface-2)', borderColor: 'var(--border)' }}
                  >
                    <div className="flex items-center gap-2.5">
                      <span
                        className="text-xs font-bold uppercase px-2.5 py-0.5 rounded-md border"
                        style={{
                          backgroundColor: 'var(--bg)',
                          borderColor: 'var(--border)',
                          color: 'var(--fg-strong)',
                        }}
                      >
                        {item.mode}
                      </span>
                      {item.result && (
                        <span
                          className="text-xs font-bold uppercase px-2 py-0.5 rounded-md"
                          style={
                            item.result === 'win'
                              ? { backgroundColor: 'var(--accent)', color: 'var(--accent-fg)' }
                              : { backgroundColor: 'var(--bad-bg)', color: 'var(--bad)' }
                          }
                        >
                          {item.result}
                        </span>
                      )}
                      <span className="text-xs" style={{ color: 'var(--muted)' }}>
                        {new Date(item.date).toLocaleTimeString([], {
                          hour: '2-digit',
                          minute: '2-digit',
                        })}
                      </span>
                    </div>

                    <div className="font-mono text-sm" style={{ color: 'var(--fg-strong)' }}>
                      <strong style={{ color: 'var(--accent)' }}>
                        {item.wpm ? `${item.wpm} WPM` : `${((item.timeMs || 0) / 1000).toFixed(2)}s`}
                      </strong>{' '}
                      · <span style={{ color: 'var(--muted)' }}>{item.accuracy}% acc</span>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>
        </main>
      </div>
    );
  }

  return null;
}
