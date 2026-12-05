// ── SHARED SUPABASE CLIENT + BOOKING RPC WRAPPERS ──
// supabase-js 2.39.3, the same version as before, bundled into one file on
// this site. Imported from cdn.jsdelivr.net's +esm build it arrived as a chain
// of about seven modules, each requested only once the one before it had
// loaded, from a third-party server - so the services, team and every booking
// call waited on that whole chain first. Rebuild with esbuild (--bundle
// --format=esm --platform=browser) and keep the version in the file name.
import { createClient } from '/js/vendor/supabase-js-2.39.3.esm.js';
import { SUPABASE_URL, SUPABASE_ANON } from '../supabase-config.js';

export const supabase = createClient(SUPABASE_URL, SUPABASE_ANON);

// Every wrapper below resolves { data, error } — never throws — so callers can
// always render a friendly fallback instead of a blank/broken page.

export async function fetchActiveServices() {
  return supabase.from('services').select('*').eq('active', true).order('sort_order');
}

export async function fetchFeaturedServices() {
  return supabase.from('services').select('*').eq('active', true).eq('featured', true).order('sort_order');
}

export async function fetchBookableStaff() {
  return supabase.from('staff').select('*').eq('active', true).order('sort_order');
}

export async function fetchStaffForService(serviceId) {
  return supabase
    .from('staff_services')
    .select('staff:staff_id(*)')
    .eq('service_id', serviceId);
}

// The whole add-on catalog joined to the services that offer it, in one
// round trip — the wizard needs every service's options up front so
// selecting a service doesn't fire another request.
export async function fetchServiceAddons() {
  return supabase
    .from('service_addons')
    .select('service_id, sort_order, addon:addon_id(*)')
    .order('sort_order');
}

// Every stylist-to-service assignment, in one round trip. The wizard needs it
// to work out who may take an add-on that is really a service in disguise:
// the extensions add-ons carry requires_service_id, and only a stylist who
// performs THAT service may be offered.
export async function fetchAllStaffServices() {
  return supabase.from('staff_services').select('staff_id, service_id');
}

// Which (stylist, service, weekday) pairs run at fixed times, and what those
// times are. The wizard has to honour the same rows book_appointment_core
// checks, or it offers slots the booking will then refuse.
export async function fetchStaffServiceSchedule() {
  return supabase.from('staff_service_schedule').select('staff_id, service_id, weekday, start_time');
}

// How far ahead bookings are accepted. A rolling window from today, so the
// wizard asks each time rather than caching a date that would go stale.
export async function fetchBookingHorizonDays() {
  return supabase.rpc('get_booking_horizon_days');
}

// Per-stylist closing times (Kani works to 18:00 on Mon/Wed/Fri). Read
// straight off the table rather than through the owner-gated admin RPC,
// because the day strip's capacity bar needs them for anyone holding a
// staff PIN too.
// Per-stylist day rules: colour caps, whether shorter services run that day
// at all, how many, and the hours — which shift depending on where the
// day's colour sits. Mirrors staff_day_policy.
export async function fetchStaffDayPolicies() {
  return supabase.rpc('get_staff_day_policies');
}

export async function fetchStaffHoursOverrides() {
  return supabase.from('staff_hours_override').select('*');
}

// True when the database has not been given a function yet (a migration that
// has not been run), as opposed to the function refusing the call.
function isMissingFunction(error) {
  return !!error && (error.code === 'PGRST202' || /schema cache|could not find the function/i.test(error.message || ''));
}
function localIso(d) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

// The weekly hours (one row per weekday, date null) and, since 0077, every
// date that has hours of its own (date set). A day can be split into several
// openings: `periods` lists them, [{ start: '11:00', end: '13:00' }, ...].
// Before 0077 only the weekly table exists, so that is read instead.
export async function fetchBusinessHours() {
  const from = new Date();
  from.setDate(from.getDate() - 1);
  const to = new Date();
  to.setDate(to.getDate() + 400);
  const res = await supabase.rpc('get_opening_hours', { p_from: localIso(from), p_to: localIso(to) });
  if (isMissingFunction(res.error)) return supabase.from('business_hours').select('*').order('weekday');
  return res;
}

// Blocked time AND, since 0077, the times the salon is closed between or
// around its openings (from_hours: true). Those come back as blocks so that
// every place that already steers round blocked time steers round them too.
export async function fetchBlockedSlotsRange(dateFrom, dateTo) {
  const res = await supabase.rpc('get_blocked_slots', { p_from: dateFrom, p_to: dateTo });
  if (isMissingFunction(res.error)) {
    return supabase.from('blocked_slots').select('*').gte('date', dateFrom).lte('date', dateTo);
  }
  return res;
}

