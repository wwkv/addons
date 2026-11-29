import { parseEuropeanAmount, parseAmountAuto } from './formatters.js';

export function parseCSV(text) {
  const lines = text.split("\n").filter(l => l.trim());
  if (lines.length < 2) return [];
  const hdr = lines[0];
  const sep = hdr.includes("\t") ? "\t" : hdr.includes(";") ? ";" : ",";
  const parseLine = (line) => {
    const result = [];
    let cur = "", inQ = false;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (ch === '"') inQ = !inQ;
      else if (ch === sep && !inQ) { result.push(cur.trim()); cur = ""; }
      else cur += ch;
    }
    result.push(cur.trim());
    return result;
  };
  const h = parseLine(hdr).map(x => x.toLowerCase().replace(/['"]/g, ""));
  const isPayPal = h.includes("naam") || h.includes("name") || h.some(x => x.includes("bruto"));
  const di = h.findIndex(x => x.includes("datum"));
  const ai = isPayPal
    ? h.findIndex(x => x.includes("bruto") || x.includes("gross"))
    : h.findIndex(x => x.includes("bedrag"));
  const ci = isPayPal
    ? h.findIndex(x => x.includes("naam") || x.includes("name"))
    : h.findIndex(x => x.includes("tegenpartij") && !x.includes("rekening") && !x.includes("adres"));
  // Support both old ("type") and new ("omschrijving") PayPal column layouts
  const ti = h.findIndex(x => x.includes("type") || x === "omschrijving");
  const mi = isPayPal
    ? h.findIndex(x => x.includes("itemtitel") || x.includes("item title") || x === "omschrijving" || x === "type")
    : h.findIndex(x => x.includes("mededeling"));
  /* "Saldo na verrichting" — the account balance AFTER this transaction, which
     Crelan puts on every line and this parser used to throw away.

     Worth capturing for two reasons. It is the only ABSOLUTE figure in the
     file: amounts alone describe the shape of a balance but never its level,
     so without this a balance chart can only ever be relative to its own first
     row. And it is independently checkable — balance(previous) + amount must
     equal balance(this one) — which is the only way the app can notice that an
     import was partial. Verified against a real export: 125 of 125 consecutive
     steps reconcile to the cent.

     PayPal exports have no such column (their balance is the PayPal wallet,
     not the current account), so it is only looked for on bank files. */
  const bi = isPayPal ? -1 : h.findIndex(x => x.includes("saldo"));
  if (di === -1 || ai === -1) return [];

  // Detect date format: if any date has the second segment > 12 it must be M/DD/YYYY (US format)
  const isUSDateFormat = lines.slice(1).some(l => {
    const val = (parseLine(l)[di] || "").replace(/['"]/g, "");
    const dp = val.match(/(\d{1,2})[\/\-\.](\d{1,2})[\/\-\.](\d{4})/);
    return dp && parseInt(dp[2]) > 12;
  });

  const txs = [];
  for (let i = 1; i < lines.length; i++) {
    const cols = parseLine(lines[i]);
    if (cols.length < 2) continue;
    const typeVal = (ti >= 0 ? cols[ti] : "").trim();
    const counterpartyVal = (ci >= 0 ? cols[ci] : "").trim();
    if (isPayPal) {
      if (typeVal === "Bankstorting naar PP-rekening") continue;
      if (!counterpartyVal) continue;
    }
    const dp = (cols[di] || "").match(/(\d{1,2})[\/\-\.](\d{1,2})[\/\-\.](\d{4})/);
    if (!dp) continue;
    /* The bank half uses parseAmountAuto, which works out the decimal
       separator instead of assuming one. Crelan writes dot decimals ("-4.20",
       "-.42") but the Belgian convention is the comma, and getting that
       backwards multiplies every amount by 100 — consistently enough that the
       balance column still reconciles, so nothing downstream notices. The old
       `parseFloat(s.replace(",", "."))` read today's files correctly and only
       failed on a thousands separator (NaN, so the row was dropped outright);
       parseAmountAuto handles both and keeps the row.

       PayPal stays on parseEuropeanAmount: its export really is comma-decimal
       and that path is not what this change is about. */
    const amt = isPayPal ? parseEuropeanAmount(cols[ai] ?? "") : parseAmountAuto(cols[ai] || "0");
    if (isNaN(amt)) continue;
    const bal = bi >= 0 ? parseAmountAuto(cols[bi] ?? "") : NaN;
    const day = isUSDateFormat ? dp[2] : dp[1];
    const month = isUSDateFormat ? dp[1] : dp[2];
    txs.push({
      id: `tx_${Date.now()}_${i}_${Math.random().toString(36).slice(2, 6)}`,
      date: `${dp[3]}-${month.padStart(2, "0")}-${day.padStart(2, "0")}`,
      amount: amt,
      counterparty: counterpartyVal,
      type: typeVal,
      description: (mi >= 0 ? cols[mi] : "").trim(),
      categoryId: null, subCategoryId: null, splits: null, comment: "",
      // null, not 0: "the bank did not tell us" and "the account was empty"
      // are different facts, and 0 would plot as a real balance.
      balance: Number.isFinite(bal) ? bal : null,
      source: isPayPal ? "paypal" : "crelan",
    });
  }
  return txs;
}
