import { createHash } from 'node:crypto';
import { initializeApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { FieldValue, getFirestore, type DocumentReference } from 'firebase-admin/firestore';
import { getStorage } from 'firebase-admin/storage';
import { HttpsError, onCall, type CallableRequest } from 'firebase-functions/v2/https';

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
async function guarded<T>(request: CallableRequest, lookup: () => Promise<T | null>): Promise<T | null> {
  const now = Date.now();
  const ids = [`uid_${request.auth?.uid}`, addressId(clientAddress(request.rawRequest)), 'all'];
  const limits = [MAX_WRONG_PER_ACCOUNT, MAX_WRONG_PER_ADDRESS, MAX_WRONG_ALL];
  const refs = ids.map((id) => db.collection('joinAttempts').doc(id));

  const found = await lookup();

  // Refuse before answering if anyone is already over the limit (so a locked-out guesser learns nothing).
  const counters = await db.getAll(...refs);
  const current = counters.map((s) => fresh(s.data() as Counter | undefined, now));
  if (current.some((c, i) => c.count >= limits[i])) {
    throw new HttpsError('resource-exhausted', 'Too many wrong codes. Please try again in an hour.');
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

async function deleteAuthUser(uid: string): Promise<void> {
  try {
    await getAuth().deleteUser(uid);
  } catch (e) {
    if ((e as { code?: string })?.code !== 'auth/user-not-found') console.warn('Could not delete the account', e);
  }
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
      await deleteAuthUser(uid);
      return { ok: true, familyDeleted: true };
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
  await deleteAuthUser(uid);
  return { ok: true, familyDeleted: false };
});

/** An admin deletes the whole family for everyone. */
export const deleteFamily = onCall({ region: 'us-central1', maxInstances: 10 }, async (request) => {
  const uid = signedIn(request);
  const fid = familyIdFrom(request);
  const f = await loadFamily(fid);
  if (!f.exists) return { ok: true };
  if (!f.admins.some((m) => m.id === uid)) throw new HttpsError('permission-denied', 'Only an admin can delete the family.');
  await wipeFamily(fid, f.famRef);
  await deleteAuthUser(uid);
  return { ok: true };
});
