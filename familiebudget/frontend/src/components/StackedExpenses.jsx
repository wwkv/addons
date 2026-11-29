import { MONTH_NAMES } from '../utils/comparison.js';
import { fmt, fmt0 } from '../utils/formatters.js';

/*
 * What makes a month expensive — spending stacked by category.
 *
 * The bars share one scale, so the tallest month is the most expensive month
 * and heights can be compared directly. Bands keep their order and colour
 * across the whole window (categoryMonthly ranks over the window, not per
 * month), because a stack that reshuffles between bars cannot be read as a
 * trend — which is the only reason to stack rather than draw small multiples.
 *
 * Six categories plus a collected tail. Past roughly seven bands the colours
 * stop being tellable apart and the legend becomes a lookup table.
 */

const W = 600;
const H = 170;
const PAD_T = 8;
const PAD_B = 4;

export default function StackedExpenses({ data }) {
  const months = (data && data.months) || [];
  const series = (data && data.series) || [];
  if (!months.length || !series.length) return null;

  const max = Math.max(...months.map(m => m.total), 1);
  const plotH = H - PAD_T - PAD_B;
  const slot = W / months.length;
  const barW = Math.max(2, Math.min(slot * 0.66, 38));
  const every = months.length > 30 ? 3 : months.length > 18 ? 2 : 1;

  return (
    <div>
      <div style={{ position: 'relative', height: H }}>
        <svg viewBox={`0 0 ${W} ${H}`} width="100%" height={H} preserveAspectRatio="none" style={{ display: 'block', overflow: 'visible' }}>
          {months.map((m, i) => {
            const x = i * slot + slot / 2 - barW / 2;
            let y = H - PAD_B;
            return (
              <g key={m.key} opacity={m.partial ? 0.45 : 1}>
                {series.map(s => {
                  const v = m.parts[s.id] || 0;
                  if (v <= 0) return null;
                  const h = (v / max) * plotH;
                  y -= h;
                  return (
                    <rect key={s.id} x={x} y={y} width={barW} height={h} fill={s.color}>
                      <title>{`${MONTH_NAMES[Number(m.key.slice(5, 7)) - 1]} ${m.key.slice(0, 4)} — ${s.name}: ${fmt(v)}`}</title>
                    </rect>
                  );
                })}
              </g>
            );
          })}
        </svg>

        {/* Scale in HTML: the SVG is stretched horizontally, which would
            distort any glyphs drawn inside it. */}
        <div style={{ position: 'absolute', inset: 0, pointerEvents: 'none' }}>
          <div style={{ position: 'absolute', left: 0, top: 0, fontSize: 9, fontFamily: 'var(--font-mono)', color: 'var(--muted)', background: 'var(--card)', paddingRight: 4 }}>{fmt0(max)}</div>
        </div>
      </div>

      <div style={{ display: 'flex', marginTop: 3 }}>
        {months.map((m, i) => (
          <div key={m.key} style={{ flex: '1 1 0', minWidth: 0, textAlign: 'center', fontSize: 8.5, color: m.partial ? 'var(--accent)' : 'var(--muted)', whiteSpace: 'nowrap', overflow: 'hidden' }}>
            {i % every === 0 ? MONTH_NAMES[Number(m.key.slice(5, 7)) - 1] : ''}
          </div>
        ))}
      </div>

      <div style={{ display: 'flex', flexWrap: 'wrap', gap: '4px 14px', marginTop: 9 }}>
        {series.map(s => (
          <span key={s.id} style={{ display: 'inline-flex', alignItems: 'center', gap: 5, fontSize: 10, color: 'var(--muted)' }}>
            <span style={{ width: 9, height: 9, borderRadius: 2, background: s.color, flexShrink: 0 }} />
            {s.name}
          </span>
        ))}
      </div>

      {/* A band cannot have negative height, so a category refunded more than
          it was spent in one month drops out of that stack. It is rare, and
          saying so is cheaper than letting the bar quietly disagree with the
          expense bars above. */}
      {months.some(m => Math.abs(m.total - m.net) > 0.5) && (
        <div style={{ fontSize: 10, color: 'var(--muted)', marginTop: 7, lineHeight: 1.5 }}>
          In {months.filter(m => Math.abs(m.total - m.net) > 0.5).length === 1 ? 'één maand' : 'enkele maanden'} kreeg
          een categorie meer terug dan er werd uitgegeven. Zo'n categorie kan niet als staafje getekend worden en staat
          hier dus niet in — de netto uitgaven in de grafiek hierboven kloppen wel.
        </div>
      )}
    </div>
  );
}