export async function fetchBlockedSlots(staffId, date) {
  const res = await fetchBlockedSlotsRange(date, date);
  if (res.error || !res.data) return res;
  return { data: res.data.filter((b) => !b.staff_id || b.staff_id === staffId), error: null };
}

// ── OPENING HOURS (0077) - anyone with the team PIN ──
const NEEDS_0077 = { message: 'This needs a database update (0077) that has not been run yet.' };

export async function saveWeeklyHours({ pin, weekday, closed, periods, actorStaffId }) {
  const res = await supabase.rpc('salon_set_weekly_hours', {
    p_pin: pin, p_weekday: weekday, p_closed: !!closed, p_periods: closed ? null : periods,
    p_actor_staff_id: actorStaffId || null,
  });
  if (!isMissingFunction(res.error)) return res;
  // Before 0077: one stretch a day is all the old call can store.
  if (!closed && periods && periods.length > 1) return { data: null, error: NEEDS_0077 };
  return supabase.rpc('admin_upsert_business_hours', {
    p_pin: pin, p_weekday: weekday,
    p_open_time: closed ? null : periods[0].start, p_close_time: closed ? null : periods[periods.length - 1].end,
    p_closed: !!closed,
  });
}

export async function saveDateHours({ pin, date, closed, periods, note, actorStaffId }) {
  const res = await supabase.rpc('salon_set_date_hours', {
    p_pin: pin, p_date: date, p_closed: !!closed, p_periods: closed ? null : periods,
    p_note: note || null, p_actor_staff_id: actorStaffId || null,
  });
  return isMissingFunction(res.error) ? { data: null, error: NEEDS_0077 } : res;
}

export async function clearDateHours({ pin, date, actorStaffId }) {
  const res = await supabase.rpc('salon_clear_date_hours', { p_pin: pin, p_date: date, p_actor_staff_id: actorStaffId || null });
  return isMissingFunction(res.error) ? { data: null, error: NEEDS_0077 } : res;
}

// Appointments already booked into time the salon is now closed.
export async function fetchHoursClashes({ pin, dateFrom, dateTo }) {
  const res = await supabase.rpc('salon_hours_clashes', { p_pin: pin, p_from: dateFrom, p_to: dateTo });
  return isMissingFunction(res.error) ? { data: [], error: null } : res;
}

export async function fetchBusySlots(staffId, date) {
  return supabase.rpc('get_busy_slots', { p_staff_id: staffId, p_date: date });
}

// A whole month's bookings in one call, so the calendar can mark every fully
// booked day without firing a request per day.
export async function fetchBusySlotsRange(staffId, dateFrom, dateTo) {
  return supabase.rpc('get_busy_slots_range', { p_staff_id: staffId, p_date_from: dateFrom, p_date_to: dateTo });
}

export async function bookAppointment({ serviceId, staffId, date, startTime, name, email, phone, notes, addonIds, termsVersion, firstName, lastName, instagram, smsConsent }) {
  return supabase.rpc('book_appointment', {
    p_service_id: serviceId,
    p_staff_id: staffId,
    p_date: date,
    p_start_time: startTime,
    p_customer_name: name,
    p_customer_email: email,
    p_customer_phone: phone,
    p_notes: notes || null,
    p_addon_ids: (addonIds && addonIds.length) ? addonIds : null,
    // The version of the cancellation policy she ticked. The RPC refuses the
    // booking without it — see migration 0009.
    p_terms_version: termsVersion ?? null,
    p_first_name: firstName || null,
    p_last_name: lastName || null,
    p_instagram: instagram || null,
    p_sms_consent: !!smsConsent,
  });
}

// Asked as soon as the wizard knows her phone number, so a gated client gets a
// kind message early rather than a failure after filling in the whole form.
export async function checkClientMustCall({ phone, serviceId }) {
  return supabase.rpc('client_must_call', { p_phone: phone, p_service_id: serviceId });
}

// The wording the tick-box must show. Read from the database so the words she
// agrees to and the words stored against her booking are the same words.
export async function fetchBookingTerms() {
  return supabase.rpc('get_current_booking_terms');
}

// ── MY APPOINTMENTS: PRIVATE LINKS (0069) ──
// A client's appointment opens only from the private link in her email, never
// from an email address and phone number typed into a page.

// The appointment behind a link, with what cancelling now would cost.
export async function getBookingByLink(token) {
  return supabase.rpc('get_booking_by_link', { p_token: token });
}

export async function cancelBookingByLink(token) {
  return supabase.rpc('cancel_booking_by_link', { p_token: token });
}

// One link, all of them (0078): every appointment booked with the same email
// address as the link's own - coming up, and the ones she has had.
export async function getMyAppointments(token) {
  return supabase.rpc('get_my_appointments', { p_token: token });
}

