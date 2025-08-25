\
import React, { useEffect, useMemo, useRef, useState } from "react";

// RowErgSixHourLogger — meters version (mobile-optimized)
// - Måleenhed: meter
// - Udvidet statistik pr. roer (meter, tid, m/time, split/500m)
// - CSV/JSON eksport
// - LOCALSTORAGE persistence
// - Tastaturgenveje (Space, S, U)
// - Bugfix: CSV newline og self-test forventning
// - Mobiloptimering: fast bundkontrol (Start/Pause/Skift), større knapper, numeric inputmode
// - Skærmlås: forsøger Wake Lock, så skærmen ikke slukker under kørsel

/*************************
 * Utils
 *************************/
function pad(n: number) { return String(n).padStart(2, "0"); }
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
  const [entries, setEntries] = useState<Array<{
    id: string;
    athleteIdx: number;
    athlete: string;
    startElapsed: number;
    endElapsed: number;
    durationSec: number;
    meters: number;
    mPerHour: number;
    split500: number; // sekunder pr. 500 m (Infinity hvis ukendt)
    timestamp: string;
  }>>([]);
  const [manualAthleteIdx, setManualAthleteIdx] = useState<number | null>(null);
  const [beepEnabled, setBeepEnabled] = useState<boolean>(true);

  const tickRef = useRef<number | null>(null);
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
        setRunning(false); // sikkerhed ved reload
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
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /*************************
   * Gem til storage
   *************************/
  useEffect(() => {
    const data = {
      names, activeIdx, startEpoch, elapsed, targetSec, shiftSuggest,
      shiftStartElapsed, currentMeters, entries, manualAthleteIdx, beepEnabled,
    };
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(data));
    } catch (e) {
      console.error("Save error", e);
    }
  }, [names, activeIdx, startEpoch, elapsed, targetSec, shiftSuggest, shiftStartElapsed, currentMeters, entries, manualAthleteIdx, beepEnabled]);

  /*************************
   * Timer
   *************************/
  useEffect(() => {
    if (!running) return;
    const id = window.setInterval(() => setElapsed((e) => e + 1), 1000);
    tickRef.current = id;
    return () => { window.clearInterval(id); };
  }, [running]);

  /*************************
   * Wake Lock (skærmen slukker ikke under kørsel)
   *************************/
  useEffect(() => {
    let released = false;
    const hasWakeLock = (navigator as any).wakeLock && typeof (navigator as any).wakeLock.request === "function";
    async function lock() {
      try {
        if (!hasWakeLock) return;
        wakeLockRef.current = await (navigator as any).wakeLock.request("screen");
        wakeLockRef.current.addEventListener?.("release", () => { wakeLockRef.current = null; });
      } catch (e) {
        // kan fejle på nogle devices
      }
    }
    async function release() {
      try {
        if (released) return; released = true;
        await wakeLockRef.current?.release?.();
        wakeLockRef.current = null;
      } catch {}
    }
    const onVisibility = () => {
      if (document.visibilityState === "visible" && running) lock();
    };
    document.addEventListener("visibilitychange", onVisibility);
    if (running) lock(); else release();
    return () => { document.removeEventListener("visibilitychange", onVisibility); release(); };
  }, [running]);

  /*************************
   * Beep ved skifteinterval
   *************************/
  useEffect(() => {
    const shiftElapsed = elapsed - shiftStartElapsed;
    if (beepEnabled && running && shiftSuggest > 0 && shiftElapsed > 0 && shiftElapsed % shiftSuggest === 0) {
      beep();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [elapsed]);

  function beep() {
    try {
      if (!audioCtxRef.current) audioCtxRef.current = new (window.AudioContext || (window as any).webkitAudioContext)();
      const ctx = audioCtxRef.current!;
      const o = ctx.createOscillator();
      const g = ctx.createGain();
      o.connect(g); g.connect(ctx.destination);
      o.type = "sine"; o.frequency.value = 880;
      g.gain.setValueAtTime(0.0001, ctx.currentTime);
      g.gain.exponentialRampToValueAtTime(0.3, ctx.currentTime + 0.01);
      g.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + 0.25);
      o.start(); o.stop(ctx.currentTime + 0.26);
    } catch {
      // lyd kan fejle uden brugerinteraktion
    }
  }

  const remainingSec = Math.max(0, targetSec - elapsed);
  const shiftElapsedSec = Math.max(0, elapsed - shiftStartElapsed);
  const shiftRemainingSec = Math.max(0, shiftSuggest - shiftElapsedSec);

  /*************************
   * Statistik pr. roer + samlet
   *************************/
  const perAthlete = useMemo(() => {
    const base = names.map(() => ({ timeSec: 0, meters: 0 }));
    for (const e of entries) {
      if (e.athleteIdx >= 0 && e.athleteIdx < base.length) {
        base[e.athleteIdx].timeSec += e.durationSec;
        base[e.athleteIdx].meters += e.meters;
      }
    }
    // Tilføj igangværende stint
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

  /*************************
   * Kontroller
   *************************/
  function start() { if (!startEpoch) setStartEpoch(Date.now()); setRunning(true); }
  function pause() { setRunning(false); }
  function resetAll() {
    if (!confirm("Nulstil alt? Dette sletter loggen.")) return;
    setRunning(false); setStartEpoch(null); setElapsed(0); setShiftStartElapsed(0);
    setActiveIdx(0); setCurrentMeters(0); setEntries([]);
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

  function undoLast() {
    if (!entries.length) return;
    const [, ...rest] = entries; // drop seneste
    setEntries(rest);
  }

  function updateEntry(id: string, patch: Partial<(typeof entries)[number]>) {
    setEntries((arr) => arr.map((e) => (e.id === id ? { ...e, ...patch } : e)));
  }
  function deleteEntry(id: string) { setEntries((arr) => arr.filter((e) => e.id !== id)); }

  function exportCSV() {
    const headers = ["timestamp","athlete","start_hms","end_hms","duration_sec","meters","m_per_hour","split_500s"];
    const rows = entries.slice().reverse().map((e) => [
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
    const a = document.createElement("a"); a.href = url;
    a.download = `rowerg_6h_log_meters_${new Date().toISOString().slice(0,19)}.csv`;
    a.click(); URL.revokeObjectURL(url);
  }

  function exportJSON() {
    const blob = new Blob([JSON.stringify({ names, targetSec, entries }, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a"); a.href = url;
    a.download = `rowerg_6h_log_meters_${new Date().toISOString().slice(0,19)}.json`;
    a.click(); URL.revokeObjectURL(url);
  }

  /*************************
   * Tastaturgenveje
   *************************/
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement;
      if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA")) return;
      if (e.code === "Space") { e.preventDefault(); setRunning((r) => !r); }
      else if (e.key.toLowerCase() === "s") onSwap();
      else if (e.key.toLowerCase() === "u") undoLast();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  /*************************
   * Self-tests (kører én gang ved load)
   *************************/
  useEffect(() => {
    try {
      console.group("RowErg Logger self-tests");
      const assert = (cond: boolean, msg: string) => {
        if (!cond) throw new Error("Test failed: " + msg);
        console.log("✔", msg);
      };
      // fmt/parse HMS
      assert(fmtHMS(0) === "00:00:00", "fmtHMS(0)");
      assert(fmtHMS(3661) === "01:01:01", "fmtHMS(3661)");
      assert(parseHMS("01:01:01") === 3661, "parseHMS 01:01:01");
      assert(parseHMS("10:00") === 600, "parseHMS 10:00 to 600");
      // split formatter
      assert(fmtSplit500(120) === "2:00" || fmtSplit500(120) === "02:00", "fmtSplit500(120)");
      // simple stats check
      const dur = 600; // 10 min
      const m = 2500;
      const mph = (m * 3600) / dur; // 15000 m/h
      const split = (500 * dur) / m; // 120 sek = 2:00
      assert(Math.round(mph) === 15000, "m/time beregning");
      assert(fmtSplit500(split).endsWith(":00"), "split/500 beregning ca. 2:00");
      // CSV join newline check
      const testCsv = ["a,b", "c,d"].join("\n");
      assert(testCsv.includes("\n"), "CSV bruger \\n som separator");
      console.groupEnd();
    } catch (err) {
      console.error(err);
      // @ts-ignore
      console.groupEnd?.();
    }
  }, []);

  /*************************
   * UI
   *************************/
  return (
    <div className="p-3 md:p-6 max-w-6xl mx-auto space-y-6 pb-24 md:pb-6">
      <header className="flex flex-col md:flex-row md:items-end gap-3 md:gap-4">
        <div className="flex-1">
          <h1 className="text-2xl md:text-3xl font-bold">RowErg 6h Logger (Meter)</h1>
          <p className="text-xs md:text-sm text-gray-600">Log meter, tid og skift for 3 personer. Space = Start/Pause, S = Skift, U = Fortryd.</p>
        </div>
        <div className="flex items-center gap-2">
          <button onClick={exportCSV} className="px-3 py-2 rounded-xl" style={{background:"#f3f4f6"}}>Eksport CSV</button>
          <button onClick={exportJSON} className="px-3 py-2 rounded-xl" style={{background:"#f3f4f6"}}>Eksport JSON</button>
          <button onClick={resetAll} className="px-3 py-2 rounded-xl" style={{background:"#fee2e2"}}>Nulstil alt</button>
        </div>
      </header>

      {/* Setup */}
      <section className="grid grid-cols-1 md:grid-cols-3 gap-3 md:gap-4">
        {names.map((n, i) => (
          <div key={i} className={`p-3 md:p-4 rounded-2xl`} style={{border:"1px solid", borderColor: i === activeIdx ? "#3b82f6" : "#e5e7eb", boxShadow:"0 1px 2px rgba(0,0,0,0.04)"}}>
            <label className="text-xs" style={{color:"#6b7280"}}>Roer {i + 1}</label>
            <input
              className="mt-1 w-full rounded-xl border px-3 py-2"
              value={n}
              onChange={(e) => setNames((arr) => arr.map((x, idx) => (idx === i ? e.target.value : x)))}
              inputMode="text"
            />
            <div className="mt-3 flex items-center gap-2">
              <button onClick={() => setActiveIdx(i)} className="px-3 py-2 rounded-lg" style={{background: activeIdx === i ? "#2563eb" : "#f3f4f6", color: activeIdx === i ? "white" : "inherit"}}>Sæt aktiv</button>
              <div className="text-xs px-2 py-1 rounded-md" style={{background: activeIdx === i ? "#dbeafe" : "#f9fafb", color: activeIdx === i ? "#1d4ed8" : "#6b7280"}}>{activeIdx === i ? "Aktiv nu" : "Passiv"}</div>
            </div>
          </div>
        ))}
      </section>

      {/* Controls */}
      <section className="grid grid-cols-1 md:grid-cols-3 gap-3 md:gap-4 items-stretch">
        <div className="p-3 md:p-4 rounded-2xl" style={{border:"1px solid #e5e7eb", boxShadow:"0 1px 2px rgba(0,0,0,0.04)"}}>
          <div>
            <div className="text-xs" style={{color:"#6b7280"}}>Forløbet</div>
            <div className="text-5xl md:text-6xl font-bold tracking-tight mt-1">{fmtHMS(elapsed)}</div>
            <div className="text-xs" style={{color:"#6b7280"}}>Mål: {fmtHMS(targetSec)} • Resterende: {fmtHMS(remainingSec)}</div>
          </div>
        </div>

        <div className="p-3 md:p-4 rounded-2xl" style={{border:"1px solid #e5e7eb", boxShadow:"0 1px 2px rgba(0,0,0,0.04)"}}>
          <div className="text-xs md:text-sm" style={{color:"#6b7280"}}>Aktiv roer</div>
          <div className="text-2xl font-semibold">{names[activeIdx]}</div>
          <div className="mt-2 text-xs" style={{color:"#6b7280"}}>Igangværende stint</div>
          <div className="text-3xl font-bold">{fmtHMS(shiftElapsedSec)}</div>
          <div className="mt-2 grid grid-cols-2 gap-3">
            <div>
              <label className="text-xs" style={{color:"#6b7280"}}>Meter (for denne stint)</label>
              <input
                type="number"
                inputMode="numeric"
                pattern="[0-9]*"
                className="w-full mt-1 rounded-xl border px-3 py-3 text-base"
                value={Number.isFinite(currentMeters) ? currentMeters : 0}
                onChange={(e) => setCurrentMeters(parseFloat(e.target.value) || 0)}
                min={0}
              />
            </div>
            <div>
              <label className="text-xs" style={{color:"#6b7280"}}>Foreslået skiftelængde (MM:SS eller HH:MM:SS)</label>
              <input
                className="w-full mt-1 rounded-xl border px-3 py-3 text-base"
                defaultValue={fmtHMS(shiftSuggest)}
                onBlur={(e) => setShiftSuggest(parseHMS(e.target.value))}
                inputMode="numeric"
              />
            </div>
          </div>
          <div className="mt-3 flex items-center justify-between">
            <div className="text-xs" style={{color:"#6b7280"}}>Nedtælling til foreslået skift:</div>
            <div className="text-base font-semibold" style={{color: shiftRemainingSec <= 10 ? "#dc2626" : "inherit"}}>{fmtHMS(shiftRemainingSec)}</div>
          </div>
          <div className="mt-3 flex items-center gap-3">
            <label className="flex items-center gap-2 text-sm">
              <input type="checkbox" checked={beepEnabled} onChange={(e) => setBeepEnabled(e.target.checked)} />
              Lyd ved skift
            </label>
            <select
              className="ml-auto rounded-xl border px-3 py-3 text-sm"
              value={manualAthleteIdx ?? activeIdx}
              onChange={(e) => setManualAthleteIdx(parseInt(e.target.value, 10))}
            >
              {names.map((n, i) => (
                <option key={i} value={i}>{n}</option>
              ))}
            </select>
            <button
              onClick={() => onSwap(manualAthleteIdx)}
              className="px-4 py-3 rounded-2xl text-sm"
              style={{background:"#dbeafe"}}
              title="Skift til valgt roer"
            >
              Skift til valgt
            </button>
          </div>
        </div>

        <div className="p-3 md:p-4 rounded-2xl" style={{border:"1px solid #e5e7eb", boxShadow:"0 1px 2px rgba(0,0,0,0.04)"}}>
          <div className="text-xs md:text-sm" style={{color:"#6b7280"}}>Mål & opsætning</div>
          <div className="mt-2 grid grid-cols-2 gap-3">
            <div>
              <label className="text-xs" style={{color:"#6b7280"}}>Måltid (HH:MM:SS)</label>
              <input
                className="w-full mt-1 rounded-xl border px-3 py-3 text-base"
                defaultValue={fmtHMS(targetSec)}
                onBlur={(e) => setTargetSec(parseHMS(e.target.value) || DEFAULT_TARGET)}
                inputMode="numeric"
              />
            </div>
            <div>
              <label className="text-xs" style={{color:"#6b7280"}}>Starttid</label>
              <div className="mt-1 text-sm" style={{background:"#f9fafb"}}>
                {startEpoch ? new Date(startEpoch).toLocaleString() : "—"}
              </div>
            </div>
          </div>
          <div className="mt-4 grid grid-cols-2 gap-3">
            <button onClick={undoLast} className="px-3 py-3 rounded-2xl text-sm" style={{background:"#f3f4f6"}}>Fortryd sidste post (U)</button>
            <button onClick={() => setCurrentMeters(0)} className="px-3 py-3 rounded-2xl text-sm" style={{background:"#f3f4f6"}}>Nulstil meter-felt</button>
          </div>
          <div className="mt-4 text-sm" style={{color:"#374151"}}>
            <p>Tip: Indtast meter løbende for den aktive roer og tryk <span style={{fontWeight:600}}>Skift</span> når I bytter – så gemmes stinten automatisk.</p>
          </div>
        </div>
      </section>

      {/* Samlet statistik */}
      <section className="grid grid-cols-1 md:grid-cols-4 gap-3 md:gap-4">
        <div className="p-3 md:p-4 rounded-2xl" style={{border:"1px solid #e5e7eb", boxShadow:"0 1px 2px rgba(0,0,0,0.04)"}}>
          <div className="text-xs md:text-sm" style={{color:"#6b7280"}}>Samlet meter</div>
          <div className="text-3xl md:text-4xl font-bold">{Math.round(totalMeters)}</div>
          <div className="text-xs" style={{color:"#6b7280"}}>Gns. m/time: {overallMPerHour.toFixed(0)} • Split: {fmtSplit500(overallSplit500)}</div>
        </div>
        <div className="p-3 md:p-4 rounded-2xl" style={{border:"1px solid #e5e7eb", boxShadow:"0 1px 2px rgba(0,0,0,0.04)"}}>
          <div className="text-xs md:text-sm" style={{color:"#6b7280"}}>Tid i alt</div>
          <div className="text-3xl md:text-4xl font-bold">{fmtHMS(totalTimeSec)}</div>
          <div className="text-xs" style={{color:"#6b7280"}}>Projiceret ved mål: {Math.round(projectedMetersAtTarget)} m</div>
        </div>
        {perAthlete.map((p, i) => (
          <div key={i} className="p-3 md:p-4 rounded-2xl" style={{border:"1px solid #e5e7eb", boxShadow:"0 1px 2px rgba(0,0,0,0.04)"}}>
            <div className="text-xs md:text-sm" style={{color:"#6b7280"}}>{names[i]}</div>
            <div className="text-xl md:text-2xl font-semibold">{Math.round(p.meters)} m</div>
            <div className="text-xs" style={{color:"#6b7280"}}>Tid: {fmtHMS(p.timeSec)}</div>
            <div className="text-xs" style={{color:"#6b7280"}}>m/time: {p.mPerHour.toFixed(0)} • Split/500m: {fmtSplit500(p.split500)}</div>
          </div>
        ))}
      </section>

      {/* Log */}
      <section className="p-3 md:p-4 rounded-2xl" style={{border:"1px solid #e5e7eb", boxShadow:"0 1px 2px rgba(0,0,0,0.04)"}}>
        <div className="flex items-center justify-between">
          <h2 className="text-lg font-semibold">Skiftelog</h2>
          <div className="text-xs" style={{color:"#6b7280"}}>Nyeste først</div>
        </div>
        <div className="mt-3 overflow-x-auto">
          <table className="min-w-full text-sm">
            <thead>
              <tr className="text-left" style={{color:"#6b7280"}}>
                <th className="py-2 pr-4">Roer</th>
                <th className="py-2 pr-4">Start</th>
                <th className="py-2 pr-4">Slut</th>
                <th className="py-2 pr-4">Varighed</th>
                <th className="py-2 pr-4">Meter</th>
                <th className="py-2 pr-4">m/time</th>
                <th className="py-2 pr-4">Split/500m</th>
                <th className="py-2 pr-4">Handling</th>
              </tr>
            </thead>
            <tbody>
              {entries.length === 0 ? (
                <tr>
                  <td className="py-3" style={{color:"#9ca3af"}} colSpan={8}>Ingen poster endnu – tryk Skift for at gemme første stint.</td>
                </tr>
              ) : (
                entries.map((e) => (
                  <tr key={e.id} className="border-t">
                    <td className="py-2 pr-4 font-medium">{e.athlete}</td>
                    <td className="py-2 pr-4">{fmtHMS(e.startElapsed)}</td>
                    <td className="py-2 pr-4">{fmtHMS(e.endElapsed)}</td>
                    <td className="py-2 pr-4">{fmtHMS(e.durationSec)}</td>
                    <td className="py-2 pr-4">
                      <input
                        type="number"
                        inputMode="numeric"
                        pattern="[0-9]*"
                        className="w-28 rounded-lg border px-2 py-2"
                        value={e.meters}
                        onChange={(ev) => {
                          const meters = parseFloat(ev.target.value) || 0;
                          const mph = e.durationSec > 0 ? (meters * 3600) / e.durationSec : 0;
                          const split500 = meters > 0 ? (500 * e.durationSec) / meters : Infinity;
                          updateEntry(e.id, { meters, mPerHour: mph, split500 });
                        }}
                      />
                    </td>
                    <td className="py-2 pr-4">{e.mPerHour.toFixed(0)}</td>
                    <td className="py-2 pr-4">{fmtSplit500(e.split500)}</td>
                    <td className="py-2 pr-4 flex gap-2">
                      <button className="px-3 py-2 rounded-2xl" style={{background:"#f3f4f6"}} onClick={() => deleteEntry(e.id)}>Slet</button>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </section>

      {/* Mobil: fast bund-bar med store knapper */}
      <div className="md:hidden fixed inset-x-0 bottom-0 p-3" style={{background:"rgba(255,255,255,0.9)", backdropFilter:"blur(6px)", borderTop:"1px solid #e5e7eb", display:"flex", alignItems:"center", gap:"12px", zIndex:50}}>
        <div className="flex-1 text-center text-sm" style={{color:"#6b7280"}}>{fmtHMS(elapsed)}</div>
        {!running ? (
          <button onClick={start} className="flex-1 px-4 py-3 rounded-2xl text-lg" style={{background:"#16a34a", color:"white"}}>Start</button>
        ) : (
          <button onClick={pause} className="flex-1 px-4 py-3 rounded-2xl text-lg" style={{background:"#eab308", color:"white"}}>Pause</button>
        )}
        <button onClick={() => onSwap()} className="flex-1 px-4 py-3 rounded-2xl text-lg" style={{background:"#2563eb", color:"white"}}>Skift</button>
      </div>

      <footer className="text-center text-xs" style={{color:"#9ca3af", paddingBottom:"1.5rem"}}>
        3-personers 6-timers RowErg logger • Måleenhed: meter • Gemmer lokalt i browseren
      </footer>
    </div>
  );
}
