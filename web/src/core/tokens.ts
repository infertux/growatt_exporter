/* The prepaid units left on the grid meter. The service that changes the settings counts them down and warns
   in time (control/tokens.py); the page shows them, and tells it what the meter shows and what was bought. */
import { ask, type ControlConfig } from "./control";

export interface Tokens {
  /** Has to be the same when something is changed, so that one purchase is not added twice. */
  version: number;
  /** kWh. null: nobody has said yet what the meter shows. */
  left: number | null;
  /** kWh used a day. null: counted for less than a day. */
  perDay: number | null;
  /** When they run out if that goes on. */
  emptyAt: number | null;
  /** 1: fewer days left than `warn`. 2: the last day, or a few units. */
  level: 0 | 1 | 2;
  /** Days before they run out. */
  warn: number;
  /** What was last said, and when. add: units bought, or null when it was what the meter showed. */
  last: { at: number; add: number | null; left: number } | null;
  /** When the grid meter's counter was last heard. */
  counted: number | null;
}
export type TokenChange = { left: number } | { add: number } | { warn: number };

/** null: this site's service does not have them yet. */
export const readTokens = async ({ url }: ControlConfig) => ((await ask(url))?.tokens as Tokens | undefined) ?? null;
export async function changeTokens({ url }: ControlConfig, version: number, change: TokenChange): Promise<Tokens> {
  const body = await ask(`${url}/change`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ tokens: { version, ...change } }) });
  return body!.tokens as Tokens;
}
