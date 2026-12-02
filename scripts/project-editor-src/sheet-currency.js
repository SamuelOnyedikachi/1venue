/** Currency number formats for sheets: stored as "cur:NGN", rendered per viewer with Intl (their locale). */
export const CURRENCY_CODES = [
  'NGN', 'USD', 'EUR', 'GBP', 'GHS', 'KES', 'ZAR', 'XOF', 'XAF', 'EGP', 'TZS', 'UGX', 'RWF', 'ETB', 'MAD',
  'INR', 'JPY', 'CNY', 'CAD', 'AUD', 'NZD', 'AED', 'SAR', 'BRL', 'MXN', 'CHF', 'SEK', 'NOK', 'DKK', 'PLN',
  'TRY', 'KRW', 'SGD', 'HKD', 'PHP', 'IDR', 'PKR', 'BDT',
];

// Where Intl's narrow symbol is ambiguous or not what people write, use the exact local symbol.
const SYMBOLS = {
  NGN: '₦', GHS: '₵', KES: 'KSh', ZAR: 'R', XOF: 'CFA', XAF: 'FCFA', EGP: 'E£', TZS: 'TSh', UGX: 'USh', RWF: 'RF',
  ETB: 'Br', MAD: 'MAD', INR: '₹', JPY: '¥', CNY: '¥', CAD: 'CA$', AUD: 'A$', NZD: 'NZ$', BRL: 'R$', MXN: 'MX$',
  SGD: 'S$', HKD: 'HK$', USD: '$', EUR: '€', GBP: '£', KRW: '₩', PHP: '₱', TRY: '₺', PLN: 'zł', CHF: 'CHF',
  SEK: 'kr', NOK: 'kr', DKK: 'kr', AED: 'AED', SAR: 'SAR', IDR: 'Rp', PKR: 'Rs', BDT: '৳',
};

export const FALLBACK_CURRENCY = 'NGN';
export const isCurrencyFormat = (v) => typeof v === 'string' && /^cur:[A-Z]{3}$/.test(v);
export const currencyOf = (v) => (isCurrencyFormat(v) ? v.slice(4) : '');
export const toCurrencyFormat = (code) => 'cur:' + String(code || FALLBACK_CURRENCY).toUpperCase();

export function userLocale() {
  try { return (navigator.languages && navigator.languages[0]) || navigator.language || 'en'; } catch (_) { return 'en'; }
}

export function symbolFor(code, locale = userLocale()) {
  const c = String(code || '').toUpperCase();
  if (SYMBOLS[c]) return SYMBOLS[c];
  try {
    const p = new Intl.NumberFormat(locale, { style: 'currency', currency: c, currencyDisplay: 'narrowSymbol' }).formatToParts(0);
    return (p.find((x) => x.type === 'currency') || {}).value || c;
  } catch (_) { return c; }
}

export function currencyName(code, locale = userLocale()) {
  try { return new Intl.DisplayNames([locale], { type: 'currency' }).of(code) || code; } catch (_) { return code; }
}

export function digitsFor(code) {
  try { return new Intl.NumberFormat('en', { style: 'currency', currency: code }).resolvedOptions().maximumFractionDigits; } catch (_) { return 2; }
}

/**
 * jSuites mask for a currency in the viewer's locale: their grouping + decimal separators, the exact symbol
 * before or after the number the way their locale writes it. `probe(mask)` should return false when the
 * mask engine can't render it (some letter prefixes), in which case the symbol moves after the number.
 */
export function currencyMask(code, locale = userLocale(), probe = null) {
  const digits = digitsFor(code);
  let group = ',', decimal = '.', symbolFirst = true, gap = '';
  try {
    const parts = new Intl.NumberFormat(locale, { style: 'currency', currency: code, minimumFractionDigits: digits, maximumFractionDigits: digits }).formatToParts(-1234567.5);
    const g = parts.find((p) => p.type === 'group'); const d = parts.find((p) => p.type === 'decimal');
    if (g && g.value) group = g.value;
    if (d && d.value) decimal = d.value;
    const ci = parts.findIndex((p) => p.type === 'currency');
    const ni = parts.findIndex((p) => p.type === 'integer');
    symbolFirst = ci < ni;
    const lit = symbolFirst ? parts[ci + 1] : parts[ci - 1];
    if (lit && lit.type === 'literal') gap = lit.value;
  } catch (_) { /* defaults */ }
  if (group === decimal) group = decimal === ',' ? '.' : ',';
  const core = '#' + group + '##0' + (digits > 0 ? decimal + '0'.repeat(digits) : '');
  const sym = symbolFor(code, locale);
  const build = (first) => (first ? sym + (gap || (sym.length > 1 && /[A-Za-z]$/.test(sym) ? ' ' : '')) + core : core + (gap || ' ') + sym);
  let mask = build(symbolFirst);
  if (probe && !probe(mask)) mask = build(false);
  return mask;
}

export function currencyOptions(locale = userLocale(), defaultCode = FALLBACK_CURRENCY) {
  const codes = CURRENCY_CODES.includes(defaultCode) ? CURRENCY_CODES : [defaultCode, ...CURRENCY_CODES];
  return codes.map((code) => ({ code, symbol: symbolFor(code, locale), name: currencyName(code, locale) }));
}
