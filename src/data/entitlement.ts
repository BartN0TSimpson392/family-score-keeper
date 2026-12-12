/**
 * Free-tier limits and the on/off switch for them.
 *
 * PAYWALL_ENABLED stays false until In-App Purchase is wired up and tested. While it is false the app behaves exactly
 * as before: no member cap, no saved-game limit. Do not flip it before a family has a way to pay.
 *
 * Before flipping it on, move the limits to the server too. These checks run on the phone, so a modified app could
 * skip them. The family document fields `premium` and `seats` can only be written by the server (see firestore.rules).
 */
export const PAYWALL_ENABLED = false;

/** Members a family can have without buying more seats. Seat packs add 8 at a time. */
export const FREE_MEMBER_LIMIT = 8;

/** Saved games a free family can keep. New saves beyond this need the Family Pass. */
export const FREE_SAVED_GAMES = 5;
