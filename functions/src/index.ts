import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { initializeApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { FieldValue, getFirestore, type DocumentReference } from 'firebase-admin/firestore';
import { getStorage } from 'firebase-admin/storage';
import { defineSecret } from 'firebase-functions/params';
import { HttpsError, onCall, onRequest, type CallableRequest } from 'firebase-functions/v2/https';

initializeApp();
const db = getFirestore();
db.settings({ ignoreUndefinedProperties: true });

/* ------------------------------------------------------------------------------------------------
 * Guess limiter for family codes.
 *
 * The app cannot read the list of codes. It asks this function, which counts wrong guesses and stops anyone who
 * keeps guessing. Right answers are never counted, so a family joining normally is never slowed down.
 *
 * A wrong guess counts against three things at once: the anonymous account making it, the network address it
 * comes from (stored only as a one-way hash), and everyone together.
 * ---------------------------------------------------------------------------------------------- */
const WINDOW_MS = 60 * 60 * 1000;
const MAX_WRONG_PER_ACCOUNT = 6;
const MAX_WRONG_PER_ADDRESS = 15;
const MAX_WRONG_ALL = 400;

const KEY_FORMAT = /^\d{1,4}(?:-\d{1,4}){5}$/;

type Counter = { count: number; windowStart: number };

function addressId(ip: string | undefined): string {
  const salt = 'family-score-keeper-v1';
  return 'ip_' + createHash('sha256').update(`${salt}:${ip ?? 'unknown'}`).digest('hex').slice(0, 32);
}

/** The caller's address. Google's front end adds the real one to the END of X-Forwarded-For; anything before it can be faked. */
function clientAddress(req: { headers?: Record<string, unknown>; ip?: string } | undefined): string | undefined {
  const xff = req?.headers?.['x-forwarded-for'];
  const raw = Array.isArray(xff) ? xff.join(',') : typeof xff === 'string' ? xff : '';
  const parts = raw.split(',').map((p) => p.trim()).filter(Boolean);
  return parts.length ? parts[parts.length - 1] : req?.ip;
}

function fresh(c: Counter | undefined, now: number): Counter {
  return !c || now - c.windowStart > WINDOW_MS ? { count: 0, windowStart: now } : c;
}

/** Runs `lookup` (which returns what a code points to, or null for a wrong code) with guess counting around it. */
type GuardOptions = { collection?: string; limits?: number[]; message?: string };

async function guarded<T>(request: CallableRequest, lookup: () => Promise<T | null>, opts: GuardOptions = {}): Promise<T | null> {
  const now = Date.now();
  const ids = [`uid_${request.auth?.uid}`, addressId(clientAddress(request.rawRequest)), 'all'];
  const limits = opts.limits ?? [MAX_WRONG_PER_ACCOUNT, MAX_WRONG_PER_ADDRESS, MAX_WRONG_ALL];
  const refs = ids.map((id) => db.collection(opts.collection ?? 'joinAttempts').doc(id));

  const found = await lookup();

  // Refuse before answering if anyone is already over the limit (so a locked-out guesser learns nothing).
  const counters = await db.getAll(...refs);
  const current = counters.map((s) => fresh(s.data() as Counter | undefined, now));
  if (current.some((c, i) => c.count >= limits[i])) {
    throw new HttpsError('resource-exhausted', opts.message ?? 'Too many wrong codes. Please try again in an hour.');
  }

  if (found) return found;

  // A wrong code: count it.
  await db.runTransaction(async (tx) => {
    const snaps = await tx.getAll(...refs);
    snaps.forEach((s, i) => {
      const c = fresh(s.data() as Counter | undefined, now);
      tx.set(refs[i], { count: c.count + 1, windowStart: c.windowStart, updatedAt: FieldValue.serverTimestamp() });
    });
  });
  return null;
}

function signedIn(request: CallableRequest): string {
  if (!request.auth) throw new HttpsError('unauthenticated', 'Sign in first.');
  return request.auth.uid;
}

function keyFrom(request: CallableRequest): string {
  const key = String(request.data?.key ?? '');
  if (!KEY_FORMAT.test(key)) throw new HttpsError('invalid-argument', 'That is not a code.');
  return key;
}

export const lookupCode = onCall({ region: 'us-central1', maxInstances: 10 }, async (request) => {
  signedIn(request);
  const key = keyFrom(request);
  const hit = await guarded(request, async () => {
    const snap = await db.collection('codes').doc(key).get();
    return snap.exists ? { familyId: String(snap.data()?.familyId ?? '') } : null;
  });
  return { familyId: hit ? hit.familyId : null };
});

/* ------------------------------------------------------------------------------------------------
 * Deleting data.
 *
 * The security rules never let a phone delete a member or a family, so these two run on the server. They let a
 * person delete their own data, and an admin delete the whole family (Apple requires an in-app way to do this).
 * ---------------------------------------------------------------------------------------------- */
const FAMILY_ID = /^[A-Za-z0-9]{10,40}$/;

type MemberData = { isAdmin?: boolean; removed?: boolean; pending?: boolean };
type NamedPlayer = { uid: string; name: string; members?: { uid: string; name: string }[] };

function familyIdFrom(request: CallableRequest): string {
  const id = String(request.data?.familyId ?? '');
  if (!FAMILY_ID.test(id)) throw new HttpsError('invalid-argument', 'That is not a family.');
  return id;
}

async function deleteFiles(prefix: string): Promise<void> {
  try {
    await getStorage().bucket().deleteFiles({ prefix });
  } catch (e) {
    console.warn('Could not delete files', prefix, e);
  }
}

/** Returns true when the sign-in is gone, false when it is still there. */
async function deleteAuthUser(uid: string): Promise<boolean> {
  try {
    await getAuth().deleteUser(uid);
    return true;
  } catch (e) {
    if ((e as { code?: string })?.code === 'auth/user-not-found') return true;
    console.warn('Could not delete the account', e);
    return false;
  }
}

/**
 * A phone has one sign-in shared by every family it joins. Deleting your data from one family must not delete that
 * sign-in while another family still has this person in it, or they would lose their place there.
 * Call this after the person's entry in the family being left is already gone.
 * Returns true only when the sign-in was deleted, so the phone knows whether to sign out.
 * (Looks at every family; fine while families are few. Store a membership list on the sign-in if that stops being true.)
 */
async function deleteAuthUserIfUnused(uid: string): Promise<boolean> {
  const families = await db.collection('families').listDocuments();
  const refs = families.map((f) => f.collection('members').doc(uid));
  for (let i = 0; i < refs.length; i += 300) {
    const snaps = await db.getAll(...refs.slice(i, i + 300));
    if (snaps.some((s) => s.exists)) return false;
  }
  return deleteAuthUser(uid);
}

async function loadFamily(fid: string) {
  const famRef = db.collection('families').doc(fid);
  const [fam, memberSnap] = await Promise.all([famRef.get(), famRef.collection('members').get()]);
  const members = memberSnap.docs.map((d) => ({ id: d.id, ...(d.data() as MemberData) }));
  const active = members.filter((m) => !m.removed && !m.pending);
  const adminUid = String(fam.data()?.adminUid ?? '');
  const admins = active.filter((m) => m.isAdmin || m.id === adminUid);
  return { famRef, exists: fam.exists, adminUid, members, active, admins };
}

/** Removes the family, its codes, all its documents and all its files. */
async function wipeFamily(fid: string, famRef: DocumentReference): Promise<void> {
  const codes = await db.collection('codes').where('familyId', '==', fid).get();
  await Promise.all(codes.docs.map((d) => d.ref.delete()));
  await db.recursiveDelete(famRef);
  await deleteFiles(`families/${fid}/`);
}

/** Saved games keep the family's history, but a deleted person's name is replaced. */
async function anonymizeGames(fid: string, uid: string, anonName: string): Promise<void> {
  const snap = await db.collection('families').doc(fid).collection('games').where('playerUids', 'array-contains', uid).get();
  let batch = db.batch();
  let n = 0;
  for (const d of snap.docs) {
    const players = ((d.data().players ?? []) as NamedPlayer[]).map((p) => ({
      ...p,
      ...(p.uid === uid ? { name: anonName } : {}),
      ...(p.members ? { members: p.members.map((m) => (m.uid === uid ? { ...m, name: anonName } : m)) } : {}),
    }));
    batch.update(d.ref, { players });
    n += 1;
    if (n % 400 === 0) {
      await batch.commit();
      batch = db.batch();
    }
  }
  if (n % 400 !== 0) await batch.commit();
}

/** A person deletes their own data: name, selfie and access. Past games stay, under a neutral name. */
export const deleteMyData = onCall({ region: 'us-central1', maxInstances: 10 }, async (request) => {
  const uid = signedIn(request);
  const fid = familyIdFrom(request);
  const anonName = String(request.data?.anonName ?? '').trim().slice(0, 40) || 'Former player';

  const f = await loadFamily(fid);
  const mine = f.members.find((m) => m.id === uid);
  if (f.exists && mine) {
    const isActive = !mine.removed && !mine.pending;
    const others = f.active.filter((m) => m.id !== uid);
    if (isActive && others.length === 0) {
      // The last person leaving: there is nothing left to keep.
      await wipeFamily(fid, f.famRef);
      const accountDeleted = await deleteAuthUserIfUnused(uid);
      return { ok: true, familyDeleted: true, accountDeleted };
    }
    const otherAdmins = f.admins.filter((m) => m.id !== uid);
    if (isActive && f.admins.some((m) => m.id === uid) && otherAdmins.length === 0) {
      throw new HttpsError('failed-precondition', 'last-admin');
    }
    // If the person who created the family leaves, the role passes to another admin.
    if (f.adminUid === uid && otherAdmins.length > 0) await f.famRef.update({ adminUid: otherAdmins[0].id });
    await anonymizeGames(fid, uid, anonName);
    await deleteFiles(`families/${fid}/profiles/${uid}-`);
    await f.famRef.collection('members').doc(uid).delete();
  }
  const accountDeleted = await deleteAuthUserIfUnused(uid);
  return { ok: true, familyDeleted: false, accountDeleted };
});

/** An admin deletes the whole family for everyone. */
export const deleteFamily = onCall({ region: 'us-central1', maxInstances: 10 }, async (request) => {
  const uid = signedIn(request);
  const fid = familyIdFrom(request);
  const f = await loadFamily(fid);
  if (!f.exists) return { ok: true, accountDeleted: false };
  if (!f.admins.some((m) => m.id === uid)) throw new HttpsError('permission-denied', 'Only an admin can delete the family.');
  await wipeFamily(fid, f.famRef);
  const accountDeleted = await deleteAuthUserIfUnused(uid);
  return { ok: true, accountDeleted };
});

/* ------------------------------------------------------------------------------------------------
 * Recovery key.
 *
 * Signing out (or losing a phone) erases a person's identity, so a family whose admins are all gone could never
 * approve anyone again. An admin can make a recovery key and keep it somewhere safe. Someone who is waiting to be
 * let in can then enter the key to become an admin.
 *
 * - The key is 20 random characters (about 99 bits), shown to the admin once. Only a one-way hash is kept, in
 *   families/{id}/private/recovery, which no phone can read.
 * - A key works once. Using it switches it off, and the new admin is asked to make a fresh one.
 * - Wrong guesses are counted like wrong family codes, with stricter limits.
 * ---------------------------------------------------------------------------------------------- */
const KEY_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'; // 31 symbols, no 0 O 1 I L
const RECOVERY_LENGTH = 20;

function makeRecoveryKey(): string {
  let out = '';
  while (out.length < RECOVERY_LENGTH) {
    for (const byte of randomBytes(32)) {
      // 248 = 31 x 8: skipping higher values keeps every symbol equally likely.
      if (byte < 248 && out.length < RECOVERY_LENGTH) out += KEY_ALPHABET[byte % 31];
    }
  }
  return (out.match(/.{5}/g) ?? []).join('-');
}

function normalizeRecoveryKey(raw: string): string | null {
  const k = raw.toUpperCase().replace(/[^A-Z0-9]/g, '');
  return k.length === RECOVERY_LENGTH && [...k].every((c) => KEY_ALPHABET.includes(c)) ? k : null;
}

function hashRecoveryKey(fid: string, key: string): string {
  return createHash('sha256').update(`family-score-keeper-recovery-v1:${fid}:${key}`).digest('hex');
}

/** An admin makes (or replaces) the family's recovery key. The key is returned once and never stored. */
export const createRecoveryKey = onCall({ region: 'us-central1', maxInstances: 10 }, async (request) => {
  const uid = signedIn(request);
  const fid = familyIdFrom(request);
  const f = await loadFamily(fid);
  if (!f.exists || !f.admins.some((m) => m.id === uid)) throw new HttpsError('permission-denied', 'Only an admin can make a recovery key.');
  const key = makeRecoveryKey();
  const now = Date.now();
  // Hash the key the same way recoverAdmin will: letters and digits only, no dashes.
  await f.famRef.collection('private').doc('recovery').set({ hash: hashRecoveryKey(fid, normalizeRecoveryKey(key) ?? ''), createdAt: now, createdBy: uid, used: false });
  await f.famRef.update({ recoveryKeySetAt: now });
  return { key };
});

/** Someone who asked to join (and is waiting) uses the recovery key to become an admin. */
export const recoverAdmin = onCall({ region: 'us-central1', maxInstances: 10 }, async (request) => {
  const uid = signedIn(request);
  const fid = familyIdFrom(request);
  const key = normalizeRecoveryKey(String(request.data?.key ?? ''));
  if (!key) throw new HttpsError('invalid-argument', 'That is not a recovery key.');

  const f = await loadFamily(fid);
  const mine = f.members.find((m) => m.id === uid);
  // The person must have asked to join (or already be in); someone an admin removed cannot use the key.
  if (!f.exists || !mine || mine.removed) throw new HttpsError('failed-precondition', 'no-request');

  const recRef = f.famRef.collection('private').doc('recovery');
  const right = await guarded(
    request,
    async () => {
      const d = (await recRef.get()).data();
      if (!d || d.used === true || typeof d.hash !== 'string') return null;
      const a = Buffer.from(d.hash, 'hex');
      const b = Buffer.from(hashRecoveryKey(fid, key), 'hex');
      return a.length === b.length && timingSafeEqual(a, b) ? { ok: true } : null;
    },
    { collection: 'recoveryAttempts', limits: [5, 10, 100], message: 'Too many wrong keys. Please try again in an hour.' },
  );
  if (!right) throw new HttpsError('permission-denied', 'wrong-key');

  await db.runTransaction(async (tx) => {
    const rec = await tx.get(recRef);
    if (!rec.exists || rec.data()?.used === true) throw new HttpsError('permission-denied', 'wrong-key');
    tx.update(recRef, { used: true, usedAt: Date.now(), usedBy: uid });
    tx.update(f.famRef.collection('members').doc(uid), { pending: false, removed: false, isAdmin: true });
    // If nobody is left who can run the family, this person also takes over as its owner.
    tx.update(f.famRef, f.admins.length === 0 ? { adminUid: uid, recoveryKeySetAt: FieldValue.delete() } : { recoveryKeySetAt: FieldValue.delete() });
  });
  return { ok: true };
});


/* ------------------------------------------------------------------------------------------------
 * Free-tier limits, enforced here so a modified app cannot skip them.
 *
 * These two functions are how a phone saves a finished game and approves a new member once limits are on.
 * The security rules refuse the direct writes while the switch document `config/limits` has `on: true`.
 * Until that document exists, nothing changes for anyone.
 * ---------------------------------------------------------------------------------------------- */
const FREE_SAVED_GAMES = 5;
const FREE_MEMBER_LIMIT = 8;
const MAX_GAME_BYTES = 20_000;

async function requireMember(fid: string, uid: string) {
  const [fam, mem] = await Promise.all([
    db.collection('families').doc(fid).get(),
    db.collection('families').doc(fid).collection('members').doc(uid).get(),
  ]);
  const m = mem.data() as MemberData | undefined;
  if (!fam.exists || !m || m.removed || m.pending) throw new HttpsError('permission-denied', 'Not in this family.');
  const isAdmin = !!m.isAdmin || fam.data()?.adminUid === uid;
  return { fam, isAdmin };
}

/** Saves a finished game. A family without the Family Pass can keep FREE_SAVED_GAMES. Safe to repeat. */
export const saveGame = onCall({ region: 'us-central1', maxInstances: 10 }, async (request) => {
  const uid = signedIn(request);
  const fid = familyIdFrom(request);
  const gameId = String(request.data?.gameId ?? '');
  if (!/^[A-Za-z0-9_-]{4,60}$/.test(gameId)) throw new HttpsError('invalid-argument', 'Bad game.');
  const game = request.data?.game;
  if (!game || typeof game !== 'object' || Array.isArray(game) || JSON.stringify(game).length > MAX_GAME_BYTES) {
    throw new HttpsError('invalid-argument', 'Bad game.');
  }
  const { fam } = await requireMember(fid, uid);

  const ref = db.collection('families').doc(fid).collection('games').doc(gameId);
  if ((await ref.get()).exists) return { ok: true };

  if (!fam.data()?.premium) {
    const count = (await db.collection('families').doc(fid).collection('games').count().get()).data().count;
    if (count >= FREE_SAVED_GAMES) throw new HttpsError('failed-precondition', 'game-limit');
  }
  await ref.set({ ...game, createdByUid: uid });
  return { ok: true };
});

/** An admin lets a waiting person in, as long as the family has a seat free. */
export const approveMember = onCall({ region: 'us-central1', maxInstances: 10 }, async (request) => {
  const uid = signedIn(request);
  const fid = familyIdFrom(request);
  const target = String(request.data?.uid ?? '');
  if (!/^[A-Za-z0-9]{10,64}$/.test(target)) throw new HttpsError('invalid-argument', 'Bad member.');
  const { fam, isAdmin } = await requireMember(fid, uid);
  if (!isAdmin) throw new HttpsError('permission-denied', 'Only an admin can do that.');

  const f = await loadFamily(fid);
  const waiting = f.members.find((m) => m.id === target);
  if (!waiting) throw new HttpsError('not-found', 'No such person.');
  if (!waiting.pending && !waiting.removed) return { ok: true };

  const seats = Number(fam.data()?.seats ?? FREE_MEMBER_LIMIT);
  if (f.active.length >= seats) throw new HttpsError('failed-precondition', 'member-limit');
  await f.famRef.collection('members').doc(target).update({ pending: false, removed: false });
  return { ok: true };
});


/* ------------------------------------------------------------------------------------------------
 * Purchases.
 *
 * RevenueCat checks Apple's receipt and calls this address when a family buys (or is refunded). The app's
 * RevenueCat "app user id" is the family id, so the event says exactly which family to update. A phone can never
 * write `premium` or `seats` itself (see firestore.rules), so this is the only way they change.
 *
 *   family_pass   sets premium = true (refund: false)
 *   seat_pack_8   adds 8 to seats, starting from the free 8 (refund: takes 8 off, never below the free 8)
 *
 * Each RevenueCat event id is recorded once, so a repeated delivery changes nothing.
 * Set the secret with:  firebase functions:secrets:set REVENUECAT_WEBHOOK_SECRET
 * and put the same value in RevenueCat's webhook "Authorization header" field.
 * ---------------------------------------------------------------------------------------------- */
const revenueCatSecret = defineSecret('REVENUECAT_WEBHOOK_SECRET');
const SEATS_PER_PACK = 8;

export const revenueCatWebhook = onRequest({ region: 'us-central1', maxInstances: 5, secrets: [revenueCatSecret] }, async (req, res) => {
  const sent = String(req.get('authorization') ?? '');
  const want = revenueCatSecret.value();
  const a = Buffer.from(sent);
  const b = Buffer.from(want);
  if (req.method !== 'POST' || !want || a.length !== b.length || !timingSafeEqual(a, b)) {
    res.status(401).send('no');
    return;
  }
  const ev = (req.body?.event ?? {}) as { id?: string; type?: string; product_id?: string; app_user_id?: string };
  const fid = String(ev.app_user_id ?? '');
  const kind = ev.type === 'INITIAL_PURCHASE' || ev.type === 'NON_RENEWING_PURCHASE' ? 1 : ev.type === 'CANCELLATION' ? -1 : 0;
  if (!ev.id || !FAMILY_ID.test(fid) || !kind || (ev.product_id !== 'family_pass' && ev.product_id !== 'seat_pack_8')) {
    res.status(200).send('ignored');
    return;
  }
  const famRef = db.collection('families').doc(fid);
  await db.runTransaction(async (tx) => {
    const done = db.collection('purchaseEvents').doc(ev.id as string);
    const [seen, fam] = await Promise.all([tx.get(done), tx.get(famRef)]);
    if (seen.exists || !fam.exists) return;
    const seats = Number(fam.data()?.seats ?? FREE_MEMBER_LIMIT);
    if (ev.product_id === 'family_pass') tx.update(famRef, { premium: kind === 1 });
    else tx.update(famRef, { seats: Math.max(FREE_MEMBER_LIMIT, seats + kind * SEATS_PER_PACK) });
    tx.set(done, { familyId: fid, type: ev.type, productId: ev.product_id, at: FieldValue.serverTimestamp() });
  });
  res.status(200).send('ok');
});
