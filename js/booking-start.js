// ── THE BOOKING PAGE'S FIRST DATA, STARTED EARLY ──
// Loaded by book.html as an async module, so it runs as soon as the database
// code has arrived - while the browser is still laying the page out for the
// first time. js/booking.js only runs after that, which on a phone was about
// two seconds before the list of services was even asked for. It asks for the
// same list through requestCatalogue() and gets this request, not a second one.

import {
  fetchActiveServices,
  fetchServiceAddons,
  fetchAllStaffServices,
  fetchStaffServiceSchedule,
  fetchStaffDayPolicies,
  fetchBookableStaff,
  verifyTestPass,
} from '/js/supabase-client.js?v=80';

// Online booking paused (1 October 2026): clients are sent to Instagram or the
// phone instead. This only hides the wizard - the database refuses the bookings
// themselves (supabase/migrations/0058_pause_online_booking.sql). To reopen,
// set this to false AND run the grant at the bottom of that file, or the page
// comes back and every booking fails. js/booking.js reads it from here.
export const ONLINE_BOOKING_PAUSED = true;

// The services, their add-ons, who does what, the fixed start times, the day
// rules and the stylists, asked for together in one round. Each part fails on
// its own ({ error: true }), so the wizard can still fall back part by part.
let request = null;
let freshSignature = null; // what the database sent this visit, as text
export function requestCatalogue() {
  if (!request) {
    const safe = (p) => Promise.resolve(p).catch(() => ({ error: true }));
    request = Promise.all([
      safe(fetchActiveServices()),
      safe(fetchServiceAddons()),
      safe(fetchAllStaffServices()),
      safe(fetchStaffServiceSchedule()),
      safe(fetchStaffDayPolicies()),
      safe(fetchBookableStaff()),
    ]).then((parts) => {
      saveCatalogue(parts);
      return parts;
    });
  }
  return request;
}

// ── A COPY KEPT ON THE PHONE ──
// The list of services is the same from one visit to the next nearly every
// time, yet the page used to wait on six database calls before showing any
// of it. The last complete answer is kept on the phone for a week and shown
// at once; the database is still asked every visit, and js/booking.js swaps
// in its answer if anything changed before a service was chosen. Only a
// complete answer is kept, so a half-failed load never becomes the copy.
const CACHE_KEY = 'ss_booking_catalogue_v1';
const CACHE_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

function signatureOf(parts) {
  return JSON.stringify(parts.map((p) => (p && !p.error ? p.data : null)));
}
function saveCatalogue(parts) {
  try {
    const whole = parts.every((p) => p && !p.error && Array.isArray(p.data))
      && parts[0].data.length > 0;
    if (!whole) return;
    freshSignature = signatureOf(parts);
    localStorage.setItem(CACHE_KEY, JSON.stringify({ at: Date.now(), sig: freshSignature }));
  } catch (e) { /* storage full or blocked: next visit just waits, as before */ }
}

/** The kept copy, as the same six parts the database gives, or null. Each
 *  call gives new objects, so the page can change them freely. */
export function cachedCatalogue() {
  try {
    const raw = localStorage.getItem(CACHE_KEY);
    if (!raw) return null;
    const kept = JSON.parse(raw);
    if (!kept || typeof kept.sig !== 'string' || Date.now() - kept.at > CACHE_MAX_AGE_MS) return null;
    const datas = JSON.parse(kept.sig);
    if (!Array.isArray(datas) || datas.length !== 6 || datas.some((d) => !Array.isArray(d))) return null;
    return { parts: datas.map((data) => ({ data, error: null })), sig: kept.sig };
  } catch (e) {
    return null;
  }
}

/** True once the database has answered and its answer differs from `sig`.
 *  Read after awaiting requestCatalogue(). */
export function catalogueChangedSince(sig) {
  return freshSignature !== null && freshSignature !== sig;
}

// ── THE PRIVATE TEST LINK, CHECKED EARLY ──
// The link check used to start only once js/booking.js had loaded and run,
// close to a second after the services were asked for on a phone, and the
// steps wait on it. It starts here now, alongside them. js/booking.js asks
// for it with the same pass and gets this request, not a second one.
let testCheck = null;
export function requestTestCheck(pass) {
  if (!testCheck || testCheck.pass !== pass) {
    testCheck = { pass, p: verifyTestPass({ pass }).catch(() => ({ data: null, error: true })) };
  }
  return testCheck.p;
}

// Only when the steps will actually be shown: booking is open, or this is the
// private test link (in the address bar, or kept for this tab - see TEST_PASS
// in js/booking.js). While paused, an ordinary visit asks for nothing.
let testPass = null;
try {
  testPass = new URLSearchParams(location.search).get('test') || sessionStorage.getItem('ss_test_pass');
} catch (e) {
  // storage blocked: the test link in the address bar still counts
  testPass = new URLSearchParams(location.search).get('test');
}
if (!ONLINE_BOOKING_PAUSED || testPass) requestCatalogue();
if (testPass) requestTestCheck(testPass);
