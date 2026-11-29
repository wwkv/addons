import { useMemo, useState, useEffect } from 'react';
import { AlertTriangle, Info, Activity, Check, TrendingDown } from 'lucide-react';
import { fmt, fmt0, fD } from '../utils/formatters.js';
import { MONTH_NAMES } from '../utils/comparison.js';
import { isSubExcluded } from '../utils/helpers.js';
import {
  monthlyFlows, balanceSeries, incomeMix, compareWindows, rollingMean,
  netBridge, categoryMonthly, forecastBalance, spendByDayHour,
  savingsSeries, combineSeries,
  BALANCE_MODES, INCOME_BUCKETS, monthKeyOf, monthRange,
} from '../utils/series.js';
import DashSection from '../components/DashSection.jsx';
import BalanceChart from '../components/BalanceChart.jsx';
import FlowChart from '../components/FlowChart.jsx';
import BridgeChart from '../components/BridgeChart.jsx';
import StackedExpenses from '../components/StackedExpenses.jsx';
import SpendHeatmap from '../components/SpendHeatmap.jsx';
import SteadyFlows from '../components/SteadyFlows.jsx';
import { steadyPosition } from '../utils/steady.js';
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

const ROLLING = [
  { id: 0, label: 'uit' },
  { id: 3, label: '3M' },
  { id: 12, label: '12M' },
];

/* How long each side of the "versus earlier" comparison is. Both windows are
   always the same length and sit back to back, ending at the last complete
   month — comparing periods of different lengths, or with a gap between them,
   is what the Vergelijk tab is for. */
const COMPARE_SPANS = [1, 3, 6, 12];

