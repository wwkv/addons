import { isRepayment, isSubExcluded, spendingAmount } from './helpers.js';
import { classifyRhythm, RHYTHMS } from './rhythm.js';
import { parseEvidence } from './counterparty.js';
import { SAVINGS_ACCOUNT_SUB } from './savings.js';

/*
 * ═══════════════════════════════════════════════════════════
 *   Time series: what the account did, month by month and step by step
 * ═══════════════════════════════════════════════════════════
 *
 * Three questions the dashboard could not answer, because it is scoped to one
 * calendar year and reports one net figure per month:
 *
 *   1. How did income and spending each move?     → monthlyFlows()
 *   2. What did the account balance actually do?  → balanceSeries()
 *   3. Is the income that went up money we can count on? → incomeMix()
 *
 * Pure functions over transactions. No state, no I/O, no React.
 *
 * ONE DEFINITION, NOT A SECOND ONE. "Income" and "spending" here are the same
 * notions utils/totals.js uses — isRepayment, isSubExcluded, spendingAmount —
 * so a figure on this screen can never disagree with the same figure on the
 * dashboard. That is the rule the rest of this app is built on, and the reason
 * computeSavings lives in one place: the last time a filter like this was
 * re-derived elsewhere it drifted by €4,50 a month.
 */

const r2 = (n) => Math.round((Number(n) || 0) * 100) / 100;

export const monthKeyOf = (iso) => String(iso || '').slice(0, 7);

/** Every YYYY-MM from `from` to `to` inclusive, including months with no data —
 *  a quiet month is information, and skipping it would compress the axis and
 *  draw a month that never happened as if it did not exist. */
export function monthRange(from, to) {
  if (!from || !to || from > to) return [];
  const out = [];
  let [y, m] = from.split('-').map(Number);
  const [ty, tm] = to.split('-').map(Number);
  if (!Number.isFinite(y) || !Number.isFinite(m) || !Number.isFinite(ty) || !Number.isFinite(tm)) return [];
  // Hard cap as well as the real bound: a malformed key must not spin forever.
  for (let i = 0; i < 1200 && (y < ty || (y === ty && m <= tm)); i++) {
    out.push(`${y}-${String(m).padStart(2, '0')}`);
    m += 1;
    if (m > 12) { m = 1; y += 1; }
  }
  return out;
}

/**
 * monthlyFlows({ expanded, cats, from, to, today })
 *
 * Income, spending and net per calendar month, across year boundaries — which
 * is the whole point: mStats in App.jsx is deliberately locked to one calendar
 * year, so it cannot put last December next to this January.
 *
 * `expanded` (split rows) rather than raw txs, matching periodTotals. A split
 * divides one amount across categories, so the totals come out identical
 * either way; taking the same input is what keeps the two screens provably
 * comparable.
 *
 * Returns { rows, from, to, complete }
 *   rows[]    { key, year, monthIdx, inc, exp, net, cnt, partial }
 *   complete  rows minus any partial month — what a comparison may use
 */
