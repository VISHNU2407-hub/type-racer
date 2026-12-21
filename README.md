# Type Racer

Real-time multiplayer typing race game built with React, Tailwind CSS, Express, and Socket.IO.

## Local Development

```bash
npm run install:all
```

Run server and client in separate terminals:

```bash
npm run dev:server
npm run dev:client
```

Or build and run as a single production server:

```bash
npm run build
npm start
```

Open `http://localhost:3001`.

## Free Deployment (No Subscription)

### Option 1: Render (Free Web Service)
This repo includes `render.yaml` configured for Render's `free` plan (no credit card required):
1. Push this repo to GitHub.
2. Go to [render.com](https://render.com), click **New +** -> **Blueprint**, and connect your repo.
3. Render reads `render.yaml`, runs `npm run build`, and starts `npm start` with WebSocket support enabled.

*(Note: Render's free tier spins down after 15 minutes of inactivity and takes ~30-50s to wake on the next visit.)*

### Option 2: Any Container Host (Koyeb / Railway / Fly.io)
A `Dockerfile` is included if you prefer deploying as a container on any free-tier PaaS.
