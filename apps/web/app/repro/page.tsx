"use client";

/**
 * TEMPORARY reproduction harness for the two hover-highlight bugs documented in
 * `upstream-highlight-clip-by-x.md`. Delete once the clip-by-x fix lands.
 *
 *  - Bug B (Line): `useLineSegmentHighlight` runs a `getPointAtLength` binary
 *    search (startX + endX) on EVERY mousemove, per line. The counter + FPS
 *    meter below make the synchronous-geometry storm measurable. Crank series
 *    to 8 and hover/drag across the chart: calls/sec spikes, FPS tanks.
 *  - Bug A (Area): `useAreaSegmentHighlight` builds its dash window in chord
 *    space, but the stroke is a spline (arc length > chord length). The bright
 *    highlight segment settles LEFT of the hovered dot, and the error grows
 *    toward the right edge. Hover left->right on the curveNatural area.
 */

import {
  Area,
  AreaChart,
  ChartTooltip,
  Grid,
  Line,
  LineChart,
  XAxis,
  YAxis,
} from "@bklitui/ui/charts";
import {
  curveBasis,
  curveCatmullRom,
  curveLinear,
  curveMonotoneX,
  curveNatural,
  curveStep,
} from "@visx/curve";
import { useEffect, useMemo, useRef, useState } from "react";

/**
 * Curve options for the area highlight. Drift depends on how far the spline's
 * arc length exceeds the straight-chord sum: curveLinear has none (chord = arc),
 * curveNatural/Basis/CatmullRom overshoot the most. curveMonotoneX is the
 * Area default — x-monotone but still a spline, so a mild drift remains.
 */
const CURVES = [
  { key: "natural", label: "natural", curve: curveNatural },
  { key: "monotoneX", label: "monotoneX (default)", curve: curveMonotoneX },
  { key: "basis", label: "basis", curve: curveBasis },
  { key: "catmullRom", label: "catmullRom", curve: curveCatmullRom },
  { key: "linear", label: "linear (no drift)", curve: curveLinear },
  { key: "step", label: "step", curve: curveStep },
] as const;

const SERIES_COLORS = [
  "#ef4444",
  "#3b82f6",
  "#22c55e",
  "#eab308",
  "#a855f7",
  "#ec4899",
  "#14b8a6",
  "#f97316",
];

type Row = Record<string, unknown>;

/** Wiggly random-walk multi-series data (longer/curvier path = costlier geometry). */
function makeLineData(points: number, series: number): Row[] {
  const start = new Date("2024-01-01").getTime();
  const day = 86_400_000;
  const levels = Array.from(
    { length: series },
    () => 200 + Math.random() * 200
  );
  const rows: Row[] = [];
  for (let i = 0; i < points; i++) {
    const row: Row = { date: new Date(start + i * day) };
    for (let s = 0; s < series; s++) {
      levels[s] = Math.max(20, levels[s] + (Math.random() - 0.5) * 60);
      row[`s${s}`] = Math.round(levels[s]);
    }
    rows.push(row);
  }
  return rows;
}

/**
 * Rough, high-frequency single series. The drift is the CUMULATIVE gap between
 * the spline's true arc length and the straight-chord sum, so it compounds with
 * point count and roughness: each jagged segment adds (arc - chord) excess that
 * pushes the chord-based dash offset further left of the real curve position.
 * Smooth low-frequency data hides this (arc ~= chord); rough dense data exposes it.
 * Deterministic (seeded) so the curve is identical on every load.
 */
function makeAreaData(points: number): Row[] {
  const start = new Date("2024-01-01").getTime();
  const day = 86_400_000;
  return Array.from({ length: points }, (_, i) => {
    const noise = (((Math.sin(i * 127.1 + 311.7) * 43_758.545) % 1) + 1) % 1;
    const rough =
      Math.sin(i * 0.25) * 110 + // slow swell
      Math.sin(i * 0.8) * 55 + // mid wiggle
      Math.sin(i * 1.9) * 30 + // gentle fast wiggle
      (noise - 0.5) * 38; // light roughness
    return {
      date: new Date(start + i * day),
      value: Math.round(320 + rough),
    };
  });
}