export function monthlyFlows({ expanded, cats, from, to, today = new Date() }) {
  const dated = (expanded || []).filter(t => t && t.date);
  if (!dated.length) return { rows: [], from: null, to: null, complete: [] };

  const keys = dated.map(t => monthKeyOf(t.date)).sort();
  const lo = from || keys[0];
  const hi = to || keys[keys.length - 1];

  const buckets = new Map();
  for (const key of monthRange(lo, hi)) buckets.set(key, { key, inc: 0, exp: 0, cnt: 0 });

  for (const t of dated) {
    const b = buckets.get(monthKeyOf(t.date));
    if (!b) continue;                                   // outside the window
    b.cnt += 1;
    // Identical to periodTotals: a repayment is not income, it is netted off
    // the category it came back to, by spendingAmount.
    if (t.amount > 0 && !isRepayment(cats, t) && !isSubExcluded(cats, t.categoryId, t.subCategoryId)) {
      b.inc += t.amount;
    }
    b.exp += spendingAmount(cats, t);
  }

  /* The running month is incomplete by definition, and an incomplete month
     always reads as a collapse in spending. Every screen in this app that
     compares periods guards against that — comparison.js divides by months
     WITH data, rhythm.js refuses to call a payee dead on one quiet month — so
     the flag travels with the row and the chart draws it differently rather
     than letting it sit in the trend telling a lie. */
  const nowKey = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}`;

  const rows = [...buckets.values()].map(b => {
    const [y, m] = b.key.split('-').map(Number);
    return {
      key: b.key, year: y, monthIdx: m - 1,
      inc: r2(b.inc), exp: r2(b.exp), net: r2(b.inc - b.exp), cnt: b.cnt,
      partial: b.key === nowKey,
    };
  });

  return { rows, from: lo, to: hi, complete: rows.filter(r => !r.partial) };
}

/* ═══ Balance ═══ */

export const BALANCE_MODES = {
  BANK: 'bank',          // anchored on "Saldo na verrichting" from the bank
  ANCHOR: 'anchor',      // anchored on one balance the user vouched for
  RELATIVE: 'relative',  // no absolute level known; shape only
  EMPTY: 'empty',
};

/**
 * balanceSeries({ txs, anchor })
 *
 * The balance after every transaction — the "every upward and downward
 * movement" view. Three things decide whether this is a measurement or a
 * reconstruction, and the caller is always told which:
 *
 *   BANK      at least one transaction carries the bank's own balance. Every
 *             other point is walked out from it, and any disagreement between
 *             the walk and a later bank figure is reported as a GAP — because
 *             that is exactly what a missing transaction looks like.
 *   ANCHOR    no bank figures, but the user typed one balance and its date.
 *             Exact, on the same assumption: nothing missing.
 *   RELATIVE  neither. The shape is still true — same amounts — but the level
 *             is unknown, so it starts at zero and says it is relative instead
 *             of quietly presenting itself as a balance.
 *
 * RAW txs, never `expanded`: a split is one movement of money filed under
 * several categories, and expanding it would draw one purchase as several
 * steps and move the balance twice.
 *
 * PayPal-sourced rows are excluded — they are internal wallet moves that never
 * touched the current account. A merged PayPal transaction is stored as the
 * original bank row (its `source` stays "crelan"), so it is kept, correctly.
 */
export function balanceSeries({ txs, anchor, epsilon = 0.005 }) {
  const amtOf = (t) => Number(t.amount) || 0;
  const storedOf = (t) => {
    if (t.balance === null || t.balance === undefined || t.balance === '') return null;
    const n = Number(t.balance);
    return Number.isFinite(n) ? n : null;
  };

  const list = (txs || [])
    .map((t, i) => ({ t, i }))
    .filter(({ t }) => t && t.date && t.source !== 'paypal' && Number.isFinite(Number(t.amount)))
    /* Date first, then original array position. Within one day the array order
       IS the bank's order — the parser appends rows in file order and the bank
       exports chronologically, which is also what makes the stored balances
       walk correctly. Across days the dates decide, so importing months out of
       order cannot shuffle the series. */
    .sort((a, b) => a.t.date.localeCompare(b.t.date) || a.i - b.i)
    .map(({ t }) => t);

  if (!list.length) {
    return {
      points: [], mode: BALANCE_MODES.EMPTY, gaps: [], storedCount: 0,
      derivedCount: 0, missingTotal: 0, min: null, max: null, lowsByMonth: [],
    };
  }

  const bal = new Array(list.length).fill(null);
  const gaps = [];
  let mode;

  const firstStored = list.findIndex(t => storedOf(t) !== null);
  const anchorBal = anchor && Number.isFinite(Number(anchor.balance)) ? Number(anchor.balance) : null;

  if (firstStored !== -1) {
    mode = BALANCE_MODES.BANK;
    bal[firstStored] = storedOf(list[firstStored]);
    for (let i = firstStored - 1; i >= 0; i--) bal[i] = bal[i + 1] - amtOf(list[i + 1]);
    for (let i = firstStored + 1; i < list.length; i++) {
      const running = bal[i - 1] + amtOf(list[i]);
      const s = storedOf(list[i]);
      if (s !== null && Math.abs(s - running) > epsilon) {
        /* The bank says the balance is X, our own walk says Y. Between these
           two transactions there is money the import never saw. Trust the
           bank, record the hole, and continue from the bank's figure — a
           series that silently absorbed the difference would leave every
           later point wrong by the same amount, for ever. */
        gaps.push({ date: list[i].date, after: list[i - 1].date, missing: r2(s - running) });
        bal[i] = s;
      } else {
        bal[i] = s !== null ? s : running;
      }
    }
  } else if (anchorBal !== null && anchor.date) {
    mode = BALANCE_MODES.ANCHOR;
    let ai = -1;
    for (let i = 0; i < list.length; i++) if (list[i].date <= anchor.date) ai = i;
    if (ai === -1) {
      // The vouched balance predates every transaction, so it is the balance
      // BEFORE the first one rather than after it.
      bal[0] = anchorBal + amtOf(list[0]);
      for (let i = 1; i < list.length; i++) bal[i] = bal[i - 1] + amtOf(list[i]);
    } else {
      bal[ai] = anchorBal;
      for (let i = ai - 1; i >= 0; i--) bal[i] = bal[i + 1] - amtOf(list[i + 1]);
      for (let i = ai + 1; i < list.length; i++) bal[i] = bal[i - 1] + amtOf(list[i]);
    }
  } else {
    mode = BALANCE_MODES.RELATIVE;
    bal[0] = amtOf(list[0]);
    for (let i = 1; i < list.length; i++) bal[i] = bal[i - 1] + amtOf(list[i]);
  }

  const points = list.map((t, i) => ({
    id: t.id,
    date: t.date,
    amount: r2(amtOf(t)),
    balance: r2(bal[i]),
    stored: storedOf(t) !== null,
    counterparty: t.counterparty || '',
  }));

  const storedCount = points.filter(p => p.stored).length;

  let min = points[0], max = points[0];
  for (const p of points) {
    if (p.balance < min.balance) min = p;
    if (p.balance > max.balance) max = p;
  }

  /* The lowest point of each month — the useful half of what a candlestick
     would show. How close the account came to empty is a real risk figure;
     the open and close of a bank balance are not. */
  const lows = new Map();
  for (const p of points) {
    const k = monthKeyOf(p.date);
    const cur = lows.get(k);
    if (!cur || p.balance < cur.balance) lows.set(k, p);
  }

  return {
    points,
    mode,
    gaps,
    storedCount,
    derivedCount: points.length - storedCount,
    missingTotal: r2(gaps.reduce((s, g) => s + g.missing, 0)),
    min, max,
    lowsByMonth: [...lows.entries()].map(([key, p]) => ({ key, ...p })),
  };
}

/* ═══ Income mix ═══ */

export const INCOME_BUCKETS = [
  { id: 'stream', label: 'Terugkerend', note: 'maandelijks, hier kan je op rekenen' },
  { id: 'periodic', label: 'Periodiek', note: 'komt terug, maar niet elke maand' },
  { id: 'once', label: 'Eenmalig', note: 'hier kan je niet op rekenen' },
  { id: 'unknown', label: 'Niet ingedeeld', note: 'nog geen categorie' },
];

const BUCKET_OF_RHYTHM = {
  [RHYTHMS.MONTHLY]: 'stream',
  [RHYTHMS.VARIABLE]: 'stream',
  [RHYTHMS.SEASONAL]: 'stream',
  [RHYTHMS.QUARTERLY]: 'periodic',
  [RHYTHMS.ANNUAL]: 'periodic',
  [RHYTHMS.MAYBE_ANNUAL]: 'periodic',
  [RHYTHMS.ONE_OFF]: 'once',
};

/**
 * incomeMix({ txs, cats, from, to })
 *
 * Splits income into money you can count on and money you cannot — the
 * question behind "we earn more than six months ago and still do not break
 * even". A salary that rose and a holiday bonus that landed are different
 * facts, and summed together they are indistinguishable.
 *
 * The split is MEASURED, not declared: it reuses classifyRhythm, the engine
 * that builds a year's budget, so "terugkerend" means the payee actually pays
 * on a cadence rather than sitting in a subcategory somebody named
 * optimistically. Rhythm is learned from ALL available history, not from the
 * window on screen — a cadence is a property of the payee, and judging it from
 * three months would call every annual bonus a one-off.
 *
 * Income is filtered exactly as monthlyFlows filters it, so these buckets add
 * up to the income bars drawn above them. Repayments are therefore absent:
 * classifyRhythm would group a refund in a spending category as "income", and
 * isRepayment keeps it out — correct in both places.
 */
export function incomeMix({ txs, cats, from, to }) {
  const raw = (txs || []).filter(t => t && t.date);
  const years = [...new Set(raw.map(t => t.date.slice(0, 4)))].sort();

  /* The same filter BudgetSeedFlow applies: only categories the app is willing
     to budget. Income parked in "Nog te verwerken" is not classified — it
     lands in `unknown`, which is honest, rather than being invented into a
     stream you could plan around. */
  const budgetable = (cats || []).filter(c => !c.archived && c.id !== 'nog_te_verwerken');

  let rows = [];
  try {
    rows = classifyRhythm(raw, budgetable, { years, direction: 'in' }).rows || [];
  } catch {
    rows = [];                              // an unexplained mix is still no reason to crash
  }

  const bucketByTx = new Map();
  const rowByTx = new Map();
  for (const row of rows) {
    const bucket = BUCKET_OF_RHYTHM[row.rhythm] || 'unknown';
    for (const id of row.txIds || []) {
      bucketByTx.set(id, bucket);
      rowByTx.set(id, row);
    }
  }

  const inWindow = (t) => (!from || monthKeyOf(t.date) >= from) && (!to || monthKeyOf(t.date) <= to);
  const isIncome = (t) => t.amount > 0
    && !isRepayment(cats, t)
    && !isSubExcluded(cats, t.categoryId, t.subCategoryId);

  const months = new Map();
  for (const key of monthRange(from, to)) {
    months.set(key, { key, total: 0, stream: 0, periodic: 0, once: 0, unknown: 0 });
  }

  const payees = new Map();
  const totals = { total: 0, stream: 0, periodic: 0, once: 0, unknown: 0 };

  for (const t of raw) {
    if (!isIncome(t) || !inWindow(t)) continue;
    const bucket = bucketByTx.get(t.id) || 'unknown';
    const m = months.get(monthKeyOf(t.date));
    if (m) { m[bucket] += t.amount; m.total += t.amount; }
    totals[bucket] += t.amount;
    totals.total += t.amount;

    const row = rowByTx.get(t.id);
    const name = row ? row.name : (t.counterparty || '(onbekend)');
    const pk = `${bucket}|${name}`;
    const p = payees.get(pk) || { bucket, name, total: 0, count: 0, rhythm: row ? row.rhythm : null };
    p.total += t.amount;
    p.count += 1;
    payees.set(pk, p);
  }

  for (const m of months.values()) {
    for (const k of ['total', 'stream', 'periodic', 'once', 'unknown']) m[k] = r2(m[k]);
  }
  for (const k of Object.keys(totals)) totals[k] = r2(totals[k]);

  return {
    months: [...months.values()],
    totals,
    payees: [...payees.values()].map(p => ({ ...p, total: r2(p.total) })).sort((a, b) => b.total - a.total),
  };
}

/**
 * rollingMean(rows, n, pick)
 *
 * The n-month trailing mean of some figure, aligned one-to-one with `rows`.
 *
 * A month-to-month line is dominated by whichever lumpy bill happened to land:
 * an annual insurance premium makes June look like a catastrophe and July like
 * a triumph, when neither is true. The trailing mean is the honest answer to
 * "is this actually getting worse".
 *
 * Two rules about incompleteness, both the same idea. A month short of n
 * predecessors gets `null` rather than a mean of whatever happens to exist —
 * an average over two months presented as a twelve-month average is just a
 * wrong number. And the partial current month is skipped entirely, in the
 * window as well as in its own slot, since a half-finished month would drag
 * the mean down and make the trend look like an improvement.
 */
export function rollingMean(rows, n, pick) {
  const out = [];
  for (let i = 0; i < rows.length; i++) {
    if (rows[i].partial) { out.push(null); continue; }
    const win = [];
    for (let j = i; j >= 0 && win.length < n; j--) {
      if (!rows[j].partial) win.push(Number(pick(rows[j])) || 0);
    }
    out.push(win.length === n ? r2(win.reduce((a, b) => a + b, 0) / n) : null);
  }
  return out;
}

/* ═══ Why the net changed ═══ */

/** Income and per-category spending over a month-key range, per month. */
function windowTotals({ expanded, cats, from, to }) {
  const months = new Set(monthRange(from, to));
  const span = months.size || 1;
  let inc = 0;
  const spend = new Map();
  for (const t of expanded || []) {
    if (!t || !t.date || !months.has(monthKeyOf(t.date))) continue;
    if (t.amount > 0 && !isRepayment(cats, t) && !isSubExcluded(cats, t.categoryId, t.subCategoryId)) inc += t.amount;
    const s = spendingAmount(cats, t);
    if (s !== 0) {
      const k = t.categoryId || '_uncat';
      spend.set(k, (spend.get(k) || 0) + s);
    }
  }
  return { inc: inc / span, spend: new Map([...spend].map(([k, v]) => [k, v / span])), span };
}

/**
 * netBridge({ expanded, cats, earlier, recent, mixMonths, maxSteps })
 *
 * The change in monthly net, decomposed into what caused it: a waterfall from
 * "net then" to "net now" where every bar is one category's contribution.
 *
 * This is the question the Verloop headline can only state the shape of. It
 * says spending rose alongside income; this says which categories absorbed it,
 * in order of how much they mattered.
 *
 * The arithmetic is exact by construction, not by rounding luck:
 *   Δnet = Δincome − Δspend_total = Δincome + Σ(−Δspend_per_category)
 * so the steps must sum to the difference between the two end posts. There is
 * a test asserting precisely that, because a waterfall whose bars do not add
 * up to its own endpoints is worse than no waterfall.
 *
 * Both sides are per month, so windows of unequal length cannot flatter
 * either — the same normalisation compareDatasets does with `perMonth`.
 *
 * With `mixMonths` (from incomeMix) the income bar is split into recurring,
 * periodic and one-off, so the bridge speaks the same language as the card
 * above it: a rise built from one-off money looks different from a raise.
 */
export function netBridge({ expanded, cats, earlier, recent, mixMonths, maxSteps = 7 }) {
  if (!earlier || !recent) return null;
  const a = windowTotals({ expanded, cats, from: earlier.from, to: earlier.to });
  const b = windowTotals({ expanded, cats, from: recent.from, to: recent.to });

  const catById = new Map((cats || []).map(c => [c.id, c]));
  const steps = [];

  /* Income, split by what it can be counted on for when the mix is available.
     Falls back to one bar, which keeps the sum identical either way. */
  const bucketTotals = (range) => {
    const out = { stream: 0, periodic: 0, once: 0, unknown: 0 };
    const months = new Set(monthRange(range.from, range.to));
    const n = months.size || 1;
    for (const m of mixMonths || []) {
      if (!months.has(m.key)) continue;
      for (const k of Object.keys(out)) out[k] += m[k] || 0;
    }
    for (const k of Object.keys(out)) out[k] /= n;
    return out;
  };

  if (mixMonths && mixMonths.length) {
    const ba = bucketTotals(earlier);
    const bb = bucketTotals(recent);
    const LABEL = { stream: 'Terugkerend inkomen', periodic: 'Periodiek inkomen', once: 'Eenmalig inkomen', unknown: 'Inkomen zonder categorie' };
    /* Any drift between the buckets and the income total — an income
       transaction the mix could not place — is carried as its own bar rather
       than silently dropped, so the bridge still lands on the right endpoint. */
    let placed = 0;
    for (const k of ['stream', 'periodic', 'once', 'unknown']) {
      const d = bb[k] - ba[k];
      placed += d;
      if (Math.abs(d) >= 0.5) steps.push({ key: `inc_${k}`, label: LABEL[k], delta: r2(d), kind: 'income' });
    }
    const residual = (b.inc - a.inc) - placed;
    if (Math.abs(residual) >= 0.5) steps.push({ key: 'inc_rest', label: 'Overige inkomsten', delta: r2(residual), kind: 'income' });
  } else {
    const d = b.inc - a.inc;
    if (Math.abs(d) >= 0.5) steps.push({ key: 'inc', label: 'Inkomsten', delta: r2(d), kind: 'income' });
  }

  // Spending: MORE spending LOWERS the net, hence the sign flip.
  const keys = new Set([...a.spend.keys(), ...b.spend.keys()]);
  const spendSteps = [];
  for (const k of keys) {
    const d = -((b.spend.get(k) || 0) - (a.spend.get(k) || 0));
    if (Math.abs(d) < 0.5) continue;
    const cat = catById.get(k);
    spendSteps.push({
      key: k,
      label: cat ? cat.name : (k === '_uncat' ? 'Nog niet ingedeeld' : k),
      color: cat ? cat.color : 'var(--neutral)',
      delta: r2(d),
      kind: 'spend',
    });
  }
  spendSteps.sort((x, y) => Math.abs(y.delta) - Math.abs(x.delta));

  /* A bar per category would be unreadable past about eight, and the tail is
     noise anyway — but it cannot simply be dropped, or the bridge stops
     reconciling. It collapses into one bar instead. */
  const kept = spendSteps.slice(0, maxSteps);
  const rest = spendSteps.slice(maxSteps);
  if (rest.length) {
    const d = rest.reduce((s, x) => s + x.delta, 0);
    if (Math.abs(d) >= 0.5) kept.push({ key: '_rest', label: `${rest.length} kleinere categorieën`, color: 'var(--neutral)', delta: r2(d), kind: 'spend' });
  }

  const all = [...steps, ...kept];
  const startNet = r2(a.inc - [...a.spend.values()].reduce((s, v) => s + v, 0));
  const endNet = r2(b.inc - [...b.spend.values()].reduce((s, v) => s + v, 0));

  /* Everything dropped for being under half a euro, as one correction, so the
     bars still land exactly on the closing figure. Without it the last bar
     would miss the end post by a few cents and look like a bug. */
  const summed = all.reduce((s, x) => s + x.delta, 0);
  const drift = r2((endNet - startNet) - summed);
  if (Math.abs(drift) >= 0.5) all.push({ key: '_drift', label: 'Afronding en kleine verschillen', color: 'var(--neutral)', delta: drift, kind: 'spend' });

  return {
    startNet, endNet,
    delta: r2(endNet - startNet),
    steps: all,
    earlier: { ...earlier, net: startNet },
    recent: { ...recent, net: endNet },
  };
}

/**
 * compareWindows({ flows, mix, n })
 *
 * "Versus six months ago" as a measurement rather than an impression: the last
 * n complete months against the n before them, expressed per month so unequal
 * windows cannot flatter either side, with recurring income separated out.
 *
 * The partial current month is excluded from both sides. Including it would
 * hold part of a month's spending against a whole one and report the
 * difference as progress — the easiest way for a budget app to lie.
 *
 * Returns null when there is not enough complete history for two windows.
 *
 * `minSpan` guards the DEFAULT against a comparison too short to mean
 * anything: with three months of history, silently falling back to one month
 * against one would dress up noise as a trend. A caller that explicitly asks
 * for single-month windows is making that choice knowingly and passes
 * minSpan: 1 — the difference between a fallback and a decision.
 */
export function compareWindows({ flows, mix, n = 6, minSpan = 2 }) {
  const complete = (flows && flows.complete) || [];
  if (complete.length < minSpan * 2) return null;

  const span = Math.min(n, Math.floor(complete.length / 2));
  if (span < minSpan) return null;

  const recent = complete.slice(complete.length - span);
  const earlier = complete.slice(complete.length - span * 2, complete.length - span);

  const streamByMonth = new Map((mix ? mix.months : []).map(m => [m.key, m.stream]));
  const sum = (rows, pick) => rows.reduce((s, r) => s + pick(r), 0);
  const per = (v) => r2(v / span);

  const side = (rows) => ({
    from: rows[0].key,
    to: rows[rows.length - 1].key,
    inc: per(sum(rows, r => r.inc)),
    exp: per(sum(rows, r => r.exp)),
    net: per(sum(rows, r => r.net)),
    stream: per(sum(rows, r => streamByMonth.get(r.key) || 0)),
  });

  const a = side(earlier);
  const b = side(recent);

  return {
    span,
    earlier: a,
    recent: b,
    delta: {
      inc: r2(b.inc - a.inc),
      exp: r2(b.exp - a.exp),
      net: r2(b.net - a.net),
      stream: r2(b.stream - a.stream),
    },
  };
}

/* ═══ Composition over time ═══ */

/**
 * categoryMonthly({ expanded, cats, from, to, topN })
 *
 * Spending per category per month, for a stacked view of what makes a month
 * expensive. The long tail collapses into one "overige" band: colour stops
 * being distinguishable somewhere around seven series, and a legend of
 * fourteen categories is a lookup table, not a chart.
 *
 * "Top" is decided over the WHOLE window rather than per month, so a band
 * keeps its colour and its place from January to December. Ranking each month
 * separately would reshuffle the stack under the reader every bar.
 */
export function categoryMonthly({ expanded, cats, from, to, topN = 6, today = new Date() }) {
  const keys = monthRange(from, to);
  if (!keys.length) return { months: [], series: [] };

  const inRange = new Set(keys);
  const totals = new Map();
  const perMonth = new Map(keys.map(k => [k, new Map()]));

  /* SIGNED, so a repayment cancels the expense it came back from — the same
     construction catStats uses on the dashboard. Summing only the positive
     side would make this chart's total the GROSS spend while the bars above
     it show the net, and the two would silently disagree by the refunds
     (measured at €743 over four months of real data). */
  for (const t of expanded || []) {
    if (!t || !t.date) continue;
    const mk = monthKeyOf(t.date);
    if (!inRange.has(mk)) continue;
    const amt = spendingAmount(cats, t);
    if (amt === 0) continue;
    const k = t.categoryId || '_uncat';
    totals.set(k, (totals.get(k) || 0) + amt);
    const m = perMonth.get(mk);
    m.set(k, (m.get(k) || 0) + amt);
  }

  const catById = new Map((cats || []).map(c => [c.id, c]));
  const ranked = [...totals.entries()].sort((a, b) => b[1] - a[1]);
  const top = ranked.slice(0, topN).map(([id]) => id);
  const topSet = new Set(top);
  const tailCount = ranked.length - top.length;

  /* Uncategorised money and the collected tail are different things and must
     not share a colour — they were both --neutral, which made two bands of
     the stack and two legend entries indistinguishable. */
  const series = top.map(id => {
    const c = catById.get(id);
    if (c) return { id, name: c.name, color: c.color };
    return { id, name: id === '_uncat' ? 'Nog niet ingedeeld' : id, color: 'var(--muted)' };
  });
  if (tailCount > 0) series.push({ id: '_rest', name: `${tailCount} kleinere categorieën`, color: 'var(--neutral)' });

  const nowKey = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}`;
  const months = keys.map(k => {
    const m = perMonth.get(k);
    const parts = {};
    let net = 0, rest = 0;
    for (const [id, v] of m) {
      net += v;
      if (topSet.has(id)) parts[id] = r2(v); else rest += v;
    }
    if (rest !== 0) parts._rest = r2(rest);
    /* A band cannot be drawn with negative height, so a category that was
       refunded more than it was spent in a single month is left out of the
       stack. `total` is therefore the height of the bar, while `net` is the
       figure that reconciles with the monthly expense bars above — they are
       equal except in that rare month, and the caller can say so. */
    for (const id of Object.keys(parts)) if (parts[id] <= 0) delete parts[id];
    const total = Object.values(parts).reduce((s, v) => s + v, 0);
    return { key: k, parts, total: r2(total), net: r2(net), partial: k === nowKey };
  });

  return { months, series };
}

