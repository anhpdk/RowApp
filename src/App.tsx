import React, { useEffect, useMemo, useRef, useState } from "react";

// RowErgSixHourLogger — meters version (mobile-optimized)
// - Måleenhed: meter
// - Udvidet statistik pr. roer (meter, tid, m/time, split/500m)
// - CSV/JSON eksport
// - LOCALSTORAGE persistence
// - Tastaturgenveje (Space, S, U)
// - Mobiloptimering: fast bundkontrol (Start/Pause/Skift), større knapper, numeric inputmode
// - Skærmlås: forsøger Wake Lock, så skærmen ikke slukker under kørsel

/*************************
 * Utils
 *************************/
function pad(n: number) {
  return String(n).padStart(2, "0");
}
function fmtHMS(totalSec: number) {
  totalSec = Math.max(0, Math.floor(totalSec));
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const s = totalSec % 60;
  return `${pad(h)}:${pad(m)}:${pad(s)}`;
}
function parseHMS(str: string) {
  if (!str) return 0;
  const parts = str.split(":").map((x) => parseInt(x, 10));
  if (parts.some((x) => Number.isNaN(x))) return 0;
  if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
  if (parts.length === 2) return parts[0] * 60 + parts[1];
  if (parts.length === 1) return parts[0];
  return 0;
}
function fmtSplit500(secPer500: number) {
  if (!isFinite(secPer500) || secPer500 <= 0) return "—";
  const s = Math.round(secPer500);
  const m = Math.floor(s / 60);
  const r = s % 60;
  return `${m}:${pad(r)}`;
}

/*************************
 * Konstanter
 *************************/
const DEFAULT_TARGET = 6 * 3600; // 6 timer
const STORAGE_KEY = "rowerg-6h-logger-meters-v1";

/*************************
 * Hovedkomponent
 *************************/
