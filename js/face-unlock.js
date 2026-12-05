// ── FACE ID (OR FINGERPRINT) INSTEAD OF TYPING THE PIN ──
//
// Nothing about the PIN changes on the server. The phone keeps the PIN it was
// signed in with, encrypted, and only Face ID can open it again:
//
//   1. Turning it on makes a passkey on this phone (the same thing a bank app
//      uses). Asking that passkey for its "PRF" value needs Face ID every time,
//      and gives back the same 32 secret bytes for the same passkey and salt.
//   2. Those bytes become an AES key; the PIN is encrypted with it and the
//      encrypted copy is kept in this browser. Without the face there is no
//      key, so the stored copy is useless to anyone who picks the phone up.
//   3. Signing in asks for Face ID, rebuilds the key, decrypts the PIN and
//      signs in with it exactly as if it had been typed.
//
// Change the PIN and the stored one simply stops working: the sign-in check
// fails, this phone forgets it, and the new PIN is typed once.
//
// Two places use it, each with its own passkey and stored copy:
//   'signin' - the team PIN on the first screen
//   'owner'  - the owner PIN or password behind the Owner lock

const STORE = { signin: 'ss_face_signin', owner: 'ss_face_owner' };
const INFO = new TextEncoder().encode('studio-serena face unlock v1');

const b64 = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const unb64 = (s) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
const random = (n) => crypto.getRandomValues(new Uint8Array(n));

// What to call it on this device, in buttons and messages.
export function faceWord() {
  const ua = navigator.userAgent || '';
  if (/iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1)) return 'Face ID';
  if (/Macintosh/.test(ua)) return 'Touch ID';
  if (/Windows/.test(ua)) return 'Windows Hello';
  return 'fingerprint';
}

// Phones and tablets only (5 December 2026). On a computer it showed up as
// "Use Windows Hello to sign in", which the salon did not want there; a
// computer stays signed in through a refresh instead (see schedule.js).
function isPhoneOrTablet() {
  const ua = navigator.userAgent || '';
  return /iPhone|iPad|iPod|Android/i.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1);
}

// A phone that can check a face or fingerprint itself.
let supportedP = null;
export function faceUnlockSupported() {
  if (!supportedP) {
    supportedP = (async () => {
      try {
        if (!isPhoneOrTablet()) return false;
        if (!window.isSecureContext || !window.PublicKeyCredential || !crypto.subtle) return false;
        if (!(await PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable())) return false;
        // Newer browsers say up front whether they can do the PRF part; one
        // that says no is not offered it at all.
        if (PublicKeyCredential.getClientCapabilities) {
          const caps = await PublicKeyCredential.getClientCapabilities().catch(() => null);
          if (caps && caps['extension:prf'] === false) return false;
        }
        return true;
      } catch { return false; }
    })();
  }
  return supportedP;
}

function load(slot) {
  try {
    const v = JSON.parse(localStorage.getItem(STORE[slot]) || 'null');
    return v && v.v === 1 && v.id && v.salt ? v : null;
  } catch { return null; }
}
function save(slot, rec) { localStorage.setItem(STORE[slot], JSON.stringify(rec)); }

// Turned on and finished on this phone.
export function hasFaceUnlock(slot) { const r = load(slot); return !!(r && r.ct); }
// The passkey exists but one more Face ID is needed to finish (see below).
export function faceUnlockPending(slot) { const r = load(slot); return !!(r && !r.ct); }
// Who turned it on - so signing in with the face goes straight in as them.
export function faceUnlockStaffId(slot) { const r = load(slot); return (r && r.staffId) || null; }
export function forgetFaceUnlock(slot) {
  const r = load(slot);
  localStorage.removeItem(STORE[slot]);
  if (r) dropPasskey(r.id);
}
// Where the browser allows it, an unused passkey goes from the phone's
// Passwords list too, instead of being left behind.
function dropPasskey(id) {
  try {
    if (window.PublicKeyCredential && PublicKeyCredential.signalUnknownCredential) {
      PublicKeyCredential.signalUnknownCredential({ rpId: location.hostname, credentialId: id }).catch(() => {});
    }
  } catch { /* nothing to tidy */ }
}

async function keyFrom(prfBytes) {
  const base = await crypto.subtle.importKey('raw', prfBytes, 'HKDF', false, ['deriveKey']);
  return crypto.subtle.deriveKey(
    { name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(0), info: INFO },
    base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt'],
  );
}

async function seal(slot, rec, prfBytes, secret) {
  const key = await keyFrom(prfBytes);
  const iv = random(12);
  const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, new TextEncoder().encode(secret));
  save(slot, { ...rec, iv: b64(iv), ct: b64(ct), at: Date.now() });
}

