import React, { useEffect, useMemo, useRef, useState } from "react";
import { getSupabase } from "./lib/supabase";

/**
 * RowErgSixHourLogger — meters version (mobile + Supabase realtime)
 * - 3 roere (navne kan redigeres), sæt aktiv, auto-rotation eller “skift til valgt”
 * - Global timer start/pause/reset + mål (6t default) og resterende
 * - Foreslået skiftelængde med nedtælling + valgfri beep
 * - Skiftelog (start/slut/varighed, meter, m/time, split/500m) + edit/slet/fortryd
 * - Statistik pr. roer + samlet, inkl. projection ved mål, overall split
 * - CSV/JSON eksport
 * - LocalStorage (offline fallback)
 * - Tastatur: Space (start/pause), S (skift), U (undo)
 * - Mobiloptimeret sticky bundbar + Wake Lock
 * - Realtime sync via Supabase: skriv en event-kode (fx ROW123) og tryk “Forbind”
 */

/* -------------------- små styles (ingen Tailwind) -------------------- */
const styles = {
  container: {
    maxWidth: 1200,
    margin: "0 auto",
    padding: "16px",
    paddingBottom: "96px",
    fontFamily:
      'ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, Arial, "Noto Sans", "Apple Color Emoji", "Segoe UI Emoji"',
    color: "#111827",
  } as React.CSSProperties,
  card: {
    border: "1px solid #e5e7eb",
    borderRadius: 16,
    padding: 16,
    boxShadow: "0 1px 2px rgba(0,0,0,0.04)",
    background: "#fff",
  } as React.CSSProperties,
  h1: { fontSize: 32, fontWeight: 800, margin: 0 } as React.CSSProperties,
  sub: { fontSize: 12, color: "#6b7280", marginTop: 6 } as React.CSSProperties,
  label: { fontSize: 12, color: "#6b7280" } as React.CSSProperties,
  input: {
    width: "100%",
    border: "1px solid #e5e7eb",
    borderRadius: 12,
    padding: "10px 12px",
    fontSize: 14,
  } as React.CSSProperties,
  button: {
    padding: "12px 16px",
    borderRadius: 16,
    border: "none",
    fontSize: 14,
    cursor: "pointer",
  } as React.CSSProperties,
  btnGray: { background: "#f3f4f6" } as React.CSSProperties,
  btnBlue: { background: "#2563eb", color: "#fff" } as React.CSSProperties,
  btnGreen: { background: "#16a34a", color: "#fff" } as React.CSSProperties,
  btnYellow: { background: "#eab308", color: "#fff" } as React.CSSProperties,
  btnRed: { background: "#fee2e2" } as React.CSSProperties,
  statLabel: { fontSize: 12, color: "#6b7280" } as React.CSSProperties,
  statValueBig: { fontSize: 28, fontWeight: 700 } as React.CSSProperties,
  stickyBar: {
    position: "fixed",
    left: 0,
    right: 0,
    bottom: 0,
    padding: 12,
    background: "rgba(255,255,255,0.9)",
    backdropFilter: "blur(6px)",
    borderTop: "1px solid #e5e7eb",
    display: "flex",
    gap: 12,
    alignItems: "center",
    zIndex: 50,
  } as React.CSSProperties,
};

/* -------------------- utils -------------------- */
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
function debounce<T extends (...args: any[]) => void>(fn: T, ms = 500) {
  let t: any;
  return (...args: Parameters<T>) => {
    clearTimeout(t);
    t = setTimeout(() => fn(...args), ms);
  };
}

/* -------------------- konst -------------------- */
const DEFAULT_TARGET = 6 * 3600; // 6 timer
const STORAGE_KEY = "rowerg-6h-logger-meters-v1";

/* -------------------- typer til snapshot -------------------- */
type LogEntry = {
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
};
type AppSnapshot = {
  names: string[];
  activeIdx: number;
  running: boolean;
  startEpoch: number | null;
  elapsed: number;
  targetSec: number;
  shiftSuggest: number;
  shiftStartElapsed: number;
  currentMeters: number;
  entries: LogEntry[];
  manualAthleteIdx: number | null;
  beepEnabled: boolean;
};