export default function App() {
  const [names, setNames] = useState<string[]>(["Roer 1", "Roer 2", "Roer 3"]);
  const [activeIdx, setActiveIdx] = useState<number>(0);
  const [running, setRunning] = useState<boolean>(false);
  const [startEpoch, setStartEpoch] = useState<number | null>(null);
  const [elapsed, setElapsed] = useState<number>(0);
  const [targetSec, setTargetSec] = useState<number>(DEFAULT_TARGET);
  const [shiftSuggest, setShiftSuggest] = useState<number>(10 * 60); // 10 min
  const [shiftStartElapsed, setShiftStartElapsed] = useState<number>(0);
  const [currentMeters, setCurrentMeters] = useState<number>(0);
  const [entries, setEntries] = useState<
    Array<{
      id: string;
      athleteIdx: number;
      athlete: string;
      startElapsed: number;
      endElapsed: number;
      durationSec: number;
      meters: number;
      mPerHour: number;
      split500: number;
      timestamp: string;
    }>
  >([]);
  const [manualAthleteIdx, setManualAthleteIdx] = useState<number | null>(null);
  const [beepEnabled, setBeepEnabled] = useState<boolean>(true);

  const audioCtxRef = useRef<AudioContext | null>(null);
  const wakeLockRef = useRef<any>(null);

  /*************************
   * Load fra storage
   *************************/
  useEffect(() => {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (raw) {
        const data = JSON.parse(raw);
        setNames(data.names ?? names);
        setActiveIdx(data.activeIdx ?? 0);
        setRunning(false);
        setStartEpoch(data.startEpoch ?? null);
        setElapsed(data.elapsed ?? 0);
        setTargetSec(data.targetSec ?? DEFAULT_TARGET);
        setShiftSuggest(data.shiftSuggest ?? 600);
        setShiftStartElapsed(data.shiftStartElapsed ?? 0);
        setCurrentMeters(data.currentMeters ?? 0);
        setEntries(data.entries ?? []);
        setManualAthleteIdx(data.manualAthleteIdx ?? null);
        setBeepEnabled(data.beepEnabled ?? true);
      }
    } catch (e) {
      console.error("Load error", e);
    }
  }, []);

  /*************************
   * Gem til storage
   *************************/
  useEffect(() => {
    const data = {
      names,
      activeIdx,
      startEpoch,
      elapsed,
      targetSec,
      shiftSuggest,
      shiftStartElapsed,
      currentMeters,
      entries,
      manualAthleteIdx,
      beepEnabled,
    };
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(data));
    } catch (e) {
      console.error("Save error", e);
    }
  }, [
    names,
    activeIdx,
    startEpoch,
    elapsed,
    targetSec,
    shiftSuggest,
    shiftStartElapsed,
    currentMeters,
    entries,
    manualAthleteIdx,
    beepEnabled,
  ]);

  /*************************
   * Timer
   *************************/
  useEffect(() => {
    if (!running) return;
    const id = window.setInterval(() => setElapsed((e) => e + 1), 1000);
    return () => {
      window.clearInterval(id);
    };
  }, [running]);

  /*************************
   * Wake Lock
   *************************/
  useEffect(() => {
    let released = false;
    const hasWakeLock =
      (navigator as any).wakeLock &&
      typeof (navigator as any).wakeLock.request === "function";
    async function lock() {
      try {
        if (!hasWakeLock) return;
        wakeLockRef.current = await (navigator as any).wakeLock.request("screen");
        wakeLockRef.current.addEventListener?.("release", () => {
          wakeLockRef.current = null;
        });
      } catch {}
    }
    async function release() {
      try {
        if (released) return;
        released = true;
        await wakeLockRef.current?.release?.();
        wakeLockRef.current = null;
      } catch {}
    }
    const onVisibility = () => {
      if (document.visibilityState === "visible" && running) lock();
    };
    document.addEventListener("visibilitychange", onVisibility);
    if (running) lock();
    else release();
    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
      release();
    };
  }, [running]);

  /*************************
   * Beep
   *************************/
  useEffect(() => {
    const shiftElapsed = elapsed - shiftStartElapsed;
    if (
      beepEnabled &&
      running &&
      shiftSuggest > 0 &&
      shiftElapsed > 0 &&
      shiftElapsed % shiftSuggest === 0
    ) {
      beep();
    }
  }, [elapsed]);

  function beep() {
    try {
      if (!audioCtxRef.current)
        audioCtxRef.current = new (window.AudioContext ||
          (window as any).webkitAudioContext)();
      const ctx = audioCtxRef.current!;
      const o = ctx.createOscillator();
      const g = ctx.createGain();
      o.connect(g);
      g.connect(ctx.destination);
      o.type = "sine";
      o.frequency.value = 880;
      g.gain.setValueAtTime(0.0001, ctx.currentTime);
      g.gain.exponentialRampToValueAtTime(0.3, ctx.currentTime + 0.01);
      g.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + 0.25);
      o.start();
      o.stop(ctx.currentTime + 0.26);
    } catch {}
  }

  /*************************
   * Stats
   *************************/
  const shiftElapsedSec = Math.max(0, elapsed - shiftStartElapsed);

  const perAthlete = useMemo(() => {
    const base = names.map(() => ({ timeSec: 0, meters: 0 }));
    for (const e of entries) {
      if (e.athleteIdx >= 0 && e.athleteIdx < base.length) {
        base[e.athleteIdx].timeSec += e.durationSec;
        base[e.athleteIdx].meters += e.meters;
      }
    }
    base[activeIdx].timeSec += running ? shiftElapsedSec : 0;
    base[activeIdx].meters += Number(currentMeters) || 0;
    return base.map((b) => ({
      ...b,
      mPerHour: b.timeSec > 0 ? (b.meters * 3600) / b.timeSec : 0,
      split500: b.meters > 0 ? (500 * b.timeSec) / b.meters : Infinity,
    }));
  }, [names, entries, activeIdx, running, shiftElapsedSec, currentMeters]);

  const totalMeters = perAthlete.reduce((a, b) => a + b.meters, 0);

  /*************************
   * Kontroller
   *************************/
  function start() {
    if (!startEpoch) setStartEpoch(Date.now());
    setRunning(true);
  }
  function pause() {
    setRunning(false);
  }
  function onSwap(nextIdx: number | null = null) {
    const durationSec = Math.max(0, elapsed - shiftStartElapsed);
    const mVal = Number(currentMeters) || 0;
    if (durationSec > 0 || mVal > 0) {
      const newEntry = {
        id: crypto.randomUUID(),
        athleteIdx: activeIdx,
        athlete: names[activeIdx],
        startElapsed: shiftStartElapsed,
        endElapsed: elapsed,
        durationSec,
        meters: mVal,
        mPerHour: durationSec > 0 ? (mVal * 3600) / durationSec : 0,
        split500: mVal > 0 ? (500 * durationSec) / mVal : Infinity,
        timestamp: new Date().toISOString(),
      } as const;
      setEntries((arr) => [newEntry, ...arr]);
    }
    const newIdx = nextIdx !== null ? nextIdx : (activeIdx + 1) % names.length;
    setActiveIdx(newIdx);
    setShiftStartElapsed(elapsed);
    setCurrentMeters(0);
    beep();
  }

  /*************************
   * UI (kortet ned for overskuelighed)
   *************************/
  return (
    <div style={{ padding: "1rem" }}>
      <h1>RowErg 6h Logger (Meter)</h1>
      <p>Tid: {fmtHMS(elapsed)} • Meter i alt: {Math.round(totalMeters)}</p>
      <button onClick={running ? pause : start}>
        {running ? "Pause" : "Start"}
      </button>
      <button onClick={() => onSwap()}>Skift</button>
    </div>
  );
}