/* ═══ Forward projection ═══ */

/** Last day of a YYYY-MM as YYYY-MM-DD, leap years included. */
const endOfMonthKey = (key) => {
  const [y, m] = key.split('-').map(Number);
  return new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
};
const addMonths = (key, n) => {
  const [y, m] = key.split('-').map(Number);
  const t = (y * 12 + (m - 1)) + n;
  return `${Math.floor(t / 12)}-${String((t % 12) + 1).padStart(2, '0')}`;
};
const daysInMonth = (key) => Number(endOfMonthKey(key).slice(8, 10));

/**
 * forecastBalance({ txs, cats, from, horizonMonths, budget })
 *
 * Where the balance is heading, continued past today from what is already
 * known about the year ahead.
 *
 * This is the one thing a banking app structurally cannot do. The bank knows
 * the balance and nothing else; this knows that the insurance premium lands in
 * June and the crèche invoice every month, because classifyRhythm already had
 * to work that out to build a budget. The projection is therefore not a
 * straight-line extrapolation of the last few months — it puts the annual
 * bills in the months they actually fall, which is the entire difference
 * between a forecast and a ruler held against a chart.
 *
 * Two possible bases, and the caller is told which was used:
 *   budget  — the user's own figures for that year, when they have filled any
 *             in. Their intent beats our measurement.
 *   ritme   — measured from the transactions. Always available, needs no setup.
 *
 * The current month is pro-rated by the days still to come, so the line
 * continues from today rather than jumping at the month boundary.
 *
 * Returns null when there is nothing to stand on — no balance, or no history
 * to learn a rhythm from. A forecast from no information is a drawing.
 */