// Cancelling one of those, by its reference.
export async function cancelMyAppointment(token, bookingRef) {
  return supabase.rpc('cancel_my_appointment', { p_token: token, p_booking_ref: bookingRef });
}

// The language the site was in when she booked (0078), so every email about
// the booking comes in that language. Only the booking's id and reference,
// which only she has, unlock it, and only in the first hour.
export async function setBookingLanguage(bookingId, bookingRef, lang) {
  return supabase.rpc('set_booking_language', {
    p_booking_id: bookingId, p_booking_ref: bookingRef, p_lang: lang === 'en' ? 'en' : 'no',
  });
}

// "Email me my link": the link goes to the address on the booking, if there is one.
export async function requestBookingLinks(email, lang) {
  return supabase.rpc('request_booking_links', { p_email: email, p_lang: lang === 'no' ? 'no' : 'en' });
}

// "Email me about offers and upcoming events", ticked on the booking form
// (0071). Recorded with the booking just made; only its id and reference,
// which only she has, unlock it.
export async function recordEmailOffersConsent(bookingId, bookingRef) {
  return supabase.rpc('record_email_offers_consent', { p_booking_id: bookingId, p_booking_ref: bookingRef });
}

// Booking another appointment: yes or no only, so the page can ask if she is sure.
export async function hasUpcomingBooking(email, phone) {
  return supabase.rpc('has_upcoming_booking', { p_email: email || '', p_phone: phone || '' });
}

// The schedule tool's own booking entry. Same rules as the public one apart
// from overlaps, which a stylist entering it by hand is allowed to create.
// notify: the confirmation email. remind: the reminder 26 hours before, or 3
// hours before when booked later (0083, 0085). Left out, it follows notify,
// as it always did (0075).
export async function staffBookAppointment({ pin, serviceId, staffId, date, startTime, name, email, phone, notes, addonIds, notify, remind }) {
  const confirmation = notify !== false;
  const reminder = remind === undefined ? confirmation : remind !== false;
  const base = {
    p_pin: pin,
    p_service_id: serviceId, p_staff_id: staffId, p_date: date, p_start_time: startTime,
    p_customer_name: name, p_customer_email: email, p_customer_phone: phone,
    p_notes: notes || null, p_addon_ids: (addonIds && addonIds.length) ? addonIds : null,
  };
  const res = await supabase.rpc('staff_book_appointment_with_emails', {
    ...base, p_confirmation: confirmation, p_reminder: reminder,
  });
  // Before 0075 is run there is only the old function, which sends both
  // emails or neither. Used only when that is what was asked for, so a
  // choice is never silently ignored.
  const missing = res.error && (res.error.code === 'PGRST202'
    || /staff_book_appointment_with_emails|schema cache/i.test(res.error.message || ''));
  if (!missing) return res;
  if (confirmation !== reminder) {
    return { data: null, error: { message: 'Choosing the confirmation and the reminder separately needs a database update (0075) that has not been run yet. Nothing was booked - tick both or neither for now.' } };
  }
  return supabase.rpc('staff_book_appointment', { ...base, p_notify: confirmation });
}

export async function fetchProductImages() {
  const { data, error } = await supabase.storage.from('gallery').list('products', { limit: 50, sortBy: { column: 'name', order: 'asc' } });
  if (error || !data) return { data: [], error };
  const urls = data
    .filter((f) => f.name && !f.name.startsWith('.'))
    .map((f) => supabase.storage.from('gallery').getPublicUrl(`products/${f.name}`).data.publicUrl);
  return { data: urls, error: null };
}

// ── STAFF SCHEDULE (schedule.html) ──

// ── OPENING THE LINE BEFORE A PIN IS CHECKED ──
// The database answers a PIN check in well under a millisecond, but the first
// call to each address costs the browser an extra trip first: it asks the
// server for permission (a "preflight"), and on a phone it keeps that answer
// for ten minutes at most. The PIN check happens once per sign-in, so it
// nearly always paid for that trip, plus a new connection if the phone had let
// the old one drop: three or four trips before "right" or "wrong" could show.
//
// An empty call to the same address does both of those in advance. The
// database turns it away before the function runs (there is no version of it
// without a PIN), so it is never counted as a wrong try and changes nothing.
// Measured: a 404 PGRST202 reply, and no auth_failures row added.
const warmedAt = new Map();
export function warmRpc(...names) {
  const now = Date.now();
  names.forEach((name) => {
    if (now - (warmedAt.get(name) || 0) < 30 * 1000) return;
    warmedAt.set(name, now);
    supabase.rpc(name, {}).then(() => {}, () => {});
  });
}

