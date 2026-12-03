/**
 * Currency configuration and minor units helper.
 * Never hardcodes currency factors or INR. Decides currency server-side.
 */

const CURRENCY_EXPONENTS = {
  USD: 2,
  EUR: 2,
  GBP: 2,
  CAD: 2,
  AUD: 2,
  AED: 2,
  INR: 2,
  SGD: 2,
  JPY: 0,
  KRW: 0,
  BHD: 3,
  KWD: 3,
  OMR: 3,
};

const ENABLED_CURRENCIES = Object.freeze(["USD"]);
const DEFAULT_BILLING_CURRENCY = (process.env.DEFAULT_BILLING_CURRENCY || "USD").toUpperCase();

/**
 * Get exponent (decimal places) for a currency. Defaults to 2 if unknown.
 */
function getCurrencyExponent(currency = DEFAULT_BILLING_CURRENCY) {
  const code = String(currency).toUpperCase();
  return CURRENCY_EXPONENTS[code] !== undefined ? CURRENCY_EXPONENTS[code] : 2;
}

/**
 * Get the multiplier factor from major to minor units (e.g. USD -> 100, JPY -> 1, KWD -> 1000).
 */
function getCurrencySubunitFactor(currency = DEFAULT_BILLING_CURRENCY) {
  const exponent = getCurrencyExponent(currency);
  return Math.pow(10, exponent);
}

/**
 * Convert major units (e.g. 7.00) to integer minor units (e.g. 700).
 * Never returns floating point.
 */
function toMinorUnits(amountMajor, currency = DEFAULT_BILLING_CURRENCY) {
  const factor = getCurrencySubunitFactor(currency);
  return Math.round(Number(amountMajor) * factor);
}

/**
 * Convert integer minor units (e.g. 700) to major units (e.g. 7.00).
 */
function toMajorUnits(amountMinor, currency = DEFAULT_BILLING_CURRENCY) {
  const factor = getCurrencySubunitFactor(currency);
  return Number(amountMinor) / factor;
}

/**
 * Validate and resolve currency against ENABLED_CURRENCIES.
 * Falls back to DEFAULT_BILLING_CURRENCY (USD).
 */
function resolveBillingCurrency(currency) {
  if (!currency) return DEFAULT_BILLING_CURRENCY;
  const upper = String(currency).trim().toUpperCase();
  if (ENABLED_CURRENCIES.includes(upper)) {
    return upper;
  }
  return DEFAULT_BILLING_CURRENCY;
}

module.exports = {
  ENABLED_CURRENCIES,
  DEFAULT_BILLING_CURRENCY,
  getCurrencyExponent,
  getCurrencySubunitFactor,
  toMinorUnits,
  toMajorUnits,
  resolveBillingCurrency,
};

