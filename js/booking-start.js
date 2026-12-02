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
} from '/js/supabase-client.js';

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
    ]);
  }
  return request;
}

// Only when the steps will actually be shown: booking is open, or this is the
// private test link (in the address bar, or kept for this tab - see TEST_PASS
// in js/booking.js). While paused, an ordinary visit asks for nothing.
let testing = false;
try {
  testing = new URLSearchParams(location.search).has('test') || !!sessionStorage.getItem('ss_test_pass');
} catch (e) { /* storage blocked: the test link in the address bar still counts */ }
if (!ONLINE_BOOKING_PAUSED || testing) requestCatalogue();
