import { fmt0 } from '../utils/formatters.js';

/*
 * Why the net changed, as a waterfall.
 *
 * Laid out HORIZONTALLY, one row per contribution. Category names are long
 * ("Boodschappen & Huishouden"), and a vertical waterfall would either clip
 * them or turn them on their side; rows give every bar a full-width label and
 * a figure that lines up with its neighbours.
 *
 * Built from HTML rather than SVG for the same reason the other charts put
 * their labels in HTML: there is no curve here, only rectangles and text, and
 * percentage widths survive the app's CSS zoom without any of the
 * non-uniform-scaling care an <svg> needs.
 *
 * GREEN AND RED ARE CORRECT HERE, unlike in ComparePanel. There the rule is
 * that a delta breaks the green/red mapping, because "spending €143 more" is a
 * positive number you want to read as a warning. In this chart every bar is
 * already signed by its effect on the net: a bar worth +€200 genuinely adds
 * €200 to what you keep, so the usual meaning holds.
 */
export default function BridgeChart({ bridge }) {
  if (!bridge || !bridge.steps.length) return null;

  const { startNet, endNet, steps } = bridge;

  // The cumulative path, so each bar can float between where it starts and
  // where it leaves the running total.
  const cum = [startNet];
  for (const s of steps) cum.push(cum[cum.length - 1] + s.delta);

  const lo = Math.min(0, ...cum);
  const hi = Math.max(0, ...cum);
  const span = (hi - lo) || 1;
  const pct = (v) => ((v - lo) / span) * 100;

  const Row = ({ label, left, width, color, value, bold, note }) => (
    <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 3 }}>
      <div
        style={{
          flex: '0 0 42%', minWidth: 0, fontSize: 10.5, color: 'var(--text)',
          overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
          fontWeight: bold ? 700 : 400,
        }}
        title={label}
      >
        {label}
        {note && <span style={{ color: 'var(--muted)', fontWeight: 400 }}> {note}</span>}
      </div>
      <div style={{ flex: 1, position: 'relative', height: 15, background: 'var(--bg)', borderRadius: 3 }}>
        {/* The zero line, so a bar that crosses it is visibly doing so. */}
        <div style={{ position: 'absolute', left: `${pct(0)}%`, top: -1, bottom: -1, width: 1, background: 'var(--muted)', opacity: 0.45 }} />
        <div style={{
          position: 'absolute', left: `${left}%`, width: `${Math.max(width, 0.4)}%`,
          top: 2, bottom: 2, background: color, borderRadius: 2,
        }} />
      </div>
      <div style={{
        flex: '0 0 76px', textAlign: 'right', fontFamily: 'var(--font-mono)', fontSize: 10,
        color: bold ? 'var(--text)' : 'var(--muted)', fontWeight: bold ? 700 : 400,
      }}>{value}</div>
    </div>
  );

  return (
    <div>
      <Row
        label="Netto toen" bold note="per maand"
        left={pct(Math.min(0, startNet))} width={Math.abs(pct(startNet) - pct(0))}
        color="var(--neutral)" value={fmt0(startNet)}
      />

      {steps.map((s, i) => {
        const a = cum[i], b = cum[i + 1];
        const up = s.delta > 0;
        return (
          <Row
            key={s.key}
            label={s.label}
            left={pct(Math.min(a, b))}
            width={Math.abs(pct(b) - pct(a))}
            color={up ? 'var(--green)' : 'var(--danger)'}
            value={`${up ? '+' : '−'}€${Math.abs(Math.round(s.delta)).toLocaleString('nl-BE')}`}
          />
        );
      })}

      <Row
        label="Netto nu" bold note="per maand"
        left={pct(Math.min(0, endNet))} width={Math.abs(pct(endNet) - pct(0))}
        color="var(--accent)" value={fmt0(endNet)}
      />

      <div style={{ fontSize: 10, color: 'var(--muted)', marginTop: 8, lineHeight: 1.5 }}>
        Elke balk is wat die categorie deed met wat je overhoudt: groen duwt je netto omhoog,
        rood omlaag. Samen tellen ze exact op tot het verschil tussen de twee dikke balken.
      </div>
    </div>
  );
}
