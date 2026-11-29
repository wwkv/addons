import { MONTH_NAMES } from '../utils/comparison.js';
import { fmt, fmt0 } from '../utils/formatters.js';

/*
 * Income and spending per month, with the net running through them.
 *
 * Diverging bars rather than two lines: income up from the zero axis, spending
 * down from it, so the GAP between them is the net and you read it as a length
 * instead of decoding two overlapping wiggles. Both halves share one
 * euro-per-pixel scale — the same decision SpendingBreakdown documents — which
 * is what makes a month that outspent its income visibly longer below the axis.
 * Drawing each half to its own 100% would hide precisely that.
 *
 * Colour follows the house rule: --green for money in, --danger for money out,
 * and the net line is --accent rather than green/red, because in this app
 * green and red mean "positive amount" and "negative amount", and a net line
 * crosses between the two.
 */

const W = 600;
const H = 150;
const PAD_T = 8;
const PAD_B = 6;

export default function FlowChart({ rows, rollingIncome, rollingExpense, rollingLabel }) {
  const shown = (rows || []).filter(Boolean);
  if (shown.length === 0) return null;

  const maxInc = Math.max(...shown.map(r => r.inc), 0);
  const maxExp = Math.max(...shown.map(r => r.exp), 0);
  const span = maxInc + maxExp;
  if (span <= 0) return null;

  const plotH = H - PAD_T - PAD_B;
  const unit = plotH / span;                       // one scale for both halves
  const zeroY = PAD_T + maxInc * unit;
  const yOf = (v) => zeroY - v * unit;

  const slot = W / shown.length;
  // A hair of air between months, but never so thin that a single-month view
  // draws a sliver.
  const barW = Math.max(2, Math.min(slot * 0.62, 34));
  const xMid = (i) => i * slot + slot / 2;

  const netPts = shown.map((r, i) => `${xMid(i)},${yOf(r.net)}`).join(' ');

  /* The trailing means arrive with gaps — null until enough months exist, and
     null on the partial month — so they are drawn as separate runs rather
     than one polyline. Bridging a gap would invent an average for a month
     that does not have one. */
  const runs = (vals, sign) => {
    if (!vals) return [];
    const out = [];
    let cur = [];
    vals.forEach((v, i) => {
      if (v === null || v === undefined) { if (cur.length > 1) out.push(cur); cur = []; return; }
      cur.push(`${xMid(i)},${yOf(sign * v)}`);
    });
    if (cur.length > 1) out.push(cur);
    return out.map(p => p.join(' '));
  };
  const incRuns = runs(rollingIncome, 1);
  const expRuns = runs(rollingExpense, -1);

  /* Label density. Twelve months fit; three years do not, so past ~18 we label
     every other month and past ~30 every third. Keyed on the count rather than
     on pixel width, which is not knowable from here. */
  const every = shown.length > 30 ? 3 : shown.length > 18 ? 2 : 1;

  return (
    <div style={{ position: 'relative' }}>
      <div style={{ position: 'relative', height: H }}>
      <svg viewBox={`0 0 ${W} ${H}`} width="100%" height={H} preserveAspectRatio="none" style={{ display: 'block', overflow: 'visible' }}>
        {shown.map((r, i) => {
          const x = xMid(i) - barW / 2;
          const incH = r.inc > 0 ? Math.max(r.inc * unit, 0.6) : 0;
          const expH = r.exp > 0 ? Math.max(r.exp * unit, 0.6) : 0;
          const dim = r.partial ? 0.42 : 0.9;
          return (
            <g key={r.key}>
              <rect x={x} y={zeroY - incH} width={barW} height={incH} fill="var(--green)" opacity={dim}>
                <title>{`${MONTH_NAMES[r.monthIdx]} ${r.year} — in ${fmt(r.inc)}`}</title>
              </rect>
              <rect x={x} y={zeroY} width={barW} height={expH} fill="var(--danger)" opacity={dim}>
                <title>{`${MONTH_NAMES[r.monthIdx]} ${r.year} — uit ${fmt(r.exp)}`}</title>
              </rect>
              {/* The running month is incomplete, so its bars are dimmed and
                  outlined rather than silently read as a quiet month. */}
              {r.partial && (
                <rect
                  x={x} y={zeroY - incH} width={barW} height={incH + expH}
                  fill="none" stroke="var(--muted)" strokeWidth="1"
                  strokeDasharray="3 2" vectorEffect="non-scaling-stroke"
                />
              )}
            </g>
          );
        })}

        <line
          x1="0" x2={W} y1={zeroY} y2={zeroY}
          stroke="var(--muted)" strokeWidth="1.5" opacity="0.65"
          vectorEffect="non-scaling-stroke"
        />

        {/* Trailing means, riding the tips of the bars they describe. Dashed
            and thin: they are a reading of the bars, not another measurement
            competing with them. */}
        {incRuns.map((p, i) => (
          <polyline key={`ri${i}`} points={p} fill="none" stroke="var(--green)" strokeWidth="1.5"
            strokeDasharray="4 3" strokeLinecap="round" vectorEffect="non-scaling-stroke" />
        ))}
        {expRuns.map((p, i) => (
          <polyline key={`re${i}`} points={p} fill="none" stroke="var(--danger)" strokeWidth="1.5"
            strokeDasharray="4 3" strokeLinecap="round" vectorEffect="non-scaling-stroke" />
        ))}

        <polyline
          points={netPts}
          fill="none" stroke="var(--accent)" strokeWidth="2"
          strokeLinecap="round" strokeLinejoin="round"
          vectorEffect="non-scaling-stroke"
        />
      </svg>

      {/* Scale, in HTML over the plot. Without it the bars have no magnitude
          at all unless you hover one, which is no use on a touch screen.
          Only the two extremes are labelled — a full axis would clutter a
          chart whose point is the shape. */}
      <div style={{ position: 'absolute', inset: 0, pointerEvents: 'none' }}>
        <div style={{ position: 'absolute', left: 0, top: 0, fontSize: 9, fontFamily: 'var(--font-mono)', color: 'var(--green)', background: 'var(--card)', paddingRight: 4 }}>{fmt0(maxInc)}</div>
        <div style={{ position: 'absolute', left: 0, bottom: 0, fontSize: 9, fontFamily: 'var(--font-mono)', color: 'var(--danger)', background: 'var(--card)', paddingRight: 4 }}>{fmt0(-maxExp)}</div>
        <div style={{ position: 'absolute', left: 0, top: `${(zeroY / H) * 100}%`, transform: 'translateY(-50%)', fontSize: 9, fontFamily: 'var(--font-mono)', color: 'var(--muted)', background: 'var(--card)', paddingRight: 4 }}>€0</div>
      </div>
      </div>

      {/* Labels in HTML, not SVG text: the SVG is stretched horizontally and
          would distort any glyphs inside it (NetTrendChart does the same). */}
      <div style={{ display: 'flex', marginTop: 3 }}>
        {shown.map((r, i) => (
          <div
            key={r.key}
            style={{
              flex: '1 1 0', minWidth: 0, textAlign: 'center', fontSize: 8.5,
              color: r.partial ? 'var(--accent)' : 'var(--muted)',
              whiteSpace: 'nowrap', overflow: 'hidden',
            }}
          >
            {i % every === 0 ? MONTH_NAMES[r.monthIdx] : ''}
            {i % every === 0 && r.monthIdx === 0 ? <span style={{ opacity: 0.6 }}> {String(r.year).slice(2)}</span> : null}
          </div>
        ))}
      </div>

      <div style={{ display: 'flex', gap: 14, flexWrap: 'wrap', marginTop: 8, fontSize: 10, color: 'var(--muted)' }}>
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
          <span style={{ width: 9, height: 9, borderRadius: 2, background: 'var(--green)' }} />Inkomsten
        </span>
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
          <span style={{ width: 9, height: 9, borderRadius: 2, background: 'var(--danger)' }} />Uitgaven
        </span>
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
          <span style={{ width: 12, height: 2, borderRadius: 2, background: 'var(--accent)' }} />Netto
        </span>
        {rollingLabel && (incRuns.length > 0 || expRuns.length > 0) && (
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
            <span style={{ width: 12, height: 0, borderTop: '1.5px dashed var(--muted)' }} />{rollingLabel}
          </span>
        )}
        <span style={{ marginLeft: 'auto', fontFamily: 'var(--font-mono)' }}>
          {shown.length} {shown.length === 1 ? 'maand' : 'maanden'}
        </span>
      </div>
    </div>
  );
}
