import { useMemo, useState } from 'react';
import { AlertTriangle, Info, Activity, Check } from 'lucide-react';
import { fmt, fmt0, fD } from '../utils/formatters.js';
import { MONTH_NAMES } from '../utils/comparison.js';
import { isSubExcluded } from '../utils/helpers.js';
import {
  monthlyFlows, balanceSeries, incomeMix, compareWindows,
  BALANCE_MODES, INCOME_BUCKETS, monthKeyOf,
} from '../utils/series.js';
import DashSection from '../components/DashSection.jsx';
import BalanceChart from '../components/BalanceChart.jsx';
import FlowChart from '../components/FlowChart.jsx';
import NumberInput from '../components/NumberInput.jsx';

/*
 * Verloop — the time-series screen.
 *
 * Its own tab rather than more sections on Overzicht, for the reason
 * CompareView already states about Vergelijk: this is a "sit down and dig"
 * screen, not a glance screen. It also needs a scope Overzicht cannot give
 * it. The dashboard is locked to one calendar year and a balance line runs
 * straight through new year's eve, so the window here is its own — measured
 * back from the last month that HAS data, not from today, which would open on
 * an empty month whenever an import is a few weeks behind.
 */

const RANGES = [
  { id: '3m', label: '3M', months: 3 },
  { id: '6m', label: '6M', months: 6 },
  { id: '1j', label: '1J', months: 12 },
  { id: '2j', label: '2J', months: 24 },
  { id: 'all', label: 'Alles', months: null },
];

const monthLabel = (key) => {
  const [y, m] = key.split('-');
  return `${MONTH_NAMES[Number(m) - 1]} ${y}`;
};

/** Last day of a YYYY-MM as YYYY-MM-DD. Day 0 of the next month is the last
 *  day of this one, which also gets February right with no leap-year rule. */
const endOfMonth = (key) => {
  const [y, m] = key.split('-').map(Number);
  return new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
};

/* Magnitude only. The direction is always carried by a word next to it
   ("hoger", "lager"), and printing the sign as well produced "−€1.493 lager". */
const eurAbs = (n) => `€${Math.abs(Math.round(n)).toLocaleString('nl-BE')}`;

/*
 * What the change in income actually consisted of.
 *
 * This is the sentence the whole screen exists for, so it has to survive the
 * case that prompted it: total income UP while recurring income is DOWN. That
 * is not a smaller rise, it is a different fact — the raise never happened and
 * a bonus covered for it — and a template that says "of that rise, −€254 is
 * recurring" states it as nonsense.
 */
function incomeStory(d) {
  const other = d.inc - d.stream;             // periodic + one-off, by subtraction
  if (d.inc > 0 && d.stream <= 0) {
    return {
      tone: 'warn',
      text: `Je terugkerend inkomen daalde intussen met ${eurAbs(d.stream)} per maand. De stijging komt dus volledig uit periodiek of eenmalig geld — dat komt volgende maand niet terug.`,
    };
  }
  if (d.inc > 0 && other > 1) {
    return {
      tone: 'plain',
      text: `Van die stijging is ${eurAbs(d.stream)} per maand terugkerend inkomen; de overige ${eurAbs(other)} was periodiek of eenmalig en komt volgende maand niet terug.`,
    };
  }
  if (d.inc > 0) {
    return { tone: 'good', text: `Die stijging is volledig terugkerend inkomen — daar kan je op rekenen.` };
  }
  if (d.stream < 0) {
    return { tone: 'warn', text: `Je terugkerend inkomen daalde met ${eurAbs(d.stream)} per maand.` };
  }
  return { tone: 'plain', text: `Je terugkerend inkomen bleef gelijk; het verschil zit in periodiek of eenmalig geld.` };
}

