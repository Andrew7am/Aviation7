/**
 * Portals we issue on whose sales are paid through IATA BSP, not to the
 * airline: Turkish Airlines (web sales, EDIS), Riyadh Air and Emirates. The
 * ticket keeps its portal as its vendor - that is where it was issued - and
 * the IATA wallet and statement draw on it (the user, 30 Nov 2026: "we issue
 * from them but we are settled from here, from IATA"; the Dubai accountants'
 * IATA statement carries them the same way).
 *
 * Until then the IATA wallet left them out, as web sales were thought to
 * settle on their own. None of these portals has a wallet of its own: open
 * one and the same tickets would be charged twice.
 */
export const IATA_SETTLED_PORTALS = ['turkish airlines', 'turkishairlines', 'riyadh air', 'riyadhair', 'emirates'];

export const VENDOR_ALIASES: Record<string, string[]> = {
  'flyadeal':    ['flyadeal ksa', 'flyadeal dxb', 'flyadeal'],
  'airarabia':   ['airarabia', 'air arabia'],
  'gold medal':  ['gold medal', 'goldmedal'],
  'flynas':      ['flynas'],
  'flydubai':    ['flydubai', 'fly dubai'],
  'ibtekar':     ['ibtekar'],
  'iata':        ['iata', ...IATA_SETTLED_PORTALS],
  'nsa':         ['nsa'],
  'rts':         ['rts'],
  'riyadh air':  ['riyadh air', 'riyadhair'],
  'turkish airlines': ['turkish airlines', 'turkish', 'turkishairlines'],
  'emirates':    ['emirates'],
};