// Emails that still failed after five tries (migration 0079). Before 0079 is
// in the database the count answers 0, so the panel simply shows no mark.
export async function fetchEmailProblemCount({ pin }) {
  const res = await supabase.rpc('staff_email_problem_count', { p_pin: pin });
  return isMissingFunction(res.error) ? { data: 0, error: null } : res;
}
export async function fetchEmailProblems({ pin }) {
  return supabase.rpc('owner_email_problems', { p_pin: pin });
}
export async function resolveEmailProblem({ pin, id, retry }) {
  return supabase.rpc('owner_resolve_email', { p_pin: pin, p_id: id, p_retry: !!retry });
}

// "Email a reminder" in the appointment details (0080): checks the booking can
// have one and returns the address, the language and the email's content,
// with her own "View or cancel" link. Sent with sendMessage, key
// 'reminder_manual'.
export async function fetchReminderEmail({ pin, bookingId }) {
  return supabase.rpc('staff_reminder_email', { p_pin: pin, p_booking_id: bookingId });
}

export async function verifyStaffPin(pin) {
  return supabase.rpc('verify_staff_pin', { p_pin: pin });
}

export async function fetchStaffSchedule({ pin, dateFrom, dateTo, staffId }) {
  return supabase.rpc('get_staff_schedule', {
    p_pin: pin,
    p_date_from: dateFrom,
    p_date_to: dateTo,
    p_staff_id: staffId || null,
  });
}

// ── EDITING AN APPOINTMENT, AND WHAT THE SALON KNOWS ABOUT HER ──
// Two different notes, deliberately: one about this visit, one about the
// client, which outlives every booking she makes. See migration 0053.
export async function staffUpdateBooking({ pin, bookingId, serviceId, notes }) {
  return supabase.rpc('staff_update_booking', {
    p_pin: pin,
    p_booking_id: bookingId,
    p_service_id: serviceId || null,
    p_notes: notes === undefined ? null : notes,
  });
}

// The client's name and phone number on one appointment (0074). The
// database checks the number and records the change in the history.
export async function staffUpdateBookingContact({ pin, bookingId, name, phone }) {
  return supabase.rpc('staff_update_booking_contact', {
    p_pin: pin, p_booking_id: bookingId, p_name: name, p_phone: phone,
  });
}

export async function fetchClientNote({ pin, phone }) {
  return supabase.rpc('staff_get_client_note', { p_pin: pin, p_phone: phone });
}

export async function setClientNote({ pin, phone, note, staffId, clientName }) {
  return supabase.rpc('staff_set_client_note', {
    p_pin: pin, p_phone: phone, p_note: note,
    p_staff_id: staffId || null, p_client_name: clientName || null,
  });
}

// ── FEES WAITING FOR A DECISION ──
// Late cancellations and no-shows that nobody has yet chosen to invoice or
// forgive. See migration 0051.
export async function fetchFeeDecisions({ pin, view }) {
  return supabase.rpc('staff_fee_decisions', { p_pin: pin, p_view: view || 'pending' });
}

export async function fetchFeeDecisionsCount({ pin }) {
  return supabase.rpc('staff_fee_decisions_count', { p_pin: pin });
}

// ── CANCELLING FROM THE PANEL ──
// Two calls, deliberately: what it would cost is asked and shown before
// anything is written, so the fee is on screen before the button that
// charges it. See migration 0049.
export async function staffCancellationQuote({ pin, bookingId }) {
  return supabase.rpc('staff_cancellation_quote', {
    p_pin: pin,
    p_booking_id: bookingId,
  });
}

export async function staffCancelBooking({ pin, bookingId, waiveFee, notify, cancelledByStaff }) {
  return supabase.rpc('staff_cancel_booking', {
    p_pin: pin,
    p_booking_id: bookingId,
    p_waive_fee: !!waiveFee,
    p_notify: notify !== false,
    // Picks 'cancelled_by_salon' or 'cancelled_by_client' for the message the
    // update trigger queues, and is recorded on the booking either way.
    p_cancelled_by_staff: cancelledByStaff !== false,
  });
}

export async function updateBookingStatusStaff({ pin, bookingId, status, actorStaffId }) {
  return supabase.rpc('update_booking_status_staff', {
    p_pin: pin,
    p_booking_id: bookingId,
    p_status: status,
    p_actor_staff_id: actorStaffId || null,
  });
}

export async function addStaffUnavailable({ pin, staffId, date, startTime, endTime, reason, actorStaffId }) {
  return supabase.rpc('add_staff_unavailable', {
    p_pin: pin,
    p_staff_id: staffId,
    p_date: date,
    p_start_time: startTime,
    p_end_time: endTime,
    p_reason: reason || null,
    p_actor_staff_id: actorStaffId || null,
  });
}

