import { parseCounterparty, merchantKey } from './counterparty.js';
import { MULTI } from './rules.js';
import { isRepayment, isSubExcluded } from './helpers.js';

/*
 * ═══════════════════════════════════════════════════════════
 *   Steady streams, and when they change
 * ═══════════════════════════════════════════════════════════
 *
 * "This subscription got more expensive" and "my salary changed" are the same
 * question asked of money going two different ways: a payee that pays, or is
 * paid, on a cadence, whose amount took a STEP. So there is one detector run
 * in both directions, rather than a subscription watcher and an income
 * watcher that would drift apart.
 *
 * detectCommitments (recurring.js) already finds recurring payees and the
 * dashboard lists them — but only ever at their current figure, so a payee
 * that quietly rose from €23 to €31 looks exactly like one that did not.
 * That is the gap this fills.
 *
 * THE TRAP, and the reason this is not simply "compare the last two
 * payments": a bill that varies by nature is not a price rise. Energy moves
 * every month by design; so does a supermarket. Two guards keep them out:
 *
 *   1. A cadence of at least ~20 days. Groceries at the same shop recur every
 *      few days, and that is a habit, not a contract.
 *   2. Both SIDES of the step must be internally stable. A genuine price
 *      change reads €23, €23, €23, then €31, €31, €31 — steady, step,
 *      steady. Energy is noise throughout, and noise has no step.
 *
 * Note that the whole payee's variance is useless here, and tempting: a real
 * price rise makes the overall spread large by construction, so the cadence
 * test recurring.js uses (cv < 0.25 over everything) would reject precisely
 * the payees this is looking for. Stability has to be measured per side.
 */

const r2 = (n) => Math.round((Number(n) || 0) * 100) / 100;

const median = (xs) => {
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};

const cv = (xs) => {
  if (xs.length < 2) return 0;
  const mean = xs.reduce((a, b) => a + b, 0) / xs.length;
  if (mean <= 0) return 1;
  const sd = Math.sqrt(xs.reduce((a, b) => a + (b - mean) ** 2, 0) / xs.length);
  return sd / mean;
};

/** Days between consecutive dates, median — the payee's natural interval. */
function medianGap(dates) {
  if (dates.length < 2) return null;
  const gaps = [];
  for (let i = 1; i < dates.length; i++) {
    gaps.push((new Date(dates[i]) - new Date(dates[i - 1])) / 86400000);
  }
  return median(gaps);
}

export const STREAM_KINDS = {
  MONTHLY: 'maandelijks',
  QUARTERLY: 'per kwartaal',
  ANNUAL: 'jaarlijks',
  OTHER: 'periodiek',
};

const kindOfGap = (g) => {
  if (g >= 25 && g <= 35) return STREAM_KINDS.MONTHLY;
  if (g >= 80 && g <= 100) return STREAM_KINDS.QUARTERLY;
  if (g >= 350 && g <= 380) return STREAM_KINDS.ANNUAL;
  return STREAM_KINDS.OTHER;
};

/**
 * detectStepChanges({ txs, cats, direction })
 *
 * Recurring payees whose amount stepped up or down, plus the ones that seem
 * to have stopped altogether.
 *
 * `direction` is "out" for what you pay (subscriptions, contracts) or "in"
 * for what you receive (salary, benefits). Everything else is identical,
 * which is the point.
 *
 * Returns { changes, stopped, streams }
 *   changes[]  { key, name, from, to, delta, pct, since, kind, before, after }
 *   stopped[]  { key, name, monthly, lastDate, monthsQuiet, kind }
 *   streams[]  every payee that passed the cadence test, with its per-month
 *              figure — the denominator a caller needs to say "€31 on top of
 *              your €2.400 of monthly commitments"
 */