// Face ID once, returning the passkey's secret bytes for this salt. A signal
// lets an automatic attempt be called off when someone taps or types instead.
async function askFace(rec, signal) {
  const cred = await navigator.credentials.get({
    ...(signal ? { signal } : {}),
    publicKey: {
      challenge: random(32),
      allowCredentials: [{ type: 'public-key', id: unb64(rec.id) }],
      userVerification: 'required',
      timeout: 60000,
      extensions: { prf: { eval: { first: unb64(rec.salt) } } },
    },
  });
  const out = cred && cred.getClientExtensionResults().prf;
  if (!out || !out.results || !out.results.first) throw Object.assign(new Error('no-prf'), { code: 'unsupported' });
  return out.results.first;
}

function describe(err) {
  const name = err && err.name;
  if (name === 'NotAllowedError' || name === 'AbortError') return { cancelled: true };
  if (err && err.code === 'unsupported') return { error: `This device can't keep the PIN behind ${faceWord()} - keep typing it here.` };
  if (name === 'InvalidStateError') return { error: `${faceWord()} is already set up for this here - turn it off and on again.` };
  return { error: `${faceWord()} didn't work: ${(err && err.message) || 'unknown error'}` };
}

// Turn it on. Must be called straight from a tap (browsers refuse otherwise).
// Returns { ok } when finished, { needsConfirm } when this phone gives the
// secret bytes only on a second Face ID (call finishFaceUnlock from a tap),
// { cancelled } or { error }.
export async function setUpFaceUnlock(slot, secret, { label, staffId } = {}) {
  try {
    const salt = random(32);
    const cred = await navigator.credentials.create({
      publicKey: {
        rp: { name: 'Studio Serena' },
        user: { id: random(16), name: label || 'Studio Serena', displayName: label || 'Studio Serena' },
        challenge: random(32),
        pubKeyCredParams: [{ type: 'public-key', alg: -7 }, { type: 'public-key', alg: -257 }],
        authenticatorSelection: { authenticatorAttachment: 'platform', residentKey: 'preferred', userVerification: 'required' },
        attestation: 'none',
        timeout: 60000,
        hints: ['client-device'],
        extensions: { prf: { eval: { first: salt } } },
      },
    });
    const prf = cred.getClientExtensionResults().prf;
    if (!prf || (prf.enabled === false)) {
      // Made without the PRF part, the passkey can't keep anything: remove it.
      dropPasskey(b64(cred.rawId));
      throw Object.assign(new Error('no-prf'), { code: 'unsupported' });
    }
    const rec = { v: 1, id: b64(cred.rawId), salt: b64(salt), staffId: staffId || null };
    if (prf.results && prf.results.first) {
      await seal(slot, rec, prf.results.first, secret);
      return { ok: true };
    }
    // Most phones only hand the bytes over when the passkey is used, not when
    // it is made. Keep the passkey and finish on the next tap.
    save(slot, rec);
    pendingSecret[slot] = secret;
    return { needsConfirm: true };
  } catch (err) {
    return describe(err);
  }
}

const pendingSecret = {};
export async function finishFaceUnlock(slot) {
  const rec = load(slot);
  const secret = pendingSecret[slot];
  if (!rec || !secret) return { error: 'Start again: turn it on once more.' };
  try {
    const bytes = await askFace(rec);
    await seal(slot, rec, bytes, secret);
    delete pendingSecret[slot];
    return { ok: true };
  } catch (err) {
    const d = describe(err);
    if (d.error) { forgetFaceUnlock(slot); delete pendingSecret[slot]; }
    return d;
  }
}

// Face ID, then the PIN it was keeping. { secret } or { cancelled } or { error }.
export async function readFaceUnlock(slot, { signal } = {}) {
  const rec = load(slot);
  if (!rec || !rec.ct) return { error: 'Not set up on this phone.' };
  try {
    const bytes = await askFace(rec, signal);
    const key = await keyFrom(bytes);
    const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64(rec.iv) }, key, unb64(rec.ct));
    return { secret: new TextDecoder().decode(plain) };
  } catch (err) {
    if (err && err.name === 'OperationError') {
      // The face matched but the key does not open the copy - it was made by
      // a passkey that no longer exists. Start over.
      forgetFaceUnlock(slot);
      return { error: `${faceWord()} needs setting up again - type the PIN this once.` };
    }
    if (err && err.code === 'unsupported') forgetFaceUnlock(slot);
    return describe(err);
  }
}
