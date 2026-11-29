import { useMemo, useRef, useState, useCallback } from 'react';
import { fmt, fmt0, fD } from '../utils/formatters.js';

/*
 * The account balance, every step of it.
 *
 * A STEP line, not a smooth one. A balance does not drift between
 * transactions — it sits still and then jumps — so interpolating between two
 * points would draw money that was never there. Same reason the mark is not a
 * candlestick: the open and close of a bank balance carry no decision value,
 * while the LOW does (how close the account came to empty), and that is
 * marked separately.
 *
 * The x axis is time, not transaction number. A fortnight of silence has to
 * look like a fortnight of silence, or a quiet August reads as busy as a
 * heavy December.
 *
 * The y axis deliberately does NOT start at zero: a balance living between
 * €8.000 and €9.000 would otherwise be a flat line in an empty box. The range
 * is stated in the corner instead, and the zero line is drawn only when it
 * genuinely falls inside the window — the same honesty NetTrendChart applies
 * by filling its area to zero rather than to the bottom of the box.
 */

const W = 600;
const H = 190;
const PAD_T = 12;
const PAD_B = 12;

export default function BalanceChart({ points, relative = false, forecast = null, extra = [] }) {
  const [hover, setHover] = useState(null);
  const wrapRef = useRef(null);

  const geo = useMemo(() => {
    const real = points || [];
    if (real.length === 0) return null;
    /* The projection and any extra accounts share the axes but never the
       statistics. They are folded in for SCALING and drawing only — `pts`
       below stays the current account, so the lowest point, the movement
       count and the headline figure remain facts about the account this
       chart is named after. */
    const fc = (forecast && forecast.points) || [];
    const others = (extra || []).filter(s => s && s.points && s.points.length);
    const pts = real;
    const all = [...real, ...fc, ...others.flatMap(s => s.points)]
      .sort((a, b) => a.date.localeCompare(b.date));

    const times = pts.map(p => Date.parse(`${p.date}T00:00:00Z`));
    const allTimes = all.map(p => Date.parse(`${p.date}T00:00:00Z`));
    const t0 = allTimes[0];
    const t1 = allTimes[allTimes.length - 1];
    const dt = t1 - t0;

    const vals = pts.map(p => p.balance);
    const allVals = all.map(p => p.balance);
    const lo = Math.min(...vals);
    const hi = Math.max(...vals);
    // The y range has to hold the projection too, or a forecast dipping below
    // zero would be drawn off the bottom of the box and look like nothing.
    const yLo = Math.min(...allVals);
    const yHi = Math.max(...allVals);
    const spread = (yHi - yLo) || Math.max(Math.abs(yHi), 1);
    const yMax = yHi + spread * 0.08;
    const yMin = yLo - spread * 0.08;
    const range = (yMax - yMin) || 1;

    const plotH = H - PAD_T - PAD_B;
    const yOf = (v) => PAD_T + (1 - (v - yMin) / range) * plotH;
    // A single day of data has no time span to spread over, so it is drawn in
    // the middle rather than divided by zero.
    const xAt = (ms) => (dt <= 0 ? W / 2 : ((ms - t0) / dt) * W);
    const xOf = (i) => xAt(times[i]);

    // One path string rather than a node per transaction: a couple of thousand
    // SVG elements is what makes a chart like this feel slow.
    let d = `M${xOf(0)},${yOf(vals[0])}`;
    for (let i = 1; i < pts.length; i++) {
      d += ` L${xOf(i)},${yOf(vals[i - 1])} L${xOf(i)},${yOf(vals[i])}`;
    }

    const zeroIn = yMin < 0 && yMax > 0;
    const zeroY = yOf(0);

    let minI = 0;
    for (let i = 1; i < pts.length; i++) if (vals[i] < vals[minI]) minI = i;

    const area = zeroIn
      ? `${d} L${xOf(pts.length - 1)},${zeroY} L${xOf(0)},${zeroY} Z`
      : null;

    /* The projection continues from the last real point, as a smooth line
       rather than steps: these are month-end estimates, and drawing them as
       steps would claim to know the day each future bill lands. */
    let fd = null;
    if (fc.length) {
      const last = pts[pts.length - 1];
      const seq = [`M${xAt(times[times.length - 1])},${yOf(last.balance)}`];
      for (const p of fc) seq.push(`L${xAt(Date.parse(`${p.date}T00:00:00Z`))},${yOf(p.balance)}`);
      fd = seq.join(' ');
    }

    /* Each extra account as its own step path, on the shared scale. Same
       staircase semantics: a savings balance also sits still and then jumps,
       and transfers between the two accounts are sparse enough that a smooth
       line would imply daily movement that never happened. */
    const extraPaths = others.map(s => {
      const st = s.points.map(p => Date.parse(`${p.date}T00:00:00Z`));
      let q = `M${xAt(st[0])},${yOf(s.points[0].balance)}`;
      for (let i = 1; i < s.points.length; i++) {
        q += ` L${xAt(st[i])},${yOf(s.points[i - 1].balance)} L${xAt(st[i])},${yOf(s.points[i].balance)}`;
      }
      /* Carried flat to the last MEASURED date, not to the right edge. The
         balance does still hold after the final transfer, so stopping at the
         transfer itself would read as the account ceasing to exist — but
         with a forecast on, the right edge is months into the future, and a
         solid undashed line out there asserts a measured savings balance for
         dates that have not happened. Worse with the total on: it would sit
         flat across the horizon while the zichtrekening forecast dips, the
         two contradicting each other. */
      const lastMeasured = xAt(times[times.length - 1]);
      const endX = xAt(st[st.length - 1]);
      if (lastMeasured > endX) q += ` L${lastMeasured},${yOf(s.points[s.points.length - 1].balance)}`;
      return { ...s, d: q };
    });

    return { pts, fc, others: extraPaths, times, t0, t1, dt, lo, hi, yOf, xOf, xAt, d, fd, area, zeroIn, zeroY, minI };
  }, [points, forecast, extra]);

  const onMove = useCallback((e) => {
    const el = wrapRef.current;
    if (!el || !geo) return;
    /* getBoundingClientRect() and e.clientX live in the same coordinate space,
       so this ratio stays correct under the app's A+/A− CSS zoom — the trap
       HoverTip, CatPicker and ContextMenu all had to be fixed for. */
    const r = el.getBoundingClientRect();
    if (r.width <= 0) return;
    const frac = Math.min(1, Math.max(0, (e.clientX - r.left) / r.width));
    const target = geo.t0 + frac * (geo.dt || 0);

    // Nearest point in time, by binary search — mousemove fires often enough
    // that scanning a few thousand points per event is worth avoiding.
    let lo = 0, hi = geo.times.length - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (geo.times[mid] < target) lo = mid + 1; else hi = mid;
    }
    let idx = lo;
    if (idx > 0 && Math.abs(geo.times[idx - 1] - target) <= Math.abs(geo.times[idx] - target)) idx -= 1;
    setHover(idx);
  }, [geo]);

  if (!geo) {
    return (
      <div style={{ fontSize: 11, color: 'var(--muted)', padding: '18px 0' }}>
        Geen transacties in dit venster.
      </div>
    );
  }

  const { pts, fc, others, yOf, xOf, xAt, d, fd, area, zeroIn, zeroY, minI } = geo;
  const last = pts[pts.length - 1];
  const hp = hover !== null && pts[hover] ? pts[hover] : null;
  const pctX = (x) => `${(x / W) * 100}%`;
  const pctY = (y) => `${(y / H) * 100}%`;

  const dot = (x, y, color, size = 7) => ({
    position: 'absolute', left: pctX(x), top: pctY(y),
    width: size, height: size, marginLeft: -size / 2, marginTop: -size / 2,
    borderRadius: '50%', background: color,
    border: '2px solid var(--card)', boxSizing: 'content-box',
    pointerEvents: 'none',
  });

  return (
    <div>
      <div
        ref={wrapRef}
        onMouseMove={onMove}
        onMouseLeave={() => setHover(null)}
        style={{ position: 'relative', height: H, cursor: 'crosshair' }}
      >
        <svg viewBox={`0 0 ${W} ${H}`} width="100%" height={H} preserveAspectRatio="none" style={{ display: 'block', overflow: 'visible' }}>
          {area && <path d={area} fill="var(--accent)" opacity="0.12" />}

          {zeroIn && (
            <line
              x1="0" x2={W} y1={zeroY} y2={zeroY}
              stroke="var(--danger)" strokeWidth="1.5" opacity="0.7"
              vectorEffect="non-scaling-stroke"
            />
          )}

          {/* Other accounts first, so the current account — the one this
              chart is about — is never hidden underneath them. */}
          {others.map(s => (
            <path
              key={s.id} d={s.d} fill="none" stroke={s.color} strokeWidth="1.6"
              opacity="0.9" strokeLinejoin="round" vectorEffect="non-scaling-stroke"
            />
          ))}

          {/* Dashed, and drawn under the real line so the measured series
              always wins where they overlap. */}
          {fd && (
            <path
              d={fd}
              fill="none" stroke="var(--accent)" strokeWidth="1.6"
              strokeDasharray="5 4" opacity="0.75"
              strokeLinejoin="round" vectorEffect="non-scaling-stroke"
            />
          )}

          <path
            d={d}
            fill="none" stroke="var(--accent)" strokeWidth="1.8"
            strokeLinejoin="round" vectorEffect="non-scaling-stroke"
          />

          {hp && (
            <line
              x1={xOf(hover)} x2={xOf(hover)} y1={PAD_T} y2={H - PAD_B}
              stroke="var(--muted)" strokeWidth="1" strokeDasharray="3 3"
              opacity="0.8" vectorEffect="non-scaling-stroke"
            />
          )}
        </svg>

        {/* Dots live in HTML: under preserveAspectRatio="none" an SVG circle is
            stretched into an ellipse. Percentage positioning tracks the same
            stretch, so they stay on the line. */}
        <div style={{ position: 'absolute', inset: 0, pointerEvents: 'none' }}>
          <div style={dot(xOf(minI), yOf(pts[minI].balance), 'var(--danger)', 6)} title="laagste punt" />
          <div style={dot(xOf(pts.length - 1), yOf(last.balance), 'var(--accent)')} />
          {/* Where the projection expects the account to be at its lowest —
              the one point on a forecast worth marking. */}
          {forecast && forecast.lowest && (
            <div
              style={{
                ...dot(xAt(Date.parse(`${forecast.lowest.date}T00:00:00Z`)), yOf(forecast.lowest.balance),
                  forecast.lowest.balance < 0 ? 'var(--danger)' : 'var(--muted)', 5),
                opacity: 0.85,
              }}
              title={`verwacht laagste punt: ${forecast.lowest.date}`}
            />
          )}
          {hp && <div style={dot(xOf(hover), yOf(hp.balance), 'var(--text)', 5)} />}
        </div>
      </div>

      {/* Readout. Pinned under the chart rather than floating over it, so it
          cannot cover the line you are pointing at. */}
      <div style={{ display: 'flex', alignItems: 'baseline', gap: 10, flexWrap: 'wrap', marginTop: 6, fontSize: 10.5, color: 'var(--muted)', minHeight: 30 }}>
        {hp ? (
          <>
            <span style={{ fontFamily: 'var(--font-mono)', fontSize: 13, fontWeight: 600, color: 'var(--text)' }}>
              {relative && hp.balance >= 0 ? '+' : ''}{fmt(hp.balance)}
            </span>
            <span>{fD(hp.date)}</span>
            <span style={{ color: hp.amount < 0 ? 'var(--red)' : 'var(--green)', fontFamily: 'var(--font-mono)' }}>{fmt(hp.amount)}</span>
            <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', maxWidth: 200 }}>{hp.counterparty}</span>
            {!hp.stored && <span style={{ opacity: 0.65 }}>· saldo afgeleid</span>}
            {/* What the other accounts held at that same moment — the whole
                reason for drawing them together. The value is the last point
                at or before the hovered date, because a step series holds its
                level until the next movement. */}
            {others.map(s => {
              let v = null;
              for (const p of s.points) { if (p.date <= hp.date) v = p.balance; else break; }
              if (v === null) return null;
              return (
                <span key={s.id} style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                  <span style={{ width: 8, height: 8, borderRadius: 2, background: s.color, flexShrink: 0 }} />
                  <span style={{ fontFamily: 'var(--font-mono)' }}>{fmt0(v)}</span>
                </span>
              );
            })}
          </>
        ) : (
          <>
            <span style={{ fontFamily: 'var(--font-mono)', fontSize: 13, fontWeight: 600, color: 'var(--text)' }}>
              {relative && last.balance >= 0 ? '+' : ''}{fmt(last.balance)}
            </span>
            <span>op {fD(last.date)}</span>
            <span style={{ marginLeft: 'auto', fontFamily: 'var(--font-mono)' }}>
              laagst {fmt0(geo.lo)} · hoogst {fmt0(geo.hi)} · {pts.length} bewegingen
            </span>
          </>
        )}
      </div>

      {others.length > 0 && (
        <div style={{ display: 'flex', gap: 14, flexWrap: 'wrap', fontSize: 10, color: 'var(--muted)', marginTop: 2 }}>
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
            <span style={{ width: 12, height: 2, borderRadius: 2, background: 'var(--accent)' }} />Zichtrekening
          </span>
          {others.map(s => (
            <span key={s.id} style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
              <span style={{ width: 12, height: 2, borderRadius: 2, background: s.color }} />{s.label}
            </span>
          ))}
        </div>
      )}
    </div>
  );
}