export async function removeStaffUnavailable({ pin, blockedSlotId, actorStaffId }) {
  return supabase.rpc('remove_staff_unavailable', { p_pin: pin, p_blocked_slot_id: blockedSlotId, p_actor_staff_id: actorStaffId || null });
}

export async function searchStaffBookings({ pin, query }) {
  return supabase.rpc('search_staff_bookings', { p_pin: pin, p_query: query });
}

export async function updateServiceColor({ pin, serviceId, color }) {
  return supabase.rpc('update_service_color', { p_pin: pin, p_service_id: serviceId, p_color: color });
}

// ── OWNER MODE (schedule.html's "Owner Panel" — owner_pin-gated) ──
export async function isOwnerPin(pin) {
  return supabase.rpc('is_owner_pin', { p_pin: pin });
}

export async function fetchAllServicesAdmin(pin) {
  return supabase.rpc('admin_get_all_services', { p_pin: pin });
}

export async function upsertServiceAdmin({ pin, id, name, nameNo, category, priceFrom, priceTo, priceOnConsultation, priceIsFrom, durationMinutes, durationWithAddonsMinutes, color, imageUrl, featured, active }) {
  return supabase.rpc('admin_upsert_service', {
    p_pin: pin, p_id: id || null, p_name: name, p_name_no: nameNo || null, p_category: category,
    p_price_from: priceFrom, p_price_to: priceTo || null, p_price_on_consultation: !!priceOnConsultation,
    p_price_is_from: !!priceIsFrom,
    p_duration_minutes: durationMinutes, p_duration_with_addons_minutes: durationWithAddonsMinutes || null, p_color: color || null, p_image_url: imageUrl || null,
    p_featured: !!featured, p_active: active !== false,
  });
}

export async function deleteServiceAdmin({ pin, id }) {
  return supabase.rpc('admin_delete_service', { p_pin: pin, p_id: id });
}

export async function fetchAllStaffAdmin(pin) {
  return supabase.rpc('admin_get_all_staff', { p_pin: pin });
}

export async function upsertStaffAdmin({ pin, id, name, role, roleNo, bio, bioNo, photoUrl, instagram, bookable, externalBookingUrl, externalBookingLabel, allowOverlapBooking, sortOrder, active }) {
  return supabase.rpc('admin_upsert_staff', {
    p_pin: pin, p_id: id || null, p_name: name, p_role: role, p_role_no: roleNo || null,
    p_bio: bio || null, p_bio_no: bioNo || null, p_photo_url: photoUrl || null, p_instagram: instagram || null,
    p_bookable: !!bookable, p_external_booking_url: externalBookingUrl || null,
    p_external_booking_label: externalBookingLabel || null,
    p_allow_overlap_booking: !!allowOverlapBooking, p_sort_order: sortOrder || 0, p_active: active !== false,
  });
}

// ── OWNER MODE: ADD-ON CATALOG (Owner Panel "Add-ons" tab) ──
export async function fetchAddonsAdmin(pin) {
  return supabase.rpc('admin_get_addons', { p_pin: pin });
}

export async function upsertAddonAdmin({ pin, id, name, nameNo, price, priceIsFrom, kind, sortOrder, active }) {
  return supabase.rpc('admin_upsert_addon', {
    p_pin: pin, p_id: id || null, p_name: name, p_name_no: nameNo || null,
    p_price: price, p_price_is_from: !!priceIsFrom, p_kind: kind || 'addon',
    p_sort_order: sortOrder || 0, p_active: active !== false,
  });
}

export async function deleteAddonAdmin({ pin, id }) {
  return supabase.rpc('admin_delete_addon', { p_pin: pin, p_id: id });
}

export async function fetchServiceAddonsAdmin(pin) {
  return supabase.rpc('admin_get_service_addons', { p_pin: pin });
}

export async function setAddonServicesAdmin({ pin, addonId, serviceIds }) {
  return supabase.rpc('admin_set_addon_services', { p_pin: pin, p_addon_id: addonId, p_service_ids: serviceIds });
}

export async function fetchBookingsAdmin({ pin, dateFrom, status }) {
  return supabase.rpc('admin_get_bookings', { p_pin: pin, p_date_from: dateFrom || null, p_status: status || null });
}

export async function updateBookingStatusAdmin({ pin, bookingId, status }) {
  return supabase.rpc('admin_update_booking_status', { p_pin: pin, p_booking_id: bookingId, p_status: status });
}

export async function rescheduleBookingAdmin({ pin, bookingId, date, startTime, staffId, serviceId }) {
  return supabase.rpc('admin_reschedule_booking', {
    p_service_id: serviceId || null,
    p_pin: pin, p_booking_id: bookingId, p_date: date, p_start_time: startTime, p_staff_id: staffId || null,
  });
}