export function detectStepChanges({
  txs, cats, direction = 'out',
  window = 3, minOccurrences = 5,
  minPct = 0.05, minAbs = 1, maxSideCv = 0.12,
  minGapDays = 20, maxGapDays = 400,
  ignoreKeys = [],
} = {}) {
  const wantIncome = direction === 'in';
  const ignored = new Set(ignoreKeys);

  const groups = new Map();
  for (const t of txs || []) {
    if (!t || !t.date) continue;
    if (wantIncome ? !(t.amount > 0) : !(t.amount < 0)) continue;
    if (isSubExcluded(cats, t.categoryId, t.subCategoryId)) continue;
    // Money coming back into a spending category is not income.
    if (wantIncome && isRepayment(cats, t)) continue;

    const name = parseCounterparty(t.counterparty || '').name || (t.counterparty || '').trim();
    /* Aggregators settle arbitrary purchases under one name, so a "step"
       there is just a different shopping basket — the same reason
       recurring.js refuses to call them a commitment. */
    if (MULTI.some(re => re.test(name))) continue;

    const key = merchantKey(t.counterparty || '');
    if (!key || key.length <= 2 || ignored.has(key)) continue;

    let g = groups.get(key);
    if (!g) { g = { key, name, txs: [] }; groups.set(key, g); }
    g.txs.push(t);
  }

  const changes = [];
  const stopped = [];
  const streams = [];

  /* The most recent date anywhere, so "quiet since" is measured against the
     DATA rather than against today — a database last imported in July must
     not report every subscription in it as cancelled. */
  const latest = (txs || []).reduce((m, t) => (t && t.date && t.date > m ? t.date : m), '');

  for (const g of groups.values()) {
    const sorted = [...g.txs].sort((a, b) => a.date.localeCompare(b.date));
    const dates = [...new Set(sorted.map(t => t.date))];
    if (sorted.length < minOccurrences || dates.length < 3) continue;

    const gap = medianGap(dates);
    if (gap === null || gap < minGapDays || gap > maxGapDays) continue;

    const amounts = sorted.map(t => Math.abs(Number(t.amount) || 0));
    const kind = kindOfGap(gap);
    const typical = median(amounts);
    const perMonth = kind === STREAM_KINDS.MONTHLY ? typical
      : kind === STREAM_KINDS.QUARTERLY ? typical / 3
        : kind === STREAM_KINDS.ANNUAL ? typical / 12
          : typical * (30 / gap);

    streams.push({
      key: g.key, name: g.name, kind, gap: Math.round(gap),
      perMonth: r2(perMonth), typical: r2(typical),
      count: sorted.length, lastDate: dates[dates.length - 1],
    });

    /* Has it gone quiet? Only meaningful relative to how often it was due: a
       monthly payee missing for two of its own intervals has almost certainly
       stopped, while an annual one is absent eleven months out of twelve. The
       same reasoning rhythm.js applies to `ended`. */
    const daysSince = (new Date(latest) - new Date(dates[dates.length - 1])) / 86400000;
    if (daysSince > gap * 2.5 && daysSince > 45) {
      stopped.push({
        key: g.key, name: g.name, kind,
        monthly: r2(perMonth),
        lastDate: dates[dates.length - 1],
        monthsQuiet: Math.round(daysSince / 30),
      });
      continue;                      // a stopped payee's last step is not news
    }

    // ── The step itself ──
    const n = Math.min(window, Math.floor(amounts.length / 2));
    if (n < 2) continue;
    const after = amounts.slice(-n);
    const before = amounts.slice(-2 * n, -n);
    if (before.length < n) continue;

    const oldMed = median(before);
    const newMed = median(after);
    if (oldMed <= 0) continue;

    // Steady, step, steady — see the note at the top of this file.
    if (cv(before) > maxSideCv || cv(after) > maxSideCv) continue;

    const delta = newMed - oldMed;
    const pct = delta / oldMed;
    if (Math.abs(delta) < minAbs || Math.abs(pct) < minPct) continue;

    /* When it changed: the first payment of the newer group. Dates can repeat
       across transactions, so this indexes the sorted transactions rather
       than the unique dates. */
    const since = sorted[sorted.length - n].date;
    const scale = typical > 0 ? perMonth / typical : 1;

    changes.push({
      key: g.key, name: g.name, kind,
      from: r2(oldMed), to: r2(newMed),
      delta: r2(delta), pct: Math.round(pct * 1000) / 10,
      perMonthDelta: r2(delta * scale),
      since, count: sorted.length,
      before: before.map(r2), after: after.map(r2),
    });
  }

  // Biggest effect on the household first, in either direction.
  changes.sort((a, b) => Math.abs(b.delta) - Math.abs(a.delta));
  stopped.sort((a, b) => b.monthly - a.monthly);
  streams.sort((a, b) => b.perMonth - a.perMonth);

  return { changes, stopped, streams };
}

/**
 * steadyPosition({ txs, cats, ignoreKeys })
 *
 * Both directions at once: what reliably comes in, what reliably goes out,
 * and the difference — the household's structural position, before any of
 * the month-to-month noise.
 *
 * Worth having in one place because the two numbers only mean anything
 * together. Recurring income of €4.000 is neither good nor bad; €4.000 in
 * against €3.600 of standing commitments is the whole story.
 */
export function steadyPosition({ txs, cats, ignoreKeys = [] } = {}) {
  const out = detectStepChanges({ txs, cats, direction: 'out', ignoreKeys });
  const inc = detectStepChanges({ txs, cats, direction: 'in', ignoreKeys });

  const sum = (rows) => r2(rows.reduce((s, r) => s + r.perMonth, 0));

  return {
    out, inc,
    fixedOut: sum(out.streams),
    fixedIn: sum(inc.streams),
    surplus: r2(sum(inc.streams) - sum(out.streams)),
    /* Everything that moved, both directions, worst news first: a cost going
       up and income going down are both bad, so they rank by how much worse
       off the household is rather than by raw size. */
    changes: [
      ...out.changes.map(c => ({ ...c, direction: 'out' })),
      ...inc.changes.map(c => ({ ...c, direction: 'in' })),
    ].sort((a, b) => {
      const harm = (x) => (x.direction === 'out' ? x.perMonthDelta : -x.perMonthDelta);
      return harm(b) - harm(a);
    }),
  };
}
