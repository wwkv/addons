/*
 * The savings waterfall — one definition.
 *
 * This block previously existed twice, verbatim: once in App.jsx (to feed the
 * Sparen notification dot) and once in SavingsTab (to render the page). Two
 * copies of the same arithmetic drift the moment either is touched, and the
 * numbers they produce sit next to each other in the UI.
 *
 * Two distinct notions of "savings" live here and they are not the same set:
 *   - the BALANCE tracks one account (see SAVINGS_ACCOUNT_SUB below);
 *   - the BUFFER excludes the whole `sparen` category from necessary spending,
 *     because none of it is spending, whichever account it lands in.
 */
/* The Sparen tab tracks ONE account: the spaarrekening.
   It used to match the whole `sparen` category, which pooled Pensioensparen,
   Beleggingen and Spaarrekening Kinderen into the same figure — three separate
   pots of money reported as one balance, so the number read higher than the
   account it claimed to show. Those are still categorised and still counted as
   transfers everywhere else; they just are not this account. */
export const SAVINGS_ACCOUNT_SUB = "spaarrekening";

/* Money is assigned to potjes in €250 blocks, so anything below that cannot be
   distributed. Prompts keyed on this rather than on "> 0", which nagged about
   amounts you had no way to act on. */
export const ASSIGN_BLOCK = 250;
const isSavingsAccountTx = (tx) =>
  tx.categoryId === "sparen" && tx.subCategoryId === SAVINGS_ACCOUNT_SUB;

export function computeSavings({ txs, expanded, cats, year, savings, settings, commitmentKeys, keyOf }) {
  const startOfYear = `${year}-01-01`;
  const knownDate = savings?.knownDate || "";

  /* Back-solve the 1 Jan balance from the balance the user actually vouched
     for, in whichever direction that balance lies.

     This used to filter `date >= startOfYear && date <= knownDate`, which is
     an empty range whenever the vouched date falls in an EARLIER year — and
     jan1Balance then silently became knownBalance itself, ignoring every
     transfer in between. A balance vouched once in November and never
     updated therefore understated the savings total for the whole of the
     following year. Harmless while nothing sat beside it; the Verloop tab
     now draws the same account from the same anchor, so the two figures
     would have disagreed on screen. */
  const netWhere = (inRange) => txs
    .filter(tx => isSavingsAccountTx(tx) && inRange(tx.date))
    .reduce((sum, tx) => sum + (-(tx.amount || 0)), 0);

  const vouched = savings?.knownBalance || 0;
  let jan1Balance;
  if (!knownDate) {
    jan1Balance = vouched;
  } else if (knownDate >= startOfYear) {
    jan1Balance = vouched - netWhere(d => d >= startOfYear && d <= knownDate);
  } else {
    /* Vouched before this year: roll it FORWARD to 1 Jan rather than
       backwards. Strictly before startOfYear — a transfer dated 1 January
       belongs to this year and is already in totalSavedThisYear below, so
       including it here would count it twice. */
    jan1Balance = vouched + netWhere(d => d > knownDate && d < startOfYear);
  }

  const yearTxs = txs.filter(tx => isSavingsAccountTx(tx) && tx.date >= startOfYear);
  const totalSavedThisYear = yearTxs.reduce((sum, tx) => sum + (-(tx.amount || 0)), 0);
  const liveTotal = jan1Balance + totalSavedThisYear;

  /* Buffer target: average monthly necessary spend × multiplier. Averaged over
     months that actually have such spending, not calendar months, so a
     part-way-through year isn't diluted toward zero. */
  const data = expanded ?? txs;
  const yearExpenses = data.filter(t => t.date.startsWith(String(year)) && Number(t.amount) < 0);
  const nodigTxs = yearExpenses.filter(t => {
    const cat = cats.find(c => c.id === t.categoryId);
    const sub = cat ? cat.subs.find(ss => ss.id === t.subCategoryId) : null;
    if (!cat || !sub || sub.excluded || cat.id === "sparen") return false;
    return (sub.necessity || "nodig") !== "luxe";
  });
  const uniqueMonths = new Set(nodigTxs.map(t => t.date.substring(0, 7)));
  const totalNodigSpend = Math.abs(nodigTxs.reduce((sum, t) => sum + Number(t.amount), 0));
  const monthsCounted = uniqueMonths.size;
  const avgMonthlyNodig = totalNodigSpend / (monthsCounted > 0 ? monthsCounted : 1);
  const bufferTarget = Math.ceil((avgMonthlyNodig * (settings?.bufferMultiplier || 5)) / 500) * 500;

  /* The same necessary spending, split into what is already recognised as a
     recurring commitment and what is not (groceries, fuel, pharmacy…).
     Computed HERE, from the identical `nodigTxs` set the buffer uses, so the
     dashboard breakdown and the buffer can never disagree — reimplementing the
     filter elsewhere drifted by €4,50/month, which was enough to cross a €500
     rounding boundary and show two different buffer targets. */
  let fixedPart = 0;
  if (commitmentKeys && keyOf) {
    for (const t of nodigTxs) {
      if (commitmentKeys.has(keyOf(t))) fixedPart += Math.abs(Number(t.amount));
    }
  }
  const div = monthsCounted > 0 ? monthsCounted : 1;
  const baseline = {
    fixed: fixedPart / div,
    variable: (totalNodigSpend - fixedPart) / div,
    total: avgMonthlyNodig,
    monthsCounted,
  };

  /* Reality waterfall: the buffer fills first, then each pot takes what it
     asked for out of whatever cash is left. `saved` is intent; `allocated` is
     intent capped by money that actually exists. */
  const bufferAllocated = Math.min(liveTotal, bufferTarget);
  let rollingAvailable = Math.max(0, liveTotal - bufferAllocated);
  const potsWithAllocation = (savings?.pots || []).map(pot => {
    const intent = Number(pot.saved) || 0;
    const allocated = Math.min(intent, rollingAvailable);
    rollingAvailable -= allocated;
    return { ...pot, intent, allocated };
  });

  return {
    jan1Balance,
    totalSavedThisYear,
    liveTotal,
    avgMonthlyNodig,
    monthsCounted,
    baseline,
    bufferTarget,
    bufferAllocated,
    // Guarded rather than leaning on `NaN || 0`: with no necessary spending
    // recorded there is no target, and 0% would read as "you have nothing".
    bufferPct: bufferTarget > 0 ? Math.min(100, (bufferAllocated / bufferTarget) * 100) : null,
    potsWithAllocation,
    unassigned: rollingAvailable,
  };
}
