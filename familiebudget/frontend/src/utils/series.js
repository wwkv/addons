import { isRepayment, isSubExcluded, spendingAmount } from './helpers.js';
import { classifyRhythm, RHYTHMS } from './rhythm.js';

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
 * Returns null when there is not enough complete history for two windows,
 * because two months against one is not a comparison.
 */
export function compareWindows({ flows, mix, n = 6 }) {
  const complete = (flows && flows.complete) || [];
  if (complete.length < 4) return null;

  const span = Math.min(n, Math.floor(complete.length / 2));
  if (span < 2) return null;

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