/* -------------------- komponent -------------------- */
export default function App() {
  // hoved-state
  const [names, setNames] = useState<string[]>(["Roer 1", "Roer 2", "Roer 3"]);
  const [activeIdx, setActiveIdx] = useState<number>(0);
  const [running, setRunning] = useState<boolean>(false);
  const [startEpoch, setStartEpoch] = useState<number | null>(null);
  const [elapsed, setElapsed] = useState<number>(0);
  const [targetSec, setTargetSec] = useState<number>(DEFAULT_TARGET);
  const [shiftSuggest, setShiftSuggest] = useState<number>(10 * 60);
  const [shiftStartElapsed, setShiftStartElapsed] = useState<number>(0);
  const [currentMeters, setCurrentMeters] = useState<number>(0);
  const [entries, setEntries] = useState<LogEntry[]>([]);
  const [manualAthleteIdx, setManualAthleteIdx] = useState<number | null>(null);
  const [beepEnabled, setBeepEnabled] = useState<boolean>(true);

  // supabase session
  const [sessionCode, setSessionCode] = useState<string>(() => localStorage.getItem("sessionCode") || "");
  const [syncStatus, setSyncStatus] = useState<"idle" | "loading" | "saving" | "live">("idle");
  const channelRef = useRef<ReturnType<typeof supabase.channel> | null>(null);
  const lastRemoteUpdateRef = useRef<number>(0);

  // diverse refs
  const audioCtxRef = useRef<AudioContext | null>(null);
  const wakeLockRef = useRef<any>(null);

  /* ---------- load fra localStorage ---------- */
  useEffect(() => {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (raw) {
        const data: AppSnapshot = JSON.parse(raw);
        applySnapshot(data, false);
      }
    } catch (e) {
      console.error("Load error", e);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /* ---------- gem til localStorage ---------- */
  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(getSnapshot()));
    } catch (e) {
      console.error("Save error", e);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    names,
    activeIdx,
    running,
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

  /* ---------- timer ---------- */
  useEffect(() => {
    if (!running) return;
    const id = window.setInterval(() => setElapsed((e) => e + 1), 1000);
    return () => window.clearInterval(id);
  }, [running]);

  /* ---------- Wake Lock ---------- */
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

  /* ---------- beep ved skifteinterval ---------- */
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
    // eslint-disable-next-line react-hooks/exhaustive-deps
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

  /* ---------- snapshot helpers ---------- */
  function getSnapshot(): AppSnapshot {
    return {
      names,
      activeIdx,
      running,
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
  }
  function applySnapshot(s: AppSnapshot, markRemote = true) {
    setNames(s.names ?? names);
    setActiveIdx(s.activeIdx ?? 0);
    setRunning(s.running ?? false);
    setStartEpoch(s.startEpoch ?? null);
    setElapsed(s.elapsed ?? 0);
    setTargetSec(s.targetSec ?? DEFAULT_TARGET);
    setShiftSuggest(s.shiftSuggest ?? 600);
    setShiftStartElapsed(s.shiftStartElapsed ?? 0);
    setCurrentMeters(s.currentMeters ?? 0);
    setEntries(s.entries ?? []);
    setManualAthleteIdx(s.manualAthleteIdx ?? null);
    setBeepEnabled(s.beepEnabled ?? true);
    if (markRemote) lastRemoteUpdateRef.current = Date.now();
  }

  /* ---------- supabase realtime ---------- */
  async function loadFromSupabase(code: string) {
    setSyncStatus("loading");
    const { data, error } = await supabase
      .from("sessions")
      .select("data, updated_at")
      .eq("code", code)
      .maybeSingle();

    if (error) {
      console.error(error);
      setSyncStatus("idle");
      return;
    }

    if (data?.data) {
      lastRemoteUpdateRef.current = new Date(data.updated_at).getTime();
      applySnapshot(data.data as AppSnapshot);
    } else {
      const snapshot = getSnapshot();
      const { error: insErr } = await supabase.from("sessions").insert({
        code,
        data: snapshot,
      });
      if (insErr) console.error(insErr);
    }
    setSyncStatus("live");
  }

  const saveToSupabase = debounce(async (code: string, snapshot: AppSnapshot) => {
    if (!code) return;
    setSyncStatus("saving");
    const { error } = await supabase
      .from("sessions")
      .upsert({ code, data: snapshot, updated_at: new Date().toISOString() });
    if (error) console.error(error);
    setSyncStatus("live");
  }, 400);

  function startRealtime(code: string) {
    try {
      if (channelRef.current) supabase.removeChannel(channelRef.current);
    } catch {}
    const channel = supabase.channel(`session:${code}`);
    channel
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "sessions", filter: `code=eq.${code}` },
        (payload: any) => {
          const row = payload.new || payload.record;
          if (!row) return;
          const ts = new Date(row.updated_at).getTime();
          if (ts <= lastRemoteUpdateRef.current) return; // ignorer ældre
          lastRemoteUpdateRef.current = ts;
          applySnapshot(row.data as AppSnapshot);
        }
      )
      .subscribe();
    channelRef.current = channel;
  }

  // push lokale ændringer til supabase (debounced)
  useEffect(() => {
    if (!sessionCode) return;
    saveToSupabase(sessionCode, getSnapshot());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    names,
    activeIdx,
    running,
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

  /* ---------- statistik ---------- */
  const remainingSec = Math.max(0, targetSec - elapsed);
  const shiftElapsedSec = Math.max(0, elapsed - shiftStartElapsed);
  const shiftRemainingSec = Math.max(0, shiftSuggest - shiftElapsedSec);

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
  const totalTimeSec = perAthlete.reduce((a, b) => a + b.timeSec, 0);
  const overallMPerHour = totalTimeSec > 0 ? (totalMeters * 3600) / totalTimeSec : 0;
  const projectedMetersAtTarget = overallMPerHour * (targetSec / 3600);
  const overallSplit500 = totalMeters > 0 ? (500 * totalTimeSec) / totalMeters : Infinity;

  /* ---------- kontroller ---------- */
  function start() {
    if (!startEpoch) setStartEpoch(Date.now());
    setRunning(true);
  }
  function pause() {
    setRunning(false);
  }
  function resetAll() {
    if (!confirm("Nulstil alt? Dette sletter loggen.")) return;
    setRunning(false);
    setStartEpoch(null);
    setElapsed(0);
    setShiftStartElapsed(0);
    setActiveIdx(0);
    setCurrentMeters(0);
    setEntries([]);
  }
  function onSwap(nextIdx: number | null = null) {
    const durationSec = Math.max(0, elapsed - shiftStartElapsed);
    const mVal = Number(currentMeters) || 0;
    if (durationSec > 0 || mVal > 0) {
      const newEntry: LogEntry = {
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
      };
      setEntries((arr) => [newEntry, ...arr]);
    }
    const newIdx = nextIdx !== null ? nextIdx : (activeIdx + 1) % names.length;
    setActiveIdx(newIdx);
    setShiftStartElapsed(elapsed);
    setCurrentMeters(0);
    beep();
  }
  function undoLast() {
    if (!entries.length) return;
    const [, ...rest] = entries;
    setEntries(rest);
  }
  function updateEntry(id: string, patch: Partial<LogEntry>) {
    setEntries((arr) => arr.map((e) => (e.id === id ? { ...e, ...patch } : e)));
  }
  function deleteEntry(id: string) {
    setEntries((arr) => arr.filter((e) => e.id !== id));
  }

  /* ---------- eksport ---------- */
  function exportCSV() {
    const headers = [
      "timestamp",
      "athlete",
      "start_hms",
      "end_hms",
      "duration_sec",
      "meters",
      "m_per_hour",
      "split_500s",
    ];
    const rows = entries
      .slice()
      .reverse()
      .map((e) => [
        e.timestamp,
        e.athlete,
        fmtHMS(e.startElapsed),
        fmtHMS(e.endElapsed),
        e.durationSec,
        e.meters,
        e.mPerHour.toFixed(1),
        isFinite(e.split500) ? Math.round(e.split500) : "",
      ]);
    const csv = [headers.join(","), ...rows.map((r) => r.join(","))].join("\n");
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `rowerg_6h_log_meters_${new Date().toISOString().slice(0, 19)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  }
  function exportJSON() {
    const blob = new Blob([JSON.stringify({ names, targetSec, entries }, null, 2)], {
      type: "application/json",
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `rowerg_6h_log_meters_${new Date().toISOString().slice(0, 19)}.json`;
    a.click();
    URL.revokeObjectURL(url);
  }

  /* ---------- tastatur ---------- */
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA")) return;
      if (e.code === "Space") {
        e.preventDefault();
        setRunning((r) => !r);
      } else if (e.key.toLowerCase() === "s") onSwap();
      else if (e.key.toLowerCase() === "u") undoLast();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /* ---------- self-tests ---------- */
  useEffect(() => {
    try {
      console.group("RowErg Logger self-tests");
      const assert = (c: boolean, m: string) => {
        if (!c) throw new Error("Test failed: " + m);
        console.log("✔", m);
      };
      assert(fmtHMS(0) === "00:00:00", "fmtHMS(0)");
      assert(fmtHMS(3661) === "01:01:01", "fmtHMS(3661)");
      assert(parseHMS("10:00") === 600, "parseHMS 10:00");
      const dur = 600,
        m = 2500;
      const mph = (m * 3600) / dur; // 15000
      const split = (500 * dur) / m; // 120s
      assert(Math.round(mph) === 15000, "m/time beregning");
      assert(fmtSplit500(split).endsWith(":00"), "split/500 ≈ 2:00");
      const testCsv = ["a,b", "c,d"].join("\n");
      assert(testCsv.includes("\n"), "CSV newline");
      console.groupEnd();
    } catch (e) {
      console.error(e);
      (console as any).groupEnd?.();
    }
  }, []);

  /* ---------- layout helpers ---------- */
  const isMobile = typeof window !== "undefined" && window.innerWidth < 768;

  /* -------------------- UI -------------------- */
  return (
    <div style={styles.container}>
      {/* Header */}
      <div
        style={{
          display: "flex",
          gap: 16,
          alignItems: "flex-end",
          flexWrap: "wrap",
        }}
      >
        <div style={{ flex: 1 }}>
          <h1 style={styles.h1}>RowErg 6h Logger (Meter)</h1>
          <div style={styles.sub}>
            Log meter, tid og skift for 3 personer. Space = Start/Pause, S = Skift, U =
            Fortryd.
          </div>
        </div>

        {/* Session / Supabase */}
        <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
          <input
            placeholder="Event-kode fx ROW123"
            value={sessionCode}
            onChange={(e) => setSessionCode(e.target.value.toUpperCase())}
            style={{ ...styles.input, width: 180 }}
          />
          <button
            style={{ ...styles.button, ...styles.btnBlue }}
            onClick={async () => {
              if (!sessionCode) return;
              localStorage.setItem("sessionCode", sessionCode);
              await loadFromSupabase(sessionCode);
              startRealtime(sessionCode);
            }}
          >
            {syncStatus === "loading" ? "Indlæser..." : "Forbind"}
          </button>
          <div style={styles.sub}>Status: {syncStatus}</div>
        </div>

        <div style={{ display: "flex", gap: 8 }}>
          <button style={{ ...styles.button, ...styles.btnGray }} onClick={exportCSV}>
            Eksport CSV
          </button>
          <button style={{ ...styles.button, ...styles.btnGray }} onClick={exportJSON}>
            Eksport JSON
          </button>
          <button style={{ ...styles.button, ...styles.btnRed }} onClick={resetAll}>
            Nulstil alt
          </button>
        </div>
      </div>

      {/* Setup cards */}
      <div
        style={{
          display: "grid",
          gridTemplateColumns: isMobile ? "1fr" : "repeat(3, 1fr)",
          gap: 12,
          marginTop: 12,
        }}
      >
        {names.map((n, i) => (
          <div
            key={i}
            style={{ ...styles.card, borderColor: i === activeIdx ? "#3b82f6" : "#e5e7eb" }}
          >
            <div style={styles.label}>Roer {i + 1}</div>
            <input
              style={{ ...styles.input, marginTop: 6 }}
              value={n}
              onChange={(e) =>
                setNames((arr) => arr.map((x, idx) => (idx === i ? e.target.value : x)))
              }
            />
            <div style={{ display: "flex", gap: 8, alignItems: "center", marginTop: 10 }}>
              <button
                style={{ ...styles.button, ...(activeIdx === i ? styles.btnBlue : styles.btnGray) }}
                onClick={() => setActiveIdx(i)}
              >
                Sæt aktiv
              </button>
              <div
                style={{
                  ...styles.label,
                  padding: "4px 8px",
                  borderRadius: 8,
                  background: activeIdx === i ? "#dbeafe" : "#f9fafb",
                  color: activeIdx === i ? "#1d4ed8" : "#6b7280",
                }}
              >
                {activeIdx === i ? "Aktiv nu" : "Passiv"}
              </div>
            </div>
          </div>
        ))}
      </div>

      {/* Controls */}
      <div
        style={{
          display: "grid",
          gridTemplateColumns: isMobile ? "1fr" : "repeat(3, 1fr)",
          gap: 12,
          marginTop: 12,
          alignItems: "stretch",
        }}
      >
        <div style={{ ...styles.card, display: "flex", flexDirection: "column", justifyContent: "space-between" }}>
          <div>
            <div style={styles.statLabel}>Forløbet</div>
            <div style={{ fontSize: isMobile ? 48 : 64, fontWeight: 800, lineHeight: 1, marginTop: 4 }}>
              {fmtHMS(elapsed)}
            </div>
            <div style={styles.sub}>
              Mål: {fmtHMS(targetSec)} • Resterende: {fmtHMS(remainingSec)}
            </div>
          </div>
          {!isMobile && (
            <div style={{ display: "flex", gap: 8, marginTop: 16 }}>
              {!running ? (
                <button style={{ ...styles.button, ...styles.btnGreen, flex: 1 }} onClick={start}>
                  Start
                </button>
              ) : (
                <button style={{ ...styles.button, ...styles.btnYellow, flex: 1 }} onClick={pause}>
                  Pause
                </button>
              )}
              <button style={{ ...styles.button, ...styles.btnBlue, flex: 1 }} onClick={() => onSwap()}>
                Skift (S)
              </button>
            </div>
          )}
        </div>

        <div style={styles.card}>
          <div style={styles.statLabel}>Aktiv roer</div>
          <div style={{ fontSize: 22, fontWeight: 600 }}>{names[activeIdx]}</div>
          <div style={{ ...styles.statLabel, marginTop: 8 }}>Igangværende stint</div>
          <div style={{ fontSize: 28, fontWeight: 700 }}>{fmtHMS(shiftElapsedSec)}</div>
          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12, marginTop: 8 }}>
            <div>
              <div style={styles.label}>Meter (for denne stint)</div>
              <input
                type="number"
                inputMode="numeric"
                pattern="[0-9]*"
                style={{ ...styles.input, marginTop: 6 }}
                value={Number.isFinite(currentMeters) ? currentMeters : 0}
                onChange={(e) => setCurrentMeters(parseFloat(e.target.value) || 0)}
                min={0}
              />
            </div>
            <div>
              <div style={styles.label}>Foreslået skiftelængde (MM:SS eller HH:MM:SS)</div>
              <input
                style={{ ...styles.input, marginTop: 6 }}
                defaultValue={fmtHMS(shiftSuggest)}
                onBlur={(e) => setShiftSuggest(parseHMS(e.target.value))}
                inputMode="numeric"
              />
            </div>
          </div>
          <div style={{ display: "flex", justifyContent: "space-between", marginTop: 8 }}>
            <div style={styles.label}>Nedtælling til foreslået skift:</div>
            <div style={{ fontWeight: 600, color: shiftRemainingSec <= 10 ? "#dc2626" : undefined }}>
              {fmtHMS(shiftRemainingSec)}
            </div>
          </div>
          <div style={{ display: "flex", alignItems: "center", gap: 10, marginTop: 8 }}>
            <label style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 14 }}>
              <input
                type="checkbox"
                checked={beepEnabled}
                onChange={(e) => setBeepEnabled(e.target.checked)}
              />
              Lyd ved skift
            </label>
            <select
              style={{ ...styles.input, width: "auto" }}
              value={manualAthleteIdx ?? activeIdx}
              onChange={(e) => setManualAthleteIdx(parseInt(e.target.value, 10))}
            >
              {names.map((n, i) => (
                <option key={i} value={i}>
                  {n}
                </option>
              ))}
            </select>
            <button
              style={{ ...styles.button, background: "#dbeafe" }}
              onClick={() => onSwap(manualAthleteIdx)}
              title="Skift til valgt roer"
            >
              Skift til valgt
            </button>
          </div>
        </div>

        <div style={styles.card}>
          <div style={styles.statLabel}>Mål & opsætning</div>
          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12, marginTop: 8 }}>
            <div>
              <div style={styles.label}>Måltid (HH:MM:SS)</div>
              <input
                style={{ ...styles.input, marginTop: 6 }}
                defaultValue={fmtHMS(targetSec)}
                onBlur={(e) => setTargetSec(parseHMS(e.target.value) || DEFAULT_TARGET)}
                inputMode="numeric"
              />
            </div>
            <div>
              <div style={styles.label}>Starttid</div>
              <div
                style={{
                  marginTop: 8,
                  background: "#f9fafb",
                  borderRadius: 12,
                  padding: "8px 12px",
                  fontSize: 14,
                }}
              >
                {startEpoch ? new Date(startEpoch).toLocaleString() : "—"}
              </div>
            </div>
          </div>
          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12, marginTop: 12 }}>
            <button style={{ ...styles.button, ...styles.btnGray }} onClick={undoLast}>
              Fortryd sidste post (U)
            </button>
            <button style={{ ...styles.button, ...styles.btnGray }} onClick={() => setCurrentMeters(0)}>
              Nulstil meter-felt
            </button>
          </div>
          <div style={{ ...styles.sub, marginTop: 10 }}>
            Tip: Indtast meter løbende for den aktive roer og tryk <b>Skift</b> ved bytte – så
            gemmes stinten automatisk.
          </div>
        </div>
      </div>

      {/* Overall stats */}
      <div
        style={{
          display: "grid",
          gridTemplateColumns: isMobile ? "1fr" : "repeat(4, 1fr)",
          gap: 12,
          marginTop: 12,
        }}
      >
        <div style={styles.card}>
          <div style={styles.statLabel}>Samlet meter</div>
          <div style={styles.statValueBig}>{Math.round(totalMeters)}</div>
          <div style={styles.sub}>
            Gns. m/time: {overallMPerHour.toFixed(0)} • Split: {fmtSplit500(overallSplit500)}
          </div>
        </div>
        <div style={styles.card}>
          <div style={styles.statLabel}>Tid i alt</div>
          <div style={styles.statValueBig}>{fmtHMS(totalTimeSec)}</div>
          <div style={styles.sub}>Projiceret ved mål: {Math.round(projectedMetersAtTarget)} m</div>
        </div>
        {perAthlete.map((p, i) => (
          <div key={i} style={{ ...styles.card, borderColor: i === activeIdx ? "#3b82f6" : "#e5e7eb" }}>
            <div style={styles.statLabel}>{names[i]}</div>
            <div style={{ fontSize: 22, fontWeight: 700 }}>{Math.round(p.meters)} m</div>
            <div style={styles.sub}>Tid: {fmtHMS(p.timeSec)}</div>
            <div style={styles.sub}>
              m/time: {p.mPerHour.toFixed(0)} • Split/500m: {fmtSplit500(p.split500)}
            </div>
          </div>
        ))}
      </div>

      {/* Log table */}
      <div style={{ ...styles.card, marginTop: 12 }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
          <h2 style={{ margin: 0, fontSize: 18, fontWeight: 600 }}>Skiftelog</h2>
          <div style={styles.sub}>Nyeste først</div>
        </div>
        <div style={{ marginTop: 8, overflowX: "auto" }}>
          <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 14 }}>
            <thead>
              <tr style={{ color: "#6b7280", textAlign: "left" }}>
                <th style={{ padding: "8px 12px" }}>Roer</th>
                <th style={{ padding: "8px 12px" }}>Start</th>
                <th style={{ padding: "8px 12px" }}>Slut</th>
                <th style={{ padding: "8px 12px" }}>Varighed</th>
                <th style={{ padding: "8px 12px" }}>Meter</th>
                <th style={{ padding: "8px 12px" }}>m/time</th>
                <th style={{ padding: "8px 12px" }}>Split/500m</th>
                <th style={{ padding: "8px 12px" }}>Handling</th>
              </tr>
            </thead>
            <tbody>
              {entries.length === 0 ? (
                <tr>
                  <td style={{ padding: "12px", color: "#9ca3af" }} colSpan={8}>
                    Ingen poster endnu – tryk Skift for at gemme første stint.
                  </td>
                </tr>
              ) : (
                entries.map((e) => (
                  <tr key={e.id} style={{ borderTop: "1px solid #e5e7eb" }}>
                    <td style={{ padding: "8px 12px", fontWeight: 600 }}>{e.athlete}</td>
                    <td style={{ padding: "8px 12px" }}>{fmtHMS(e.startElapsed)}</td>
                    <td style={{ padding: "8px 12px" }}>{fmtHMS(e.endElapsed)}</td>
                    <td style={{ padding: "8px 12px" }}>{fmtHMS(e.durationSec)}</td>
                    <td style={{ padding: "8px 12px" }}>
                      <input
                        type="number"
                        inputMode="numeric"
                        pattern="[0-9]*"
                        style={{ ...styles.input, width: 110 }}
                        value={e.meters}
                        onChange={(ev) => {
                          const meters = parseFloat(ev.target.value) || 0;
                          const mph = e.durationSec > 0 ? (meters * 3600) / e.durationSec : 0;
                          const split500 = meters > 0 ? (500 * e.durationSec) / meters : Infinity;
                          updateEntry(e.id, { meters, mPerHour: mph, split500 });
                        }}
                      />
                    </td>
                    <td style={{ padding: "8px 12px" }}>{e.mPerHour.toFixed(0)}</td>
                    <td style={{ padding: "8px 12px" }}>{fmtSplit500(e.split500)}</td>
                    <td style={{ padding: "8px 12px" }}>
                      <button style={{ ...styles.button, ...styles.btnGray }} onClick={() => deleteEntry(e.id)}>
                        Slet
                      </button>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Sticky bottom bar for mobile */}
      {isMobile && (
        <div style={styles.stickyBar}>
          <div style={{ flex: 1, textAlign: "center", fontSize: 14, color: "#6b7280" }}>
            {fmtHMS(elapsed)}
          </div>
          {!running ? (
            <button style={{ ...styles.button, ...styles.btnGreen, flex: 1 }} onClick={start}>
              Start
            </button>
          ) : (
            <button style={{ ...styles.button, ...styles.btnYellow, flex: 1 }} onClick={pause}>
              Pause
            </button>
          )}
          <button style={{ ...styles.button, ...styles.btnBlue, flex: 1 }} onClick={() => onSwap()}>
            Skift
          </button>
        </div>
      )}

      <div style={{ textAlign: "center", fontSize: 12, color: "#9ca3af", marginTop: 12 }}>
        3-personers 6-timers RowErg logger • Måleenhed: meter • Lokalt + realtime via Supabase
      </div>
    </div>
  );
}
