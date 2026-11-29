import { fmt0 } from '../utils/formatters.js';
import DashSection from './DashSection.jsx';

/*
 * Where this month stands against its budget, with the month only part over.
 *
 * The one number on the dashboard that can still change what you do today —
 * every other figure here reports on a period already finished.
 *
 * It paces the VARIABLE half only. Fixed lines sit beside it as paid or still
 * to come, never as ahead or behind: rent leaves on the 1st, and a card that
 * reads "95% of your budget gone" on the 2nd of every month is one nobody
 * believes by March. See monthToDate() for the reasoning.
 *
 * Colour follows the house rule — the bar is --accent, and only a genuine
 * overspend earns --danger. Being slightly ahead of the clock on the 6th is
 * not news and must not look like an alarm.
 */

const MONTHS = ['januari', 'februari', 'maart', 'april', 'mei', 'juni', 'juli', 'augustus', 'september', 'oktober', 'november', 'december'];

export default function PaceCard({ pace, onOpenBudget }) {
  if (!pace || pace.shareVar === null) return null;

  const {
    day, daysInMonth, elapsed, budgetVar, spentVar, budgetFixed, spentFixed,
    shareVar, aheadBy, projected, lines, overBudget, key,
  } = pace;
  const monthName = MONTHS[Number(key.slice(5, 7)) - 1];

  const pctSpent = Math.min(shareVar * 100, 100);
  const pctClock = Math.min(elapsed * 100, 100);
  const over = spentVar > budgetVar;
  /* "Ahead" is only worth remarking on once it is more than a rounding error
     on the month: a few euros on day three is noise, and crying about it is
     how a card like this gets ignored. */
  const notable = Math.abs(aheadBy) >= Math.max(15, budgetVar * 0.04);

  return (
    <DashSection
      title="Deze maand tot nu toe"
      sub={`dag ${day} van ${daysInMonth} in ${monthName} — alleen je variabele uitgaven lopen tegen de klok`}
      action={onOpenBudget ? (
        <button onClick={onOpenBudget} style={{ padding: '3px 9px', borderRadius: 6, border: '1px solid var(--border)', background: 'transparent', color: 'var(--muted)', cursor: 'pointer', fontSize: 10 }}>Budget</button>
      ) : null}
    >
      <div style={{ display: 'flex', alignItems: 'baseline', gap: 10, flexWrap: 'wrap', marginBottom: 8 }}>
        <span style={{ fontFamily: 'var(--font-mono)', fontSize: 22, fontWeight: 600, color: over ? 'var(--red)' : 'var(--text)' }}>
          {fmt0(spentVar)}
        </span>
        <span style={{ fontSize: 12, color: 'var(--muted)' }}>van {fmt0(budgetVar)} variabel budget</span>
        <span style={{ marginLeft: 'auto', fontSize: 11, color: 'var(--muted)', fontFamily: 'var(--font-mono)' }}>
          {Math.round(shareVar * 100)}% op · {Math.round(elapsed * 100)}% van de maand voorbij
        </span>
      </div>

      {/* The bar, with a notch where the calendar says you would be. The notch
          is the whole point: a filled bar means nothing without it. */}
      <div style={{ position: 'relative', height: 10, borderRadius: 5, background: 'var(--bg)', marginBottom: 8 }}>
        <div style={{
          width: `${pctSpent}%`, height: '100%', borderRadius: 5,
          background: over ? 'var(--danger)' : 'var(--accent)', transition: 'width 0.4s',
        }} />
        <div
          title={`vandaag: ${Math.round(pctClock)}% van de maand`}
          style={{
            position: 'absolute', left: `${pctClock}%`, top: -3, bottom: -3, width: 2,
            background: 'var(--text)', opacity: 0.75, borderRadius: 1,
          }}
        />
      </div>

      <div style={{ fontSize: 11.5, color: 'var(--text)', lineHeight: 1.5 }}>
        {notable ? (
          aheadBy > 0
            ? <>Je bent <strong>{fmt0(aheadBy)}</strong> voor op het tempo van de maand. Zo verder kom je rond <strong>{fmt0(projected)}</strong> uit, tegenover {fmt0(budgetFixed + budgetVar)} begroot.</>
            : <>Je ligt <strong>{fmt0(Math.abs(aheadBy))}</strong> onder het tempo van de maand — zo verder eindig je rond <strong>{fmt0(projected)}</strong>.</>
        ) : (
          <>Je loopt ongeveer gelijk met de maand. Zo verder kom je rond <strong>{fmt0(projected)}</strong> uit.</>
        )}
      </div>

      {budgetFixed > 0 && (
        <div style={{ fontSize: 10.5, color: 'var(--muted)', marginTop: 6, lineHeight: 1.5 }}>
          Vaste lasten: {fmt0(spentFixed)} van {fmt0(budgetFixed)} betaald
          {spentFixed < budgetFixed - 1 && <> — er moet nog {fmt0(budgetFixed - spentFixed)} af</>}.
          Die tellen hierboven niet mee: ze vallen op hun eigen dag, niet verspreid over de maand.
        </div>
      )}

      {lines.length > 0 && (
        <div style={{ marginTop: 10, paddingTop: 9, borderTop: '1px solid var(--border)' }}>
          <div style={{ fontSize: 9, textTransform: 'uppercase', letterSpacing: 0.4, color: 'var(--muted)', fontWeight: 700, marginBottom: 5 }}>
            Wat vooruitloopt
          </div>
          {lines.map(l => (
            <div key={l.subId} style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 4, fontSize: 10.5 }}>
              <span style={{ width: 8, height: 8, borderRadius: 2, background: l.color, flexShrink: 0 }} />
              <span style={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', color: 'var(--text)' }}>{l.name}</span>
              <span style={{ fontFamily: 'var(--font-mono)', color: 'var(--muted)', flexShrink: 0 }}>
                {fmt0(l.spent)} / {fmt0(l.budget)}
              </span>
              <span style={{ fontFamily: 'var(--font-mono)', color: l.spent > l.budget ? 'var(--red)' : 'var(--muted)', flexShrink: 0, width: 54, textAlign: 'right' }}>
                +{fmt0(l.ahead)}
              </span>
            </div>
          ))}
          {overBudget > 0 && (
            <div style={{ fontSize: 10, color: 'var(--muted)', marginTop: 5 }}>
              {overBudget === 1 ? 'Eén lijn zit' : `${overBudget} lijnen zitten`} nu al over het budget van deze maand.
            </div>
          )}
        </div>
      )}
    </DashSection>
  );
}
