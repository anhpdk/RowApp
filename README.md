# RowErg 6h Logger (Meters, Mobile-optimized)

A simple React + TypeScript web app to log a 6-hour RowErg event for 3 athletes in **meters** (not calories).

## Features
- Three athlete names, auto-rotation on swap (or pick specific via dropdown)
- Start/Pause/Reset timer
- Suggested shift length with countdown + optional beep
- Log each stint: start/end/duration, meters, m/hour, split/500m
- Per-athlete and overall stats + projection to target duration
- CSV/JSON export
- Persists to localStorage
- **Mobile-friendly**: sticky bottom bar controls, larger touch targets, numeric keyboards
- Tries **Wake Lock** so the screen won’t turn off during the event (if supported)

## Run locally
```bash
npm install
npm run dev
# open the shown URL (e.g. http://localhost:5173)
```

## Build
```bash
npm run build
npm run preview
```

## Deploy (quick options)
### Netlify
- Create a new site
- Build command: `npm run build`
- Publish directory: `dist`
- Node version: 18+
- Drag & drop the `dist` folder or connect your repo

### Vercel
- Import your repository
- Framework preset: Vite
- Build command: `npm run build`
- Output directory: `dist`

---

**Tip:** On mobile, add the app to the home screen for a full-screen experience.
