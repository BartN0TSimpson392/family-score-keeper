/**
 * Free-tier limits and the on/off switch for them.
 *
 * PAYWALL_ENABLED stays false until In-App Purchase is wired up and tested. While it is false the app behaves exactly
 * as before: no member cap, no saved-game limit. Do not flip it before a family has a way to pay.
 *
 * The server now enforces the limits too (saveGame and approveMember functions, plus the `config/limits` switch the
 * security rules read). Launch order: deploy functions, ship the build with PAYWALL_ENABLED = true, wait until families
 * have it, then create config/limits {on: true}. Creating it earlier would stop older builds from saving games.
 * The family document fields `premium` and `seats` can only be written by the server (see firestore.rules).
 */
export const PAYWALL_ENABLED = false;

/** Members a family can have without buying more seats. Seat packs add 8 at a time. */
export const FREE_MEMBER_LIMIT = 8;

/** Saved games a free family can keep. New saves beyond this need the Family Pass. */
export const FREE_SAVED_GAMES = 5;
