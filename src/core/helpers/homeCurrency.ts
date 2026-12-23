/** The two currencies the books are kept in, and the rate between them.
 *  On its own so the server can use it without a screen's code (sarTotal.ts). */
export const HOME_CURRENCIES = new Set(['SAR', 'AED']);
/** The team's rate, not the bank's 1.0211 peg (the user, 26 Nov 2026). */
export const AED_TO_SAR = 1.02;