export async function fetchStaffServicesAdmin(pin) {
  return supabase.rpc('admin_get_staff_services', { p_pin: pin });
}

export async function setStaffServicesAdmin({ pin, staffId, serviceIds }) {
  return supabase.rpc('admin_set_staff_services', { p_pin: pin, p_staff_id: staffId, p_service_ids: serviceIds });
}

export async function fetchStaffHoursOverridesAdmin(pin) {
  return supabase.rpc('admin_get_staff_hours_overrides', { p_pin: pin });
}

export async function upsertStaffHoursOverrideAdmin({ pin, staffId, weekday, closeTime }) {
  return supabase.rpc('admin_upsert_staff_hours_override', { p_pin: pin, p_staff_id: staffId, p_weekday: weekday, p_close_time: closeTime });
}

export async function deleteStaffHoursOverrideAdmin({ pin, id }) {
  return supabase.rpc('admin_delete_staff_hours_override', { p_pin: pin, p_id: id });
}

export async function upsertBusinessHoursAdmin({ pin, weekday, openTime, closeTime, closed }) {
  return supabase.rpc('admin_upsert_business_hours', {
    p_pin: pin, p_weekday: weekday, p_open_time: closed ? null : openTime, p_close_time: closed ? null : closeTime, p_closed: !!closed,
  });
}

// Since 0077 these take the team PIN and record who did it. Before 0077 the
// functions have no actor, so the call is repeated without one.
async function rpcWithActor(fn, args, actorStaffId) {
  const res = await supabase.rpc(fn, { ...args, p_actor_staff_id: actorStaffId || null });
  return isMissingFunction(res.error) ? supabase.rpc(fn, args) : res;
}

export async function addBlockedSlotAdmin({ pin, staffId, date, startTime, endTime, reason, actorStaffId }) {
  return rpcWithActor('admin_add_blocked_slot', {
    p_pin: pin, p_staff_id: staffId || null, p_date: date, p_start_time: startTime, p_end_time: endTime, p_reason: reason || null,
  }, actorStaffId);
}

export async function removeBlockedSlotAdmin({ pin, id, actorStaffId }) {
  return rpcWithActor('admin_remove_blocked_slot', { p_pin: pin, p_id: id }, actorStaffId);
}

export async function setBookingHorizonAdmin({ pin, days }) {
  return supabase.rpc('admin_set_booking_horizon', { p_pin: pin, p_days: days });
}

// Bookings already inside a date range — shown before a holiday is blocked
// so the owner can call those clients instead of finding out later.
// Blocks a whole holiday in one call, writing a row per working day.
export async function addBlockedRangeAdmin({ pin, staffId, dateFrom, dateTo, startTime, endTime, reason, actorStaffId }) {
  return rpcWithActor('admin_add_blocked_range', {
    p_pin: pin, p_staff_id: staffId || null, p_date_from: dateFrom, p_date_to: dateTo,
    p_start_time: startTime, p_end_time: endTime, p_reason: reason || null,
  }, actorStaffId);
}

export async function settleCancellationFee({ pin, bookingId }) {
  return supabase.rpc('staff_settle_cancellation_fee', { p_pin: pin, p_booking_id: bookingId });
}

// ── WAITING LIST ──
// The consent wording is sent with the request and stored verbatim on the row,
// so if the form is ever reworded, old entries keep the text those clients
// actually agreed to.
export async function joinWaitlist(w) {
  return supabase.rpc('join_waitlist', {
    p_name: w.name, p_phone: w.phone, p_email: w.email || null,
    p_service_id: w.serviceId, p_staff_id: w.staffId || null,
    p_earliest: w.earliest || null, p_latest: w.latest || null,
    p_consent_text: w.consentText, p_consent_sms: !!w.consentSms,
    p_lang: w.lang || 'no', p_notes: w.notes || null,
  });
}

// ── EXTENSIONS ORDER LIST ──
// Extensions are arranged over Instagram (migration 0067); this is the
// salon's own note of each client's hair: ordered, here, done or cancelled.
// Staff PIN, not owner: whoever takes the consultation writes the order.
export async function addExtensionOrder(o) {
  return supabase.rpc('staff_add_extension_order', {
    p_pin: o.pin,
    p_customer_name: o.customerName, p_customer_phone: o.customerPhone,
    p_customer_email: o.customerEmail || null,
    p_customer_instagram: o.customerInstagram || null,
    p_staff_id: o.staffId || null,
    p_colour: o.colour || null, p_length_cm: o.lengthCm || null,
    p_quantity: o.quantity || null, p_supplier: o.supplier || null,
    p_total_agreed: o.totalAgreed ?? null, p_deposit_amount: o.depositAmount ?? null,
    p_deposit_paid: !!o.depositPaid,
    p_notes: o.notes || null,
  });
}

