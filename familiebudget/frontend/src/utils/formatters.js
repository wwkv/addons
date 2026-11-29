/* Formatting helpers */
export const fmt = (n) => {
  const f = Math.abs(n).toLocaleString("nl-BE", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return n < 0 ? `\u2212\u20AC${f}` : `\u20AC${f}`;
};
/* Whole euros, same sign convention as fmt (real U+2212 minus, not a hyphen).
   For dense grids where two decimals do not fit — the budget table's 56px
   month columns. It exists so those screens stop rolling their own formatter
   and getting "€-500" where the rest of the app shows "−€500". */
export const fmt0 = (n) => {
  const f = Math.round(Math.abs(n || 0)).toLocaleString("nl-BE", { maximumFractionDigits: 0 });
  return n < 0 ? `−€${f}` : `€${f}`;
};
export const fD = (d) => { const [y, m, day] = d.split("-"); return `${day}/${m}/${y}`; };
export const mN = (m) => ["Jan", "Feb", "Mrt", "Apr", "Mei", "Jun", "Jul", "Aug", "Sep", "Okt", "Nov", "Dec"][parseInt(m) - 1] || m;


export function parseEuropeanAmount(raw) {
  if (raw == null || String(raw).trim() === "") return NaN;
  const s = String(raw).trim().replace(/\./g, "").replace(",", ".");
  return parseFloat(s);
}

/*
 * A money string whose decimal separator is not known in advance.
 *
 * Crelan writes DOT decimals — "-4.20", "-.42", "9999.99" — while
 * parseEuropeanAmount assumes the Belgian comma and strips dots as thousands
 * separators. Feeding a Crelan amount to that yields -420 instead of -4,20:
 * every figure in the app a hundred times too large, silently. Silently,
 * because the error is perfectly consistent — a balance column scaled by 100
 * still reconciles against amounts scaled by 100, so the obvious check passes
 * while every number on screen is wrong.
 *
 * So the separator is DECIDED, not assumed:
 *   both present              → the LAST one is the decimal ("1.234,56", "1,234.56")
 *   comma only                → decimal ("123,45")
 *   one dot, 1-2 digits after → decimal ("123.45", "-.42")
 *   one dot, 3 digits after   → thousands ("1.234"); no bank writes three
 *                               decimals, and every observed amount has two
 *   several dots              → all thousands ("1.234.567")
 *
 * Returns NaN for anything it cannot read, which callers already treat as
 * "skip this row" — better than a confident wrong number in a finance app.
 */
export function parseAmountAuto(raw) {
  if (raw == null) return NaN;
  const s = String(raw).trim().replace(/[\s  ]/g, "");
  if (s === "") return NaN;
  if (!/^[-+]?[\d.,]*\d[\d.,]*$/.test(s)) return NaN;

  const lastDot = s.lastIndexOf(".");
  const lastComma = s.lastIndexOf(",");
  let out;

  if (lastDot >= 0 && lastComma >= 0) {
    const dec = lastDot > lastComma ? "." : ",";
    const thou = dec === "." ? "," : ".";
    out = s.split(thou).join("").replace(dec, ".");
  } else if (lastComma >= 0) {
    // Several commas can only have been thousands separators.
    out = (s.match(/,/g) || []).length > 1 ? s.split(",").join("") : s.replace(",", ".");
  } else if (lastDot >= 0) {
    const parts = s.split(".");
    out = (parts.length > 2 || parts[parts.length - 1].length === 3) ? parts.join("") : s;
  } else {
    out = s;
  }

  const n = parseFloat(out);
  return Number.isFinite(n) ? n : NaN;
}