export default function TrendView({ txs, expanded, cats, settings, setSettings }) {
  const [rangeId, setRangeId] = useState('1j');
  const [editAnchor, setEditAnchor] = useState(false);
  const [draft, setDraft] = useState({ balance: 0, date: new Date().toISOString().slice(0, 10) });

  /* Full history first: the window is a view onto these, never a different
     computation. balanceSeries especially has to see every transaction — it
     walks the balance out from the bank's own figures, and starting that walk
     at the left edge of a three-month window would anchor it on nothing. */
  const flowsAll = useMemo(() => monthlyFlows({ expanded, cats }), [expanded, cats]);
  const anchor = settings.accountAnchor || null;
  const series = useMemo(() => balanceSeries({ txs, anchor }), [txs, anchor]);

  const win = useMemo(() => {
    const keys = flowsAll.rows.map(r => r.key);
    if (!keys.length) return null;
    const def = RANGES.find(r => r.id === rangeId) || RANGES[2];
    const to = keys[keys.length - 1];
    const from = def.months ? keys[Math.max(0, keys.length - def.months)] : keys[0];
    return { from, to, fromDate: `${from}-01`, toDate: endOfMonth(to) };
  }, [flowsAll.rows, rangeId]);

  const flowRows = useMemo(
    () => (win ? flowsAll.rows.filter(r => r.key >= win.from && r.key <= win.to) : []),
    [flowsAll.rows, win],
  );

  const balancePoints = useMemo(
    () => (win ? series.points.filter(p => p.date >= win.fromDate && p.date <= win.toDate) : []),
    [series.points, win],
  );

  /* Two calls on purpose. The bucket breakdown describes the WINDOW, while the
     "versus six months ago" sentence is a fixed question that must not move
     when you zoom the chart. Both are pure functions over a few thousand
     transactions, so the duplicate rhythm pass costs nothing worth saving. */
  const mixWindow = useMemo(
    () => (win ? incomeMix({ txs, cats, from: win.from, to: win.to }) : null),
    [txs, cats, win],
  );
  const mixAll = useMemo(
    () => (flowsAll.from ? incomeMix({ txs, cats, from: flowsAll.from, to: flowsAll.to }) : null),
    [txs, cats, flowsAll.from, flowsAll.to],
  );
  const cw = useMemo(() => compareWindows({ flows: flowsAll, mix: mixAll, n: 6 }), [flowsAll, mixAll]);

  /* What the balance does that "uitgaven" deliberately does not count: money
     moved to an excluded subcategory (savings, investments) left the account
     without being spent. Unsaid, the balance line and the expense bars look
     like they contradict each other — the same reconciliation CoverageCard
     performs for the two spending totals on the dashboard. */
  const excludedNet = useMemo(() => {
    if (!win) return 0;
    let out = 0;
    for (const t of expanded || []) {
      if (!t.date) continue;
      const k = monthKeyOf(t.date);
      if (k < win.from || k > win.to) continue;
      if (isSubExcluded(cats, t.categoryId, t.subCategoryId)) out += -(Number(t.amount) || 0);
    }
    return Math.round(out * 100) / 100;
  }, [expanded, cats, win]);

  if (!txs.length) {
    return (
      <>
        <h1 style={{ fontFamily: 'var(--font-display)', fontSize: 26, fontWeight: 400, color: 'var(--text)', margin: '0 0 14px' }}>Verloop</h1>
        <div style={{ fontSize: 12, color: 'var(--muted)' }}>
          Importeer eerst een CSV — hier komt dan het verloop van je rekening en van je inkomsten.
        </div>
      </>
    );
  }

  const relative = series.mode === BALANCE_MODES.RELATIVE;

  const saveAnchor = () => {
    const b = Number(draft.balance);
    if (!Number.isFinite(b) || !draft.date) return;
    setSettings(s => ({ ...s, accountAnchor: { balance: b, date: draft.date } }));
    setEditAnchor(false);
  };

  return (
    <>
      <div style={{ display: 'flex', alignItems: 'baseline', gap: 12, flexWrap: 'wrap', margin: '0 0 14px' }}>
        <h1 style={{ fontFamily: 'var(--font-display)', fontSize: 26, fontWeight: 400, color: 'var(--text)', margin: 0 }}>Verloop</h1>
        {win && <span style={{ fontSize: 11, color: 'var(--muted)' }}>{monthLabel(win.from)} — {monthLabel(win.to)}</span>}
        <div style={{ display: 'flex', gap: 5, marginLeft: 'auto', flexWrap: 'wrap' }}>
          {RANGES.map(r => (
            <button
              key={r.id}
              onClick={() => setRangeId(r.id)}
              style={{
                padding: '4px 11px', borderRadius: 7, cursor: 'pointer', fontSize: 10.5, fontWeight: 600,
                border: `1px solid ${rangeId === r.id ? 'var(--accent)' : 'var(--border)'}`,
                background: rangeId === r.id ? 'var(--accent)' : 'transparent',
                color: rangeId === r.id ? 'var(--on-accent)' : 'var(--muted)',
              }}
            >{r.label}</button>
          ))}
        </div>
      </div>

      {/* ═══ Saldoverloop ═══ */}
      <DashSection
        title="Saldo van je rekening"
        sub={
          series.mode === BALANCE_MODES.BANK
            ? `${series.storedCount.toLocaleString('nl-BE')} van ${series.points.length.toLocaleString('nl-BE')} punten komen rechtstreeks van de bank, de rest is doorgerekend`
            : series.mode === BALANCE_MODES.ANCHOR
              ? `Doorgerekend vanaf het saldo van ${fD(anchor.date)} dat je zelf opgaf`
              : 'Relatief — het verloop is juist, het niveau is onbekend'
        }
        /* Only offered where it changes something. In BANK mode the bank's own
           figures win over anything typed here, so a button that silently does
           nothing would be worse than no button. */
        action={
          series.mode === BALANCE_MODES.ANCHOR && !editAnchor ? (
            <button onClick={() => setEditAnchor(true)} style={{ padding: '3px 9px', borderRadius: 6, border: '1px solid var(--border)', background: 'transparent', color: 'var(--muted)', cursor: 'pointer', fontSize: 10 }}>Saldo wijzigen</button>
          ) : null
        }
      >
        {relative && (
          <div style={{ display: 'flex', gap: 8, alignItems: 'flex-start', background: 'var(--bg-30)', border: '1px solid var(--border)', borderRadius: 10, padding: '10px 12px', marginBottom: 10, fontSize: 11, color: 'var(--text)', lineHeight: 1.5, flexWrap: 'wrap' }}>
            <Info size={14} style={{ flexShrink: 0, marginTop: 1, opacity: 0.8 }} />
            <div style={{ flex: 1, minWidth: 180 }}>
              Geen enkel saldo bekend, dus deze lijn start op nul: de bewegingen zijn echt, de hoogte niet.
              Importeer een bankbestand opnieuw — dan leest de app <em>Saldo na verrichting</em> mee en wordt dit
              exact — of vul hier één saldo in dat je zeker weet.
              {!editAnchor && (
                <button onClick={() => setEditAnchor(true)} style={{ marginLeft: 6, padding: '2px 8px', borderRadius: 6, border: '1px solid var(--border)', background: 'transparent', color: 'var(--accent)', cursor: 'pointer', fontSize: 10.5 }}>Saldo invullen</button>
              )}
            </div>
          </div>
        )}

        {editAnchor && (
          <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', marginBottom: 10 }}>
            <NumberInput
              value={draft.balance}
              onChange={v => setDraft(d => ({ ...d, balance: v }))}
              placeholder="Saldo"
              style={{ padding: '6px 8px', borderRadius: 7, border: '1px solid var(--border)', background: 'var(--bg)', color: 'var(--text)', fontSize: 11, width: 120 }}
            />
            <input
              type="date" value={draft.date}
              onChange={e => setDraft(d => ({ ...d, date: e.target.value }))}
              style={{ padding: '6px 8px', borderRadius: 7, border: '1px solid var(--border)', background: 'var(--bg)', color: 'var(--text)', fontSize: 11 }}
            />
            <button onClick={saveAnchor} style={{ display: 'flex', alignItems: 'center', gap: 5, padding: '6px 12px', borderRadius: 7, border: 'none', background: 'var(--primary)', color: '#fff', cursor: 'pointer', fontSize: 11, fontWeight: 600 }}><Check size={12} />Bewaren</button>
            <button onClick={() => setEditAnchor(false)} style={{ padding: '6px 10px', borderRadius: 7, border: '1px solid var(--border)', background: 'transparent', color: 'var(--muted)', cursor: 'pointer', fontSize: 11 }}>Annuleer</button>
          </div>
        )}

        {series.gaps.length > 0 && (
          <div style={{ display: 'flex', gap: 8, alignItems: 'flex-start', background: 'var(--card)', border: '1px solid var(--danger)', borderRadius: 10, padding: '10px 12px', marginBottom: 10, fontSize: 11, color: 'var(--text)', lineHeight: 1.5 }}>
            <AlertTriangle size={14} style={{ color: 'var(--danger)', flexShrink: 0, marginTop: 1 }} />
            <div>
              <strong>Er ontbreken transacties.</strong> Op {series.gaps.length === 1 ? 'één moment' : `${series.gaps.length} momenten`} geeft
              de bank een ander saldo dan wat uit je geïmporteerde transacties volgt — samen {fmt(Math.abs(series.missingTotal))} die
              de app nooit gezien heeft. Alles wat hierop gebaseerd is, is dus incompleet.
              <div style={{ marginTop: 5, color: 'var(--muted)', fontFamily: 'var(--font-mono)', fontSize: 10 }}>
                {series.gaps.slice(0, 3).map(g => (
                  <div key={`${g.after}-${g.date}`}>{fD(g.after)} → {fD(g.date)}: {fmt(g.missing)}</div>
                ))}
                {series.gaps.length > 3 && <div>…en {series.gaps.length - 3} meer</div>}
              </div>
              <div style={{ marginTop: 5, color: 'var(--muted)' }}>
                Importeer die periode opnieuw — duplicaten worden toch overgeslagen.
              </div>
            </div>
          </div>
        )}

        <BalanceChart points={balancePoints} relative={relative} />

        {excludedNet !== 0 && (
          <div style={{ fontSize: 10.5, color: 'var(--muted)', marginTop: 8, lineHeight: 1.5 }}>
            In dit venster ging {fmt(Math.abs(excludedNet))} {excludedNet > 0 ? 'naar' : 'terug van'} sparen of beleggen.
            Dat verlaat je rekening wel, maar staat niet bij <em>uitgaven</em> hieronder — het is niet uitgegeven, enkel
            verplaatst. Daarom kan je saldo dalen in een maand die netto positief is.
          </div>
        )}
      </DashSection>

      {/* ═══ Inkomsten & uitgaven ═══ */}
      <DashSection
        title="Inkomsten en uitgaven per maand"
        sub="dezelfde definities als op Overzicht: een terugbetaling gaat van haar eigen categorie af, geld naar sparen telt niet als uitgave"
      >
        <FlowChart rows={flowRows} />
        {flowRows.some(r => r.partial) && (
          <div style={{ fontSize: 10, color: 'var(--muted)', marginTop: 6 }}>
            De lopende maand is nog niet volledig — daarom gestippeld, en niet meegerekend in vergelijkingen.
          </div>
        )}
      </DashSection>

      {/* ═══ Waar je inkomen van komt ═══ */}
      <DashSection title="Waar je inkomen van komt" sub="ingedeeld op het ritme dat de app meet, niet op de naam van de categorie">
        {cw ? (
          <div style={{ background: 'var(--bg-30)', border: '1px solid var(--border)', borderRadius: 10, padding: '11px 13px', marginBottom: 12, fontSize: 12, color: 'var(--text)', lineHeight: 1.55 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginBottom: 5, fontSize: 10.5, fontWeight: 700, textTransform: 'uppercase', letterSpacing: 0.5, color: 'var(--muted)' }}>
              <Activity size={12} />
              {monthLabel(cw.recent.from)}–{monthLabel(cw.recent.to)} tegenover {monthLabel(cw.earlier.from)}–{monthLabel(cw.earlier.to)}
            </div>
            <div>
              Je inkomsten liggen <strong>{eurAbs(cw.delta.inc)} per maand</strong> {cw.delta.inc >= 0 ? 'hoger' : 'lager'} dan
              in de {cw.span} maanden ervoor, je uitgaven <strong>{eurAbs(cw.delta.exp)}</strong> {cw.delta.exp >= 0 ? 'hoger' : 'lager'}.
              Netto houd je <strong style={{ color: cw.delta.net >= 0 ? 'var(--green)' : 'var(--red)' }}>{eurAbs(cw.delta.net)} per maand</strong>{' '}
              {cw.delta.net >= 0 ? 'meer' : 'minder'} over.
            </div>
            {(() => {
              const story = incomeStory(cw.delta);
              return (
                <div style={{ marginTop: 6, color: story.tone === 'warn' ? 'var(--text)' : 'var(--muted)' }}>
                  {story.tone === 'warn' && <strong>Let op: </strong>}{story.text}
                </div>
              );
            })()}
            {cw.delta.net <= 0 && cw.delta.exp > 0 && (
              <div style={{ marginTop: 6, color: 'var(--muted)' }}>
                Je uitgaven stegen {cw.delta.inc > 0 ? 'mee met' : 'ondanks'} je inkomsten — daarom levert meer verdienen hier niets op.
                Het tabblad <strong>Vergelijk</strong> zet per categorie naast elkaar waar dat verschil zit.
              </div>
            )}
          </div>
        ) : (
          <div style={{ fontSize: 11, color: 'var(--muted)', marginBottom: 12 }}>
            Nog te weinig volledige maanden om twee periodes te vergelijken — vanaf vier maanden geschiedenis komt die vergelijking hier.
          </div>
        )}

        {mixWindow && mixWindow.totals.total > 0 ? (
          <>
            {INCOME_BUCKETS.map(b => {
              const v = mixWindow.totals[b.id] || 0;
              if (v <= 0) return null;
              const pct = (v / mixWindow.totals.total) * 100;
              const color = b.id === 'stream' ? 'var(--green)'
                : b.id === 'periodic' ? 'var(--accent)'
                  : b.id === 'once' ? 'var(--neutral)' : 'var(--muted)';
              return (
                <div key={b.id} style={{ marginBottom: 9 }}>
                  <div style={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', gap: 8, marginBottom: 3 }}>
                    <span style={{ fontSize: 11, color: 'var(--text)' }}>
                      {b.label} <span style={{ color: 'var(--muted)', fontSize: 10 }}>— {b.note}</span>
                    </span>
                    <span style={{ fontFamily: 'var(--font-mono)', fontSize: 10, color: 'var(--muted)', flexShrink: 0 }}>
                      {fmt0(v)} · {Math.round(pct)}%
                    </span>
                  </div>
                  <div style={{ height: 8, borderRadius: 4, background: 'var(--bg)', overflow: 'hidden' }}>
                    <div style={{ width: `${pct}%`, height: '100%', borderRadius: 4, background: color }} />
                  </div>
                </div>
              );
            })}

            <div style={{ marginTop: 12, overflowX: 'auto' }}>
              <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 10 }}>
                <thead>
                  <tr>
                    {['Betaler', 'Ritme', 'Keer', 'Totaal'].map((h, i) => (
                      <th key={h} style={{ padding: '5px 6px', textAlign: i >= 2 ? 'right' : 'left', fontSize: 9, fontWeight: 700, color: 'var(--muted)', textTransform: 'uppercase', borderBottom: '2px solid var(--border)' }}>{h}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {mixWindow.payees.slice(0, 12).map(p => (
                    <tr key={`${p.bucket}-${p.name}`} style={{ borderBottom: '1px solid var(--bg)' }}>
                      <td style={{ padding: '4px 6px', color: 'var(--text)', maxWidth: 220, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={p.name}>{p.name}</td>
                      <td style={{ padding: '4px 6px', color: 'var(--muted)' }}>{p.rhythm || 'niet ingedeeld'}</td>
                      <td style={{ padding: '4px 6px', textAlign: 'right', color: 'var(--muted)', fontFamily: 'var(--font-mono)' }}>{p.count}</td>
                      <td style={{ padding: '4px 6px', textAlign: 'right', color: 'var(--text)', fontFamily: 'var(--font-mono)' }}>{fmt0(p.total)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            {mixWindow.totals.unknown > 0 && (
              <div style={{ fontSize: 10, color: 'var(--muted)', marginTop: 8, lineHeight: 1.5 }}>
                {fmt0(mixWindow.totals.unknown)} aan inkomsten zit nog zonder categorie, dus daarvan is het ritme onbekend.
                Categoriseer die om ze hier ingedeeld te zien.
              </div>
            )}
          </>
        ) : (
          <div style={{ fontSize: 11, color: 'var(--muted)' }}>Geen inkomsten in dit venster.</div>
        )}
      </DashSection>
    </>
  );
}