// Open orders and those finished in the last 30 days; with a query, every
// order whose name, phone or Instagram matches.
export async function fetchExtensionOrders({ pin, query }) {
  return supabase.rpc('staff_list_extension_orders', { p_pin: pin, p_query: query || null });
}

// Ties the appointment booked from an order to that order (0068).
export async function linkExtensionBooking({ pin, orderId, bookingId }) {
  return supabase.rpc('staff_link_extension_booking', { p_pin: pin, p_order_id: orderId, p_booking_id: bookingId });
}

export async function markExtensionsArrived({ pin, id }) {
  return supabase.rpc('staff_mark_extensions_arrived', { p_pin: pin, p_order_id: id });
}

export async function markDepositPaid({ pin, id }) {
  return supabase.rpc('staff_mark_deposit_paid', { p_pin: pin, p_order_id: id, p_paid: true });
}

// outcome: 'fitted' (Done) or 'cancelled'.
export async function finishExtensionOrder({ pin, id, outcome }) {
  return supabase.rpc('staff_finish_extension_order', { p_pin: pin, p_order_id: id, p_outcome: outcome });
}

// ── EXPORTS ──
// Two, deliberately: the accounting one carries no personal data, so the file
// the owner handles every month is the harmless one. See migration 0006.
export async function exportAccounting({ pin, from, to }) {
  return supabase.rpc('admin_export_accounting', { p_pin: pin, p_from: from, p_to: to });
}

export async function exportClients({ pin, from, to }) {
  return supabase.rpc('admin_export_clients', { p_pin: pin, p_from: from, p_to: to });
}

export async function fetchDailyTotals({ pin, from, to }) {
  return supabase.rpc('admin_daily_totals', { p_pin: pin, p_from: from, p_to: to });
}

// The single send path for every message the salon sends - confirmations,
// reminders, no-show notices, invoices, waitlist offers.
// See supabase/functions/send-message: it holds the Resend key, sends emails
// only (no texts, since 3 December 2026), refuses to send the same message
// twice, and records every attempt either way.
//
// It resolves rather than throws: a decision the owner
// has already made must not be lost because a provider is down.
// The cancellation policy: hours of notice, and the share of the price charged
// when it is not given (0073: 24 hours, 100 percent).
export async function fetchCancellationPolicy() {
  return supabase.rpc('get_cancellation_policy');
}

export async function sendMessage({ pin, key, lang, email, phone, context, bookingId, extensionOrderId, smsConsent }) {
  try {
    const { data, error } = await supabase.functions.invoke('send-message', {
      body: { pin, key, lang, email, phone, context, bookingId, extensionOrderId, smsConsent },
    });
    if (error) return { sent: false, reason: error.message || 'Edge function error' };
    return data || { sent: false, reason: 'No response' };
  } catch (e) {
    return { sent: false, reason: (e && e.message) || 'Could not reach the message service' };
  }
}

// Whether a late cancellation is actually charged, and how much. Priced
// automatically by the cancellation policy; these three are the owner
// overriding that for a particular client.
export async function waiveCancellationFee({ pin, bookingId }) {
  return supabase.rpc('admin_waive_cancellation_fee', { p_pin: pin, p_booking_id: bookingId });
}
export async function unwaiveCancellationFee({ pin, bookingId }) {
  return supabase.rpc('admin_unwaive_cancellation_fee', { p_pin: pin, p_booking_id: bookingId });
}
export async function setCancellationFee({ pin, bookingId, amount }) {
  return supabase.rpc('admin_set_cancellation_fee', { p_pin: pin, p_booking_id: bookingId, p_amount: amount });
}

export async function fetchBookingsInRangeAdmin({ pin, dateFrom, dateTo, staffId }) {
  return supabase.rpc('admin_get_bookings_in_range', {
    p_pin: pin, p_date_from: dateFrom, p_date_to: dateTo, p_staff_id: staffId || null,
  });
}

export async function fetchActivityLogAdmin({ pin, dateFrom, staffId }) {
  return supabase.rpc('admin_get_activity_log', { p_pin: pin, p_date_from: dateFrom || null, p_staff_id: staffId || null });
}

export async function setPinAdmin({ pin, key, newValue }) {
  return supabase.rpc('admin_set_pin', { p_pin: pin, p_key: key, p_new_value: newValue });
}