/** Wrap getPointAtLength to count synchronous geometry calls + accumulate time. */
function useGeometryInstrumentation() {
  const ref = useRef({ calls: 0, totalMs: 0 });
  useEffect(() => {
    const proto = SVGGeometryElement.prototype as unknown as {
      getPointAtLength: (this: SVGGeometryElement, len: number) => DOMPoint;
    };
    const original = proto.getPointAtLength;
    proto.getPointAtLength = function patched(this: SVGGeometryElement, len) {
      const t0 = performance.now();
      const result = original.call(this, len);
      ref.current.calls += 1;
      ref.current.totalMs += performance.now() - t0;
      return result;
    };
    return () => {
      proto.getPointAtLength = original;
    };
  }, []);
  return ref;
}

export default function ReproPage() {
  const statsRef = useGeometryInstrumentation();
  const [series, setSeries] = useState(8);
  const [points, setPoints] = useState(365);

  // Live readout: total calls, calls/sec (last window), avg ms/call, and FPS.
  const [readout, setReadout] = useState({
    calls: 0,
    callsPerSec: 0,
    avgMs: 0,
    fps: 0,
  });

  useEffect(() => {
    let prevCalls = 0;
    let prevTime = performance.now();
    let frames = 0;
    let lastFpsTime = performance.now();
    let fps = 0;
    let raf = 0;
    const loop = () => {
      frames += 1;
      const now = performance.now();
      if (now - lastFpsTime >= 500) {
        fps = Math.round((frames * 1000) / (now - lastFpsTime));
        frames = 0;
        lastFpsTime = now;
      }
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);

    const interval = setInterval(() => {
      const { calls, totalMs } = statsRef.current;
      const now = performance.now();
      const callsPerSec = Math.round(
        ((calls - prevCalls) * 1000) / (now - prevTime)
      );
      prevCalls = calls;
      prevTime = now;
      setReadout({
        calls,
        callsPerSec,
        avgMs: calls > 0 ? totalMs / calls : 0,
        fps,
      });
    }, 250);

    return () => {
      cancelAnimationFrame(raf);
      clearInterval(interval);
    };
  }, [statsRef]);

  const [areaPoints, setAreaPoints] = useState(150);
  const [areaCurveKey, setAreaCurveKey] =
    useState<(typeof CURVES)[number]["key"]>("natural");
  const areaCurve =
    CURVES.find((c) => c.key === areaCurveKey)?.curve ?? curveNatural;

  const lineData = useMemo(
    () => makeLineData(points, series),
    [points, series]
  );
  const areaData = useMemo(() => makeAreaData(areaPoints), [areaPoints]);

  const reset = () => {
    statsRef.current.calls = 0;
    statsRef.current.totalMs = 0;
  };

  return (
    <main className="mx-auto max-w-5xl space-y-12 p-8 font-mono text-sm">
      <header className="space-y-1">
        <h1 className="font-bold text-lg">hover-highlight bug repro</h1>
        <p className="text-muted-foreground">
          Bug B = line perf (getPointAtLength storm). Bug A = area drift (chord
          vs arc length). Wait ~1.2s for the enter animation before hovering.
        </p>
      </header>

      {/* Fixed instrumentation overlay */}
      <div className="fixed top-4 right-4 z-50 rounded-lg border bg-background/95 p-4 shadow-lg backdrop-blur">
        <div className="mb-2 font-bold">getPointAtLength</div>
        <dl className="grid grid-cols-[auto_auto] gap-x-4 gap-y-1 tabular-nums">
          <dt>total calls</dt>
          <dd className="text-right">{readout.calls.toLocaleString()}</dd>
          <dt>calls / sec</dt>
          <dd
            className="text-right"
            style={{ color: readout.callsPerSec > 0 ? "#ef4444" : undefined }}
          >
            {readout.callsPerSec.toLocaleString()}
          </dd>
          <dt>avg ms / call</dt>
          <dd className="text-right">{readout.avgMs.toFixed(3)}</dd>
          <dt>FPS</dt>
          <dd
            className="text-right"
            style={{ color: readout.fps < 50 ? "#ef4444" : "#22c55e" }}
          >
            {readout.fps}
          </dd>
        </dl>
        <button
          className="mt-3 w-full rounded border px-2 py-1 hover:bg-muted"
          onClick={reset}
          type="button"
        >
          reset counters
        </button>
      </div>

      {/* ---- Bug B: Line perf ---- */}
      <section className="space-y-3">
        <h2 className="font-bold">
          Bug B — Line: getPointAtLength storm on hover
        </h2>
        <div className="flex flex-wrap items-center gap-2">
          <span>series:</span>
          {[1, 2, 4, 8].map((n) => (
            <button
              className="rounded border px-2 py-1 data-[active=true]:bg-foreground data-[active=true]:text-background"
              data-active={series === n}
              key={n}
              onClick={() => {
                setSeries(n);
                reset();
              }}
              type="button"
            >
              {n}
            </button>
          ))}
          <span className="ml-4">points:</span>
          {[90, 365, 1000].map((n) => (
            <button
              className="rounded border px-2 py-1 data-[active=true]:bg-foreground data-[active=true]:text-background"
              data-active={points === n}
              key={n}
              onClick={() => {
                setPoints(n);
                reset();
              }}
              type="button"
            >
              {n}
            </button>
          ))}
        </div>
        <div
          className="rounded-lg border p-4"
          id="line-repro"
          style={{ height: 420 }}
        >
          <LineChart
            data={lineData}
            margin={{ top: 16, right: 24, bottom: 32, left: 40 }}
          >
            <Grid horizontal />
            <YAxis />
            <XAxis />
            {Array.from({ length: series }, (_, s) => `s${s}`).map(
              (dataKey, s) => (
                <Line
                  dataKey={dataKey}
                  key={dataKey}
                  stroke={SERIES_COLORS[s % SERIES_COLORS.length]}
                  strokeWidth={2}
                />
              )
            )}
            <ChartTooltip />
          </LineChart>
        </div>
        <p className="text-muted-foreground text-xs">
          Hover and sweep the cursor horizontally. Each mousemove fires ~26
          getPointAtLength calls per line (2 binary searches). Watch calls/sec
          climb with series count and FPS drop.
        </p>
      </section>

      {/* ---- Bug A: Area drift ---- */}
      <section className="space-y-3">
        <h2 className="font-bold">
          Bug A — Area: highlight drifts left of the dot (curve-dependent)
        </h2>
        <div className="flex flex-wrap items-center gap-2">
          <span>points:</span>
          {[40, 150, 400].map((n) => (
            <button
              className="rounded border px-2 py-1 data-[active=true]:bg-foreground data-[active=true]:text-background"
              data-active={areaPoints === n}
              key={n}
              onClick={() => setAreaPoints(n)}
              type="button"
            >
              {n}
            </button>
          ))}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <span>curve:</span>
          {CURVES.map((c) => (
            <button
              className="rounded border px-2 py-1 data-[active=true]:bg-foreground data-[active=true]:text-background"
              data-active={areaCurveKey === c.key}
              key={c.key}
              onClick={() => setAreaCurveKey(c.key)}
              type="button"
            >
              {c.label}
            </button>
          ))}
        </div>
        <div
          className="rounded-lg border p-4"
          id="area-repro"
          style={{ height: 420 }}
        >
          <AreaChart
            data={areaData}
            margin={{ top: 16, right: 24, bottom: 32, left: 40 }}
          >
            <Grid horizontal />
            <YAxis />
            <XAxis />
            <Area
              curve={areaCurve}
              dataKey="value"
              fillOpacity={0.25}
              strokeWidth={2.5}
            />
            <ChartTooltip />
          </AreaChart>
        </div>
        <p className="text-muted-foreground text-xs">
          Hover and HOLD (let the spring settle). At rest the bright highlight
          segment still sits LEFT of the tooltip dot, and the gap GROWS the
          further right you are — spring lag would be uniform, so a gap that
          compounds toward the right edge is the chord-vs-arc drift. More /
          rougher points make it worse.
        </p>
      </section>
    </main>
  );
}
