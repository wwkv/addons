import { ArrowUp, ArrowDown, PauseCircle } from 'lucide-react';
import { fmt0, fD } from '../utils/formatters.js';

/*
 * What reliably comes in, what reliably goes out, and what changed.
 *
 * The two halves are one section on purpose. Recurring income of €4.000 is
 * neither good nor bad; €4.000 against €3.600 of standing commitments is the
 * whole story — and an €8 subscription rise and a €250 pay cut are the same
 * kind of event, so they belong in one list, ranked by how much worse off
 * they leave the household rather than by raw size.
 *
 * Direction is carried by the arrow and the wording, not by colour alone:
 * "paying €8 more" is a positive number that reads as bad, the mapping
 * ComparePanel documents as a reason not to lean on green and red. Here red
 * means "worse off" and green "better off", in both directions, while the
 * arrow says which way the amount itself moved.
 */
export default function SteadyFlows({ position, onShowPayee }) {
  if (!position) return null;
  const { fixedIn, fixedOut, surplus, changes, out, inc } = position;
  const stopped = [...out.stopped, ...inc.stopped];
  if (out.streams.length === 0 && inc.streams.length === 0) return null;

  const max = Math.max(fixedIn, fixedOut, 1);

  const Bar = ({ label, value, color, note }) => (
    <div style={{ marginBottom: 8 }}>
      <div style={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', gap: 8, marginBottom: 3 }}>
        <span style={{ fontSize: 11, color: 'var(--text)' }}>{label} <span style={{ color: 'var(--muted)', fontSize: 10 }}>{note}</span></span>
        <span style={{ fontFamily: 'var(--font-mono)', fontSize: 11, color: 'var(--text)', flexShrink: 0 }}>{fmt0(value)}</span>
      </div>
      <div style={{ height: 9, borderRadius: 4, background: 'var(--bg)', overflow: 'hidden' }}>
        <div style={{ width: `${Math.min(100, (value / max) * 100)}%`, height: '100%', borderRadius: 4, background: color }} />
      </div>
    </div>
  );

  return (
    <div>
      <Bar label="Vast binnen" note="per maand" value={fixedIn} color="var(--green)" />
      <Bar label="Vast buiten" note="per maand" value={fixedOut} color="var(--danger)" />

      <div style={{ fontSize: 11.5, color: 'var(--text)', lineHeight: 1.5, marginTop: 10, paddingTop: 9, borderTop: '1px solid var(--border)' }}>
        {surplus >= 0
          ? <>Nog voor je iets anders doet houd je <strong style={{ color: 'var(--green)' }}>{fmt0(surplus)} per maand</strong> over aan vaste stromen. Boodschappen, tanken en al de rest moeten daar nog uit.</>
          : <>Je vaste lasten liggen <strong style={{ color: 'var(--red)' }}>{fmt0(Math.abs(surplus))} per maand</strong> hoger dan wat er vast binnenkomt. Alles wat varieert komt daar nog bovenop.</>}
      </div>

      {changes.length > 0 && (
        <div style={{ marginTop: 12 }}>
          <div style={{ fontSize: 9, textTransform: 'uppercase', letterSpacing: 0.4, color: 'var(--muted)', fontWeight: 700, marginBottom: 6 }}>
            Wat er veranderd is
          </div>
          {changes.slice(0, 6).map(c => {
            const worse = c.direction === 'out' ? c.delta > 0 : c.delta < 0;
            const Icon = c.delta > 0 ? ArrowUp : ArrowDown;
            return (
              <div
                key={`${c.direction}-${c.key}`}
                onClick={onShowPayee ? () => onShowPayee(c) : undefined}
                style={{
                  display: 'flex', alignItems: 'center', gap: 8, marginBottom: 5, fontSize: 11,
                  cursor: onShowPayee ? 'pointer' : 'default',
                }}
              >
                <Icon size={12} style={{ color: worse ? 'var(--red)' : 'var(--green)', flexShrink: 0 }} />
                <span style={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', color: 'var(--text)' }}>
                  {c.name}
                  <span style={{ color: 'var(--muted)', fontSize: 10 }}> · {c.kind}{c.direction === 'in' ? ' · inkomen' : ''}</span>
                </span>
                <span style={{ fontFamily: 'var(--font-mono)', color: 'var(--muted)', flexShrink: 0, fontSize: 10 }}>
                  {fmt0(c.from)} → {fmt0(c.to)}
                </span>
                <span style={{ fontFamily: 'var(--font-mono)', color: worse ? 'var(--red)' : 'var(--green)', flexShrink: 0, width: 62, textAlign: 'right' }}>
                  {c.delta > 0 ? '+' : '−'}{fmt0(Math.abs(c.delta))}
                </span>
                <span style={{ color: 'var(--muted)', flexShrink: 0, fontSize: 10, width: 76, textAlign: 'right' }}>
                  sinds {fD(c.since)}
                </span>
              </div>
            );
          })}
          <div style={{ fontSize: 10, color: 'var(--muted)', marginTop: 7, lineHeight: 1.5 }}>
            Alleen betalingen met een vast ritme én een stabiel bedrag vóór en ná de sprong. Een rekening die
            van nature schommelt — energie, boodschappen — heeft geen sprong en staat hier dus niet in.
          </div>
        </div>
      )}

      {stopped.length > 0 && (
        <div style={{ marginTop: 12, paddingTop: 9, borderTop: '1px solid var(--border)' }}>
          <div style={{ fontSize: 9, textTransform: 'uppercase', letterSpacing: 0.4, color: 'var(--muted)', fontWeight: 700, marginBottom: 6 }}>
            Al een tijd niets meer van gehoord
          </div>
          {stopped.slice(0, 5).map(s => (
            <div key={s.key} style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 4, fontSize: 11 }}>
              <PauseCircle size={12} style={{ color: 'var(--muted)', flexShrink: 0 }} />
              <span style={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', color: 'var(--text)' }}>{s.name}</span>
              <span style={{ fontFamily: 'var(--font-mono)', color: 'var(--muted)', flexShrink: 0, fontSize: 10 }}>was {fmt0(s.monthly)}/mnd</span>
              <span style={{ color: 'var(--muted)', flexShrink: 0, fontSize: 10, width: 94, textAlign: 'right' }}>
                laatst {fD(s.lastDate)}
              </span>
            </div>
          ))}
          <div style={{ fontSize: 10, color: 'var(--muted)', marginTop: 7, lineHeight: 1.5 }}>
            Opgezegd, of een betaling die niet doorging — dat weet de app niet. Gemeten tegenover je laatste
            import en niet tegenover vandaag, zodat oude gegevens niet alles als stopgezet melden.
          </div>
        </div>
      )}
    </div>
  );
}