// Owner Panel photo uploads (Services/Staff "Photo" fields) — a real file
// picker instead of a pasted link. Uploads to the existing public 'gallery'
// bucket under owner-uploads/<folder>/, then returns that object's public
// URL, which is exactly what gets saved into services.image_url /
// staff.photo_url — no schema change needed, those were already plain text
// columns. See 0003_owner_image_uploads.sql for the storage policies this
// depends on.
export async function uploadOwnerImage({ folder, file }) {
  const ext = (file.name.split('.').pop() || 'jpg').toLowerCase().replace(/[^a-z0-9]/g, '') || 'jpg';
  const path = `owner-uploads/${folder}/${crypto.randomUUID()}.${ext}`;
  const { error: uploadError } = await supabase.storage.from('gallery').upload(path, file, {
    cacheControl: '3600',
    upsert: false,
    contentType: file.type,
  });
  if (uploadError) return { data: null, error: uploadError };
  const { data } = supabase.storage.from('gallery').getPublicUrl(path);
  return { data: data.publicUrl, error: null };
}

// ── HANO LIST (migration 0061) ──
// This site is the diary and Hano is the till: two days before (0085), the day's
// appointments are typed into Hano and ticked off here.
export async function fetchHanoList({ pin, date }) {
  return supabase.rpc('staff_hano_list', { p_pin: pin, p_date: date });
}
export async function setHano({ pin, bookingId, added }) {
  return supabase.rpc('staff_set_hano', { p_pin: pin, p_booking_id: bookingId, p_added: added });
}
export async function fetchHanoStatus({ pin }) {
  return supabase.rpc('staff_hano_status', { p_pin: pin });
}
// "Done" with no amount - the payment is taken in Hano. Any staff PIN.
export async function completeBookingStaff({ pin, bookingId }) {
  return supabase.rpc('staff_complete_booking', { p_pin: pin, p_booking_id: bookingId });
}

// ── WORKING DAYS (migration 0060) ──
// For stylists who choose their own days (staff.works_by_date). Readable by
// anyone, like blocked_slots: the booking page needs it to offer the days.
export async function fetchWorkingDays({ staffId, from, to }) {
  let q = supabase.from('staff_working_days')
    .select('staff_id,date,start_time,end_time')
    .gte('date', from).lte('date', to)
    .order('date');
  if (staffId) q = q.eq('staff_id', staffId);
  return q;
}
export async function setWorkingDays({ pin, staffId, dates, start, end, actorStaffId }) {
  return supabase.rpc('staff_set_working_days', {
    p_pin: pin, p_staff_id: staffId, p_dates: dates, p_start: start, p_end: end,
    p_actor_staff_id: actorStaffId || null,
  });
}
export async function clearWorkingDays({ pin, staffId, dates, actorStaffId }) {
  return supabase.rpc('staff_clear_working_days', {
    p_pin: pin, p_staff_id: staffId, p_dates: dates, p_actor_staff_id: actorStaffId || null,
  });
}

// ── PRIVATE TEST LINK (migration 0064) ──
// book.html?test=<secret>: the booking page works for whoever holds the link,
// and every booking made through it is marked as a test.
export async function verifyTestPass({ pass }) {
  return supabase.rpc('verify_test_pass', { p_pass: pass });
}
export async function bookAppointmentTest({ pass, serviceId, staffId, date, startTime, name, email, phone, notes, addonIds, termsVersion, firstName, lastName, instagram, smsConsent }) {
  return supabase.rpc('book_appointment_test', {
    p_test_pass: pass,
    p_service_id: serviceId,
    p_staff_id: staffId,
    p_date: date,
    p_start_time: startTime,
    p_customer_name: name,
    p_customer_email: email,
    p_customer_phone: phone,
    p_notes: notes || null,
    p_addon_ids: (addonIds && addonIds.length) ? addonIds : null,
    p_terms_version: termsVersion ?? null,
    p_first_name: firstName || null,
    p_last_name: lastName || null,
    p_instagram: instagram || null,
    p_sms_consent: !!smsConsent,
  });
}
export async function clearTestBookings({ pass }) {
  return supabase.rpc('clear_test_bookings', { p_test_pass: pass });
}

// ── APPOINTMENT CHANGE HISTORY (0064) ──
export async function fetchBookingChanges({ pin, bookingId }) {
  return supabase.rpc('staff_booking_changes', { p_pin: pin, p_booking_id: bookingId });
}

// ── "FORGET THIS CLIENT" (owner) ──
export async function forgetClient({ pin, email }) {
  return supabase.rpc('admin_forget_client', { p_pin: pin, p_email: email });
}


// ── DOES THE EMAIL'S DOMAIN EXIST AND TAKE EMAIL? (Edge Function check-email) ──
// Only answers about the part after the @. Resolves, never throws: a failed
// lookup must not stop a booking (js/contact-check.js treats it as unknown).
export async function checkEmailDomain(email) {
  try {
    return await supabase.functions.invoke('check-email', { body: { email } });
  } catch (e) {
    return { data: null, error: e };
  }
}