export function forecastBalance({ txs, cats, from, horizonMonths = 12, budget, today = new Date() }) {
  if (!from || !Number.isFinite(Number(from.balance)) || !from.date) return null;

  const budgetable = (cats || []).filter(c => !c.archived && c.id !== 'nog_te_verwerken');
  const years = [...new Set((txs || []).filter(t => t && t.date).map(t => t.date.slice(0, 4)))].sort();
  if (!years.length) return null;

  const expByMonth = Array(12).fill(0);
  const incByMonth = Array(12).fill(0);
  let basis = 'ritme';

  const sumBudget = (side) => {
    const out = Array(12).fill(0);
    let any = false;
    for (const arr of Object.values(side || {})) {
      if (!Array.isArray(arr)) continue;
      for (let i = 0; i < 12; i++) {
        const v = Number(arr[i]) || 0;
        if (v) any = true;
        out[i] += v;
      }
    }
    return { out, any };
  };

  const bExp = sumBudget(budget && budget.expense);
  const bInc = sumBudget(budget && budget.income);
  if (bExp.any || bInc.any) {
    basis = 'budget';
    for (let i = 0; i < 12; i++) { expByMonth[i] = bExp.out[i]; incByMonth[i] = bInc.out[i]; }
  } else {
    try {
      for (const row of classifyRhythm(txs, budgetable, { years, direction: 'out' }).rows) {
        // A payee that has stopped must not be projected forward; that is the
        // same judgement BudgetSeedFlow makes by unticking it on arrival.
        if (row.ended || row.rhythm === RHYTHMS.ONE_OFF) continue;
        for (let i = 0; i < 12; i++) expByMonth[i] += row.months[i] || 0;
      }
      for (const row of classifyRhythm(txs, budgetable, { years, direction: 'in' }).rows) {
        if (row.ended || row.rhythm === RHYTHMS.ONE_OFF) continue;
        for (let i = 0; i < 12; i++) incByMonth[i] += row.months[i] || 0;
      }
    } catch {
      return null;
    }
  }

  if (!expByMonth.some(v => v > 0) && !incByMonth.some(v => v > 0)) return null;

  const startKey = monthKeyOf(from.date);
  const todayKey = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}`;
  // Never project backwards over months that already happened.
  const firstKey = startKey > todayKey ? startKey : todayKey;

  let running = Number(from.balance);
  const points = [];
  const monthly = [];

  for (let i = 0; i <= horizonMonths; i++) {
    const key = addMonths(firstKey, i);
    const idx = Number(key.slice(5, 7)) - 1;
    let inc = incByMonth[idx];
    let exp = expByMonth[idx];

    if (i === 0) {
      /* Only the part of this month still to come. Day 20 of a 30-day month
         means two thirds of its bills are already in the balance we start
         from, and counting them again would draw a cliff that will not
         happen. Pro-rating is crude for a single annual bill, but a whole
         month double-counted is cruder. */
      const dim = daysInMonth(key);
      const elapsed = (key === todayKey) ? Math.min(today.getDate(), dim) : 0;
      const share = Math.max(0, (dim - elapsed) / dim);
      inc *= share;
      exp *= share;
    }

    running += inc - exp;
    const date = endOfMonthKey(key);
    if (date > from.date) {
      points.push({ date, balance: r2(running), projected: true, counterparty: '', amount: r2(inc - exp), stored: false });
      monthly.push({ key, inc: r2(inc), exp: r2(exp), net: r2(inc - exp) });
    }
  }

  if (!points.length) return null;

  let lowest = points[0];
  for (const p of points) if (p.balance < lowest.balance) lowest = p;
  const belowZero = points.find(p => p.balance < 0) || null;

  return { points, monthly, basis, lowest, belowZero, from: { date: from.date, balance: r2(Number(from.balance)) } };
}

/* ═══ When money is actually spent ═══ */

const DAY_LABELS = ['ma', 'di', 'wo', 'do', 'vr', 'za', 'zo'];

/**
 * spendByDayHour({ txs, cats, from, to })
 *
 * Spending by weekday and hour of day.
 *
 * Keyed on the PURCHASE moment from parseEvidence, never tx.date: the bank
 * books card payments one to six days late — measured at 331 of 366 card
 * lines disagreeing — so a weekday read off the booking date names the wrong
 * day about nine times out of ten. That makes this view meaningless unless it
 * uses the description's own timestamp, which is also the only place an hour
 * exists at all.
 *
 * Only card and wallet payments carry a time. Direct debits and transfers do
 * not, so they are counted in the day totals but cannot appear in the grid,
 * and the caller is told how much that is — a heatmap that quietly omits the
 * mortgage should say so.
 */
export function spendByDayHour({ txs, cats, from, to }) {
  const grid = Array.from({ length: 7 }, () => Array(24).fill(0));
  const byDay = Array(7).fill(0);
  const byHour = Array(24).fill(0);
  let total = 0, timed = 0, untimed = 0, timedTotal = 0;

  for (const t of txs || []) {
    if (!t || !t.date) continue;
    const amt = spendingAmount(cats, t);
    /* Positive contributions only. A refund has a negative spendingAmount and
       cannot be drawn as "less dark than empty", so the grid is gross spend
       by construction — which is why the caller reports the timed figure on
       its own rather than as a share of a total that is netted elsewhere. */
    if (amt <= 0) continue;
    const e = parseEvidence(t);
    const date = e.date || t.date;
    const mk = monthKeyOf(date);
    if ((from && mk < from) || (to && mk > to)) continue;

    const d = new Date(`${date}T00:00:00Z`);
    if (Number.isNaN(d.getTime())) continue;
    const dow = (d.getUTCDay() + 6) % 7;          // 0 = maandag, as a week is read here

    total += amt;
    byDay[dow] += amt;

    if (e.time) {
      const hh = Number(e.time.slice(0, 2));
      if (Number.isFinite(hh) && hh >= 0 && hh < 24) {
        grid[dow][hh] += amt;
        byHour[hh] += amt;
        timed += 1;
        timedTotal += amt;
        continue;
      }
    }
    untimed += 1;
  }

  let peak = { day: 0, hour: 0, value: 0 };
  for (let d = 0; d < 7; d++) {
    for (let h = 0; h < 24; h++) if (grid[d][h] > peak.value) peak = { day: d, hour: h, value: grid[d][h] };
  }

  return {
    grid: grid.map(r => r.map(r2)),
    byDay: byDay.map(r2),
    byHour: byHour.map(r2),
    total: r2(total),
    timedTotal: r2(timedTotal),
    timed, untimed,
    peak: { ...peak, value: r2(peak.value), label: `${DAY_LABELS[peak.day]} ${String(peak.hour).padStart(2, '0')}u` },
    dayLabels: DAY_LABELS,
  };
}

/* ═══ The savings account, alongside the current one ═══ */

/**
 * savingsSeries({ txs, anchor })
 *
 * The savings balance over time, so it can be drawn next to the current
 * account and the relationship between the two is visible: money leaving the
 * one and arriving in the other on the same day should look like exactly
 * that.
 *
 * DERIVED, NOT MEASURED, and the difference matters more here than anywhere
 * else on this screen. There is no statement for the savings account — the
 * only evidence is the transfers seen from the current account's side, so a
 * transfer out of the current account is a deposit here (hence the sign
 * flip, the same one computeSavings applies). Three things are therefore
 * invisible: interest, money moved in from anywhere other than this current
 * account, and any standing order between two accounts the app never sees.
 * The line drifts from reality by exactly those amounts until the next time
 * the user vouches for a balance.
 *
 * Tracks ONE account, the spaarrekening, for the reason savings.js documents:
 * pooling pensioensparen, beleggingen and the children's account into a
 * single figure reported more money than the account being named held.
 *
 * Anchored on the balance the user entered on the Sparen tab. Without one the
 * series is relative and says so, exactly like balanceSeries.
 */
export function savingsSeries({ txs, anchor }) {
  const isSavings = (t) => t.categoryId === 'sparen' && t.subCategoryId === SAVINGS_ACCOUNT_SUB;

  const list = (txs || [])
    .map((t, i) => ({ t, i }))
    .filter(({ t }) => t && t.date && isSavings(t) && Number.isFinite(Number(t.amount)))
    .sort((a, b) => a.t.date.localeCompare(b.t.date) || a.i - b.i)
    .map(({ t }) => t);

  if (!list.length) {
    return { points: [], mode: BALANCE_MODES.EMPTY, min: null, max: null };
  }

  // A payment out of the current account is a deposit into this one.
  const deltaOf = (t) => -(Number(t.amount) || 0);
  const anchorBal = anchor && Number.isFinite(Number(anchor.balance)) ? Number(anchor.balance) : null;

  const bal = new Array(list.length).fill(0);
  let mode;

  if (anchorBal !== null && anchor.date) {
    mode = BALANCE_MODES.ANCHOR;
    let ai = -1;
    for (let i = 0; i < list.length; i++) if (list[i].date <= anchor.date) ai = i;
    if (ai === -1) {
      // The vouched balance predates every transfer, so it is the balance
      // BEFORE the first one rather than after it.
      bal[0] = anchorBal + deltaOf(list[0]);
      for (let i = 1; i < list.length; i++) bal[i] = bal[i - 1] + deltaOf(list[i]);
    } else {
      bal[ai] = anchorBal;
      for (let i = ai - 1; i >= 0; i--) bal[i] = bal[i + 1] - deltaOf(list[i + 1]);
      for (let i = ai + 1; i < list.length; i++) bal[i] = bal[i - 1] + deltaOf(list[i]);
    }
  } else {
    mode = BALANCE_MODES.RELATIVE;
    bal[0] = deltaOf(list[0]);
    for (let i = 1; i < list.length; i++) bal[i] = bal[i - 1] + deltaOf(list[i]);
  }

  const points = list.map((t, i) => ({
    id: t.id,
    date: t.date,
    amount: r2(deltaOf(t)),
    balance: r2(bal[i]),
    stored: false,
    counterparty: t.counterparty || '',
  }));

  let min = points[0], max = points[0];
  for (const p of points) {
    if (p.balance < min.balance) min = p;
    if (p.balance > max.balance) max = p;
  }

  return { points, mode, min, max };
}

/**
 * combineSeries(a, b)
 *
 * Two step series added together — what the household holds in total.
 *
 * Both are step functions, so the sum changes whenever EITHER changes, and
 * the combined series needs a point at the union of both timelines. Taking
 * only one side's dates would miss every move the other made in between and
 * draw a total that was never true.
 *
 * Before a series records its first movement it still HELD something, and
 * that level is known: a step series' value before its first point is that
 * point's balance minus the movement that produced it. Starting both sides at
 * zero instead would make the total jump by a whole account balance on the
 * day of its first transfer — a windfall that never happened, on the one line
 * whose job is to say whether the household is going forward. An account
 * whose first savings transfer is a year into the history would show a flat
 * zichtrekening-only total and then a €10.000 step.
 *
 * For a relative series the formula is self-cancelling (its first balance IS
 * its first movement), so this stays zero exactly where zero is right.
 */
export function combineSeries(a, b) {
  const A = (a && a.points) || [];
  const B = (b && b.points) || [];
  if (!A.length) return B.map(p => ({ ...p }));
  if (!B.length) return A.map(p => ({ ...p }));

  const dates = [...new Set([...A.map(p => p.date), ...B.map(p => p.date)])].sort();
  let ia = 0, ib = 0;
  let va = r2(A[0].balance - A[0].amount);
  let vb = r2(B[0].balance - B[0].amount);
  const out = [];
  for (const date of dates) {
    while (ia < A.length && A[ia].date <= date) { va = A[ia].balance; ia++; }
    while (ib < B.length && B[ib].date <= date) { vb = B[ib].balance; ib++; }
    out.push({ id: `sum_${date}`, date, amount: 0, balance: r2(va + vb), stored: false, counterparty: '' });
  }
  return out;
}

/* ═══ Month-to-date pace ═══ */

/**
 * monthToDate({ expanded, cats, budget, today })
 *
 * "Day 18 of November, 71% of the month gone, 64% of the budget spent."
 *
 * THE NAIVE VERSION OF THIS IS WRONG, and wrong in the direction that makes
 * people distrust the app. A budget line is twelve numbers, and the whole
 * point of how they are built (rhythm.js) is that annual and monthly bills
 * sit in the months they actually fall. Rent leaves on the 1st. So a plain
 * "share of budget spent against share of month elapsed" reads 95% spent on
 * day two of every month, screams, and is right about nothing.
 *
 * So the month is split the way the rest of the app splits it: FIXED lines
 * (subcategories tagged `vast`) are not paced at all — they are either paid
 * or they are still coming, and both are facts rather than warnings. Only
 * the VARIABLE half, the half you can still do something about today, is
 * held against the clock.
 *
 * Returns null without a budget for this month, because pace against nothing
 * is just a spending figure the dashboard already shows.
 */
export function monthToDate({ expanded, cats, budget, today = new Date() }) {
  const y = today.getFullYear();
  const mIdx = today.getMonth();
  const key = `${y}-${String(mIdx + 1).padStart(2, '0')}`;
  const daysInMonth = new Date(Date.UTC(y, mIdx + 1, 0)).getUTCDate();
  const day = Math.min(today.getDate(), daysInMonth);
  const elapsed = day / daysInMonth;

  const expense = (budget && budget.expense) || {};

  /* Budget for THIS month, split by the subcategory's own type. Excluded
     subcategories are skipped on both sides — the actuals drop their
     transactions, so counting their budget would invent an underspend. */
  let budgetFixed = 0, budgetVar = 0;
  const subType = new Map();
  for (const c of cats || []) {
    if (c.type === 'inkomsten' || c.archived || c.id === 'nog_te_verwerken') continue;
    for (const s of c.subs || []) {
      if (s.excluded) continue;
      const fixed = (s.type || 'variabel') === 'vast';
      subType.set(s.id, fixed ? 'vast' : 'variabel');
      const arr = expense[s.id];
      if (!Array.isArray(arr)) continue;
      const v = Number(arr[mIdx]) || 0;
      if (fixed) budgetFixed += v; else budgetVar += v;
    }
  }

  if (budgetFixed + budgetVar <= 0) return null;

  let spentFixed = 0, spentVar = 0;
  const bySub = new Map();
  for (const t of expanded || []) {
    if (!t || !t.date || monthKeyOf(t.date) !== key) continue;
    const amt = spendingAmount(cats, t);
    if (amt === 0) continue;
    const kind = subType.get(t.subCategoryId);
    if (kind === 'vast') spentFixed += amt;
    else spentVar += amt;           // uncategorised counts as variable: it is
    if (t.subCategoryId) bySub.set(t.subCategoryId, (bySub.get(t.subCategoryId) || 0) + amt);
  }

  /* Per-line pace, so the headline can point at what is actually driving it.
     Only variable lines with a budget: a fixed line is never "ahead". */
  const lines = [];
  for (const c of cats || []) {
    if (c.type === 'inkomsten' || c.archived || c.id === 'nog_te_verwerken') continue;
    for (const s of c.subs || []) {
      if (s.excluded || subType.get(s.id) !== 'variabel') continue;
      const arr = expense[s.id];
      const b = Array.isArray(arr) ? Number(arr[mIdx]) || 0 : 0;
      if (b <= 0) continue;
      const spent = bySub.get(s.id) || 0;
      lines.push({
        subId: s.id, name: s.name, catName: c.name, color: c.color,
        budget: r2(b), spent: r2(spent),
        share: spent / b,
        ahead: r2(spent - b * elapsed),       // euros ahead of the clock
      });
    }
  }
  lines.sort((a, b) => b.ahead - a.ahead);

  const shareVar = budgetVar > 0 ? spentVar / budgetVar : null;
  return {
    key, day, daysInMonth, elapsed: Math.round(elapsed * 1000) / 1000,
    budgetFixed: r2(budgetFixed), budgetVar: r2(budgetVar),
    spentFixed: r2(spentFixed), spentVar: r2(spentVar),
    shareVar,
    /* Ahead of, or behind, where the clock says you would be. Positive means
       spending faster than the month is passing. */
    aheadBy: shareVar === null ? null : r2(spentVar - budgetVar * elapsed),
    /* What the month ends at if the rest of it looks like the part so far.
       Fixed costs are added whole, since they are due whether or not they
       have left yet. */
    projected: shareVar === null ? null : r2(budgetFixed + (elapsed > 0 ? spentVar / elapsed : 0)),
    lines: lines.filter(l => l.ahead > 0).slice(0, 4),
    overBudget: lines.filter(l => l.spent > l.budget).length,
  };
}