export default function TrendView({ txs, expanded, cats, settings, setSettings, savingsSummary, savings }) {
  const [rangeId, setRangeId] = useState('1j');
  const [editAnchor, setEditAnchor] = useState(false);
  const [draft, setDraft] = useState({ balance: 0, date: new Date().toISOString().slice(0, 10) });
  const [rollingN, setRollingN] = useState(3);
  const [showForecast, setShowForecast] = useState(true);
  const [showSavings, setShowSavings] = useState(true);
  const [showTotal, setShowTotal] = useState(false);
  const [compareN, setCompareN] = useState(6);

  /* The budget lives under its own state key, not in `main`, so it is fetched
     here the way BudgetTab does. It is only ever used to decide what the
     forecast stands on: the user's own figures beat our measurement when they
     have filled any in. A failed fetch simply means the measured rhythm is
     used, which is why nothing here surfaces the error. */
  const [budgets, setBudgets] = useState(null);
  useEffect(() => {
    let cancelled = false;
    fetch('api/state/budgets')
      .then(r => (r.ok ? r.json() : null))
      .then(d => { if (!cancelled) setBudgets((d && d.value) || {}); })
      .catch(() => { if (!cancelled) setBudgets({}); });
    return () => { cancelled = true; };
  }, []);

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

  /* The savings account, derived from the transfers the current account can
     see. Computed over ALL history and sliced afterwards, like the current
     account: the walk needs the anchor, which may sit outside the window. */
  /* Both halves are required, and a vouched balance of exactly €0 is a real
     answer — `knownBalance &&` would reject it. The date matters just as
     much: without it there is nothing to attach the figure to, and the old
     truthiness test let a balance-without-date fall through to "relatief"
     while the explanation told the user to go and set a balance they had
     already set. */
  const savingsAnchor = savings && Number.isFinite(Number(savings.knownBalance)) && savings.knownDate
    ? { balance: Number(savings.knownBalance), date: savings.knownDate }
    : null;
  const savingsNeeds = !savings || !savings.knownDate
    ? 'de datum van je spaarsaldo'
    : !Number.isFinite(Number(savings.knownBalance)) ? 'je spaarsaldo' : null;
  const savSeries = useMemo(() => savingsSeries({ txs, anchor: savingsAnchor }), [txs, savingsAnchor?.balance, savingsAnchor?.date]);
  const totalPoints = useMemo(() => combineSeries(series, savSeries), [series, savSeries]);

  /* Window the extra accounts WITH carry-in. A savings account moves a
     couple of times a month at most, so a plain date filter loses it
     entirely whenever the last transfer predates the window — the line, its
     legend and its hover figure all vanish while the toggle stays lit and
     does nothing. The level that held at the start of the window is a known
     fact, so the series enters from the left edge holding it, which is also
     what the chart already does on the right-hand side. */
  const slice = (pts) => {
    if (!win) return [];
    const inside = pts.filter(p => p.date >= win.fromDate && p.date <= win.toDate);
    let prior = null;
    for (const p of pts) { if (p.date < win.fromDate) prior = p; else break; }
    if (!prior) return inside;
    return [{ ...prior, date: win.fromDate, amount: 0, counterparty: '' }, ...inside];
  };

  /* Two accounts may only share an axis when BOTH levels are real.
     A relative line starts at zero because its level is unknown, so drawing
     it under an anchored savings line would put a made-up distance between
     them and invite exactly the comparison the reader came for. Adding them
     together is worse still: the total would be off by whatever the unknown
     level is. So the comparison is offered only when neither side is
     guessing, and the reason is stated when it is not. */
  const bothAbsolute =
    series.mode !== BALANCE_MODES.RELATIVE && series.mode !== BALANCE_MODES.EMPTY &&
    savSeries.mode !== BALANCE_MODES.RELATIVE && savSeries.mode !== BALANCE_MODES.EMPTY;

  /* Deliberately NOT green/red. On this chart those two colours already mean
     "the balance went up / down"; a second account needs an identity, not a
     direction. */
  const extraSeries = useMemo(() => {
    if (!bothAbsolute) return [];
    const out = [];
    if (showSavings && savSeries.points.length) {
      out.push({ id: 'savings', label: 'Spaarrekening', color: 'var(--cat-2)', points: slice(savSeries.points) });
    }
    if (showTotal && totalPoints.length) {
      out.push({ id: 'total', label: 'Samen', color: 'var(--cat-4)', points: slice(totalPoints) });
    }
    return out.filter(s => s.points.length);
  }, [bothAbsolute, showSavings, showTotal, savSeries, totalPoints, win]);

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
  /* How many complete months each side can actually have. Options beyond this
     are disabled rather than silently clamped, so the button you pressed and
     the months named in the heading always agree. */
  const maxCompareN = Math.floor((flowsAll.complete.length || 0) / 2);
  /* Clamped, so the highlighted button and the months in the heading can
     never disagree — importing a shorter history must not leave "12M" lit
     above a comparison that is really running on four. */
  const effectiveN = Math.max(1, Math.min(compareN, maxCompareN || 1));
  /* The presets, plus whatever span is actually in force when it is not one
     of them. With four complete months the longest possible comparison is
     two, which is not a preset — without this there would be no lit button
     at all above a comparison that is plainly running, and nothing on screen
     to click back to. */
  const spanOptions = [...new Set([...COMPARE_SPANS, effectiveN])].sort((a, b) => a - b);
  const cw = useMemo(
    () => compareWindows({ flows: flowsAll, mix: mixAll, n: effectiveN, minSpan: effectiveN === 1 ? 1 : 2 }),
    [flowsAll, mixAll, effectiveN],
  );

  const rollInc = useMemo(
    () => (rollingN ? rollingMean(flowRows, rollingN, r => r.inc) : null),
    [flowRows, rollingN],
  );
  const rollExp = useMemo(
    () => (rollingN ? rollingMean(flowRows, rollingN, r => r.exp) : null),
    [flowRows, rollingN],
  );

  /* The bridge answers the same question as the headline sentence, so it uses
     the same two windows — otherwise the two would disagree on the screen. */
  const bridge = useMemo(() => {
    if (!cw || !mixAll) return null;
    return netBridge({
      expanded, cats,
      earlier: { from: cw.earlier.from, to: cw.earlier.to },
      recent: { from: cw.recent.from, to: cw.recent.to },
      mixMonths: mixAll.months,
    });
  }, [cw, mixAll, expanded, cats]);

  const stacked = useMemo(
    () => (win ? categoryMonthly({ expanded, cats, from: win.from, to: win.to }) : null),
    [expanded, cats, win],
  );

  /* Over ALL history, not the window: a price rise is found by comparing a
     payee's recent payments with its earlier ones, and a three-month window
     would leave nothing to compare against. */
  const steady = useMemo(
    () => steadyPosition({ txs, cats, ignoreKeys: settings.notRecurring || [] }),
    [txs, cats, settings.notRecurring],
  );

  const heat = useMemo(
    () => (win ? spendByDayHour({ txs, cats, from: win.from, to: win.to }) : null),
    [txs, cats, win],
  );

  /* A projection needs a level to start from, so it is only offered once the
     balance is absolute — extrapolating a relative line would draw a
     confident curve around an unknown number. */
  const forecast = useMemo(() => {
    if (!showForecast || series.mode === BALANCE_MODES.RELATIVE || series.mode === BALANCE_MODES.EMPTY) return null;
    const last = series.points[series.points.length - 1];
    if (!last) return null;
    const year = String(new Date().getFullYear());
    /* The horizon follows the window instead of being a fixed year. The x
       axis is time-proportional and shared, so twelve months of projection
       against a three-month window squeezes the measured line — the whole
       point of the chart — into a quarter of the width. Matching the window
       keeps history at half the chart or better, whatever range is chosen. */
    const windowMonths = win ? monthRange(win.from, win.to).length : 12;
    return forecastBalance({
      txs, cats,
      from: { date: last.date, balance: last.balance },
      horizonMonths: Math.max(3, Math.min(12, windowMonths)),
      budget: budgets ? budgets[year] : null,
    });
  }, [showForecast, series, txs, cats, budgets, win]);

  /* Runway. Both halves already exist elsewhere: the balance from this
     screen, the monthly necessary spend from computeSavings — the same figure
     the spaarbuffer is a multiple of, so the two can never disagree. */
  const runway = useMemo(() => {
    if (series.mode === BALANCE_MODES.RELATIVE || series.mode === BALANCE_MODES.EMPTY) return null;
    const need = savingsSummary && savingsSummary.baseline ? savingsSummary.baseline.total : 0;
    const last = series.points[series.points.length - 1];
    if (!last || !(need > 0)) return null;
    const liquid = last.balance;
    const savings = (savingsSummary && savingsSummary.liveTotal) || 0;
    return {
      need,
      liquid,
      months: liquid / need,
      withSavings: savings > 0 ? (liquid + savings) / need : null,
      savings,
      monthsCounted: savingsSummary.baseline.monthsCounted,
    };
  }, [series, savingsSummary]);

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

        {savSeries.points.length > 0 && (
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center', marginBottom: 9 }}>
            {[
              { on: showSavings, set: setShowSavings, label: 'Spaarrekening', color: 'var(--cat-2)' },
              { on: showTotal, set: setShowTotal, label: 'Samen', color: 'var(--cat-4)' },
            ].map(t => (
              <button
                key={t.label}
                onClick={() => t.set(v => !v)}
                disabled={!bothAbsolute}
                style={{
                  display: 'inline-flex', alignItems: 'center', gap: 5, padding: '3px 9px', borderRadius: 7,
                  cursor: bothAbsolute ? 'pointer' : 'not-allowed', fontSize: 10, fontWeight: 600,
                  border: `1px solid ${t.on && bothAbsolute ? t.color : 'var(--border)'}`,
                  background: t.on && bothAbsolute ? 'var(--bg-30)' : 'transparent',
                  color: t.on && bothAbsolute ? 'var(--text)' : 'var(--muted)',
                  opacity: bothAbsolute ? 1 : 0.5,
                }}
              >
                <span style={{ width: 9, height: 9, borderRadius: 2, background: t.on && bothAbsolute ? t.color : 'var(--border)' }} />
                {t.label}
              </button>
            ))}
            {!bothAbsolute && (
              <span style={{ fontSize: 10, color: 'var(--muted)', flex: 1, minWidth: 200, lineHeight: 1.45 }}>
                — twee rekeningen naast elkaar zetten kan pas als van allebei het saldo bekend is.{' '}
                {series.mode === BALANCE_MODES.RELATIVE && 'Van je zichtrekening is dat nog niet zo.'}
                {savSeries.mode === BALANCE_MODES.RELATIVE && ` Van je spaarrekening ontbreekt ${savingsNeeds || 'het saldo'} — vul dat aan op het tabblad Sparen.`}
              </span>
            )}
          </div>
        )}

        <BalanceChart points={balancePoints} relative={relative} forecast={forecast} extra={extraSeries} />

        {(runway || forecast) && (
          <div style={{ display: 'flex', gap: 14, flexWrap: 'wrap', alignItems: 'flex-start', marginTop: 10, paddingTop: 10, borderTop: '1px solid var(--border)' }}>
            {runway && (
              <div style={{ flex: '1 1 220px', minWidth: 0 }}>
                <div style={{ fontSize: 9, textTransform: 'uppercase', letterSpacing: 0.4, color: 'var(--muted)', fontWeight: 700 }}>Hoe lang kan je hiermee door</div>
                <div style={{ fontFamily: 'var(--font-mono)', fontSize: 17, color: 'var(--text)', marginTop: 3 }}>
                  {runway.months.toLocaleString('nl-BE', { maximumFractionDigits: 1 })} maanden
                </div>
                <div style={{ fontSize: 10, color: 'var(--muted)', marginTop: 2, lineHeight: 1.45 }}>
                  {fmt0(runway.liquid)} op je zichtrekening, tegenover {fmt0(runway.need)} per maand die je echt nodig hebt
                  {runway.withSavings !== null && (
                    <> — met je spaargeld erbij <strong style={{ color: 'var(--text)' }}>{runway.withSavings.toLocaleString('nl-BE', { maximumFractionDigits: 1 })} maanden</strong></>
                  )}.
                </div>
              </div>
            )}

            {forecast && (
              <div style={{ flex: '1 1 240px', minWidth: 0 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                  <span style={{ fontSize: 9, textTransform: 'uppercase', letterSpacing: 0.4, color: 'var(--muted)', fontWeight: 700 }}>
                    Verwacht, komende {forecast.monthly.length} {forecast.monthly.length === 1 ? 'maand' : 'maanden'}
                  </span>
                  <button onClick={() => setShowForecast(false)} style={{ marginLeft: 'auto', padding: '1px 7px', borderRadius: 5, border: '1px solid var(--border)', background: 'transparent', color: 'var(--muted)', cursor: 'pointer', fontSize: 9 }}>verberg</button>
                </div>
                <div style={{ fontFamily: 'var(--font-mono)', fontSize: 17, color: forecast.belowZero ? 'var(--red)' : 'var(--text)', marginTop: 3 }}>
                  {fmt0(forecast.points[forecast.points.length - 1].balance)}
                </div>
                <div style={{ fontSize: 10, color: 'var(--muted)', marginTop: 2, lineHeight: 1.45 }}>
                  Op basis van {forecast.basis === 'budget' ? 'je ingevulde budget' : 'het gemeten ritme van je betalingen'}, inclusief
                  de jaarrekeningen die nog moeten komen.
                  {forecast.belowZero
                    ? <> <strong style={{ color: 'var(--red)' }}>Rond {fD(forecast.belowZero.date)} kom je onder nul.</strong></>
                    : <> Laagste punt onderweg: {fmt0(forecast.lowest.balance)} rond {fD(forecast.lowest.date)}.</>}
                </div>
              </div>
            )}
          </div>
        )}

        {!showForecast && series.mode !== BALANCE_MODES.RELATIVE && (
          <button onClick={() => setShowForecast(true)} style={{ marginTop: 8, padding: '3px 9px', borderRadius: 6, border: '1px solid var(--border)', background: 'transparent', color: 'var(--muted)', cursor: 'pointer', fontSize: 10 }}>Toon verwachting</button>
        )}

        {bothAbsolute && (showSavings || showTotal) && savSeries.points.length > 0 && (
          <div style={{ fontSize: 10.5, color: 'var(--muted)', marginTop: 8, lineHeight: 1.5 }}>
            De spaarlijn is <strong>afgeleid</strong>, niet gemeten: er is geen uittreksel van je spaarrekening, dus hij
            wordt opgebouwd uit de overschrijvingen die je zichtrekening wél ziet, vertrekkend van het saldo dat je op
            Sparen opgaf. Intrest en geld dat van elders binnenkomt zitten er dus niet in — geef af en toe een nieuw
            saldo op om hem weer gelijk te zetten. Alleen de spaarrekening zelf; pensioensparen, beleggingen en de
            rekening van de kinderen staan er los van.
          </div>
        )}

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
        action={
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
            <span style={{ fontSize: 9, color: 'var(--muted)', textTransform: 'uppercase', letterSpacing: 0.3 }}>gemiddelde</span>
            {ROLLING.map(r => (
              <button
                key={r.id}
                onClick={() => setRollingN(r.id)}
                style={{
                  padding: '2px 8px', borderRadius: 6, cursor: 'pointer', fontSize: 9.5, fontWeight: 600,
                  border: `1px solid ${rollingN === r.id ? 'var(--accent)' : 'var(--border)'}`,
                  background: rollingN === r.id ? 'var(--accent)' : 'transparent',
                  color: rollingN === r.id ? 'var(--on-accent)' : 'var(--muted)',
                }}
              >{r.label}</button>
            ))}
          </span>
        }
      >
        <FlowChart
          rows={flowRows}
          rollingIncome={rollInc}
          rollingExpense={rollExp}
          rollingLabel={rollingN ? `${rollingN}-maands gemiddelde` : null}
        />
        {flowRows.some(r => r.partial) && (
          <div style={{ fontSize: 10, color: 'var(--muted)', marginTop: 6 }}>
            De lopende maand is nog niet volledig — daarom gestippeld, en niet meegerekend in het gemiddelde of in vergelijkingen.
          </div>
        )}
        {rollingN > 0 && rollInc && rollInc.every(v => v === null) && (
          <div style={{ fontSize: 10, color: 'var(--muted)', marginTop: 6 }}>
            Nog geen {rollingN} volledige maanden in dit venster, dus er is nog geen {rollingN}-maands gemiddelde te tekenen.
          </div>
        )}
      </DashSection>

      {/* ═══ Waarom je netto veranderde ═══ */}
      {bridge && bridge.steps.length > 0 && (
        <DashSection
          title="Waarom je netto veranderde"
          sub={`${monthLabel(bridge.recent.from)}–${monthLabel(bridge.recent.to)} tegenover ${monthLabel(bridge.earlier.from)}–${monthLabel(bridge.earlier.to)}, per maand`}
        >
          <BridgeChart bridge={bridge} />
        </DashSection>
      )}

      {/* ═══ Wat een maand duur maakt ═══ */}
      {stacked && stacked.months.some(m => m.total > 0) && (
        <DashSection title="Wat een maand duur maakt" sub="uitgaven per categorie, gestapeld — de hoogste staaf is de duurste maand">
          <StackedExpenses data={stacked} />
        </DashSection>
      )}

      {/* ═══ Vaste stromen ═══ */}
      <DashSection
        title="Wat vast binnenkomt en vast buitengaat"
        sub="terugkerende betalingen in beide richtingen, en wat ervan veranderde — over je hele geschiedenis, niet alleen dit venster"
      >
        <SteadyFlows position={steady} onShowPayee={() => {}} />
      </DashSection>

      {/* ═══ Wanneer je uitgeeft ═══ */}
      {heat && heat.timed > 0 && (
        <DashSection title="Wanneer je uitgeeft" sub="op het moment van aankoop, niet wanneer de bank het boekte">
          <SpendHeatmap data={heat} />
        </DashSection>
      )}

      {/* ═══ Waar je inkomen van komt ═══ */}
      <DashSection
        title="Waar je inkomen van komt"
        sub="ingedeeld op het ritme dat de app meet, niet op de naam van de categorie"
        action={
          maxCompareN >= 1 ? (
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4, flexWrap: 'wrap' }}>
              <span style={{ fontSize: 9, color: 'var(--muted)', textTransform: 'uppercase', letterSpacing: 0.3 }}>vergelijk per</span>
              {spanOptions.map(n => {
                const possible = n <= maxCompareN;
                return (
                  <button
                    key={n}
                    onClick={() => setCompareN(n)}
                    disabled={!possible}
                    title={possible
                      ? `${n} ${n === 1 ? 'maand' : 'maanden'} tegenover de ${n} daarvoor`
                      : `Hiervoor heb je ${n * 2} volledige maanden nodig; je hebt er ${flowsAll.complete.length}`}
                    style={{
                      padding: '2px 8px', borderRadius: 6, fontSize: 9.5, fontWeight: 600,
                      cursor: possible ? 'pointer' : 'not-allowed',
                      border: `1px solid ${effectiveN === n && possible ? 'var(--accent)' : 'var(--border)'}`,
                      background: effectiveN === n && possible ? 'var(--accent)' : 'transparent',
                      color: effectiveN === n && possible ? 'var(--on-accent)' : 'var(--muted)',
                      opacity: possible ? 1 : 0.4,
                    }}
                  >{n}M</button>
                );
              })}
            </span>
          ) : null
        }
      >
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
            Nog te weinig volledige maanden om twee periodes naast elkaar te zetten — vanaf twee volledige maanden
            geschiedenis verschijnt die vergelijking hier, en hoe meer maanden je hebt, hoe langer de periodes die je
            kan kiezen.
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
