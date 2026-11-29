import { fmt, fmt0 } from '../utils/formatters.js';

/*
 * When money actually leaves — weekday against hour of day.
 *
 * A grid rather than a chart, because there is no magnitude axis worth
 * reading here: the question is "where are the dark squares", not "how many
 * euros at 14:00 on a Tuesday". Intensity is scaled to the busiest cell.
 *
 * Honest about its own blind spot. Only card and wallet payments carry a
 * time, so the mortgage, the crèche invoice and every direct debit are
 * missing from the grid entirely — which is most of the money. The caption
 * says so, rather than letting a reader conclude that nothing is ever spent
 * on a Sunday morning.
 *
 * The cells are plain divs. A 7×24 grid is 168 elements, which is nothing,
 * and HTML gets text, tooltips and theming for free where an SVG of the same
 * thing would need all three solved again.
 */
export default function SpendHeatmap({ data }) {
  if (!data || !data.timed) return null;

  const { grid, dayLabels, peak, timed, untimed, timedTotal } = data;
  const max = Math.max(...grid.flat(), 1);

  return (
    <div>
      <div style={{ display: 'grid', gridTemplateColumns: '26px 1fr', gap: 4, alignItems: 'center' }}>
        <div />
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(24, 1fr)', gap: 1 }}>
          {Array.from({ length: 24 }, (_, h) => (
            <div key={h} style={{ fontSize: 7.5, color: 'var(--muted)', textAlign: 'center', lineHeight: 1 }}>
              {h % 3 === 0 ? h : ''}
            </div>
          ))}
        </div>

        {grid.map((row, d) => (
          <Row key={d} label={dayLabels[d]} row={row} max={max} day={dayLabels[d]} />
        ))}
      </div>

      <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap', alignItems: 'center', marginTop: 9, fontSize: 10, color: 'var(--muted)' }}>
        <span>Drukste moment: <strong style={{ color: 'var(--text)' }}>{peak.label}</strong> ({fmt0(peak.value)})</span>
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4, marginLeft: 'auto' }}>
          minder
          {[0.18, 0.45, 0.72, 1].map(a => (
            <span key={a} style={{ width: 11, height: 11, borderRadius: 2, background: 'var(--accent)', opacity: a }} />
          ))}
          meer
        </span>
      </div>

      <div style={{ fontSize: 10, color: 'var(--muted)', marginTop: 7, lineHeight: 1.5 }}>
        Alleen kaart- en wallet-betalingen dragen een tijdstip: {timed} van {timed + untimed} uitgaven,
        samen {fmt0(timedTotal)}. Domiciliëringen en overschrijvingen — je lening, de crèche, je
        verzekeringen — hebben geen uur en staan hier dus niet in. Dit rooster gaat over wanneer je
        iets kóópt, niet over waar je geld heen gaat.
      </div>
    </div>
  );
}

function Row({ label, row, max, day }) {
  return (
    <>
      <div style={{ fontSize: 9, color: 'var(--muted)', textAlign: 'right', paddingRight: 2 }}>{label}</div>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(24, 1fr)', gap: 1 }}>
        {row.map((v, h) => (
          <div
            key={h}
            title={v > 0 ? `${day} ${String(h).padStart(2, '0')}:00 — ${fmt(v)}` : `${day} ${String(h).padStart(2, '0')}:00`}
            style={{
              height: 15, borderRadius: 2,
              background: v > 0 ? 'var(--accent)' : 'var(--bg)',
              /* A floor on the opacity so a real but small amount is still
                 visible; zero keeps the empty background colour rather than a
                 faint square that would read as "a little bit". */
              opacity: v > 0 ? 0.18 + 0.82 * (v / max) : 1,
            }}
          />
        ))}
      </div>
    </>
  );
}
