/** Dirhams to one unit of a foreign currency on a day, as the signed-in user.
 *  How the rate is found, and why, is in core/helpers/fxLookup.ts. */
import { supabase } from '../utils/supabase';
import { lookUpRate } from '../core/helpers/fxLookup';

export const rateToDirhams = (currency: string, date: string): Promise<number> => lookUpRate(supabase, currency, date);
