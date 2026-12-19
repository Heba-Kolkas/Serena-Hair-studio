import {
  verifyStaffPin, fetchStaffSchedule, updateBookingStatusStaff, fetchBookableStaff,
  fetchBlockedSlotsRange, addStaffUnavailable, removeStaffUnavailable, searchStaffBookings,
  fetchActiveServices, updateServiceColor, isOwnerPin,
  fetchAllServicesAdmin, upsertServiceAdmin, deleteServiceAdmin,
  fetchAllStaffAdmin, upsertStaffAdmin,
  fetchBookingsAdmin, updateBookingStatusAdmin, rescheduleBookingAdmin,
  saveWeeklyHours, saveDateHours, clearDateHours, fetchHoursClashes, addBlockedSlotAdmin, removeBlockedSlotAdmin,
  fetchActivityLogAdmin, setPinAdmin, staffBookAppointment, setBookingHorizonAdmin, fetchBookingHorizonDays, fetchBookingsInRangeAdmin, addBlockedRangeAdmin, sendMessage, fetchCancellationPolicy,
  waiveCancellationFee, unwaiveCancellationFee, setCancellationFee,
  staffCancellationQuote, staffCancelBooking,
  fetchFeeDecisions, fetchFeeDecisionsCount,
  staffUpdateBooking, staffUpdateBookingContact, fetchClientNote, setClientNote,
  exportAccounting, exportClients, fetchDailyTotals,
  addExtensionOrder, fetchExtensionOrders, markExtensionsArrived,
  markDepositPaid, finishExtensionOrder, linkExtensionBooking,
  fetchBusinessHours, fetchStaffHoursOverrides, uploadOwnerImage,
  fetchStaffServicesAdmin, setStaffServicesAdmin,
  fetchStaffHoursOverridesAdmin, upsertStaffHoursOverrideAdmin, deleteStaffHoursOverrideAdmin,
  fetchServiceAddons, fetchAddonsAdmin, upsertAddonAdmin, deleteAddonAdmin, fetchServiceAddonsAdmin, setAddonServicesAdmin,
  settleCancellationFee, fetchHanoList, setHano, fetchHanoStatus, completeBookingStaff,
  fetchWorkingDays, setWorkingDays, clearWorkingDays,
  fetchBookingChanges, forgetClient, warmRpc,
  fetchEmailProblemCount, fetchEmailProblems, resolveEmailProblem, fetchReminderEmail,
  supabase,
} from '/js/supabase-client.js?v=80';
import { checkContactFields, preloadPhoneCheck, fieldHint, prewarmEmail } from '/js/contact-check.js?v=2';
import {
  faceWord, faceUnlockSupported, hasFaceUnlock, faceUnlockStaffId, forgetFaceUnlock,
  setUpFaceUnlock, finishFaceUnlock, readFaceUnlock,
} from '/js/face-unlock.js?v=3';

const PIN_KEY = 'ss_staff_pin';
const IDENTITY_KEY = 'ss_staff_identity';
const STAFF_FILTER_KEY = 'ss_schedule_staff_filter';
const PX_PER_HOUR = 96;
const PX_PER_MIN = PX_PER_HOUR / 60;
// Must match .sched-col-header's total height (2rem + 0.5rem margin, 16px
// root) in css/schedule.css — each column's timeline starts below its own
// header, so the gutter's labels need the same offset to line up with it.
const HEADER_OFFSET_PX = 40;
const GRID_DEFAULT_START = 11 * 60; // 11:00, matches business_hours
const GRID_DEFAULT_END = 17 * 60 + 30; // 17:30
// How far the day strip runs. Two weeks was set when the schedule was capped
// at 1100px; on a wide monitor that left the strip half empty while the owner
// swiped to reach next week. It now fills whatever width there is, keeping
// cells wide enough to read, and still falls back to a fortnight on a laptop.
const DAY_CELL_TARGET_PX = 74;
const DAYS_AHEAD_MIN = 13;   // today + 13 = two weeks
const DAYS_AHEAD_MAX = 34;   // today + 34 = five weeks; beyond that cells crowd
let DAYS_AHEAD = DAYS_AHEAD_MIN;

function computeDaysAhead() {
  const el = document.getElementById('dayStrip');
  const width = (el && el.clientWidth) || (window.innerWidth - 180);
  const fits = Math.floor(width / DAY_CELL_TARGET_PX) - 1;
  return Math.max(DAYS_AHEAD_MIN, Math.min(DAYS_AHEAD_MAX, fits));
}
const HISTORY_DAYS_BACK = 30;

function toDateStr(d) {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}
function addDays(dateStr, n) {
  const d = new Date(dateStr + 'T00:00:00');
  d.setDate(d.getDate() + n);
  return toDateStr(d);
}
function todayStr() { return toDateStr(new Date()); }
// Positions a calendar-popover relative to the SCREEN (its trigger button's
// actual on-screen location), not its DOM parent — a parent with
// overflow:auto (like the Owner Panel's scrolling tab content) clips
// position:absolute children that poke outside its bounds, and a plain
// right:0/left:0 CSS anchor breaks depending on which side of its row the
// trigger sits on. Fixed positioning + a live bounding-rect sidesteps both,
// and clamps to the viewport so it never runs off any edge.
function positionPopoverNear(triggerEl, popoverEl) {
  const rect = triggerEl.getBoundingClientRect();
  const margin = 8;
  const width = popoverEl.offsetWidth || 260;
  let left = rect.left;
  if (left + width > window.innerWidth - margin) left = window.innerWidth - width - margin;
  if (left < margin) left = margin;
  let top = rect.bottom + 6;
  const height = popoverEl.offsetHeight || 320;
  if (top + height > window.innerHeight - margin) top = Math.max(margin, rect.top - height - 6);
  popoverEl.style.position = 'fixed';
  popoverEl.style.top = top + 'px';
  popoverEl.style.left = left + 'px';
  popoverEl.style.right = 'auto';
}

// Supabase is paused — fallback preview data mirrors the real seed/schema.
const FALLBACK_PIN = '1234';
const FALLBACK_OWNER_PIN = '9999';
// Only bookable stylists get a column — Taniya books Keratin/Hair Botox
// herself over Instagram now, and Heba/Pati never took appointments here.
const FALLBACK_STAFF = [
  { id: 'staff-hassan', name: 'Hassan K.', allow_overlap_booking: true, allow_manual_overlap: true },
  { id: 'staff-kani', name: 'Kani M.', allow_overlap_booking: false, allow_manual_overlap: true },
];
const FALLBACK_SERVICES = [
  { id: 'svc-balayage', name: 'Balayage / Highlights', category: 'Balayage & Highlights', color: '#C9A96E' },
  { id: 'svc-allover', name: 'All-Over Color', category: 'Color', color: '#D68C3E' },
  { id: 'svc-toner', name: 'Toner', category: 'Color', color: '#EAC17E' },
  { id: 'svc-cut-blowdry', name: 'Haircut + Blowdry (without wash)', category: 'Haircuts & Styling', color: '#3D7A94' },
  { id: 'svc-blowdry', name: 'Blowdry / Light Styling', category: 'Styling', color: '#7FB3C9' },
];
function fallbackWindowBookings(today) {
  return [
    { id: 'demo-1', date: today, start_time: '11:00:00', end_time: '15:00:00', status: 'confirmed', customer_name: 'Sara Nilsen', customer_phone: '+4791234567', customer_email: 'sara.nilsen@example.com', notes: null, service_name: 'Balayage / Highlights', service_color: '#C9A96E', staff_id: FALLBACK_STAFF[0].id, staff_name: FALLBACK_STAFF[0].name },
    { id: 'demo-2', date: today, start_time: '13:00:00', end_time: '14:00:00', status: 'confirmed', customer_name: 'Mona Iqbal', customer_phone: '+4790112233', customer_email: 'mona.iqbal@example.com', notes: 'Allergic to ammonia-based products - check before use.', service_name: 'Haircut + Blowdry (without wash)', service_color: '#3D7A94', staff_id: FALLBACK_STAFF[0].id, staff_name: FALLBACK_STAFF[0].name },
    { id: 'demo-3', date: today, start_time: '11:00:00', end_time: '12:30:00', status: 'confirmed', customer_name: 'Julie Berg', customer_phone: '+4793344556', customer_email: 'julie.berg@example.com', notes: null, service_name: 'All-Over Color', service_color: '#D68C3E', staff_id: FALLBACK_STAFF[1].id, staff_name: FALLBACK_STAFF[1].name },
    { id: 'demo-8', date: today, start_time: '15:00:00', end_time: '19:00:00', status: 'confirmed', customer_name: 'Thea Lindberg', customer_phone: '+4792233445', customer_email: 'thea.lindberg@example.com', notes: null, service_name: 'Balayage / Highlights', service_color: '#C9A96E', staff_id: FALLBACK_STAFF[0].id, staff_name: FALLBACK_STAFF[0].name },
    { id: 'demo-5', date: addDays(today, 1), start_time: '11:00:00', end_time: '11:45:00', status: 'confirmed', customer_name: 'Ida Solberg', customer_phone: '+4796677889', customer_email: 'ida.solberg@example.com', notes: null, service_name: 'Toner', service_color: '#EAC17E', staff_id: FALLBACK_STAFF[1].id, staff_name: FALLBACK_STAFF[1].name },
    { id: 'demo-6', date: addDays(today, 1), start_time: '15:00:00', end_time: '19:00:00', status: 'confirmed', customer_name: 'Camilla Haugen', customer_phone: '+4798877665', customer_email: 'camilla.haugen@example.com', notes: null, service_name: 'Balayage / Highlights', service_color: '#C9A96E', staff_id: FALLBACK_STAFF[0].id, staff_name: FALLBACK_STAFF[0].name },
    { id: 'demo-7', date: addDays(today, 3), start_time: '13:00:00', end_time: '14:00:00', status: 'confirmed', customer_name: 'Nora Eide', customer_phone: '+4799001122', customer_email: 'nora.eide@example.com', notes: null, service_name: 'Haircut + Blowdry (without wash)', service_color: '#3D7A94', staff_id: FALLBACK_STAFF[1].id, staff_name: FALLBACK_STAFF[1].name },
  ];
}
function fallbackHistoryBookings(today) {
  return [
    { id: 'hist-1', date: addDays(today, -2), start_time: '11:00:00', end_time: '15:00:00', status: 'completed', amount_charged: 3900, customer_name: 'Marte Fossum', customer_phone: '+4790011223', customer_email: 'marte.fossum@example.com', notes: null, service_name: 'Balayage / Highlights', service_color: '#C9A96E', staff_id: FALLBACK_STAFF[0].id, staff_name: FALLBACK_STAFF[0].name },
    { id: 'hist-2', date: addDays(today, -2), start_time: '13:00:00', end_time: '14:00:00', status: 'no_show', customer_name: 'Tuva Lund', customer_phone: '+4790033445', customer_email: 'tuva.lund@example.com', notes: null, service_name: 'Toner', service_color: '#EAC17E', staff_id: FALLBACK_STAFF[1].id, staff_name: FALLBACK_STAFF[1].name },
    { id: 'hist-3', date: addDays(today, -6), start_time: '11:00:00', end_time: '13:30:00', status: 'completed', amount_charged: 680, customer_name: 'Sofie Kristiansen', customer_phone: '+4790055667', customer_email: 'sofie.kristiansen@example.com', notes: null, service_name: 'Blowdry / Light Styling', service_color: '#7FB3C9', staff_id: FALLBACK_STAFF[1].id, staff_name: FALLBACK_STAFF[1].name },
    { id: 'hist-4', date: addDays(today, -10), start_time: '13:00:00', end_time: '14:00:00', status: 'completed', amount_charged: 950, customer_name: 'Live Andersen', customer_phone: '+4790077889', customer_email: 'live.andersen@example.com', notes: null, service_name: 'Haircut + Blowdry (without wash)', service_color: '#3D7A94', staff_id: FALLBACK_STAFF[1].id, staff_name: FALLBACK_STAFF[1].name },
    { id: 'hist-5', date: addDays(today, -14), start_time: '11:00:00', end_time: '15:00:00', status: 'completed', amount_charged: 3750, customer_name: 'Selma Braaten', customer_phone: '+4790099001', customer_email: 'selma.braaten@example.com', notes: null, service_name: 'Balayage / Highlights', service_color: '#C9A96E', staff_id: FALLBACK_STAFF[0].id, staff_name: FALLBACK_STAFF[0].name },
    { id: 'hist-6', date: addDays(today, -20), start_time: '11:00:00', end_time: '12:30:00', status: 'completed', amount_charged: 2100, customer_name: 'Frida Moen', customer_phone: '+4790011009', customer_email: 'frida.moen@example.com', notes: null, service_name: 'All-Over Color', service_color: '#D68C3E', staff_id: FALLBACK_STAFF[1].id, staff_name: FALLBACK_STAFF[1].name },
  ];
}

// Preview-mode mirror of the seeded catalog in 0002_seed_data.sql, which is
// itself a transcription of the owner's printed price list. It had drifted to
// the pre-price-list names and categories, which left most category headings
// in the Owner Panel's add-on checklist standing empty with nothing to tick.
const FALLBACK_SERVICES_ADMIN = [
  { id: 'svc-balayage', name: 'Balayage / Highlights', name_no: 'Balayage / Striper', category: 'Balayage & Highlights', price_from: 3750, price_to: null, price_on_consultation: false, price_is_from: true, duration_minutes: 240, duration_with_addons_minutes: null, image_url: './html/Pics/Covers/balayage-and-highlights.jpeg', color: '#C9A96E', featured: true, active: true, sort_order: 1 },
  { id: 'svc-half-foil', name: 'Half Head Foil', name_no: 'Halv Folie', category: 'Balayage & Highlights', price_from: 3000, price_to: null, price_on_consultation: false, price_is_from: true, duration_minutes: 240, duration_with_addons_minutes: null, image_url: './html/Pics/Covers/balayage-and-highlights.jpeg', color: '#D4B87E', featured: false, active: true, sort_order: 2 },
  { id: 'svc-full-foil', name: 'Full Head Foil', name_no: 'Hel Folie', category: 'Balayage & Highlights', price_from: 3750, price_to: null, price_on_consultation: false, price_is_from: true, duration_minutes: 240, duration_with_addons_minutes: null, image_url: './html/Pics/Covers/balayage-and-highlights.jpeg', color: '#BF9A5E', featured: false, active: true, sort_order: 3 },
  { id: 'svc-root', name: 'Root Touch-Up', name_no: 'Ansatsfarge', category: 'Color', price_from: 1600, price_to: null, price_on_consultation: false, price_is_from: true, duration_minutes: 90, duration_with_addons_minutes: 120, image_url: './html/Pics/Covers/color.jpeg', color: '#E0A458', featured: false, active: true, sort_order: 4 },
  { id: 'svc-allover', name: 'All-Over Color', name_no: 'Helfarge', category: 'Color', price_from: 2100, price_to: null, price_on_consultation: false, price_is_from: true, duration_minutes: 90, duration_with_addons_minutes: 120, image_url: './html/Pics/Covers/color.jpeg', color: '#D68C3E', featured: false, active: true, sort_order: 5 },
  { id: 'svc-reverse', name: 'Reverse Balayage', name_no: 'Omvendt Balayage', category: 'Color', price_from: 3000, price_to: null, price_on_consultation: false, price_is_from: false, duration_minutes: 240, duration_with_addons_minutes: null, image_url: './html/Pics/Covers/color.jpeg', color: '#A8763E', featured: false, active: true, sort_order: 6 },
  { id: 'svc-toner', name: 'Toner', name_no: 'Toner', category: 'Color', price_from: 1250, price_to: null, price_on_consultation: false, price_is_from: true, duration_minutes: 60, duration_with_addons_minutes: null, image_url: './html/Pics/Covers/color.jpeg', color: '#EAC17E', featured: false, active: true, sort_order: 7 },
  { id: 'svc-cut-blowdry', name: 'Haircut + Blowdry (without wash)', name_no: 'Klipp + Føn (uten vask)', category: 'Haircuts & Styling', price_from: 950, price_to: null, price_on_consultation: false, price_is_from: false, duration_minutes: 60, duration_with_addons_minutes: null, image_url: './html/Pics/Covers/haircuts-and-styling.jpeg', color: '#3D7A94', featured: true, active: true, sort_order: 8 },
  { id: 'svc-cut-wash-blowdry', name: 'Haircut + Wash + Blowdry', name_no: 'Klipp + Vask + Føn', category: 'Haircuts & Styling', price_from: 1150, price_to: null, price_on_consultation: false, price_is_from: false, duration_minutes: 60, duration_with_addons_minutes: null, image_url: './html/Pics/Covers/haircuts-and-styling.jpeg', color: '#4A88A2', featured: false, active: true, sort_order: 9 },
  { id: 'svc-cut-wash-blowdry-styling', name: 'Haircut + Wash + Blowdry + Styling', name_no: 'Klipp + Vask + Føn + Styling', category: 'Haircuts & Styling', price_from: 1250, price_to: null, price_on_consultation: false, price_is_from: false, duration_minutes: 60, duration_with_addons_minutes: null, image_url: './html/Pics/Covers/haircuts-and-styling.jpeg', color: '#5796B0', featured: false, active: true, sort_order: 10 },
  { id: 'svc-cut-wash-mask-blowdry', name: 'Haircut + Wash + Mask + Blowdry', name_no: 'Klipp + Vask + Maske + Føn', category: 'Haircuts & Styling', price_from: 1350, price_to: null, price_on_consultation: false, price_is_from: false, duration_minutes: 60, duration_with_addons_minutes: null, image_url: './html/Pics/Covers/haircuts-and-styling.jpeg', color: '#2F6B84', featured: false, active: true, sort_order: 11 },
  { id: 'svc-blowdry', name: 'Blowdry / Light Styling', name_no: 'Føn / Lett Styling', category: 'Styling', price_from: 680, price_to: null, price_on_consultation: false, price_is_from: false, duration_minutes: 60, duration_with_addons_minutes: null, image_url: './html/Pics/Covers/styling.jpeg', color: '#7FB3C9', featured: false, active: true, sort_order: 12 },
  { id: 'svc-wash-blowdry', name: 'Wash + Blowdry', name_no: 'Vask + Føn', category: 'Styling', price_from: 750, price_to: null, price_on_consultation: false, price_is_from: false, duration_minutes: 60, duration_with_addons_minutes: null, image_url: './html/Pics/Covers/styling.jpeg', color: '#8FC0D4', featured: false, active: true, sort_order: 13 },
  { id: 'svc-wash-blowdry-wavy', name: 'Wash + Blowdry + Wavy Styling', name_no: 'Vask + Føn + Bølgestyling', category: 'Styling', price_from: 890, price_to: null, price_on_consultation: false, price_is_from: false, duration_minutes: 60, duration_with_addons_minutes: null, image_url: './html/Pics/Covers/styling.jpeg', color: '#6FA5BC', featured: false, active: true, sort_order: 14 },
  { id: 'svc-half-updo', name: 'Half Updo', name_no: 'Halv Oppsett', category: 'Special Occasions', price_from: 1500, price_to: null, price_on_consultation: false, price_is_from: true, duration_minutes: 90, duration_with_addons_minutes: null, image_url: './html/Pics/Covers/bridal-and-updos.jpeg', color: '#D98CA8', featured: false, active: true, sort_order: 15 },
  { id: 'svc-full-updo', name: 'Full Updo', name_no: 'Helt Oppsett', category: 'Special Occasions', price_from: 2500, price_to: null, price_on_consultation: false, price_is_from: true, duration_minutes: 90, duration_with_addons_minutes: null, image_url: './html/Pics/Covers/bridal-and-updos.jpeg', color: '#C46E8C', featured: false, active: true, sort_order: 16 },
  { id: 'svc-bridal', name: 'Bridal Hair', name_no: 'Brudehår', category: 'Bridal', price_from: 4000, price_to: null, price_on_consultation: true, price_is_from: false, duration_minutes: 240, duration_with_addons_minutes: null, image_url: './html/Pics/Covers/bridal-and-updos.jpeg', color: '#A8506E', featured: false, active: true, sort_order: 17 },
  { id: 'svc-ext-50', name: 'Hair Extensions (50g)', name_no: 'Extensions (50g)', category: 'Hair Extensions', price_from: 3000, price_to: null, price_on_consultation: false, price_is_from: false, duration_minutes: 90, duration_with_addons_minutes: null, image_url: './html/Pics/Covers/hair-extensions.jpeg', color: '#A97FC9', featured: true, active: true, sort_order: 18 },
  { id: 'svc-ext-100', name: 'Hair Extensions (100-150g)', name_no: 'Extensions (100-150g)', category: 'Hair Extensions', price_from: null, price_to: null, price_on_consultation: true, price_is_from: false, duration_minutes: 120, duration_with_addons_minutes: null, image_url: './html/Pics/Covers/hair-extensions.jpeg', color: '#8C5EAD', featured: false, active: true, sort_order: 19 },
  { id: 'svc-consultation', name: 'Consultation', name_no: 'Konsultasjon', category: 'Consultation', price_from: 0, price_to: null, price_on_consultation: false, price_is_from: false, duration_minutes: 10, duration_with_addons_minutes: null, image_url: './html/Pics/Covers/haircuts-and-styling.jpeg', color: '#9a9aa2', featured: false, active: true, sort_order: 22 },
];
const FALLBACK_STAFF_ADMIN = [
  { id: 'staff-hassan', name: 'Hassan K.', role: 'Founder & Master Stylist', role_no: 'Grunnlegger & Mesterstylisten', bio: '25+ years of luxury experience across Oslo and Lebanon. A master of balayage and extensions, with an expert touch across every discipline.', bio_no: '25+ års luksuserfaring fra Oslo og Libanon. En mester innen balayage og extensions, med et ekspertblikk på alle faglige disipliner.', photo_url: './html/Pics/Team/Hassan.jpeg', instagram: 'https://www.instagram.com/studioserena.hair', bookable: true, external_booking_url: null, allow_overlap_booking: true, allow_manual_overlap: true, sort_order: 1, active: true },
  { id: 'staff-kani', name: 'Kani M.', role: 'Senior Stylist & Makeup Artist', role_no: 'Senior Stylisten & Makeup Artist', bio: '8+ years of experience. Specialist in balayage, bridal artistry, makeup, and styling for all-including hijabis.', bio_no: '8+ års erfaring. Spesialist på balayage brudestyling, makeup, og styling for alle – inkludert hijabis.', photo_url: './html/Pics/Team/Kani.jpeg', instagram: 'https://www.instagram.com/hairgasmofficial', bookable: true, external_booking_url: null, allow_overlap_booking: false, allow_manual_overlap: true, sort_order: 2, active: true },
  { id: 'staff-taniya', name: 'Taniya S.', role: 'Keratin & Hair Treatment Specialist', role_no: 'Keratin & Hårbehandlingsspesialist', bio: 'Extensive luxury experience. A highly talented specialist in Keratin and restorative hair treatments for all clients-including hijabis.', bio_no: 'Omfattende luksuserfaring. En svært talentfull spesialist på Keratin og gjenoppbyggende hårbehandlinger for alle – inkludert hijabis.', photo_url: './html/Pics/Team/Taniya.jpeg', instagram: 'https://www.instagram.com/lavellaprofessional', bookable: false, external_booking_url: 'https://www.instagram.com/lavellaprofessional', external_booking_label: 'Book on Instagram', allow_overlap_booking: false, sort_order: 3, active: true },
  { id: 'staff-heba', name: 'Heba K.', role: 'Creative Lead & Communications', role_no: 'Creative Lead & Kommunikasjon', bio: 'Specializing in digital artistry and high-end client relations. The architect of our online world and the voice behind every appointment.', bio_no: 'Spesialist innen digital kreativitet og førsteklasses kunderelasjoner. Arkitekten bak vår digitale verden og stemmen bak hver timebestilling.', photo_url: './html/Pics/Team/Heba.jpeg', instagram: 'https://www.instagram.com/studioserena.hair', bookable: false, external_booking_url: null, allow_overlap_booking: false, sort_order: 4, active: true },
  { id: 'staff-pati', name: 'Pati', role: 'Nail Artist', role_no: 'Neglekunstner', bio: 'Our talented nail artist, specializing in gel, nail extensions, and creative nail art. Book your appointment directly through Timma.', bio_no: 'Vår talentfulle neglekunstner, spesialist på gele, neglforlengelse og kreativ neglekunst. Bestill time direkte via Timma.', photo_url: null, instagram: 'https://www.instagram.com/studio.serena.nailsbypati', bookable: false, external_booking_url: 'https://timma.no/salong/patrycja-neglebar', external_booking_label: 'Book on Timma', allow_overlap_booking: false, sort_order: 5, active: true },
];
function fallbackActivityLog(today) {
  const now = new Date(today + 'T00:00:00');
  const at = (daysAgo, h, m) => { const d = new Date(now); d.setDate(d.getDate() - daysAgo); d.setHours(h, m, 0, 0); return d.toISOString(); };
  return [
    { id: 'act-1', actor_name: 'Hassan K.', subject_name: 'Hassan K.', action: 'arrived', detail: 'Sara Nilsen · Highlights / Balayage', created_at: at(0, 11, 5) },
    { id: 'act-2', actor_name: 'Kani M.', subject_name: 'Kani M.', action: 'no_show', detail: 'Tuva Lund · Toner', created_at: at(0, 13, 15) },
    { id: 'act-3', actor_name: 'Kani M.', subject_name: 'Kani M.', action: 'block_created', detail: `${today} · 14:00–14:30 · Lunch`, created_at: at(0, 9, 0) },
    { id: 'act-4', actor_name: 'Hassan K.', subject_name: 'Kani M.', action: 'block_removed', detail: `${addDays(today, 1)} · 11:00–12:00`, created_at: at(1, 10, 30) },
    { id: 'act-5', actor_name: 'Kani M.', subject_name: 'Kani M.', action: 'arrived', detail: 'Julie Berg · One Color (All Hair)', created_at: at(1, 11, 5) },
  ];
}

const pinScreen = document.getElementById('pinScreen');
const pinForm = document.getElementById('pinForm');
const pinInput = document.getElementById('pinInput');
const pinError = document.getElementById('pinError');
const pinBoxes = document.getElementById('pinBoxes');
const identityScreen = document.getElementById('identityScreen');
const identityList = document.getElementById('identityList');
const scheduleApp = document.getElementById('scheduleApp');
const topbarActions = document.getElementById('topbarActions');
const btnMoreMenu = document.getElementById('btnMoreMenu');
const moreMenu = document.getElementById('moreMenu');
const btnOwnerPanel = document.getElementById('btnOwnerPanel');
const ownerPanelModal = document.getElementById('ownerPanelModal');
const ownerPanelClose = document.getElementById('ownerPanelClose');
const ownerTabs = document.getElementById('ownerTabs');
const ownerTabContent = document.getElementById('ownerTabContent');
// A row with a pencil opens its editor wherever it is tapped; the pencil alone
// is a small target on a phone. Buttons and fields inside the row keep their own job.
ownerTabContent.addEventListener('click', (e) => {
  if (e.target.closest('button, a, input, select, textarea, label')) return;
  const row = e.target.closest('.owner-list-row');
  const edit = row && row.querySelector('.owner-icon-btn.edit');
  if (edit) edit.click();
});
const todayLabel = document.getElementById('todayLabel');
const dayStripEl = document.getElementById('dayStrip');
const staffPillsEl = document.getElementById('staffPills');
const staffPillsAnchor = document.getElementById('staffPillsAnchor');
const schedTopbar = document.querySelector('.sched-topbar');
const gridWrap = document.getElementById('gridWrap');
const btnSwitchPin = document.getElementById('btnSwitchPin');
const apptPopup = document.getElementById('apptPopup');
const popupBody = document.getElementById('popupBody');
const popupClose = document.getElementById('popupClose');
const viewToggle = document.getElementById('viewToggle');
const upcomingView = document.getElementById('upcomingView');
const historyView = document.getElementById('historyView');
const historyList = document.getElementById('historyList');
const btnCalendarPick = document.getElementById('btnCalendarPick');
const calendarPopover = document.getElementById('calendarPopover');
const calPopPrev = document.getElementById('calPopPrev');
const calPopNext = document.getElementById('calPopNext');
const calPopMonthLabel = document.getElementById('calPopMonthLabel');
const calPopGrid = document.getElementById('calPopGrid');
const btnDayStripPrev = document.getElementById('btnDayStripPrev');
const btnDayStripNext = document.getElementById('btnDayStripNext');
const btnBlockTime = document.getElementById('btnBlockTime');
const blockTimeModal = document.getElementById('blockTimeModal');
const blockTimeClose = document.getElementById('blockTimeClose');
const blockStaffField = document.getElementById('blockStaffField');
const blockStaffSelect = document.getElementById('blockStaffSelect');
const blockDate = document.getElementById('blockDate');
const blockAllDay = document.getElementById('blockAllDay');
const blockTimeFields = document.getElementById('blockTimeFields');
const blockStart = document.getElementById('blockStart');
const blockEnd = document.getElementById('blockEnd');
const blockReason = document.getElementById('blockReason');
const btnSaveBlock = document.getElementById('btnSaveBlock');
const blockDateTo = document.getElementById('blockDateTo');
const blockStatus = document.getElementById('blockStatus');
const blockExistingList = document.getElementById('blockExistingList');
const rescheduleModal = document.getElementById('rescheduleModal');
const rescheduleClose = document.getElementById('rescheduleClose');
const rescheduleSub = document.getElementById('rescheduleSub');
const rescheduleTime = document.getElementById('rescheduleTime');
const rescheduleStaffSelect = document.getElementById('rescheduleStaffSelect');
const btnSaveReschedule = document.getElementById('btnSaveReschedule');
const rescheduleStatus = document.getElementById('rescheduleStatus');
const rescheduleAvailability = document.getElementById('rescheduleAvailability');
const completeModal = document.getElementById('completeModal');
const completeClose = document.getElementById('completeClose');
const completeSub = document.getElementById('completeSub');
const btnSaveComplete = document.getElementById('btnSaveComplete');
const completeStatus = document.getElementById('completeStatus');
const addBookingModal = document.getElementById('addBookingModal');
const addBookingClose = document.getElementById('addBookingClose');
const addBkName = document.getElementById('addBkName');
const addBkPhone = document.getElementById('addBkPhone');
const addBkEmail = document.getElementById('addBkEmail');
const addBkService = document.getElementById('addBkService');
const addBkStaff = document.getElementById('addBkStaff');
const addBkTime = document.getElementById('addBkTime');
const addBkAvailability = document.getElementById('addBkAvailability');
const addBkNotes = document.getElementById('addBkNotes');
const addBkNotify = document.getElementById('addBkNotify');
const addBkRemind = document.getElementById('addBkRemind');
const btnSaveAddBooking = document.getElementById('btnSaveAddBooking');
const addBkStatus = document.getElementById('addBkStatus');
const historySearchInput = document.getElementById('historySearchInput');
const historySearchClear = document.getElementById('historySearchClear');
const btnHistoryDatePick = document.getElementById('btnHistoryDatePick');
const historyDatePickLabel = document.getElementById('historyDatePickLabel');
const historyCalendarPopover = document.getElementById('historyCalendarPopover');
const histCalPrev = document.getElementById('histCalPrev');
const histCalNext = document.getElementById('histCalNext');
const histCalMonthLabel = document.getElementById('histCalMonthLabel');
const histCalGrid = document.getElementById('histCalGrid');
const historyDateClear = document.getElementById('historyDateClear');
const btnServiceColors = document.getElementById('btnServiceColors');
const colorsModal = document.getElementById('colorsModal');
const colorsClose = document.getElementById('colorsClose');
const colorsList = document.getElementById('colorsList');

let currentPin = null;
// The PIN this visit was signed in with (typed, or opened with Face ID) -
// what turning Face ID on keeps for next time.
let signInPin = null;
let signedInByFace = false;
let isOwnerMode = false;

// ── STAYS SIGNED IN THROUGH A REFRESH ── (5 December 2026)
// The PIN in use is kept for this browser tab only (sessionStorage): a refresh
// goes straight back in - into the Owner part too, if it was open - while
// closing the tab or the browser, or Switch PIN, asks for it again. It used
// to sit in localStorage for good, so anyone picking the device up days later
// walked straight in (see PIN_KEY at the end of this file). A tab that is
// still open is signed in anyway, so keeping it there gives nothing away.
const SESSION_KEY = 'ss_panel_session';
function savePanelSession() {
  if (!currentPin) return;
  try {
    sessionStorage.setItem(SESSION_KEY, JSON.stringify({ pin: currentPin, signin: signInPin || currentPin }));
  } catch (e) { /* private browsing: asked after a refresh, as before */ }
}
function clearPanelSession() {
  try { sessionStorage.removeItem(SESSION_KEY); } catch (e) { /* nothing kept */ }
}
function readPanelSession() {
  try {
    const s = JSON.parse(sessionStorage.getItem(SESSION_KEY) || 'null');
    return s && typeof s.pin === 'string' && s.pin ? s : null;
  } catch (e) { return null; }
}
const savedPanelSession = readPanelSession();
// Came back in through a refresh: nothing that belongs to typing the PIN
// (saving it behind Face ID) happens again.
let resumedVisit = false;
let currentActorStaffId = localStorage.getItem(IDENTITY_KEY) || null;
let currentServices = FALLBACK_SERVICES;
let currentStaff = FALLBACK_STAFF;
const FALLBACK_BUSINESS_HOURS_SCHED = [
  { weekday: 0, closed: true }, { weekday: 1, open_time: '11:00', close_time: '17:30', closed: false },
  { weekday: 2, open_time: '11:00', close_time: '17:30', closed: false }, { weekday: 3, open_time: '11:00', close_time: '17:30', closed: false },
  { weekday: 4, open_time: '11:00', close_time: '17:30', closed: false }, { weekday: 5, open_time: '11:00', close_time: '17:30', closed: false },
  { weekday: 6, closed: true },
];
// Kani works to 18:00 on Mon/Wed/Fri.
const FALLBACK_HOURS_OVERRIDES_SCHED = [
  { staff_id: 'staff-kani', weekday: 1, close_time: '18:00' },
  { staff_id: 'staff-kani', weekday: 3, close_time: '18:00' },
  { staff_id: 'staff-kani', weekday: 5, close_time: '18:00' },
];
let currentBusinessHours = FALLBACK_BUSINESS_HOURS_SCHED;
let currentHoursOverrides = FALLBACK_HOURS_OVERRIDES_SCHED;

// The salon's hours on one date: the date's own (a row with `date`, since
// 0077), or else its weekday's.
function hoursForDate(iso) {
  const list = currentBusinessHours || [];
  const weekday = new Date(iso + 'T00:00:00').getDay();
  return list.find((h) => h.date === iso) || list.find((h) => !h.date && h.weekday === weekday) || null;
}
// A day's openings, earliest first. One stretch when the day is not split.
function periodsOf(h) {
  if (!h || h.closed) return [];
  if (Array.isArray(h.periods) && h.periods.length) return h.periods.map((p) => ({ start: p.start, end: p.end }));
  if (h.open_time && h.close_time) return [{ start: fmtTime(h.open_time), end: fmtTime(h.close_time) }];
  return [];
}
let currentBookings = [];
let currentBlocked = [];
// Days and hours opened by stylists who choose their own days (Hadi), for the
// loaded window. Outside them his column is hatched as "not working".
let currentWorkingDays = [];
let historyBookings = null;
let searchResults = null; // non-null while a search query is active
let viewMode = 'upcoming';
let staffFilter = localStorage.getItem(STAFF_FILTER_KEY) || 'all';
let selectedDate = todayStr();
let windowFrom = todayStr();
let windowTo = addDays(todayStr(), DAYS_AHEAD);

function timeToMinutes(t) { const [h, m] = t.split(':').map(Number); return h * 60 + m; }
function minutesToTimeStr(m) { return `${String(Math.floor(m / 60) % 24).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`; }
function fmtTime(t) { return t.slice(0, 5); } // 24h, e.g. "13:00"

const STATUS_LABELS = {
  pending: 'Request waiting', confirmed: 'Confirmed', arrived: 'Arrived',
  no_show: 'No-show', completed: 'Completed', cancelled: 'Cancelled',
};

// ── VIEW TOGGLE ──
viewToggle.querySelectorAll('.view-toggle-btn').forEach((btn) => {
  btn.addEventListener('click', () => {
    viewMode = btn.dataset.view;
    viewToggle.querySelectorAll('.view-toggle-btn').forEach((b) => b.classList.toggle('active', b === btn));
    upcomingView.style.display = viewMode === 'upcoming' ? '' : 'none';
    gridWrap.style.display = viewMode === 'upcoming' ? '' : 'none';
    historyView.style.display = viewMode === 'history' ? '' : 'none';
    if (viewMode === 'history') {
      searchResults = null;
      historySearchInput.value = '';
      historySearchClear.style.display = 'none';
      clearDateFilter(false);
      loadHistory(currentPin);
    }
  });
});

// ── DAY STRIP ──
// How full a day is, as a percentage of the chairs actually available that
// day. It used to be bookings-divided-by-six, which meant a day with one
// four-hour colour looked emptier than a day with two blowdries — the
// opposite of the truth. Booked minutes over open minutes is what the owner
// is really asking when they glance down the strip.
//
// Minutes are clamped to the salon's open window, so a 15:00 colour running
// to 19:00 counts the hours it actually occupies a chair, not the ones after
// closing.
function dayLoadPct(dateStr) {
  const weekday = new Date(dateStr + 'T00:00:00').getDay();
  const bookable = (currentStaff || []).filter((st) => st.bookable !== false);
  if (!bookable.length) return null;

  let dayHours = hoursForDate(dateStr);
  if (!dayHours || dayHours.closed || !dayHours.open_time || !dayHours.close_time) {
    // A closed day - a weekend - with appointments added by hand still shows
    // them (asked 8 December 2026): measured against an ordinary day, so the
    // bar fills like any other instead of reading "closed".
    if (!(currentBookings || []).some((b) => b.date === dateStr)) return null;
    dayHours = { open_time: '11:00', close_time: '17:30', closed: false };
  }
  const open = timeToMinutes(dayHours.open_time);
  // Time the salon is shut between two openings is not time anyone can sell.
  const gapMinutes = periodsOf(dayHours).reduce((sum, p, i, all) => (
    i === 0 ? 0 : sum + Math.max(0, timeToMinutes(p.start) - timeToMinutes(all[i - 1].end))), 0);

  let capacity = 0;
  const closeFor = {};
  bookable.forEach((st) => {
    const override = (currentHoursOverrides || []).find((o) => o.staff_id === st.id && o.weekday === weekday);
    const close = timeToMinutes(override ? override.close_time : dayHours.close_time);
    closeFor[st.id] = close;
    capacity += Math.max(0, close - open - gapMinutes);
  });
  if (!capacity) return null;

  let booked = 0;
  (currentBookings || []).forEach((b) => {
    if (b.date !== dateStr) return;
    const close = closeFor[b.staff_id];
    if (close == null) return; // a stylist who no longer takes bookings
    const from = Math.max(open, timeToMinutes(b.start_time));
    const to = Math.min(close, timeToMinutes(b.end_time));
    booked += Math.max(0, to - from);
  });

  const pct = Math.min(100, Math.round((booked / capacity) * 100));
  // A single appointment in a long day rounds to a sliver too thin to see, so
  // anything above zero gets a visible minimum. The point of the bar is "is
  // there room here?", not a precise percentage.
  return pct > 0 ? Math.max(pct, 12) : 0;
}

/** Whole days from one ISO date to another. */
function daysBetween(fromIso, toIso) {
  return Math.round(
    (new Date(toIso + 'T00:00:00') - new Date(fromIso + 'T00:00:00')) / 86400000
  );
}

// ── THE STRIP IS ONE RIBBON, NOT A STACK OF PAGES ──
// Reaching the end used to load a fresh fortnight starting the next day: the
// strip snapped back to its left edge, the selected day jumped a fortnight
// with it, and the days you had just scrolled past were gone. Pressing
// "later" appeared to throw you backwards.
//
// Now the loaded range grows at whichever end you reach and the strip keeps
// its scroll position, so the days simply continue one after another.
//
// And it has no end (asked for 4 December 2026 - it used to stop at twelve
// weeks). Each new stretch fetches only its own days and adds them to what is
// already held, so going months ahead costs the same per swipe as the first
// week did.
const STRIP_PAGE_DAYS = 14;
let stripGrowing = null;

async function extendStripForward() {
  if (stripGrowing) return stripGrowing;
  stripGrowing = (async () => {
    const keep = dayStripEl.scrollLeft;
    await loadRange(currentPin, addDays(windowTo, 1), addDays(windowTo, STRIP_PAGE_DAYS));
    renderDayStrip();
    dayStripEl.scrollLeft = keep;
    return true;
  })();
  try { return await stripGrowing; } finally { stripGrowing = null; }
}

async function extendStripBackward() {
  if (stripGrowing) return stripGrowing;
  stripGrowing = (async () => {
    const widthBefore = dayStripEl.scrollWidth;
    const leftBefore = dayStripEl.scrollLeft;
    await loadRange(currentPin, addDays(windowFrom, -STRIP_PAGE_DAYS), addDays(windowFrom, -1));
    renderDayStrip();
    // Days added on the left push everything right, so the scroll position has
    // to move with them or the view jumps to a different week.
    dayStripEl.scrollLeft = leftBefore + dayStripEl.scrollWidth - widthBefore;
    return true;
  })();
  try { return await stripGrowing; } finally { stripGrowing = null; }
}

function renderDayStrip() {
  const today = todayStr();
  let html = '';
  // Anchored to the currently-loaded window (not always "today"), so paging
  // forward/back with the arrow buttons or the calendar picker actually
  // changes what the strip shows instead of always displaying today+13.
  for (let i = 0; i <= daysBetween(windowFrom, windowTo); i++) {
    const dateStr = addDays(windowFrom, i);
    const d = new Date(dateStr + 'T00:00:00');
    const dow = d.getDay();
    const weekday = d.toLocaleDateString('en-US', { weekday: 'short' });
    const loadPct = dayLoadPct(dateStr);
    // full / busy / free drive the colour, so the strip is readable at a
    // glance rather than needing the widths compared to each other.
    const loadClass = loadPct == null ? '' : loadPct >= 100 ? ' full' : loadPct >= 50 ? ' busy' : ' free';
    const classes = ['day-cell'];
    if (dateStr === today) classes.push('today');
    if (dow === 0 || dow === 6) classes.push('weekend');
    if (dateStr === selectedDate) classes.push('active');
    html += `
      <button type="button" class="${classes.join(' ')}" data-date="${dateStr}"${
        loadPct == null ? ' title="Closed"' : ` title="${loadPct >= 100 ? 'Fully booked' : loadPct + '% booked'}"`}>
        <span class="day-cell-weekday">${weekday}</span>
        <span class="day-cell-num">${d.getDate()}</span>
        ${loadPct == null
          ? '<span class="day-cell-bar day-cell-bar-closed"></span>'
          : `<span class="day-cell-bar${loadClass}"><span class="day-cell-bar-fill" style="width:${loadPct}%;"></span></span>`}
      </button>
    `;
  }
  dayStripEl.innerHTML = html;
  dayStripEl.querySelectorAll('.day-cell').forEach((btn) => {
    btn.addEventListener('click', () => selectDate(btn.dataset.date, btn));
  });
}

function updateDayLabel() {
  const d = new Date(selectedDate + 'T00:00:00');
  const prefix = selectedDate === todayStr() ? 'Today · ' : '';
  todayLabel.textContent = prefix + d.toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' });
}

async function selectDate(dateStr, cellEl) {
  selectedDate = dateStr;
  // The strip is only rebuilt when the loaded window moves. For a day already
  // on it, moving the highlight is all that changes; rebuilding up to 84 day
  // buttons - each formatting its own weekday - on every tap was the biggest
  // part of what a day change cost on a phone. Everything that changes what
  // the strip shows (a new window, a booking moved or cancelled, a resize)
  // calls renderDayStrip itself.
  if (dateStr < windowFrom || dateStr > windowTo) {
    await loadWindow(currentPin, dateStr, addDays(dateStr, DAYS_AHEAD));
    renderDayStrip();
  } else {
    const prev = dayStripEl.querySelector('.day-cell.active');
    const next = dayStripEl.querySelector(`.day-cell[data-date="${dateStr}"]`);
    if (next) {
      if (prev) prev.classList.remove('active');
      next.classList.add('active');
    } else {
      renderDayStrip();
    }
  }
  updateDayLabel();
  renderGrid();
  // Bring the chosen day into view however it was chosen. This used to happen
  // only when a strip cell was tapped, so picking a date from the calendar or
  // paging with the arrows left the strip sitting where it was: the heading
  // read one date while the strip showed a different week, and the day you had
  // just asked for was off the end of it.
  const active = dayStripEl.querySelector('.day-cell.active');
  if (active) active.scrollIntoView({ behavior: 'smooth', inline: 'center', block: 'nearest' });
}

// ── CUSTOM CALENDAR POPOVER ──
let calViewYear, calViewMonth;
function renderCalPopover() {
  const label = new Date(calViewYear, calViewMonth, 1).toLocaleDateString('en-US', { month: 'long', year: 'numeric' });
  calPopMonthLabel.textContent = label;
  const firstOfMonth = new Date(calViewYear, calViewMonth, 1);
  const daysInMonth = new Date(calViewYear, calViewMonth + 1, 0).getDate();
  const leadingBlanks = (firstOfMonth.getDay() + 6) % 7; // Monday-first
  const today = todayStr();
  let html = '';
  for (let i = 0; i < leadingBlanks; i++) html += '<span class="calendar-day calendar-day-blank"></span>';
  for (let d = 1; d <= daysInMonth; d++) {
    const iso = toDateStr(new Date(calViewYear, calViewMonth, d));
    const classes = ['calendar-day'];
    if (iso === today) classes.push('is-today');
    if (iso === selectedDate) classes.push('selected');
    html += `<button type="button" class="${classes.join(' ')}" data-date="${iso}">${d}</button>`;
  }
  calPopGrid.innerHTML = html;
  calPopGrid.querySelectorAll('.calendar-day:not(.calendar-day-blank)').forEach((cell) => {
    cell.addEventListener('click', () => { selectDate(cell.dataset.date, null); closeCalPopover(); });
  });
}
function openCalPopover() {
  const d = new Date(selectedDate + 'T00:00:00');
  calViewYear = d.getFullYear();
  calViewMonth = d.getMonth();
  renderCalPopover();
  calendarPopover.style.display = 'block';
  positionPopoverNear(btnCalendarPick, calendarPopover);
  btnCalendarPick.classList.add('active');
}
function closeCalPopover() {
  calendarPopover.style.display = 'none';
  btnCalendarPick.classList.remove('active');
}
btnCalendarPick.addEventListener('click', (e) => {
  e.stopPropagation();
  if (calendarPopover.style.display === 'block') closeCalPopover(); else openCalPopover();
});
calendarPopover.addEventListener('click', (e) => e.stopPropagation());
document.addEventListener('click', closeCalPopover);
calPopPrev.addEventListener('click', () => { calViewMonth--; if (calViewMonth < 0) { calViewMonth = 11; calViewYear--; } renderCalPopover(); });
calPopNext.addEventListener('click', () => { calViewMonth++; if (calViewMonth > 11) { calViewMonth = 0; calViewYear++; } renderCalPopover(); });

// ── TOPBAR "MORE" MENU (Colors / Block Time / Switch PIN) ──
function closeMoreMenu() { moreMenu.style.display = 'none'; btnMoreMenu.classList.remove('active'); btnMoreMenu.setAttribute('aria-expanded', 'false'); }
btnMoreMenu.addEventListener('click', (e) => {
  e.stopPropagation();
  const open = moreMenu.style.display === 'block';
  if (open) closeMoreMenu();
  else { moreMenu.style.display = 'block'; btnMoreMenu.classList.add('active'); btnMoreMenu.setAttribute('aria-expanded', 'true'); prefetchWorkMonth(); }
});
moreMenu.addEventListener('click', (e) => {
  e.stopPropagation();
  if (e.target.closest('.topbar-menu-item')) closeMoreMenu();
});
document.addEventListener('click', closeMoreMenu);
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeMoreMenu(); });

// ── SOMETHING IS WAITING ── (asked for 4 December 2026)
// The counts sat inside the menu, so nobody saw them until they happened to
// open it. The menu button now carries a red "!" whenever any of them shows,
// and Owner carries one of its own when emails could not be sent. Watching
// the badges themselves means every place that updates a count is covered.
const menuAlert = document.getElementById('menuAlert');
const ownerAlert = document.getElementById('ownerAlert');
let emailProblemCount = 0;
const menuWhy = document.getElementById('menuWhy');
const alertWhy = { hano: '', fees: '', ext: '', email: '' };
const WHY_OPENS = { hano: 'btnHano', fees: 'btnFees', ext: 'btnExtensions', email: 'btnOwnerPanel' };
function syncMenuAlert() {
  // Written only when it changes: setting "hidden" inside the menu, even to
  // the value it already has, wakes the watcher below again - forever.
  const ownerOff = !(emailProblemCount > 0);
  if (ownerAlert.hidden !== ownerOff) ownerAlert.hidden = ownerOff;
  // And on the Settings tab inside the Owner part, where they are listed.
  const settingsTab = document.querySelector('#ownerTabs .owner-tab[data-tab="settings"]');
  if (settingsTab) settingsTab.classList.toggle('has-alert', emailProblemCount > 0);
  ownerAlert.title = emailProblemCount === 1 ? '1 email could not be sent' : `${emailProblemCount} emails could not be sent`;
  alertWhy.email = emailProblemCount > 0
    ? (emailProblemCount === 1 ? '1 email not sent' : `${emailProblemCount} emails not sent`)
    : '';
  drawMenuWhy();
  const waiting = [...moreMenu.querySelectorAll('.topbar-menu-badge')].some((b) => !b.hidden);
  menuAlert.hidden = !waiting;
  btnMoreMenu.classList.toggle('has-alert', waiting);
  btnMoreMenu.setAttribute('aria-label', waiting ? 'More actions - something is waiting' : 'More actions');
}
new MutationObserver(syncMenuAlert).observe(moreMenu, { subtree: true, attributes: true, attributeFilter: ['hidden'] });

// WHY THE "!" IS THERE (4 December 2026): a red mark with no reason sent
// people looking through every list. The menu now opens with each reason in
// words, and tapping one opens that list. Only things that wait for a button
// are listed; something that only needed to be seen goes once it has been.
function setAlertWhy(key, text) {
  if (alertWhy[key] === text) return;
  alertWhy[key] = text;
  drawMenuWhy();
}
function drawMenuWhy() {
  if (!menuWhy) return;
  const lines = Object.keys(alertWhy).filter((k) => alertWhy[k]).map((k) => `
    <button type="button" class="topbar-menu-why-line" data-opens="${WHY_OPENS[k]}">
      <span class="topbar-menu-why-mark" aria-hidden="true">!</span><span class="topbar-menu-why-text">${escHtml(alertWhy[k])}</span><i class="fa-solid fa-chevron-right" aria-hidden="true"></i>
    </button>`).join('');
  // Written only when it changes, like the marks above: the watcher wakes on
  // "hidden" anywhere in the menu.
  if (menuWhy.dataset.drawn !== lines) {
    menuWhy.innerHTML = lines ? `<div class="topbar-menu-why-title">Waiting for you</div>${lines}` : '';
    menuWhy.dataset.drawn = lines;
  }
  const off = !lines;
  if (menuWhy.hidden !== off) menuWhy.hidden = off;
}
if (menuWhy) {
  menuWhy.addEventListener('click', (e) => {
    const line = e.target.closest('[data-opens]');
    if (!line) return;
    closeMoreMenu();
    const target = document.getElementById(line.dataset.opens);
    if (target) target.click();
  });
}
async function refreshEmailProblems() {
  if (!currentPin) return;
  const { data, error } = await fetchEmailProblemCount({ pin: currentPin }).catch(() => ({ error: true }));
  if (error) return;
  emailProblemCount = Number(data) || 0;
  syncMenuAlert();
}

// Scrolls the visible strip; if already at the end of the loaded window,
// pages forward to the next window so "next" always reveals more days.
// Both arrows only ever scroll the ribbon. They used to change which day was
// selected when they hit an edge, so pressing "later" twice could land you on
// a day a fortnight away that you had never asked for.
// Load the next stretch of days BEFORE the ribbon runs out, not once it has.
// Waiting for the exact end meant one press scrolled to a dead stop and only
// the press after that fetched more days, so "later" looked broken at the
// seam between one week and the next.
const STRIP_PREFETCH_PX = () => dayStripEl.clientWidth;
btnDayStripNext.addEventListener('click', async () => {
  const remaining = dayStripEl.scrollWidth - (dayStripEl.scrollLeft + dayStripEl.clientWidth);
  if (remaining <= STRIP_PREFETCH_PX()) await extendStripForward();
  dayStripEl.scrollBy({ left: dayStripEl.clientWidth * 0.6, behavior: 'smooth' });
});
btnDayStripPrev.addEventListener('click', async () => {
  if (dayStripEl.scrollLeft <= STRIP_PREFETCH_PX()) await extendStripBackward();
  dayStripEl.scrollBy({ left: -dayStripEl.clientWidth * 0.6, behavior: 'smooth' });
});
// Same prefetch when the ribbon is swiped rather than tapped, both ways. Back
// only on a swipe that is actually going back, so the strip sitting at its
// start when it is drawn does not walk into the past on its own.
let stripScrollTimer = null;
let stripLastLeft = 0;
dayStripEl.addEventListener('scroll', () => {
  clearTimeout(stripScrollTimer);
  stripScrollTimer = setTimeout(async () => {
    const left = dayStripEl.scrollLeft;
    const goingBack = left < stripLastLeft;
    stripLastLeft = left;
    const remaining = dayStripEl.scrollWidth - (left + dayStripEl.clientWidth);
    if (remaining <= STRIP_PREFETCH_PX() * 2) await extendStripForward();
    else if (goingBack && left <= STRIP_PREFETCH_PX()) await extendStripBackward();
    stripLastLeft = dayStripEl.scrollLeft;
  }, 140);
}, { passive: true });

// ── SWIPE THE GRID TO CHANGE DAY ──
// The strip's own cells and its arrow buttons were the only way to move a
// day at a time - on a touch screen the natural gesture is to swipe the
// calendar itself, the way any phone calendar app works, rather than
// reaching for a small button every time. Horizontal-intent only: a
// mostly-vertical drag is scrolling the grid's time slots, not asking to
// change day, so it's left alone.
//
// Nor when the stylists are wider than the screen (a phone showing everyone):
// there a sideways swipe is how you reach Kani's and Hadi's columns, and it
// used to change the day at the same time (5 December 2026). Then days change
// from the strip above; with one stylist picked, the grid fits and the swipe
// works again.
let gridSwipeStartX = null;
let gridSwipeStartY = null;
gridWrap.addEventListener('touchstart', (e) => {
  gridSwipeStartX = null;
  if (e.touches.length !== 1) return;
  const cols = gridWrap.querySelector('.sched-columns');
  if (cols && cols.scrollWidth > cols.clientWidth + 2) return;
  gridSwipeStartX = e.touches[0].clientX;
  gridSwipeStartY = e.touches[0].clientY;
}, { passive: true });
gridWrap.addEventListener('touchend', (e) => {
  if (gridSwipeStartX == null) return;
  const dx = e.changedTouches[0].clientX - gridSwipeStartX;
  const dy = e.changedTouches[0].clientY - gridSwipeStartY;
  gridSwipeStartX = null;
  gridSwipeStartY = null;
  if (Math.abs(dx) < 60 || Math.abs(dx) < Math.abs(dy) * 1.5) return;
  selectDate(addDays(selectedDate, dx < 0 ? 1 : -1), null);
}, { passive: true });

// ── SWIPE A STRIP OR A MONTH ──
// The arrows were the only way to move the Hano list's week, Hadi's working
// days and the colour times calendar (8 December 2026: "must be swipable, not
// only by arrows"). A clearly sideways finger swipe moves them; up-and-down is
// left to scroll. A laptop touchpad's sideways two-finger swipe does the same.
function addSwipe(el, onNext, onPrev) {
  if (!el) return;
  let x0 = null;
  let y0 = null;
  let swipedAt = 0;
  const go = (next) => {
    swipedAt = Date.now();
    (next ? onNext : onPrev)();
    el.classList.remove('swipe-in-next', 'swipe-in-prev');
    void el.offsetWidth;
    el.classList.add(next ? 'swipe-in-next' : 'swipe-in-prev');
  };
  el.addEventListener('touchstart', (e) => {
    x0 = e.touches.length === 1 ? e.touches[0].clientX : null;
    y0 = e.touches.length === 1 ? e.touches[0].clientY : null;
  }, { passive: true });
  el.addEventListener('touchend', (e) => {
    if (x0 == null) return;
    const dx = e.changedTouches[0].clientX - x0;
    const dy = e.changedTouches[0].clientY - y0;
    x0 = null;
    if (Math.abs(dx) < 40 || Math.abs(dx) < Math.abs(dy) * 1.5) return;
    go(dx < 0);
  }, { passive: true });
  // The tap a swipe ends on is not a tap on that day.
  el.addEventListener('click', (e) => {
    if (Date.now() - swipedAt < 400) { e.stopPropagation(); e.preventDefault(); }
  }, true);
  let wheel = 0;
  let wheelLock = 0;
  el.addEventListener('wheel', (e) => {
    if (Math.abs(e.deltaX) <= Math.abs(e.deltaY)) return;
    e.preventDefault();
    if (Date.now() < wheelLock) return;
    wheel += e.deltaX;
    if (Math.abs(wheel) > 50) { go(wheel > 0); wheel = 0; wheelLock = Date.now() + 500; }
  }, { passive: false });
}

// ── NO "GO BACK A PAGE" FROM THE STYLISTS' EDGE ──
// Scrolled all the way to Hassan (or Hadi), a further sideways swipe had
// nothing left to scroll, and the browser took it as "go back a page" -
// leaving the panel mid-day. That one swipe is held here instead. Only a
// clearly sideways one, at the edge it is pushing against: up-and-down
// scrolling of the day is never touched. (The CSS does the same for a
// laptop's touchpad.)
let edgeX = null;
let edgeY = null;
gridWrap.addEventListener('touchstart', (e) => {
  edgeX = e.touches.length === 1 ? e.touches[0].clientX : null;
  edgeY = e.touches.length === 1 ? e.touches[0].clientY : null;
}, { passive: true });
gridWrap.addEventListener('touchmove', (e) => {
  if (edgeX == null || e.touches.length !== 1 || !e.cancelable) return;
  const dx = e.touches[0].clientX - edgeX;
  const dy = e.touches[0].clientY - edgeY;
  // Too small to tell which way yet, or mostly up/down: leave it.
  if (Math.abs(dx) < 10 || Math.abs(dx) <= Math.abs(dy)) return;
  const cols = gridWrap.querySelector('.sched-columns');
  if (!cols || cols.scrollWidth <= cols.clientWidth + 2) return;
  const atLeft = cols.scrollLeft <= 0;
  const atRight = cols.scrollLeft + cols.clientWidth >= cols.scrollWidth - 1;
  if ((dx > 0 && atLeft) || (dx < 0 && atRight)) e.preventDefault();
}, { passive: false });

// ── STAFF FILTER PILLS ──
function applyStaffFilter(value) {
  staffFilter = value;
  localStorage.setItem(STAFF_FILTER_KEY, staffFilter);
  renderPills();
  if (viewMode === 'upcoming') renderGrid(); else renderHistory();
}

// A row of pills and a dropdown carrying the same choice. Two stylists fit on
// a laptop; on a phone the row is pushed off the right edge by the day strip
// beside it, and the stylist you wanted was the one you could not see. CSS
// shows whichever suits the width - both drive applyStaffFilter, so they never
// disagree.
function renderPills() {
  const options = [{ id: 'all', name: 'All Stylists' }]
    .concat(currentStaff.map((s) => ({ id: s.id, name: s.name })));

  const current = options.find((o) => o.id === staffFilter) || options[0];

  // A <select> was styled into a pill here, but only the closed control can be
  // styled - the open list is drawn by the operating system, so it dropped a
  // grey system menu in the middle of the app. This is a real listbox instead,
  // so the open state looks like the rest of the panel.
  staffPillsEl.innerHTML =
    '<div class="staff-pill-row">'
    + options.map((o) => `<button type="button" class="staff-pill" data-staff="${escHtml(o.id)}">${escHtml(o.name)}</button>`).join('')
    + '</div>'
    + '<div class="staff-select">'
    +   '<button type="button" class="staff-select-btn" aria-haspopup="listbox" aria-expanded="false" aria-label="Filter by stylist">'
    +     `<span class="staff-select-value">${escHtml(current.name)}</span>`
    +     '<i class="fa-solid fa-chevron-down" aria-hidden="true"></i>'
    +   '</button>'
    +   '<div class="staff-select-menu" role="listbox" hidden>'
    +     options.map((o) => `<button type="button" class="staff-select-option" role="option" data-staff="${escHtml(o.id)}" aria-selected="${o.id === staffFilter}">${escHtml(o.name)}</button>`).join('')
    +   '</div>'
    + '</div>';

  staffPillsEl.querySelectorAll('.staff-pill').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.staff === staffFilter);
    btn.addEventListener('click', () => applyStaffFilter(btn.dataset.staff));
  });

  const wrap = staffPillsEl.querySelector('.staff-select');
  const trigger = wrap.querySelector('.staff-select-btn');
  const menu = wrap.querySelector('.staff-select-menu');
  const opts = [...menu.querySelectorAll('.staff-select-option')];

  const closeMenu = () => {
    menu.hidden = true;
    trigger.setAttribute('aria-expanded', 'false');
    wrap.classList.remove('open');
  };
  const openMenu = () => {
    menu.hidden = false;
    trigger.setAttribute('aria-expanded', 'true');
    wrap.classList.add('open');
    (opts.find((o) => o.dataset.staff === staffFilter) || opts[0]).focus();
  };
  trigger.addEventListener('click', (e) => {
    e.stopPropagation();
    menu.hidden ? openMenu() : closeMenu();
  });
  opts.forEach((o, i) => {
    o.addEventListener('click', () => { closeMenu(); applyStaffFilter(o.dataset.staff); });
    // Arrow keys, because a listbox that only answers to a tap is not one.
    o.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowDown') { e.preventDefault(); opts[(i + 1) % opts.length].focus(); }
      else if (e.key === 'ArrowUp') { e.preventDefault(); opts[(i - 1 + opts.length) % opts.length].focus(); }
      else if (e.key === 'Escape') { e.preventDefault(); closeMenu(); trigger.focus(); }
    });
  });
  // Anywhere else on the page dismisses it, the way a real menu does.
  document.addEventListener('click', (e) => { if (!wrap.contains(e.target)) closeMenu(); });
  trigger.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown' || e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openMenu(); }
  });
}

// ── TWO LANES PER STYLIST ── (5 December 2026)
// A stylist who takes two clients at once (Hassan, Kani) has two lanes all
// day, and every appointment fills exactly one of them - the same width, on
// the same lines, from morning to evening.
//
// It used to split each run of overlapping appointments on its own, and
// counted an empty "held" half-slot beside a four-hour colour as a client. So
// a 15:00 colour with a client at 17:30 (not the held 17:00) came out in
// thirds while the morning was in halves, and nothing lined up. The second
// lane is always drawn now, so nothing needs holding open to be seen.
//
// A third lane appears only on a day when three appointments really run at
// once (a consultation tucked in, say), and then for the whole column, so it
// still lines up.
//
// 13:00 and 17:00 - the two times a second client is taken alongside a
// four-hour colour. Always drawn in the right-hand lane, so a day reads the
// same way every time: the long appointment on the left, the one fitted
// around it on the right.
const SECOND_LANE_STARTS = new Set([13 * 60, 17 * 60]);

/** Whether this booking belongs in the right-hand lane.
 *
 *  The two paired start times, and every consultation. A consultation is
 *  ten minutes that deliberately nests inside another appointment - it is
 *  the one booking designed to sit alongside rather than instead of - so
 *  drawing it in the first lane pushes the real appointment aside and makes
 *  a ten-minute chat look like the substance of the afternoon. */
// Hassan's second slot lived at 16:30 before it moved to 17:00 (see
// 0031_hassan_second_slot_moves_to_1700) so it would land in
// SECOND_LANE_STARTS above. Bookings made before that migration are still on
// disk at the old time and would otherwise fall back to lane 0 alongside his
// 15:00 colour, since they don't overlap it in minutes - two sequential
// appointments, each alone in its own cluster, both default to the first
// lane. Scoped to Hassan specifically: 16:30 is an ordinary, unpaired time
// for every other stylist and forcing it into the right lane there would
// strand a solo booking beside a blank left column instead.
const HASSAN_LEGACY_SECOND_SLOT = 16 * 60 + 30;

const isConsultationBooking = (b) => /consultation|konsultasjon/i.test(b.service_name || '');

function isSecondLane(b, startMin, staff) {
  // Kani (asked 8 December 2026): every appointment of hers in the left lane,
  // and only the consultations in the right one - her 13:00 and 17:00 clients
  // included, which the rule below would otherwise send right.
  if (staff && /^kani\b/i.test(staff.name || '')) return isConsultationBooking(b);
  if (SECOND_LANE_STARTS.has(startMin)) return true;
  if (staff && staff.name === 'Hassan K.' && startMin === HASSAN_LEGACY_SECOND_SLOT) return true;
  return isConsultationBooking(b);
}

/** Every booking in one lane of the column, all lanes the same width.
 *  minLanes: 2 for a stylist who takes two clients at once, else 1. */
function layoutBlocks(bookings, minLanes, staff) {
  const entries = bookings
    .map((b) => ({ b, startMin: timeToMinutes(b.start_time), endMin: timeToMinutes(b.end_time) }))
    // Earliest first; of two starting together, the longer takes the left.
    .sort((a, b) => a.startMin - b.startMin || (b.endMin - b.startMin) - (a.endMin - a.startMin));

  // The most appointments running at the same moment. One ending at 15:00
  // and the next starting at 15:00 are back to back, not at once.
  const edges = [];
  entries.forEach((e) => { edges.push([e.startMin, 1], [Math.max(e.endMin, e.startMin + 1), -1]); });
  edges.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  let running = 0;
  let most = 0;
  edges.forEach(([, step]) => { running += step; most = Math.max(most, running); });
  const lanes = Math.max(minLanes || 1, most, 1);

  // Each lane is free again once its last appointment has finished. Taken in
  // order of start time there is always a free lane, since there are at
  // least as many lanes as appointments at once.
  const laneEnd = new Array(lanes).fill(-Infinity);
  return entries.map((e) => {
    const free = (l) => laneEnd[l] <= e.startMin;
    // The 13:00 and 17:00 clients (and consultations) are Hassan's second
    // chair: on the right, beside the colour, never swapping sides.
    const wanted = lanes > 1 && isSecondLane(e.b, e.startMin, staff) ? 1 : 0;
    let lane = free(wanted) ? wanted : laneEnd.findIndex((_, l) => free(l));
    if (lane < 0) lane = laneEnd.indexOf(Math.min(...laneEnd));
    laneEnd[lane] = Math.max(e.endMin, e.startMin + 1);
    return { ...e.b, widthPct: 100 / lanes, leftPct: (100 / lanes) * lane };
  });
}

function computeGridRange(bookings) {
  let start = GRID_DEFAULT_START;
  let end = GRID_DEFAULT_END;
  // A day that opens earlier or closes later than usual shows all of it.
  const h = hoursForDate(selectedDate);
  if (h && !h.closed && h.open_time && h.close_time) {
    start = Math.min(start, timeToMinutes(fmtTime(h.open_time)));
    end = Math.max(end, timeToMinutes(fmtTime(h.close_time)));
  }
  bookings.forEach((b) => {
    start = Math.min(start, timeToMinutes(b.start_time));
    end = Math.max(end, timeToMinutes(b.end_time));
  });
  // Viewing today: always stretch to cover the current moment, so the "now"
  // line is never silently cut off just because no booking runs that late.
  if (selectedDate === todayStr()) end = Math.max(end, nowMinutes());
  start = Math.floor((start - 30) / 60) * 60;
  end = Math.ceil((end + 30) / 60) * 60;
  return { start, end };
}

const DEFAULT_SERVICE_COLOR = '#9a9aa2';

function blockClass(b) {
  const dim = b.status === 'no_show' || b.status === 'completed' ? ' sched-block-dim' : '';
  return `sched-block${dim}`;
}
/** The amount as it should be read in a Norwegian salon: thin space between
 *  thousands, "kr" after the figure. */
function money(n) { return Number(n).toLocaleString('nb-NO') + ' kr'; }

function isPaid(b) { return b.status === 'completed' && b.amount_charged != null; }

function statusBadgeHtml(b) {
  if (b.status === 'arrived') return '<span class="sched-block-badge badge-arrived"><i class="fa-solid fa-check"></i></span>';
  if (b.status === 'no_show') return '<span class="sched-block-badge badge-noshow"><i class="fa-solid fa-xmark"></i></span>';
  if (isPaid(b)) {
    return `<span class="sched-block-badge badge-paid" title="Paid ${escHtml(money(b.amount_charged))}"><i class="fa-solid fa-check-double"></i></span>`;
  }
  // Done. Since 2 December 2026 the payment is taken in Hano, so a finished
  // visit has no amount here by design. This used to be an orange "!" meaning
  // "no amount recorded" - which every finished visit now is.
  if (b.status === 'completed') {
    return '<span class="sched-block-badge badge-done" title="Done"><i class="fa-solid fa-check-double"></i></span>';
  }
  return '';
}
/** A note on a booking is usually something that changes the appointment -
 *  Mona Iqbal's says to check before using anything ammonia-based. It cannot
 *  live only behind a tap.
 *
 *  Where the block has room, the note is simply shown: a stylist reading the
 *  day should not have to open an appointment to find out there was a warning
 *  on it. Where it does not, a quiet dot beside the name says there is one.
 *  An icon alone was both cryptic and ugly - a saturated orange glyph jammed
 *  against the client's name, telling you a note existed but not what it
 *  said, on a block with empty space going spare underneath. */
/** Whether the words will fit. Height is what actually decides it - the text
 *  wraps, so a half-width block still reads fine. The earlier test used the
 *  same `narrow` flag as the service line, which is a 50% split; that ruled
 *  out precisely the case this was built for, since a booking that overlaps
 *  another is split in two and Mona's does. Only a three-or-more-way split is
 *  genuinely too tight. */
function hasRoomForNote(b, height) {
  return height >= 72 && b.widthPct >= 40;
}

function noteChipHtml(b, height, narrow) {
  if (!b.notes || !String(b.notes).trim()) return '';
  if (!hasRoomForNote(b, height)) return '';
  return `
      <div class="sched-block-note" title="${escHtml(b.notes)}">
        <i class="fa-solid fa-circle-exclamation" aria-hidden="true"></i>
        <span>${escHtml(b.notes)}</span>
      </div>`;
}

/** The quiet version, for a block too small to carry the words.
 *  Always rendered when there is a note; CSS hides it wherever the strip is
 *  actually showing. Whether the words fit depends on the real width of the
 *  column, which a percentage cannot see - on a phone two columns and an
 *  overlap split leave about 85px, where "Allergic to..." is all that fits.
 *  That is a question about the viewport, so the viewport answers it. */
function noteDotHtml(b, height, narrow) {
  if (!b.notes || !String(b.notes).trim()) return '';
  return `<span class="sched-block-note-dot" title="${escHtml(b.notes)}" aria-label="This client has a note"></span>`;
}

/** The faint rules between a column's lanes. Drawn under the blocks, so a
 *  half-width appointment reads as one of two lanes rather than as a block
 *  that failed to fill its column. */
function laneDividersHtml(lanes) {
  if (!lanes || lanes < 2) return '';
  let html = '';
  for (let i = 1; i < lanes; i++) {
    html += `<div class="sched-lane-line" style="left:${(100 / lanes) * i}%;"></div>`;
  }
  return html;
}

/** The quarter-hour row a tap landed in.
 *
 *  This rounded to the nearest quarter, which is not what a row of boxes
 *  means. The 11:00 row runs from 11:00 to 11:15, so tapping the middle of it
 *  gave 11:07 and rounded up: you pressed the row labelled 11:00 and got
 *  11:15. Anywhere inside a row now means that row's own time. */
function snapToRow(minutes) {
  return Math.floor(minutes / 15) * 15;
}

// A booking made through the private test link (migration 0064). The
// database writes "TEST BOOKING" at the start of its notes, so this works
// whether or not the schedule query returns is_test.
function isTestBooking(b) {
  return b.is_test === true || String(b.notes || '').startsWith('TEST BOOKING');
}
const TEST_TAG = '<span class="sched-test-tag">TEST</span>';

/** The client's name one word at a time, so a narrow lane on a phone wraps
 *  it between words ("Razia / Doulatshahi") and never inside one ("Sa / na /
 *  z"). A word still too long for its lane ends in "…" (css/schedule.css). */
// An appointment typed in without a name (0112) still needs something to show.
function clientName(name) { return String(name || '').trim() || 'No name'; }
function nameWordsHtml(name) {
  return String(name || '').trim().split(/\s+/).map((w) => `<span class="nm">${escHtml(w)}</span>`).join(' ');
}

/** Who made the booking (asked 8 December 2026): the client on the booking
 *  page, or the salon - the panel, or copied over from Hano. Known from 0091
 *  on; before that the schedule does not say, and nothing is shown. */
function sourceTagHtml(b) {
  if (b.booked_online == null) return '';
  return b.booked_online
    ? '<span class="sched-src sched-src-online" title="Booked online by the client">Online</span>'
    : '<span class="sched-src" title="Booked by the salon">Salon</span>';
}
function sourceLine(b) {
  if (b.booked_online == null) return '';
  const when = b.booked_at
    ? new Date(b.booked_at).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })
    : '';
  return `<div class="popup-meta popup-source">${b.booked_online
    ? '<i class="fa-solid fa-globe"></i> Booked online by the client'
    : '<i class="fa-solid fa-store"></i> Booked by the salon'}${when ? ` · ${escHtml(when)}` : ''}</div>`;
}

function blockHtml(b, gridStart) {
  const top = (timeToMinutes(b.start_time) - gridStart) * PX_PER_MIN;
  const height = Math.max((timeToMinutes(b.end_time) - timeToMinutes(b.start_time)) * PX_PER_MIN, 30);
  const narrow = b.widthPct < 60;
  const color = b.service_color || DEFAULT_SERVICE_COLOR;
  const bg = `color-mix(in srgb, ${color} 20%, white)`;
  return `
    <div class="${blockClass(b)}" data-id="${b.id}" style="top:${top}px; height:${height}px; width:calc(${b.widthPct}% - 4px); left:calc(${b.leftPct}% + 2px); background:${bg}; border-left-color:${color};">
      ${statusBadgeHtml(b)}
      <div class="sched-block-name">${noteDotHtml(b, height, narrow)}${isTestBooking(b) ? TEST_TAG : ''}${nameWordsHtml(clientName(b.customer_name))}</div>
      ${narrow ? '' : `<div class="sched-block-meta">${escHtml(b.service_name)}</div>`}
      <div class="sched-block-meta">${fmtTime(b.start_time)}${sourceTagHtml(b)}</div>
      ${isPaid(b) && !narrow ? `<div class="sched-block-paid">${escHtml(money(b.amount_charged))}</div>` : ''}
      ${noteChipHtml(b, height, narrow)}
    </div>
  `;
}
function unavailBlockHtml(slot, gridStart) {
  // From the opening hours, not a block anyone made (0077). Every band now
  // says what it is - before opening too, which used to be an unlabelled
  // faint hatch that left the salon unsure whether the time was blocked
  // (5 December 2026).
  if (slot.from_hours) {
    const a = Math.max(timeToMinutes(slot.start_time), gridStart);
    const b = timeToMinutes(slot.end_time);
    if (b <= a) return '';
    const label = escHtml(slot.reason || 'Salon closed');
    return `<div class="sched-col-closed" style="top:${(a - gridStart) * PX_PER_MIN}px;height:${(b - a) * PX_PER_MIN}px;" title="${label}">${
      (b - a) * PX_PER_MIN >= 26 ? `<span class="sched-col-off-label"><i class="fa-solid fa-store-slash"></i> ${label}</span>` : ''}</div>`;
  }
  const top = (timeToMinutes(slot.start_time) - gridStart) * PX_PER_MIN;
  const height = Math.max((timeToMinutes(slot.end_time) - timeToMinutes(slot.start_time)) * PX_PER_MIN, 20);
  // The hatching alone said "something" - a reason, or at least "Blocked",
  // says what, without opening the block-time screen to find out. The times
  // are on it too, so where it starts and ends needs no counting of rows.
  const from = fmtTime(slot.start_time);
  const to = fmtTime(slot.end_time);
  const when = from === '00:00' && to >= '23:00' ? 'all day' : `${from}–${to}`;
  const label = slot.reason ? `${escHtml(slot.reason)} · ${when}` : `Blocked ${when}`;
  return `<div class="sched-block-unavailable" style="top:${top}px; height:${height}px; left:2px; right:2px;" title="${label}">${height >= 26 ? `<span class="sched-block-unavailable-label"><i class="fa-solid fa-ban"></i> ${label}</span>` : ''}</div>`;
}

// Quarter-hour ticks (11 / 15 / 30 / 45 style) — major label at :00, minor at :15/:30/:45.
function hourLinesHtml(gridStart, gridEnd) {
  let html = '';
  for (let m = gridStart; m <= gridEnd; m += 15) {
    const top = (m - gridStart) * PX_PER_MIN;
    if (m % 60 === 0) html += `<div class="sched-hour-line" style="top:${top}px;"></div>`;
    else if (m % 60 === 30) html += `<div class="sched-half-line" style="top:${top}px;"></div>`;
    else html += `<div class="sched-quarter-line" style="top:${top}px;"></div>`;
  }
  return html;
}
// Dark ruler gutter with every quarter-hour mark (00/15/30/45) — each number
// is vertically centered within its own 15-min row (not aligned to a line
// with a fudge-factor offset), with dividers exactly on the row boundaries,
// so it reads as a clean stack of rows like the reference scheduler.
function hourGutterHtml(gridStart, gridEnd) {
  const rowHeight = 15 * PX_PER_MIN;
  let html = '';
  for (let m = gridStart; m <= gridEnd; m += 15) {
    const top = HEADER_OFFSET_PX + (m - gridStart) * PX_PER_MIN;
    const minute = m % 60;
    if (m > gridStart) html += `<div class="sched-gutter-line" style="top:${top}px;"></div>`;
    const content = minute === 0
      ? `${Math.floor(m / 60)}<span class="sched-hour-label-00">00</span>`
      : String(minute).padStart(2, '0');
    const majorClass = minute === 0 ? ' sched-hour-label-major' : '';
    html += `<div class="sched-hour-label${majorClass}" style="top:${top}px; height:${rowHeight}px;">${content}</div>`;
  }
  return html;
}

// "Now" indicator — a thin live line across today's columns, like a clock
// hand, so a stylist can see at a glance how far into (or from) an
// appointment the current moment is. Only shown when viewing today, and
// only within the currently rendered time range.
function nowMinutes() {
  const now = new Date();
  return now.getHours() * 60 + now.getMinutes();
}
function nowLineHtml(gridStart, gridEnd) {
  if (selectedDate !== todayStr()) return '';
  const nowMin = nowMinutes();
  if (nowMin < gridStart || nowMin > gridEnd) return '';
  const top = (nowMin - gridStart) * PX_PER_MIN;
  // The line said "now" without saying when. Reading it meant tracing across
  // to the gutter and counting quarter-hour ticks, which is exactly the moment
  // someone misreads 17:00 as 16:45 and books over a client.
  return `<div class="sched-now-line" style="top:${top}px;"></div>`;
}

/** The time itself, drawn once and centred across the whole grid.
 *
 *  It used to live inside the line, and the line is rendered per stylist
 *  column - so a two-stylist day showed the clock twice, side by side, which
 *  reads as two different things rather than one moment. */
function nowLabelHtml(gridStart, gridEnd) {
  if (selectedDate !== todayStr()) return '';
  const nowMin = nowMinutes();
  if (nowMin < gridStart || nowMin > gridEnd) return '';
  const top = HEADER_OFFSET_PX + (nowMin - gridStart) * PX_PER_MIN;
  return `<div class="sched-now-time" style="top:${top}px;">${minutesToTimeStr(nowMin)}</div>`;
}

/** For a stylist who chooses their own days (Hadi): hatch the part of the
 *  column he has not opened, so nobody books him there by mistake. Only a
 *  hint - a booking made by hand can still go there, as elsewhere. */
function offHoursHtml(staff, gridStart, gridEnd) {
  if (!staff.works_by_date) return { html: '', wholeDay: false };
  const day = currentWorkingDays.find((w) => w.staff_id === staff.id && w.date === selectedDate);
  const band = (from, to, label) => {
    const a = Math.max(from, gridStart);
    const b = Math.min(to, gridEnd);
    if (b <= a) return '';
    return `<div class="sched-col-off" style="top:${(a - gridStart) * PX_PER_MIN}px;height:${(b - a) * PX_PER_MIN}px;">${
      label ? `<span class="sched-col-off-label">${label}</span>` : ''}</div>`;
  };
  if (!day) return { html: band(gridStart, gridEnd, 'Not working'), wholeDay: true };
  const s = timeToMinutes(fmtTime(day.start_time));
  const e = timeToMinutes(fmtTime(day.end_time));
  // Said in words, with the time (5 December 2026): the bare hatch above his
  // first hour did not read as "can't be booked here".
  const tall = (from, to) => (Math.min(to, gridEnd) - Math.max(from, gridStart)) * PX_PER_MIN >= 26;
  return {
    html: band(gridStart, s, tall(gridStart, s) ? `Not working until ${fmtTime(day.start_time)}` : '')
      + band(e, gridEnd, tall(e, gridEnd) ? `Not working after ${fmtTime(day.end_time)}` : ''),
    wholeDay: false,
  };
}

// ── NO 17:00 CLIENT AFTER A 13:00 COLOUR ── (5 December 2026, 0086)
// A four-hour colour at 13:00 ends at 17:00 and he is finishing it then, so
// the 17:00 client usually taken beside his 15:00 colour is not offered
// online. Marked here in the second lane so nobody books it by habit; staff
// can still add someone there by hand (the salon's choice).
function closedSecondSlotHtml(staff, bookings, laneCount, gridStart) {
  if (!staff.allow_overlap_booking || laneCount < 2) return '';
  const SLOT = 17 * 60;
  const span = (b) => [timeToMinutes(b.start_time), timeToMinutes(b.end_time)];
  const isBridal = (b) => {
    const svc = (currentServices || []).find((s) => s.name === b.service_name);
    return svc ? ['Bridal', 'Special Occasions'].includes(svc.category) : /bridal|brude/i.test(b.service_name || '');
  };
  const live = bookings.filter((b) => b.status !== 'cancelled');
  if (!live.some((b) => { const [s, e] = span(b); return s === 13 * 60 && e - s >= 240 && !isBridal(b); })) return '';
  // Only when 17:00 would be a second client - something runs across it.
  const across = live.map(span).filter(([s, e]) => s < SLOT && e > SLOT);
  if (!across.length) return '';
  const end = Math.max(...across.map(([, e]) => e));
  // Someone already put there by hand: their appointment is the label.
  if (live.some((b) => { const [s, e] = span(b); return s >= SLOT && s < end && e > s; })) return '';
  const w = 100 / laneCount;
  const label = 'No 17:00 client · colour at 13:00';
  return `<div class="sched-block-unavailable" style="top:${(SLOT - gridStart) * PX_PER_MIN}px;height:${(end - SLOT) * PX_PER_MIN}px;left:calc(${w}% + 2px);right:auto;width:calc(${w}% - 4px);" title="${label}"><span class="sched-block-unavailable-label"><i class="fa-solid fa-ban"></i> ${label}</span></div>`;
}

function columnHtml(staff, bookings, blocked, gridStart, gridEnd) {
  const gridHeight = (gridEnd - gridStart) * PX_PER_MIN;
  // Hassan and Kani can both be double-booked by hand, so both columns keep
  // a second lane open. Anyone else gets full-width blocks.
  const minLanes = staff.allow_manual_overlap ? 2 : 1;
  const positioned = layoutBlocks(bookings, minLanes, staff);
  // How many appointments this column can hold side by side. A stylist who
  // takes overlapping work has two lanes whether or not both are used today,
  // and with only one booking in it the column looks like a plain single
  // column - so the second lane is drawn, and it is clear there is room there
  // rather than the block simply being oddly narrow.
  const laneCount = positioned.length
    ? Math.max(minLanes, ...positioned.map((b) => Math.round(100 / (b.widthPct || 100))))
    : minLanes;
  const off = offHoursHtml(staff, gridStart, gridEnd);
  return `
    <div class="sched-col" data-staff="${staff.id}" data-lanes="${laneCount}">
      <div class="sched-col-header"><span class="sched-col-name">${staff.name}</span>${colourChipHtml(staff)}</div>
      <div class="sched-col-body" data-lanes="${laneCount}" style="height:${gridHeight}px;">
        ${hourLinesHtml(gridStart, gridEnd)}
        ${laneDividersHtml(laneCount)}
        ${off.html}
        ${blocked.map((s) => unavailBlockHtml(s, gridStart)).join('')}
        ${closedSecondSlotHtml(staff, bookings, laneCount, gridStart)}
        ${!bookings.length && !blocked.some((s) => !s.from_hours || s.kind === 'closed_day') && !off.wholeDay ? '<div class="sched-col-empty">No appointments</div>' : ''}
        ${positioned.map((b) => blockHtml(b, gridStart)).join('')}
        ${nowLineHtml(gridStart, gridEnd)}
      </div>
    </div>
  `;
}

let currentGridStart = GRID_DEFAULT_START;
// ── "✓ SAVED" WITHOUT WAITING ──
// A dialog used to stay open half a second after saving just to show a tick,
// and then wait again while the day was fetched before the grid changed. Now
// it closes the moment the save is confirmed, this says so at the bottom of
// the screen, and the grid catches up in the background.
const toastEl = document.createElement('div');
toastEl.className = 'sched-toast';
toastEl.setAttribute('role', 'status');
toastEl.hidden = true;
document.body.appendChild(toastEl);
let toastTimer = null;
function toast(text, kind = 'ok') {
  toastEl.textContent = text;
  toastEl.classList.toggle('sched-toast-bad', kind === 'bad');
  toastEl.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { toastEl.hidden = true; }, kind === 'bad' ? 5000 : 2200);
}
/** The day again from the database, then the grid - without holding anything up. */
function refreshGridInBackground({ strip = false } = {}) {
  if (!currentPin || !windowFrom || !windowTo) return Promise.resolve();
  return loadWindow(currentPin, windowFrom, windowTo)
    .then(() => { renderGrid(); if (strip) renderDayStrip(); })
    .catch(() => {});
}

let currentGridEnd = 0;
function renderGrid() {
  const staffList = staffFilter === 'all' ? currentStaff : currentStaff.filter((s) => s.id === staffFilter);
  if (!staffList.length) { gridWrap.innerHTML = '<p class="sched-empty-note">No stylists to show.</p>'; return; }
  // Swiped across to the third stylist, the grid stays there when it redraws.
  const prevCols = gridWrap.querySelector('.sched-columns');
  const prevLeft = prevCols ? prevCols.scrollLeft : 0;

  const dayBookings = currentBookings.filter((b) => b.date === selectedDate);
  const dayBlocked = currentBlocked.filter((s) => s.date === selectedDate);
  const relevantBookings = staffFilter === 'all' ? dayBookings : dayBookings.filter((b) => b.staff_id === staffFilter);
  const { start, end } = computeGridRange(relevantBookings);
  // The grid does not always begin at 11:00 - it stretches to cover whatever
  // is booked - so the move preview has to position itself against the range
  // actually on screen, not the default one.
  currentGridStart = start;
  currentGridEnd = end;
  const nowDot = selectedDate === todayStr() && nowMinutes() >= start && nowMinutes() <= end
    ? `<div class="sched-now-dot" style="top:${HEADER_OFFSET_PX + (nowMinutes() - start) * PX_PER_MIN}px;"></div>`
    : '';
  gridWrap.innerHTML = `
    <div class="sched-grid">
      <div class="sched-hour-gutter" style="height:${HEADER_OFFSET_PX + (end - start) * PX_PER_MIN}px;">${hourGutterHtml(start, end)}${nowDot}</div>
      <div class="sched-columns">
        ${staffList.map((s) => columnHtml(
          s,
          dayBookings.filter((b) => b.staff_id === s.id),
          dayBlocked.filter((sl) => sl.staff_id === s.id || sl.staff_id === null),
          start, end
        )).join('')}
        ${nowLabelHtml(start, end)}
      </div>
    </div>
  `;
  gridWrap.querySelectorAll('.sched-block').forEach((el) => {
    el.addEventListener('click', (e) => { e.stopPropagation(); closeMoreMenu(); openPopup(el.dataset.id); });
  });
  if (prevLeft) { const cols = gridWrap.querySelector('.sched-columns'); if (cols) cols.scrollLeft = prevLeft; }
  syncMoreColumnsHint();
  // Click an empty part of a stylist's column to add a booking right there —
  // pre-fills that stylist, the day being viewed, and the clicked time
  // (snapped to the nearest quarter-hour) into the Add Booking modal.
  gridWrap.querySelectorAll('.sched-col-body').forEach((body) => {
    body.addEventListener('mousemove', (e) => {
      // Once it has been put down, the preview stays where it was put.
      if (!moveTarget || pendingMove) return;
      const staffId = body.closest('.sched-col').dataset.staff;
      const offsetY = e.clientY - body.getBoundingClientRect().top;
      renderMovePreview(staffId, snapToRow(start + offsetY / PX_PER_MIN));
    });
    body.addEventListener('click', (e) => {
      // In move mode a tap anywhere in a column places the appointment there -
      // including on top of something already booked, which the salon does on
      // purpose. Only then does it ask anything.
      if (moveTarget) {
        const staffId = body.closest('.sched-col').dataset.staff;
        const offsetY = e.clientY - body.getBoundingClientRect().top;
        const minutes = snapToRow(start + offsetY / PX_PER_MIN);
        // Placing it and agreeing to it are two different acts. The tap puts
        // the appointment down so it can be looked at against the day around
        // it; the tick is where it is agreed to. Opening the question straight
        // away meant the sheet arrived over the preview before it had been
        // read, and tapping a slightly wrong row cost a dismissal each time.
        setPendingMove({ staffId, date: selectedDate, minutes });
        return;
      }
      if (e.target.closest('.sched-block, .sched-block-unavailable')) return;
      const staffId = body.closest('.sched-col').dataset.staff;
      const offsetY = e.clientY - body.getBoundingClientRect().top;
      const minutes = snapToRow(start + offsetY / PX_PER_MIN);
      openAddBookingModal({ staffId, date: selectedDate, time: minutesToTimeStr(minutes) });
    });
  });
}

// ── MORE STYLISTS THAN FIT ──
// On a phone two columns fill the width and a third sits off to the right,
// reached only by swiping the grid sideways - which nothing on screen said, so
// that stylist's day looked empty. A tab at the edge names whoever is out of
// sight and slides to them; it goes once there is nobody left to the right.
function syncMoreColumnsHint() {
  const grid = gridWrap.querySelector('.sched-grid');
  const cols = gridWrap.querySelector('.sched-columns');
  if (!grid || !cols || cols.scrollWidth <= cols.clientWidth + 4) return;
  const hint = document.createElement('button');
  hint.type = 'button';
  hint.className = 'sched-more-cols';
  grid.appendChild(hint);
  let next = null;
  const update = () => {
    const edge = cols.scrollLeft + cols.clientWidth;
    next = [...cols.querySelectorAll('.sched-col')].find((c) => c.offsetLeft + c.offsetWidth / 2 > edge) || null;
    hint.hidden = !next;
    if (next) hint.innerHTML = `${escHtml((next.querySelector('.sched-col-name') || next.querySelector('.sched-col-header'))?.textContent.trim() || 'More')} <i class="fa-solid fa-chevron-right"></i>`;
  };
  hint.addEventListener('click', (e) => {
    e.stopPropagation();
    if (next) cols.scrollTo({ left: next.offsetLeft + next.offsetWidth - cols.clientWidth + 8, behavior: 'smooth' });
  });
  let raf = 0;
  cols.addEventListener('scroll', () => { cancelAnimationFrame(raf); raf = requestAnimationFrame(update); }, { passive: true });
  update();
}

// Add-ons ride along on every booking reader (get_staff_schedule,
// search_staff_bookings, admin_get_bookings) as a pre-joined label plus the
// expected total computed at booking time — see migration 0005. Both are
// null for bookings made before that migration, so every use is guarded.
function addonsLine(b) {
  if (!b.addons) return '';
  return `<div class="popup-addons"><i class="fa-solid fa-plus"></i> ${escHtml(b.addons)}</div>`;
}
function expectedLabel(b) {
  if (b.expected_total == null) return '';
  const num = Number(b.expected_total).toLocaleString('en-US') + ' NOK';
  return b.expected_total_is_estimate ? 'from ' + num : num;
}

// ── TAKING THE MONEY WHERE THE CLIENT IS STANDING ──
// She is marked arrived at the chair and pays at the same chair minutes
// later, so the amount is asked for here rather than behind a second screen
// in the owner panel. A booking left at "arrived" is one nobody completed,
// and an incomplete booking carries no amount - which is how a day's takings
// end up lower than the day actually was.
//
// The pre-fill follows the same rule as Add Booking: a fixed price is filled
// in because it is what she owes, but a "from" price is a floor, not a
// figure, and must never sit in the box waiting to be accepted by mistake.
// Decided 2 December 2026: the payment is taken in Hano, the salon's till, so
// nothing about money is entered here any more - "Done" just closes the visit.
// It used to ask for the amount and call an owner-only function, which meant a
// stylist on the staff PIN could not save it at all.
function paidBox(b) {
  return `
    <div class="popup-paid-box">
      <div class="popup-paid-title"><i class="fa-solid fa-cash-register"></i> Take the payment in Hano</div>
      <span class="popup-paid-hint">When the client has paid in Hano, mark the visit as done.</span>
      <button type="button" class="popup-paid-btn" id="popupPaidBtn">
        <i class="fa-solid fa-flag-checkered"></i> Done
      </button>
      <div class="popup-paid-status" id="popupPaidStatus"></div>
    </div>`;
}

// ── A REMINDER BY HAND (0080) ──
// For a confirmed appointment that has not started yet. The database checks
// the same and adds her private link; the email goes at once through
// send-message, so the popup can say it went - or why not.
function canRemind(b) {
  if (b.status !== 'confirmed' || String(b.id).startsWith('demo-')) return false;
  const today = todayStr();
  if (b.date > today) return true;
  return b.date === today && fmtTime(String(b.start_time)) > fmtTime(new Date().toTimeString());
}
const REMIND_DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const REMIND_MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
function remindDay(iso) {
  const d = new Date(iso + 'T12:00:00');
  return `${REMIND_DAYS[d.getDay()]} ${d.getDate()} ${REMIND_MONTHS[d.getMonth()]}`;
}
function remindWhen(ts) {
  const d = new Date(ts);
  const day = toDateStr(d) === todayStr() ? 'today' : remindDay(toDateStr(d));
  return `${day} at ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}
async function emailReminderNow(b, btn) {
  const status = document.getElementById('popupRemindStatus');
  const say = (text, colour) => { if (status) { status.textContent = text; status.style.color = colour || ''; } };
  const label = btn.innerHTML;
  btn.disabled = true;
  say('Getting it ready…');
  const { data, error } = await fetchReminderEmail({ pin: currentPin, bookingId: b.id }).catch((e) => ({ error: e }));
  if (error || !data) {
    btn.disabled = false;
    const msg = (error && error.message) || 'no answer';
    say(/staff_reminder_email|function/i.test(msg) ? 'Not ready yet - the database needs update 0080.' : 'Not sent: ' + msg, '#b45309');
    return;
  }
  const when = `${b.date === todayStr() ? 'today' : remindDay(b.date)} at ${fmtTime(String(b.start_time))}`;
  const last = data.last_sent ? `\n\nThe last reminder went out ${remindWhen(data.last_sent)}.` : '';
  if (!confirm(`Email ${b.customer_name} a reminder about the appointment ${when}?\n\nIt goes to ${data.email}.${last}`)) {
    btn.disabled = false;
    say('');
    return;
  }
  say('Sending…');
  const res = await sendMessage({
    pin: currentPin, bookingId: b.id, key: 'reminder_manual',
    lang: data.lang, email: data.email, context: data.context,
  });
  if (res && res.sent) {
    say('✓ Reminder emailed to ' + data.email, '#059669');
    btn.innerHTML = '<i class="fa-solid fa-check"></i> Reminder sent';
    setTimeout(() => { if (btn.isConnected) { btn.innerHTML = label; btn.disabled = false; } }, 5000);
  } else {
    btn.disabled = false;
    const why = (res && (res.reason || res.error || (res.results && res.results.email && res.results.email.reason))) || 'unknown error';
    say('Not sent: ' + why, '#b45309');
  }
}

// ── DETAIL POPUP ──
function openPopup(id) {
  const b = currentBookings.find((x) => x.id === id) || (historyBookings || []).find((x) => x.id === id) || (searchResults || []).find((x) => x.id === id);
  if (!b) return;
  const isToday = b.date === todayStr();
  const canAct = isToday && (b.status === 'pending' || b.status === 'confirmed');
  const canUndo = isToday && (b.status === 'arrived' || b.status === 'no_show');
  // She is here and has not been rung up yet. Any day, not only today: a
  // booking marked arrived yesterday and never completed still has to be
  // possible to settle, or the money is simply lost.
  const awaitingPayment = b.status === 'arrived';
  const email = String(b.customer_email || '').trim();
  popupBody.innerHTML = `
    <div class="popup-name">${escHtml(clientName(b.customer_name))}${isTestBooking(b) ? ' ' + TEST_TAG : ''}</div>
    <div class="popup-meta">${escHtml(b.service_name)}${b.staff_name ? ' · ' + b.staff_name : ''}</div>
    <div class="popup-meta">${fmtTime(b.start_time)} – ${fmtTime(b.end_time)}</div>
    ${sourceLine(b)}
    ${addonsLine(b)}
    ${expectedLabel(b) ? `<div class="popup-meta popup-expected">Expected ${expectedLabel(b)}</div>` : ''}
    ${b.booking_ref
      // The reference the client is told to quote on a Vipps payment. It was
      // printed on her invoice and nowhere in this panel, so a payment came in
      // saying F3FB0D15 and nobody could tell whose it was. Tap to copy,
      // because the next thing anyone does with it is paste it somewhere.
      ? `<button type="button" class="popup-ref" id="popupRef" title="Tap to copy">
           <i class="fa-solid fa-hashtag"></i> ${escHtml(String(b.booking_ref).toUpperCase())}
         </button>`
      : ''}
    ${b.customer_phone ? `<a class="popup-phone${email ? ' popup-phone-tight' : ''}" href="tel:${escHtml(b.customer_phone)}"><i class="fa-solid fa-phone"></i> ${escHtml(b.customer_phone)}</a>` : ''}
    ${email
      // Her email under the number: the address every email from us goes to,
      // so a typo is caught here before a reminder bounces.
      ? `<a class="popup-email" href="mailto:${escHtml(email)}"><i class="fa-regular fa-envelope"></i> <span>${escHtml(email)}</span></a>`
      : ''}
    ${!b.customer_phone && !email ? '<div style="margin-bottom:1.25rem;"></div>' : ''}
    ${b.notes ? `<div class="popup-notes"><i class="fa-solid fa-note-sticky"></i> ${escHtml(b.notes)}</div>` : ''}
    <div id="popupClientNote"></div>
    ${canAct
      ? `<div class="popup-actions">
           <button class="sched-btn sched-btn-arrived" data-action="arrived" data-id="${b.id}"><i class="fa-solid fa-check"></i> Arrived</button>
           <button class="sched-btn sched-btn-noshow" data-action="no_show" data-id="${b.id}">No-show</button>
         </div>`
      : `<span class="sched-status ${b.rejected_at ? 'rejected' : b.status}">${statusLabel(b)}</span>
         ${canUndo ? `<button type="button" class="popup-undo-btn" data-action="confirmed" data-id="${b.id}"><i class="fa-solid fa-rotate-left"></i> Pressed by mistake? Undo</button>` : ''}`}
    ${isPaid(b)
      ? `<div class="popup-paid-done"><i class="fa-solid fa-circle-check"></i> Paid &middot; <strong>${escHtml(money(b.amount_charged))}</strong></div>`
      : ''}
    ${b.status === 'completed' && b.amount_charged == null
      ? '<div class="popup-paid-done"><i class="fa-solid fa-circle-check"></i> Done · paid in Hano</div>'
      : ''}
    ${awaitingPayment ? paidBox(b) : ''}
    ${b.status !== 'cancelled' && b.status !== 'completed'
      // Side by side: they are the two everyday changes, and stacked with
      // the client note between them they read as three unrelated things.
      ? `<div class="popup-btn-row">
           <button type="button" class="popup-move-btn" id="popupMove"><i class="fa-solid fa-arrows-up-down-left-right"></i> Move</button>
           <button type="button" class="popup-move-btn" id="popupEdit"><i class="fa-solid fa-pen"></i> Edit</button>
         </div>`
      : ''}
    ${canRemind(b)
      // One more reminder, whenever the salon wants - the automatic one still
      // goes 26 hours before. Same email, in her language, with her link.
      ? (String(b.customer_email || '').trim()
        ? `<button type="button" class="popup-move-btn popup-remind-btn" id="popupRemind"><i class="fa-regular fa-envelope"></i> Email a reminder</button>
           <div class="popup-remind-status" id="popupRemindStatus" role="status"></div>`
        : '<div class="popup-remind-status">No email address on this booking, so no reminder can be emailed.</div>')
      : ''}
    ${b.status !== 'cancelled' && b.status !== 'completed'
      ? `<button type="button" class="popup-cancel-btn" id="popupCancel"><i class="fa-solid fa-ban"></i> Cancel this appointment</button>`
      : ''}
    ${b.customer_phone || b.customer_name ? `<button type="button" class="popup-history-btn" id="popupCheckHistory"><i class="fa-solid fa-clock-rotate-left"></i> Earlier visits by this client</button>` : ''}
    <div id="popupChanges"></div>
  `;
  const cancelBtn = document.getElementById('popupCancel');
  if (cancelBtn) cancelBtn.addEventListener('click', () => { closePopup(); openCancelModal(b); });
  const editBtn = document.getElementById('popupEdit');
  if (editBtn) editBtn.addEventListener('click', () => { closePopup(); openEditModal(b); });
  const remindBtn = document.getElementById('popupRemind');
  if (remindBtn) remindBtn.addEventListener('click', () => emailReminderNow(b, remindBtn));

  const refBtn = document.getElementById('popupRef');
  if (refBtn) {
    refBtn.addEventListener('click', async () => {
      const ref = String(b.booking_ref).toUpperCase();
      try {
        await navigator.clipboard.writeText(ref);
        refBtn.classList.add('copied');
        refBtn.innerHTML = '<i class="fa-solid fa-check"></i> Copied';
      } catch {
        // Clipboard needs a secure context and permission, and neither is
        // guaranteed on a salon tablet. Select it instead so it can be copied
        // by hand rather than leaving the button looking broken.
        refBtn.innerHTML = `<i class="fa-solid fa-hashtag"></i> ${escHtml(ref)}`;
        const r = document.createRange();
        r.selectNodeContents(refBtn);
        const s = window.getSelection();
        s.removeAllRanges(); s.addRange(r);
      }
      setTimeout(() => {
        refBtn.classList.remove('copied');
        refBtn.innerHTML = `<i class="fa-solid fa-hashtag"></i> ${escHtml(ref)}`;
      }, 1600);
    });
  }

  // What the salon knows about her, fetched when the popup opens rather than
  // carried on every booking in the schedule query - most bookings have no
  // note, and pulling one for all of them would put personal notes over the
  // wire for a screen that mostly does not show them.
  showClientNoteOnPopup(b);
  showBookingChanges(b);
  popupBody.querySelectorAll('[data-action]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      popupBody.querySelectorAll('button').forEach((x) => (x.disabled = true));
      const status = btn.dataset.action;
      // Shown at the tap, saved behind it: the grid and the popup change at
      // once, and only if the database says no is it put back, with the
      // reason. Waiting for the answer first is what made these buttons feel
      // stuck on a phone. (The demo data has no database behind it, so there
      // the change simply stands.)
      const before = b.status;
      const setStatus = (v) => { b.status = v; const fb = currentBookings.find((x) => x.id === id); if (fb) fb.status = v; };
      setStatus(status);
      // Arrived is not the end of the visit - she still has to pay - so the
      // popup reopens on her with the Hano box in place. Anything else closes.
      if (status === 'arrived') { renderGrid(); openPopup(id); } else { closePopup(); renderGrid(); }
      const { error } = await updateBookingStatusStaff({ pin: currentPin, bookingId: id, status, actorStaffId: currentActorStaffId });
      if (error && !id.startsWith('demo-')) {
        setStatus(before);
        renderGrid();
        if (apptPopup.style.display !== 'none' && popupBody.querySelector(`[data-id="${id}"]`)) openPopup(id);
        toast('Not saved: ' + error.message, 'bad');
        return;
      }
      // Marking the no-show and writing to the client are separate decisions.
      // A missed appointment usually has a reason behind it, and a machine
      // emailing someone whose morning fell apart is how a salon loses a
      // client it could have kept. So this asks, every time, once the no-show
      // has actually been saved, and it is easy to say no.
      if (status === 'no_show') openNoShowNotice(b);
    });
  });
  const paidBtn = document.getElementById('popupPaidBtn');
  if (paidBtn) {
    const statusEl = document.getElementById('popupPaidStatus');
    paidBtn.addEventListener('click', async () => {
      paidBtn.disabled = true;
      statusEl.textContent = 'Saving…';
      statusEl.style.color = 'var(--sched-text-muted)';
      const { error } = await completeBookingStaff({ pin: currentPin, bookingId: b.id });
      if (error && !String(b.id).startsWith('demo-')) {
        paidBtn.disabled = false;
        statusEl.textContent = 'Could not save: ' + error.message;
        statusEl.style.color = '#dc2626';
        return;
      }
      b.status = 'completed';
      const fb = currentBookings.find((x) => x.id === b.id);
      if (fb) fb.status = 'completed';
      closePopup();
      renderGrid();
      toast('✓ Done');
    });
  }
  const moveBtn = document.getElementById('popupMove');
  if (moveBtn) moveBtn.addEventListener('click', () => { closePopup(); startMoveMode(b); });
  const historyBtn = document.getElementById('popupCheckHistory');
  if (historyBtn) historyBtn.addEventListener('click', () => { closePopup(); runSearch(b.customer_phone || b.customer_name); });
  apptPopup.style.display = 'flex';
}
function closePopup() { apptPopup.style.display = 'none'; popupBody.innerHTML = ''; }
popupClose.addEventListener('click', closePopup);
apptPopup.addEventListener('click', (e) => { if (e.target === apptPopup) closePopup(); });

// ── HISTORY VIEW ──
async function loadHistory(pin) {
  const today = todayStr();
  const dateFrom = addDays(today, -HISTORY_DAYS_BACK);
  const dateTo = addDays(today, -1);
  const { data, error } = await fetchStaffSchedule({ pin, dateFrom, dateTo });
  historyBookings = !error && data ? data : fallbackHistoryBookings(today);
  renderHistory();
}

function renderHistoryRows(list, emptyMessage) {
  if (!list.length) { historyList.innerHTML = `<p class="history-empty">${emptyMessage}</p>`; return; }
  let html = '';
  let lastDate = null;
  list.forEach((b) => {
    if (b.date !== lastDate) {
      const d = new Date(b.date + 'T00:00:00');
      html += `<div class="history-date-header">${d.toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' })}</div>`;
      lastDate = b.date;
    }
    const color = b.service_color || DEFAULT_SERVICE_COLOR;
    html += `
      <div class="history-row" data-id="${b.id}">
        <span class="history-row-dot" style="background:${color};"></span>
        <span class="history-row-time">${fmtTime(b.start_time)}</span>
        <div class="history-row-info">
          <div class="history-row-name">${escHtml(clientName(b.customer_name))}</div>
          <div class="history-row-meta">${escHtml(b.service_name)}${b.staff_name ? ' · ' + b.staff_name : ''}</div>
        </div>
        <span class="sched-status ${b.rejected_at ? 'rejected' : b.status}">${statusLabel(b)}</span>
      </div>
    `;
  });
  historyList.innerHTML = html;
  historyList.querySelectorAll('.history-row').forEach((row) => {
    row.addEventListener('click', () => openPopup(row.dataset.id));
  });
}

function renderHistory() {
  if (searchResults !== null) {
    const filtered = staffFilter === 'all' ? searchResults : searchResults.filter((b) => b.staff_id === staffFilter);
    renderHistoryRows(filtered, 'No matching appointments found.');
    return;
  }
  if (historyBookings === null) return;
  const filtered = (staffFilter === 'all' ? historyBookings : historyBookings.filter((b) => b.staff_id === staffFilter))
    .slice()
    .sort((a, b) => (b.date + b.start_time).localeCompare(a.date + a.start_time));
  renderHistoryRows(filtered, 'No past appointments in the last 30 days.');
}

// ── HISTORY SEARCH ──
let searchDebounce;
async function runSearch(query) {
  historySearchInput.value = query;
  historySearchClear.style.display = '';
  viewMode = 'history';
  viewToggle.querySelectorAll('.view-toggle-btn').forEach((b) => b.classList.toggle('active', b.dataset.view === 'history'));
  upcomingView.style.display = 'none';
  gridWrap.style.display = 'none';
  historyView.style.display = '';
  historyList.innerHTML = '<p class="history-empty">Searching…</p>';
  // The reference is printed as #F3FB0D15, so a pasted one keeps its #.
  const term = query.replace(/^#\s*/, '');
  const { data, error } = await searchStaffBookings({ pin: currentPin, query: term });
  if (!error && data) {
    searchResults = data;
  } else {
    const q = term.toLowerCase();
    searchResults = [...fallbackWindowBookings(todayStr()), ...fallbackHistoryBookings(todayStr())]
      .filter((b) => b.customer_name.toLowerCase().includes(q) || (b.customer_phone || '').includes(q)
        || (b.booking_ref || '').toLowerCase().includes(q))
      .sort((a, b) => (b.date + b.start_time).localeCompare(a.date + a.start_time));
  }
  renderHistory();
}
function clearSearch() {
  searchResults = null;
  historySearchInput.value = '';
  historySearchClear.style.display = 'none';
  renderHistory();
}
historySearchInput.addEventListener('input', () => {
  clearTimeout(searchDebounce);
  const q = historySearchInput.value.trim();
  historySearchClear.style.display = q ? '' : 'none';
  if (!q) { searchResults = null; renderHistory(); return; }
  if (q.replace(/^#\s*/, '').length < 2) return;
  clearDateFilter(false); // typing a search overrides any active date filter
  searchDebounce = setTimeout(() => runSearch(q), 350);
});
historySearchClear.addEventListener('click', clearSearch);

// ── HISTORY DATE FILTER (single day, custom calendar popover) ──
let historyFilterDate = null;
async function runDateFilter(dateStr) {
  historyFilterDate = dateStr;
  clearSearch(); // a date filter overrides any active text search
  historyDatePickLabel.textContent = new Date(dateStr + 'T00:00:00').toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
  historyDateClear.style.display = '';
  historyList.innerHTML = '<p class="history-empty">Loading…</p>';
  const { data, error } = await fetchStaffSchedule({ pin: currentPin, dateFrom: dateStr, dateTo: dateStr });
  if (!error && data) {
    searchResults = data.sort((a, b) => (b.date + b.start_time).localeCompare(a.date + a.start_time));
  } else {
    searchResults = [...fallbackWindowBookings(todayStr()), ...fallbackHistoryBookings(todayStr())]
      .filter((b) => b.date === dateStr)
      .sort((a, b) => (b.date + b.start_time).localeCompare(a.date + a.start_time));
  }
  renderHistory();
}
function clearDateFilter(rerender = true) {
  historyFilterDate = null;
  historyDatePickLabel.textContent = 'Filter by day';
  historyDateClear.style.display = 'none';
  if (rerender) { searchResults = null; renderHistory(); }
}
historyDateClear.addEventListener('click', () => clearDateFilter(true));

let histCalViewYear, histCalViewMonth;
function renderHistCalPopover() {
  const label = new Date(histCalViewYear, histCalViewMonth, 1).toLocaleDateString('en-US', { month: 'long', year: 'numeric' });
  histCalMonthLabel.textContent = label;
  const firstOfMonth = new Date(histCalViewYear, histCalViewMonth, 1);
  const daysInMonth = new Date(histCalViewYear, histCalViewMonth + 1, 0).getDate();
  const leadingBlanks = (firstOfMonth.getDay() + 6) % 7; // Monday-first
  const today = todayStr();
  let html = '';
  for (let i = 0; i < leadingBlanks; i++) html += '<span class="calendar-day calendar-day-blank"></span>';
  for (let d = 1; d <= daysInMonth; d++) {
    const iso = toDateStr(new Date(histCalViewYear, histCalViewMonth, d));
    const classes = ['calendar-day'];
    if (iso === today) classes.push('is-today');
    if (iso === historyFilterDate) classes.push('selected');
    html += `<button type="button" class="${classes.join(' ')}" data-date="${iso}">${d}</button>`;
  }
  histCalGrid.innerHTML = html;
  histCalGrid.querySelectorAll('.calendar-day:not(.calendar-day-blank)').forEach((cell) => {
    cell.addEventListener('click', () => { runDateFilter(cell.dataset.date); closeHistCalPopover(); });
  });
}
function openHistCalPopover() {
  const d = new Date((historyFilterDate || todayStr()) + 'T00:00:00');
  histCalViewYear = d.getFullYear();
  histCalViewMonth = d.getMonth();
  renderHistCalPopover();
  historyCalendarPopover.style.display = 'block';
  positionPopoverNear(btnHistoryDatePick, historyCalendarPopover);
  btnHistoryDatePick.classList.add('active');
}
function closeHistCalPopover() {
  historyCalendarPopover.style.display = 'none';
  btnHistoryDatePick.classList.remove('active');
}
btnHistoryDatePick.addEventListener('click', (e) => {
  e.stopPropagation();
  if (historyCalendarPopover.style.display === 'block') closeHistCalPopover(); else openHistCalPopover();
});
historyCalendarPopover.addEventListener('click', (e) => e.stopPropagation());
document.addEventListener('click', closeHistCalPopover);
histCalPrev.addEventListener('click', () => { histCalViewMonth--; if (histCalViewMonth < 0) { histCalViewMonth = 11; histCalViewYear--; } renderHistCalPopover(); });
histCalNext.addEventListener('click', () => { histCalViewMonth++; if (histCalViewMonth > 11) { histCalViewMonth = 0; histCalViewYear++; } renderHistCalPopover(); });

// ── DATE AND TIME BOXES THAT LOOK THE SAME ON EVERY PHONE ── (4 December 2026)
// An iPhone draws date and time fields its own way - grey capsules, the text
// in the middle, a width of its choosing - and Block time and Hadi's working
// days kept looking broken however they were styled. The real field now lies
// invisibly over a plain box of our own showing the value ("13:00",
// "Fri 4 Dec"); a tap still opens the phone's own wheel or calendar.
const INPUT_VALUE = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value');
function prettyPicker(input) {
  if (!input || input.dataset.pretty) return;
  input.dataset.pretty = '1';
  const isTime = input.type === 'time';
  const box = document.createElement('div');
  box.className = 'picker-field';
  const face = document.createElement('span');
  face.className = 'picker-face';
  face.setAttribute('aria-hidden', 'true');
  const icon = document.createElement('i');
  icon.className = isTime ? 'fa-regular fa-clock' : 'fa-regular fa-calendar';
  icon.setAttribute('aria-hidden', 'true');
  input.parentNode.insertBefore(box, input);
  box.append(face, icon, input);
  const draw = () => {
    const v = INPUT_VALUE.get.call(input);
    box.classList.toggle('empty', !v);
    if (!v) { face.textContent = isTime ? 'Pick a time' : 'Pick a date'; return; }
    if (isTime) { face.textContent = v.slice(0, 5); return; }
    const d = new Date(v + 'T00:00:00');
    face.textContent = d.toLocaleDateString('en-GB', d.getFullYear() === new Date().getFullYear()
      ? { weekday: 'short', day: 'numeric', month: 'short' }
      : { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });
  };
  // A value set from code (the times filled in, a day's hours) redraws too.
  Object.defineProperty(input, 'value', {
    configurable: true,
    get() { return INPUT_VALUE.get.call(this); },
    set(v) { INPUT_VALUE.set.call(this, v); draw(); },
  });
  input.addEventListener('input', draw);
  input.addEventListener('change', draw);
  // With a mouse a click opens the picker at once, as a tap does on a phone.
  input.addEventListener('click', () => {
    if (window.matchMedia('(pointer: fine)').matches && typeof input.showPicker === 'function') {
      try { input.showPicker(); } catch (e) { /* not allowed here; typing still works */ }
    }
  });
  draw();
}
['blockDate', 'blockDateTo', 'blockStart', 'blockEnd', 'workDaysFrom', 'workDaysTo', 'editDate', 'editStart', 'editEnd', 'addBkTime', 'addBkEnd']
  .forEach((id) => prettyPicker(document.getElementById(id)));

// ── BLOCK TIME MODAL ── (one modal for everyone; since 0077 anyone with the
// team PIN can also close the whole salon)
// On a phone (asked for 4 December 2026): who is a row of buttons rather than
// a dropdown, "one day / several days" and "part of the day / all day" are
// two-way switches, and the times are hidden - not greyed out - for a whole
// day. The hidden select and checkbox underneath are what the saving code
// reads, so it is unchanged.
const blockWho = document.getElementById('blockWho');
const blockDaysSeg = document.getElementById('blockDaysSeg');
const blockTimeSeg = document.getElementById('blockTimeSeg');
const blockDateToField = document.getElementById('blockDateToField');
const blockDateLabel = document.getElementById('blockDateLabel');

function setSeg(seg, btn) {
  seg.querySelectorAll('button').forEach((b) => {
    b.classList.toggle('active', b === btn);
    b.setAttribute('aria-checked', String(b === btn));
  });
}
function setBlockWho(value) {
  blockStaffSelect.value = value;
  blockWho.querySelectorAll('button').forEach((b) => {
    const on = b.dataset.who === value;
    b.classList.toggle('active', on);
    b.setAttribute('aria-checked', String(on));
  });
  renderExistingBlocks();
  updateBlockSummary();
}
function setBlockDays(many) {
  setSeg(blockDaysSeg, blockDaysSeg.querySelector(`[data-days="${many ? 'many' : 'one'}"]`));
  blockDateToField.hidden = !many;
  blockDateLabel.textContent = many ? 'First day' : 'Date';
  if (!many) blockDateTo.value = '';
  else if (!blockDateTo.value || blockDateTo.value < blockDate.value) blockDateTo.value = blockDate.value;
  updateBlockSummary();
}
function setBlockAllDay(all) {
  setSeg(blockTimeSeg, blockTimeSeg.querySelector(`[data-allday="${all ? 1 : 0}"]`));
  blockAllDay.checked = all;
  blockTimeFields.hidden = all;
  updateBlockSummary();
}

function openBlockModal() {
  blockStaffSelect.innerHTML = '<option value="">Whole salon</option>'
    + currentStaff.map((s) => `<option value="${s.id}">${s.name}</option>`).join('');
  // Whole salon last and marked: it closes everyone, so it is never the
  // default and never the button next to the thumb by accident.
  blockWho.innerHTML = currentStaff.map((st) => `<button type="button" role="radio" data-who="${escHtml(st.id)}">${escHtml(st.name)}</button>`).join('')
    + '<button type="button" role="radio" data-who="" class="block-who-salon"><i class="fa-solid fa-store"></i> Whole salon</button>';
  // It starts on the column in view, or on whoever is signed in.
  const who = staffFilter !== 'all' ? staffFilter : currentActorStaffId;
  const start = currentStaff.some((st) => st.id === who) ? who : (currentStaff[0] ? currentStaff[0].id : '');
  blockDate.value = selectedDate;
  blockDateTo.value = '';
  setBlockDays(false);
  setBlockAllDay(false);
  blockReason.value = '';
  fillBlockTimes();
  blockStatus.textContent = '';
  setBlockWho(start);
  blockTimeModal.style.display = 'flex';
}

// The times start filled in rather than as two empty "--:--" boxes, which on
// an iPhone looked broken: the next quarter hour today (or the opening time
// on another day) for an hour, inside the day's opening hours where it can.
function fillBlockTimes() {
  const periods = periodsOf(hoursForDate(blockDate.value || selectedDate));
  const open = timeToMinutes(periods[0] ? periods[0].start : '11:00');
  const close = timeToMinutes(periods.length ? periods[periods.length - 1].end : '17:30');
  let from = open;
  if (blockDate.value === todayStr()) {
    const n = new Date();
    const soon = Math.ceil((n.getHours() * 60 + n.getMinutes()) / 15) * 15;
    if (soon > from && soon < close) from = soon;
  }
  const to = Math.min(from + 60, close > from ? close : from + 60, 23 * 60 + 45);
  blockStart.value = minutesToTimeStr(from);
  blockEnd.value = minutesToTimeStr(to > from ? to : from + 15);
}

// What the button will block, in words, so nobody has to read six fields
// back to check: "Kani M. - Fri 4 Dec, 13:00-14:00".
const blockSummary = document.getElementById('blockSummary');
function blockDayLabel(iso) {
  return new Date(iso + 'T00:00:00').toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' });
}
function updateBlockSummary() {
  if (!blockSummary) return;
  const staffId = blockStaffSelect.value;
  const who = staffId ? ((currentStaff.find((st) => st.id === staffId) || {}).name || '') : 'The whole salon';
  const from = blockDate.value;
  const to = !blockDateToField.hidden && blockDateTo.value && blockDateTo.value !== from ? blockDateTo.value : '';
  if (!from) { blockSummary.textContent = ''; return; }
  const days = to ? `${blockDayLabel(from)} to ${blockDayLabel(to)}` : blockDayLabel(from);
  const time = blockAllDay.checked ? (to ? 'all day, every day' : 'all day')
    : (blockStart.value && blockEnd.value ? `${blockStart.value}-${blockEnd.value}${to ? ' each day' : ''}` : '');
  blockSummary.innerHTML = `<strong>${escHtml(who)}</strong> can't be booked ${escHtml(days)}${time ? ', ' + escHtml(time) : ''}.`;
}
// A start moved to or past the end takes the end along, an hour later.
blockStart.addEventListener('change', () => {
  if (blockStart.value && (!blockEnd.value || blockEnd.value <= blockStart.value)) {
    blockEnd.value = minutesToTimeStr(Math.min(timeToMinutes(blockStart.value) + 60, 23 * 60 + 59));
  }
});
['change', 'input'].forEach((ev) => [blockDate, blockDateTo, blockStart, blockEnd].forEach((el) => el.addEventListener(ev, updateBlockSummary)));
function closeBlockModal() { blockTimeModal.style.display = 'none'; }
btnBlockTime.addEventListener('click', openBlockModal);
blockTimeClose.addEventListener('click', closeBlockModal);
blockTimeModal.addEventListener('click', (e) => { if (e.target === blockTimeModal) closeBlockModal(); });
blockWho.addEventListener('click', (e) => {
  const b = e.target.closest('button[data-who]');
  if (b) setBlockWho(b.dataset.who);
});
blockDaysSeg.addEventListener('click', (e) => {
  const b = e.target.closest('button[data-days]');
  if (b) setBlockDays(b.dataset.days === 'many');
});
blockTimeSeg.addEventListener('click', (e) => {
  const b = e.target.closest('button[data-allday]');
  if (b) setBlockAllDay(b.dataset.allday === '1');
});
// The last day never sits before the first.
blockDate.addEventListener('change', () => {
  if (!blockDateToField.hidden && blockDateTo.value && blockDateTo.value < blockDate.value) blockDateTo.value = blockDate.value;
});

function renderExistingBlocks() {
  const staffId = blockStaffSelect.value || null; // '' option value = Whole Salon
  // Closed times that come from the opening hours are changed there, not here.
  // Only from today on, soonest first: the past cannot be unblocked anyway.
  const today = todayStr();
  const rows = currentBlocked
    .filter((s) => s.staff_id === staffId && !s.from_hours && s.date >= today)
    .sort((a, b) => (a.date + a.start_time).localeCompare(b.date + b.start_time));
  if (!rows.length) { blockExistingList.innerHTML = ''; return; }
  const whoName = staffId ? ((currentStaff.find((st) => st.id === staffId) || {}).name || '') : 'the whole salon';
  blockExistingList.innerHTML = `<div class="block-existing-title">Already blocked${whoName ? ' - ' + escHtml(whoName) : ''}</div>` +
    rows.map((s) => {
      const isAllDay = s.start_time.slice(0, 5) === '00:00' && s.end_time.slice(0, 5) === '23:59';
      const timeLabel = isAllDay ? 'All day' : `${fmtTime(s.start_time)}–${fmtTime(s.end_time)}`;
      return `
      <div class="block-existing-row" data-id="${s.id}">
        <span>${new Date(s.date + 'T00:00:00').toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' })} · ${timeLabel}${s.reason ? ' · ' + escHtml(s.reason) : ''}</span>
        <button type="button" class="block-existing-row-remove" data-id="${s.id}" aria-label="Remove this block"><i class="fa-solid fa-trash"></i></button>
      </div>
    `;
    }).join('');
  blockExistingList.querySelectorAll('.block-existing-row-remove').forEach((btn) => {
    btn.addEventListener('click', async () => {
      // Whole-salon blocks (staff_id null) go through their own call - the
      // per-stylist one deliberately leaves them alone.
      const { error } = staffId === null
        ? await removeBlockedSlotAdmin({ pin: currentPin, id: btn.dataset.id, actorStaffId: currentActorStaffId })
        : await removeStaffUnavailable({ pin: currentPin, blockedSlotId: btn.dataset.id, actorStaffId: currentActorStaffId });
      if (!error || btn.dataset.id.startsWith('fallback-')) {
        currentBlocked = currentBlocked.filter((s) => s.id !== btn.dataset.id);
        renderExistingBlocks();
        renderGrid();
      }
    });
  });
}
blockStaffSelect.addEventListener('change', renderExistingBlocks);

btnSaveBlock.addEventListener('click', async () => {
  const staffId = blockStaffSelect.value || null; // '' option value = Whole Salon
  const date = blockDate.value;
  const dateTo = (blockDateTo && blockDateTo.value) || '';
  const start = blockAllDay.checked ? '00:00' : blockStart.value;
  const end = blockAllDay.checked ? '23:59' : blockEnd.value;
  if (!date) { blockStatus.textContent = 'Pick the date.'; blockStatus.style.color = '#dc2626'; return; }
  if (!blockDateToField.hidden && !dateTo) { blockStatus.textContent = 'Pick the last day.'; blockStatus.style.color = '#dc2626'; return; }
  if (!start || !end) { blockStatus.textContent = 'Fill in the time from and to - or choose All day.'; blockStatus.style.color = '#dc2626'; return; }
  if (end <= start) { blockStatus.textContent = 'End time must be after start time.'; blockStatus.style.color = '#dc2626'; return; }
  if (dateTo && dateTo < date) { blockStatus.textContent = 'The end date is before the start date.'; blockStatus.style.color = '#dc2626'; return; }
  blockStatus.textContent = 'Saving…'; blockStatus.style.color = 'var(--sched-text-muted)';
  const reason = blockReason.value.trim();

  // A holiday is a range, not a day. Filling "Until" writes one row per
  // working day in one call, so a fortnight off is a single entry to make
  // and every one of those days comes back struck through in the booking
  // calendar.
  if (dateTo && dateTo !== date) {
    const { data, error } = await addBlockedRangeAdmin({
      pin: currentPin, staffId, dateFrom: date, dateTo, startTime: start, endTime: end, reason, actorStaffId: currentActorStaffId,
    });
    if (error) { blockStatus.textContent = 'Error: ' + error.message; blockStatus.style.color = '#dc2626'; return; }
    const madeCount = Number(data) || 0;
    blockStatus.textContent = `✓ Blocked ${madeCount} day${madeCount === 1 ? '' : 's'}.`;
    blockStatus.style.color = '#059669';
    await reloadBlockedForRange(date, dateTo);
    renderExistingBlocks();
    renderGrid();
    reportBlockClashes({ date, dateTo, staffId, start, end });
    return;
  }

  const { data, error } = staffId === null
    ? await addBlockedSlotAdmin({ pin: currentPin, staffId: null, date, startTime: start, endTime: end, reason, actorStaffId: currentActorStaffId })
    : await addStaffUnavailable({ pin: currentPin, staffId, date, startTime: start, endTime: end, reason, actorStaffId: currentActorStaffId });
  // A refusal from the database is said out loud. It used to be swallowed and
  // "✓ Blocked." shown anyway, with nothing saved. Only an unreachable
  // database (preview mode) still gets the local stand-in.
  if (error && error.message && !/fetch|network/i.test(error.message)) {
    blockStatus.textContent = 'Not blocked: ' + error.message; blockStatus.style.color = '#dc2626';
    return;
  }
  const slot = !error && data ? data : { id: 'fallback-' + Date.now(), staff_id: staffId, date, start_time: start + ':00', end_time: end + ':00', reason: reason || null };
  currentBlocked.push(slot);
  blockStatus.textContent = '✓ Blocked.'; blockStatus.style.color = '#059669';
  renderExistingBlocks();
  renderGrid();
  reportBlockClashes({ date, staffId, start, end });
});

// The range RPC returns only a count, so pull the rows back to keep the
// on-screen list and the day grid in step with what was actually written.
async function reloadBlockedForRange(from, to) {
  const { data, error } = await fetchBlockedSlotsRange(from, to);
  if (error || !data) return;
  const known = new Set(currentBlocked.map((b) => b.id));
  data.forEach((b) => { if (!known.has(b.id)) currentBlocked.push(b); });
}

// Blocking time stops NEW bookings; it deliberately doesn't touch ones
// already made — cancelling somebody's appointment without a word would be
// worse than the clash. So list them instead, with phone numbers, so the
// owner can ring those clients themselves.
async function reportBlockClashes({ date, dateTo, staffId, start, end }) {
  const { data, error } = await fetchBookingsInRangeAdmin({
    pin: currentPin, dateFrom: date, dateTo: dateTo || date, staffId: staffId || null,
  });
  if (error || !data || !data.length) return;

  const toMin = (t) => { const [h, m] = String(t).split(':').map(Number); return h * 60 + m; };
  const from = toMin(start);
  const to = toMin(end);
  const clashes = data.filter((b) => toMin(b.start_time) < to && toMin(b.end_time) > from);
  if (!clashes.length) return;

  const list = clashes.map((b) =>
    `<div class="block-clash-row"><strong>${new Date(b.date + 'T00:00:00').toLocaleDateString('en-US', { day: 'numeric', month: 'short' })} ${fmtTime(b.start_time)}</strong> ${escHtml(clientName(b.customer_name))} · ${escHtml(b.service_name)}`
    + (b.customer_phone ? ` · <a href="tel:${escHtml(b.customer_phone)}">${escHtml(b.customer_phone)}</a>` : '')
    + `${staffId ? '' : ' · ' + b.staff_name}</div>`).join('');

  blockStatus.innerHTML = `✓ Blocked - but ${clashes.length} booking${clashes.length === 1 ? ' is' : 's are'} already inside that time:`
    + `<div class="block-clash-list">${list}</div>`
    + `<div class="block-clash-note">These stay on the schedule. Call them to move or cancel.</div>`;
  blockStatus.style.color = '#b45309';
}

// ── SHARED AVAILABILITY-CHECK PRIMITIVES ── (used by Move, Add Booking)
// Busy ranges = existing bookings + blocked time for one stylist on one day,
// as [{ startMin, endMin, label, isBlock }]. excludeBookingId lets Move
// ignore the booking it's currently repositioning (it'd otherwise "conflict"
// with its own old slot).
async function fetchBusyRangesFor(date, staffId, excludeBookingId) {
  const [schedRes, blockedRes] = await Promise.all([fetchStaffSchedule({ pin: currentPin, dateFrom: date, dateTo: date }), fetchBlockedSlotsRange(date, date)]);
  const bookings = !schedRes.error && schedRes.data
    ? schedRes.data
    : [...fallbackWindowBookings(todayStr()), ...fallbackHistoryBookings(todayStr())].filter((b) => b.date === date);
  const blocked = !blockedRes.error && blockedRes.data ? blockedRes.data : currentBlocked.filter((b) => b.date === date);
  return [
    ...bookings
      .filter((b) => b.staff_id === staffId && b.status !== 'cancelled' && b.id !== excludeBookingId)
      .map((b) => ({ startMin: timeToMinutes(fmtTime(b.start_time)), endMin: timeToMinutes(fmtTime(b.end_time)), label: `${escHtml(clientName(b.customer_name))} - ${escHtml(b.service_name)}`, isBlock: false })),
    ...blocked
      .filter((b) => b.staff_id === staffId || b.staff_id === null)
      .map((b) => ({ startMin: timeToMinutes(fmtTime(b.start_time)), endMin: timeToMinutes(fmtTime(b.end_time)), label: b.reason ? `Blocked - ${escHtml(b.reason)}` : 'Blocked', isBlock: true })),
  ].sort((a, b) => a.startMin - b.startMin);
}
function renderBusyRangesInto(el, busyRanges) {
  if (!busyRanges.length) {
    el.innerHTML = '<p class="reschedule-availability-title">Availability that day</p><p class="reschedule-free-note"><i class="fa-solid fa-circle-check"></i> Wide open - nothing else booked.</p>';
  } else {
    el.innerHTML = '<p class="reschedule-availability-title">Already busy that day</p>' + busyRanges.map((r) => `
      <div class="reschedule-busy-row" data-start="${r.startMin}" data-end="${r.endMin}">
        <span class="reschedule-busy-time">${minutesToTimeStr(r.startMin)}–${minutesToTimeStr(r.endMin)}</span>
        <span class="reschedule-busy-label">${r.isBlock ? '<i class="fa-solid fa-ban"></i> ' : ''}${r.label}</span>
      </div>
    `).join('');
  }
}
// Which stylist the open modal is about — Add Booking and Move each have
// their own picker, so read whichever is on screen.
function staffAllowsManualOverlap() {
  const sel = document.getElementById('addBkStaff');
  const resel = document.getElementById('rescheduleStaffSelect');
  const edit = document.getElementById('editModal');
  const id = (edit && edit.style.display !== 'none' && editTarget && editTarget.staff_id)
    || (resel && resel.offsetParent && resel.value)
    || (sel && sel.offsetParent && sel.value)
    || null;
  if (!id) return false;
  const st = (currentStaff || []).find((x) => x.id === id);
  return !!(st && st.allow_manual_overlap);
}

function markConflictsIn(el, busyRanges, newStart, newEnd, saveBtn, { neverBlock = false } = {}) {
  el.querySelectorAll('.reschedule-busy-row').forEach((row) => row.classList.remove('conflict', 'conflict-allowed'));
  const existingWarn = el.querySelector('.reschedule-conflict-warning');
  if (existingWarn) existingWarn.remove();
  const conflicts = busyRanges.filter((r) => newStart < r.endMin && newEnd > r.startMin);
  // Overlapping by hand is granted per stylist (Hassan and Kani), so a clash
  // is information for them and a refusal for anyone else. The rows are
  // highlighted either way, so one can't be created without seeing it.
  // A new booking is never refused (asked 8 December 2026): the clash is
  // shown here, and Save asks once more before saving it anyway.
  if (neverBlock && conflicts.length) {
    el.querySelectorAll('.reschedule-busy-row').forEach((row) => {
      if (conflicts.some((c) => c.startMin === Number(row.dataset.start) && c.endMin === Number(row.dataset.end))) {
        row.classList.add('conflict-allowed');
      }
    });
    const warn = document.createElement('p');
    warn.className = 'reschedule-conflict-warning';
    warn.innerHTML = '<i class="fa-solid fa-circle-info"></i> Overlaps the appointment(s) highlighted above - Save asks before booking it anyway.';
    el.appendChild(warn);
  }
  if (neverBlock) { if (saveBtn) saveBtn.disabled = false; return []; }
  const canOverride = !!(staffAllowsManualOverlap());
  if (conflicts.length) {
    el.querySelectorAll('.reschedule-busy-row').forEach((row) => {
      if (conflicts.some((c) => c.startMin === Number(row.dataset.start) && c.endMin === Number(row.dataset.end))) {
        row.classList.add(canOverride ? 'conflict-allowed' : 'conflict');
      }
    });
    const warn = document.createElement('p');
    warn.className = 'reschedule-conflict-warning';
    warn.innerHTML = canOverride
      ? '<i class="fa-solid fa-circle-info"></i> Overlaps the appointment(s) highlighted above - you can still save.'
      : '<i class="fa-solid fa-triangle-exclamation"></i> That time overlaps something already booked - pick another time.';
    if (!canOverride) warn.classList.add('blocking');
    el.appendChild(warn);
  }
  const mustBlock = conflicts.length > 0 && !canOverride;
  if (saveBtn) saveBtn.disabled = mustBlock;
  return mustBlock ? conflicts : [];
}

// ── MOVE (RESCHEDULE) ──
let rescheduleBookingTarget = null;
// The day and time now come from a tap on the schedule, not a date picker.
let moveToDate = null;

// ── MOVING AN APPOINTMENT ON THE SCHEDULE ITSELF ──
// Move does not open a picker. It puts the schedule into move mode and leaves
// the page exactly as it is - the day strip, both stylists, everything already
// booked - because that is the thing you look at to decide where something
// goes. Choose any day, tap where it should sit, confirm.
//
// Earlier attempts drew a small copy of the day inside a modal, then listed
// the same appointments underneath it, then warned that the chosen time
// overlapped one of them. All of it was working around not being on the
// schedule. Being on the schedule removes the need for any of it.
let moveTarget = null;

const moveBar = document.getElementById('moveBar');
const moveBarWho = document.getElementById('moveBarWho');
const moveToEl = document.getElementById('moveTo');
const moveBarHint = document.getElementById('moveBarHint');
const moveBarConfirm = document.getElementById('moveBarConfirm');
const rescheduleService = document.getElementById('rescheduleService');

/** Where the appointment has been put down, before anyone has agreed to it. */
let pendingMove = null;

function setPendingMove({ staffId, date, minutes }) {
  pendingMove = { staffId, date, minutes };
  renderMovePreview(staffId, minutes);
  const staff = (currentStaff || []).find((x) => String(x.id) === String(staffId));
  const duration = movingDuration();
  moveBarHint.textContent = `${minutesToTimeStr(minutes)} - ${minutesToTimeStr(minutes + duration)}`
    + (staff ? ` · ${staff.name}` : '')
    + ' · tap again to move it, or press the tick.';
  moveBarConfirm.hidden = false;
}

function clearPendingMove() {
  pendingMove = null;
  moveBarConfirm.hidden = true;
  moveBarHint.textContent = 'Pick a day, then tap where it should go.';
  clearMovePreview();
}

/** Draws the appointment where it would land, in the column it would land in,
 *  at the size it would actually be - see-through, so what is underneath is
 *  still readable. A row highlight says which row you hit; it does not say
 *  whether a four-hour colour clears the 15:00 booking below it. This does. */
/** "4 hours", "1½ hours", "45 min" - how a stylist says it, not 240. */
function fmtDuration(mins) {
  if (mins < 60) return mins + ' min';
  const h = Math.floor(mins / 60);
  const rest = mins % 60;
  if (rest === 30) return h + '½ hours';
  if (rest) return h + ' h ' + rest + ' min';
  return h + (h === 1 ? ' hour' : ' hours');
}

/** How long the appointment will be once this move is saved: the chosen
 *  service's length if it is being changed, otherwise what it is now. */
function movingDuration() {
  if (!moveTarget) return 0;
  const chosen = rescheduleService && rescheduleService.value;
  // An empty value is the "unchanged" option, not a service.
  if (chosen && String(chosen) !== String(moveTarget.service_id)) {
    const svc = (addBkServicesSource || []).find((x) => String(x.id) === String(chosen));
    if (svc && svc.duration_minutes) return Number(svc.duration_minutes);
  }
  return timeToMinutes(fmtTime(moveTarget.end_time)) - timeToMinutes(fmtTime(moveTarget.start_time));
}

function renderMovePreview(staffId, minutes) {
  clearMovePreview();
  if (!moveTarget) return;
  const col = gridWrap.querySelector(`.sched-col[data-staff="${staffId}"] .sched-col-body`);
  if (!col) return;
  const duration = movingDuration();
  const gridStart = currentGridStart;

  // An appointment occupies one lane, so its preview must too. Drawn across
  // the whole column it claimed both lanes of a stylist who takes overlapping
  // work, which said the wrong thing twice: that it needed the entire column,
  // and that the lane beside it was no longer free.
  //
  // Which lane it takes is the one a real block would: the first that has
  // nothing in it for the span this would occupy.
  const lanes = Math.max(1, Number(col.dataset.lanes) || 1);
  const occupied = new Set();
  col.querySelectorAll('.sched-block').forEach((blk) => {
    const top = parseFloat(blk.style.top) || 0;
    const h = parseFloat(blk.style.height) || 0;
    const bStart = gridStart + top / PX_PER_MIN;
    const bEnd = bStart + h / PX_PER_MIN;
    if (minutes < bEnd && (minutes + duration) > bStart) {
      // leftPct is written as `calc(X% + 2px)`, so read the number back out.
      const m = /([\d.]+)%/.exec(blk.style.left || '');
      const leftPct = m ? parseFloat(m[1]) : 0;
      occupied.add(Math.round(leftPct / (100 / lanes)));
    }
  });
  let lane = 0;
  while (lane < lanes - 1 && occupied.has(lane)) lane += 1;

  const el = document.createElement('div');
  el.className = 'sched-move-preview';
  el.style.top = `${(minutes - gridStart) * PX_PER_MIN}px`;
  el.style.height = `${Math.max(duration * PX_PER_MIN, 24)}px`;
  el.style.width = `calc(${100 / lanes}% - 4px)`;
  el.style.left = `calc(${(100 / lanes) * lane}% + 2px)`;
  el.innerHTML = `<span class="smp-time">${minutesToTimeStr(minutes)} - ${minutesToTimeStr(minutes + duration)}</span>`
    + `<span class="smp-name">${escHtml(clientName(moveTarget.customer_name))}</span>`;
  col.appendChild(el);
}

function clearMovePreview() {
  gridWrap.querySelectorAll('.sched-move-preview').forEach((el) => el.remove());
}

function startMoveMode(booking) {
  moveTarget = booking;
  clearPendingMove();
  moveBarWho.textContent = `Moving ${clientName(booking.customer_name)} - ${booking.service_name}`;
  moveBar.hidden = false;
  document.body.classList.add('is-moving');
  rescheduleStatus.textContent = '';
}

function cancelMoveMode() {
  moveTarget = null;
  clearPendingMove();
  moveBar.hidden = true;
  document.body.classList.remove('is-moving');
}

/** The tap on the schedule landed. Ask the one question worth asking - is it
 *  still the same service - and let it be saved. */
function openMoveConfirm({ staffId, date, time }) {
  if (!moveTarget) return;
  rescheduleBookingTarget = moveTarget;
  rescheduleSub.textContent = `${clientName(moveTarget.customer_name)} - ${moveTarget.service_name}`;
  moveToDate = date;
  rescheduleTime.value = time;
  rescheduleStaffSelect.value = staffId;

  // Prefilled with what she already has, so leaving it alone is the default.
  //
  // The match has to be checked rather than assumed. A booking whose service
  // is not in the list - it has been retired, or the row simply carries no
  // service_id - left nothing selected, and a <select> with nothing selected
  // shows its first option. So Julie Berg's All-Over Color appeared as
  // Balayage / Highlights, and pressing Save would have changed her service
  // to a four-hour one without anyone asking for it.
  //
  // When there is no match the current service leads the list with an empty
  // value, which the save treats as "unchanged".
  const services = (addBkServicesSource || []).slice();
  const matched = services.some((sv) => String(sv.id) === String(moveTarget.service_id));
  const keepOption = `<option value=""${matched ? '' : ' selected'}>${escHtml(moveTarget.service_name || 'Same service')} (unchanged)</option>`;
  rescheduleService.innerHTML = (matched ? '' : keepOption)
    + services.map((sv) => `<option value="${escHtml(sv.id)}"${String(sv.id) === String(moveTarget.service_id) ? ' selected' : ''}>${escHtml(sv.name)}</option>`).join('');

  rescheduleStatus.textContent = '';
  renderMoveSummary();
  rescheduleModal.style.display = 'flex';
}

/** The "going to" line, and the preview behind the sheet. Both depend on how
 *  long the appointment will be, so both follow the service dropdown - a
 *  90-minute colour swapped for a 4-hour balayage has to be seen to take four
 *  hours before it is saved, not discovered on the schedule afterwards. */
function renderMoveSummary() {
  if (!pendingMove || !moveTarget) return;
  const staff = (currentStaff || []).find((x) => String(x.id) === String(pendingMove.staffId));
  const d = new Date(pendingMove.date + 'T00:00:00');
  const dur = movingDuration();
  moveToEl.innerHTML = `
    <div class="move-to-when">${d.toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' })}</div>
    <div class="move-to-detail">${escHtml(minutesToTimeStr(pendingMove.minutes))} - ${escHtml(minutesToTimeStr(pendingMove.minutes + dur))}`
    + `${staff ? ' &middot; ' + escHtml(staff.name) : ''} &middot; ${escHtml(fmtDuration(dur))}</div>`;
  renderMovePreview(pendingMove.staffId, pendingMove.minutes);
}

function closeRescheduleModal() {
  rescheduleModal.style.display = 'none';
  rescheduleBookingTarget = null;
  // Backing out of the question does not undo the placement: the preview and
  // the tick stay, so the answer to "not there, then" is one more tap rather
  // than starting the move again.
}

document.getElementById('moveBarCancel').addEventListener('click', cancelMoveMode);
rescheduleService.addEventListener('change', renderMoveSummary);
moveBarConfirm.addEventListener('click', () => {
  if (!pendingMove) return;
  openMoveConfirm({
    staffId: pendingMove.staffId,
    date: pendingMove.date,
    time: minutesToTimeStr(pendingMove.minutes),
  });
});
rescheduleClose.addEventListener('click', closeRescheduleModal);
rescheduleModal.addEventListener('click', (e) => { if (e.target === rescheduleModal) closeRescheduleModal(); });
btnSaveReschedule.addEventListener('click', async () => {
  if (!rescheduleBookingTarget) return;
  const date = moveToDate;
  const time = rescheduleTime.value;
  if (!date || !time) { rescheduleStatus.textContent = 'Pick a day, then tap where it should go.'; rescheduleStatus.style.color = '#dc2626'; return; }
  rescheduleStatus.textContent = 'Saving…'; rescheduleStatus.style.color = 'var(--sched-text-muted)';
  // serviceId only when it actually changed, so an unchanged move sends
  // exactly what it always sent.
  const target = rescheduleBookingTarget;
  const staffId = rescheduleStaffSelect.value;
  const chosenService = rescheduleService.value;
  const serviceChanged = chosenService && String(chosenService) !== String(target.service_id);
  btnSaveReschedule.disabled = true;
  const { error } = await rescheduleBookingAdmin({
    pin: currentPin, bookingId: target.id, date, startTime: time,
    staffId,
    serviceId: serviceChanged ? chosenService : null,
  });
  btnSaveReschedule.disabled = false;
  if (error) { rescheduleStatus.textContent = 'Error: ' + error.message; rescheduleStatus.style.color = '#dc2626'; return; }
  rescheduleStatus.textContent = '';
  closeRescheduleModal();
  cancelMoveMode();
  toast('✓ Moved');
  // Drawn in its new place at once - same length, new day, time and
  // stylist. The reload behind it confirms it, and gives the new length
  // when the service was changed too.
  const local = currentBookings.find((x) => x.id === target.id);
  if (local && !serviceChanged && local.start_time && local.end_time && /^\d{2}:\d{2}/.test(time)) {
    const dur = timeToMinutes(local.end_time) - timeToMinutes(local.start_time);
    const st = currentStaff.find((x) => x.id === staffId);
    Object.assign(local, {
      date, start_time: time + ':00', end_time: minutesToTimeStr(timeToMinutes(time) + dur) + ':00',
      staff_id: staffId || local.staff_id, staff_name: st ? st.name : local.staff_name,
    });
    renderGrid();
  }
  // The move can be started from the grid or from the owner panel, and the
  // grid is where it has to be seen to have happened; the panel list is
  // refreshed only if the panel is actually open.
  refreshGridInBackground();
  if (ownerPanelModal.style.display !== 'none') switchOwnerTab(ownerActiveTab);
});

// Minimal escaping for anything a client typed. See the audit note about
// unescaped innerHTML in this file — it needs a pass, and new code must not
// add to the problem.
function escHtml(v) {
  return String(v ?? '').replace(/[&<>"']/g, (c) => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
  ));
}

// ── AFTER A NO-SHOW ──
// Nothing is sent unless someone here says so.
let noShowTarget = null;

// The cancellation policy, read once from the database so the no-show fee
// follows it (0073: the full price). Until it loads, the policy as written.
let cancelPolicy = { notice_hours: 24, fee_percent: 100 };
fetchCancellationPolicy().then(({ data }) => {
  const row = Array.isArray(data) ? data[0] : data;
  if (row && Number(row.fee_percent) > 0) cancelPolicy = row;
}).catch(() => {});
function openNoShowNotice(booking) {
  noShowTarget = booking;
  const modal = document.getElementById('noShowModal');
  if (!modal) return;
  document.getElementById('noShowWho').textContent =
    `${clientName(booking.customer_name)} · ${booking.service_name} · ${fmtTime(booking.start_time)}`;
  document.getElementById('noShowNote').value = '';
  document.getElementById('noShowStatus').textContent = '';
  // The share of the booking's own price the cancellation policy says (the
  // full price since 0073). Offered as a starting figure, not imposed - it
  // stays editable, because the owner may well decide on something else for
  // a particular client.
  const pct = Number(cancelPolicy.fee_percent) || 100;
  const fee = booking.expected_total != null
    ? Math.round(Number(booking.expected_total) * pct / 100)
    : null;
  const charge = document.getElementById('noShowCharge');
  const feeField = document.getElementById('noShowFeeField');
  const feeAmount = document.getElementById('noShowFeeAmount');
  const feeHint = document.getElementById('noShowFee');
  // Always starts unticked. Charging has to be a decision someone made, not
  // one they failed to undo.
  charge.checked = false;
  feeField.hidden = true;
  feeAmount.value = fee != null ? String(fee) : '';
  feeHint.textContent = fee != null
    ? `${pct === 100 ? 'The full' : pct + '% of'} ${Number(booking.expected_total).toLocaleString('nb-NO')} NOK, which is what the policy says. The message tells the client the amount; you charge it in Hano.`
    : 'This service has no fixed price, so there is nothing to work it out from - enter the amount. You charge it in Hano.';
  syncNoShowFee();

  const mail = document.getElementById('noShowSend');
  mail.disabled = !booking.customer_email;
  document.getElementById('noShowNoEmail').hidden = !!booking.customer_email;
  modal.style.display = 'flex';
}

/** The amount box and the send button both follow the charge decision, so the
 *  button says what pressing it will actually do. */
function syncNoShowFee() {
  const charge = document.getElementById('noShowCharge');
  const feeField = document.getElementById('noShowFeeField');
  const label = document.getElementById('noShowSendLabel');
  if (!charge || !feeField || !label) return;
  feeField.hidden = !charge.checked;
  label.textContent = charge.checked ? 'Send the message, with the fee' : 'Send a message';
}
function closeNoShowNotice() {
  const modal = document.getElementById('noShowModal');
  if (modal) modal.style.display = 'none';
  noShowTarget = null;
}

// ── WHAT THE SALON KNOWS ABOUT HER ──
//
// The client note follows the phone number, not the booking, so it is still
// there in four months when she comes back - which is the whole point of
// writing a colour formula down. Rendered into a slot the popup markup
// already left for it, so a slow lookup never delays the rest of the card.
async function showClientNoteOnPopup(b) {
  const slot = document.getElementById('popupClientNote');
  if (!slot || !b.customer_phone) return;
  const { data, error } = await fetchClientNote({ pin: currentPin, phone: b.customer_phone });
  const row = Array.isArray(data) ? data[0] : data;
  if (error || !row || !row.note) return;
  // The popup may have been closed or replaced while this was in flight.
  if (!document.body.contains(slot)) return;
  const when = row.updated_at
    ? new Date(row.updated_at).toLocaleDateString('en-US', { day: 'numeric', month: 'short' })
    : '';
  slot.innerHTML = `<div class="client-note">
      <div class="client-note-head"><i class="fa-solid fa-note-sticky"></i> On file for this client</div>
      <div class="client-note-body">${escHtml(row.note)}</div>
      ${row.updated_by_name || when
        ? `<div class="client-note-meta">${escHtml([row.updated_by_name, when].filter(Boolean).join(' · '))}</div>`
        : ''}
    </div>`;
}

// ── CHANGES TO THIS APPOINTMENT ──
//
// Written by the database (migration 0064) every time a booking is made,
// moved, given another stylist or service, edited, cancelled or marked. It
// never holds a phone number or an email - only that they changed - and
// nothing in it can be altered from here. Closed by default: it is there for
// "who moved this?", not for every glance at an appointment.
const CHANGE_STATUS = {
  pending: 'request waiting', confirmed: 'confirmed', arrived: 'arrived',
  no_show: 'no-show', completed: 'completed', cancelled: 'cancelled',
};
function changeDay(d) {
  return d ? new Date(d + 'T00:00:00').toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' }) : '';
}
function changeLines(c) {
  const d = c.detail || {};
  const arrow = (pair, fmt = (x) => x) => `${escHtml(fmt(pair[0]) ?? '-')} → ${escHtml(fmt(pair[1]) ?? '-')}`;
  if (c.kind === 'created') {
    const how = d.source === 'online' ? 'Booked online'
      : d.source === 'test link' ? 'Booked through the test link'
      : 'Booked by the salon';
    const what = [changeDay(d.date) + (d.start ? ' ' + d.start + (d.end ? '–' + d.end : '') : ''), d.stylist, d.service]
      .filter(Boolean).map(escHtml).join(' · ');
    return [`${how}${what ? ': ' + what : ''}${d.before_history ? ' <span class="chg-muted">(made before this history started)</span>' : ''}`];
  }
  if (c.kind === 'addons') {
    return [d.added ? `Extra added: ${escHtml(d.added)}` : `Extra removed: ${escHtml(d.removed || '')}`];
  }
  const out = [];
  if (c.kind === 'erased') out.push('Client\'s contact details deleted at their request');
  if (d.date || d.start) {
    const from = [d.date ? changeDay(d.date[0]) : '', d.start ? d.start[0] : ''].filter(Boolean).join(' ');
    const to = [d.date ? changeDay(d.date[1]) : '', d.start ? d.start[1] : ''].filter(Boolean).join(' ');
    out.push(`Moved: ${escHtml(from)} → ${escHtml(to)}`);
  }
  if (d.stylist) out.push(`Stylist: ${arrow(d.stylist)}`);
  if (d.service) out.push(`Service: ${arrow(d.service)}`);
  if (d.end && !d.start) out.push(`Ends: ${arrow(d.end)}`);
  if (d.status) out.push(`Status: ${arrow(d.status, (s) => CHANGE_STATUS[s] || s)}`);
  if (d.customer_name) out.push(`Name: ${arrow(d.customer_name)}`);
  if (d.customer_phone && c.kind !== 'erased') out.push('Phone number changed');
  if (d.customer_email && c.kind !== 'erased') out.push('Email changed');
  if (d.notes && c.kind !== 'erased') out.push('Notes changed');
  if (d.fee) out.push(`Cancellation fee: ${arrow(d.fee, (n) => (n == null ? null : n + ' kr'))}`);
  if (d.fee_waived === true) out.push('Cancellation fee waived');
  if (d.fee_waived === false) out.push('Cancellation fee no longer waived');
  if (d.fee_settled === true) out.push('Cancellation fee settled');
  if (d.fee_settled === false) out.push('Cancellation fee marked unsettled');
  return out.length ? out : ['Changed'];
}
async function showBookingChanges(b) {
  const slot = document.getElementById('popupChanges');
  if (!slot || String(b.id).startsWith('demo-')) return;
  const { data, error } = await fetchBookingChanges({ pin: currentPin, bookingId: b.id });
  // Before migration 0064 runs the function does not exist - say nothing.
  if (error || !data || !data.length) return;
  if (!document.body.contains(slot)) return;
  const when = (ts) => new Date(ts).toLocaleString('en-GB', {
    day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Oslo',
  });
  slot.innerHTML = `<details class="popup-changes">
      <summary><i class="fa-solid fa-list-ul"></i> Changes to this appointment (${data.length})</summary>
      <ol class="chg-list">
        ${data.map((c) => `<li><span class="chg-when">${escHtml(when(c.changed_at))}</span>
          ${changeLines(c).map((l) => `<span class="chg-line">${l}</span>`).join('')}</li>`).join('')}
      </ol>
    </details>`;
}

// ── EDITING AN APPOINTMENT ──
//
// The service was previously changeable only inside Move, which needs a date
// and a time and the owner's PIN - so a stylist who simply had the service
// wrong had to "move" the booking to the time it already had, and could not
// do it without fetching the owner. Notes could not be edited at all: the
// panel has always shown them and never been able to write them.
let editTarget = null;

async function openEditModal(booking) {
  editTarget = booking;
  const modal = document.getElementById('editModal');
  if (!modal) return;
  const sel = document.getElementById('editService');
  const status = document.getElementById('editStatus');

  document.getElementById('editWho').textContent =
    `${clientName(booking.customer_name)} · ${new Date(booking.date + 'T00:00:00')
      .toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' })} `
    + `${fmtTime(booking.start_time)}`;
  status.textContent = '';
  // A save leaves the button off while the screen closes; a new edit starts fresh.
  document.getElementById('editSave').disabled = false;
  document.getElementById('editName').value = booking.customer_name || '';
  document.getElementById('editPhone').value = booking.customer_phone || '';
  document.getElementById('editNotes').value = booking.notes || '';
  document.getElementById('editClientNote').value = '';
  // What was there when it opened, so Save only writes the note if it changed.
  document.getElementById('editClientNote').dataset.original = '';
  document.getElementById('editClientNote').disabled = false;
  document.getElementById('editClientNoteMeta').textContent =
    'Shown on every future booking for this client, until someone changes it.';
  // The time as it is now. The busy list for the day only appears once
  // someone starts changing it, so a note or a name stays a short screen.
  editDateEl.value = booking.date;
  editStartEl.value = fmtTime(booking.start_time);
  editEndEl.value = fmtTime(booking.end_time);
  editLen = timeToMinutes(editEndEl.value) - timeToMinutes(editStartEl.value);
  editTimeTouched = false;
  editBusy = [];
  editLastDate = booking.date;
  document.getElementById('editAvailability').innerHTML = '';
  renderEditWhen();
  modal.style.display = 'flex';

  // Every active service, not just this stylist's. The obvious alternative -
  // admin_get_staff_services - is owner-only, and this screen is deliberately
  // open to any stylist, so asking for it would either fail for the people
  // who need it most or force an owner PIN onto a routine correction.
  //
  // staff_update_booking still refuses a service the stylist does not perform,
  // so the rule is enforced where it belongs; the dropdown just does not
  // pre-filter by it. Picking a wrong one is answered with a plain sentence
  // rather than being silently impossible.
  const list = (currentServices || []).filter((s) => s.active && !s.external_booking_url);
  sel.innerHTML = list.map((s) =>
    `<option value="${escHtml(s.id)}"${s.id === booking.service_id ? ' selected' : ''}>${escHtml(s.name)}</option>`
  ).join('');

  if (booking.customer_phone) {
    const { data, error } = await fetchClientNote({ pin: currentPin, phone: booking.customer_phone });
    const row = Array.isArray(data) ? data[0] : data;
    if (!error && row && row.note && modal.style.display !== 'none') {
      document.getElementById('editClientNote').value = row.note;
      document.getElementById('editClientNote').dataset.original = row.note;
      const when = row.updated_at
        ? new Date(row.updated_at).toLocaleDateString('en-US', { day: 'numeric', month: 'short' })
        : '';
      document.getElementById('editClientNoteMeta').textContent =
        `Last written ${[row.updated_by_name, when].filter(Boolean).join(' · ')}. Clear the box to remove it.`;
    }
  } else {
    document.getElementById('editClientNote').disabled = true;
    document.getElementById('editClientNoteMeta').textContent =
      'No phone number on this booking, so there is nothing to keep a note against.';
  }
}

function closeEditModal() {
  const modal = document.getElementById('editModal');
  if (modal) modal.style.display = 'none';
  editTarget = null;
}

// ── THE TIME, IN EDIT ── (5 December 2026)
// The day, the start and the end. Moving the start moves the end with it, so
// the length stays; changing the end makes it longer or shorter. Saved by
// staff_update_booking_time (0090), which refuses an overlap or blocked time
// for a stylist who may not overlap - the same rule as New booking, shown
// here before Save as it is there.
const editDateEl = document.getElementById('editDate');
const editStartEl = document.getElementById('editStart');
const editEndEl = document.getElementById('editEnd');
let editLen = 0;            // minutes, kept when the start moves
let editTimeTouched = false;
let editBusy = [];
let editLastDate = null;

function editTimeChanged() {
  const b = editTarget;
  if (!b || !editTimeTouched) return false;
  return editDateEl.value !== b.date
    || editStartEl.value !== fmtTime(b.start_time)
    || editEndEl.value !== fmtTime(b.end_time);
}

function renderEditWhen() {
  const hint = document.getElementById('editWhenHint');
  const s = editStartEl.value;
  const e = editEndEl.value;
  hint.classList.remove('bad');
  if (!editDateEl.value || !s || !e) { hint.textContent = 'Give the day, the start and the end.'; hint.classList.add('bad'); return; }
  const len = timeToMinutes(e) - timeToMinutes(s);
  if (len <= 0) { hint.textContent = 'The end has to be after the start.'; hint.classList.add('bad'); return; }
  const b = editTarget;
  const moved = b && (editDateEl.value !== b.date || s !== fmtTime(b.start_time));
  hint.textContent = fmtDuration(len) + (moved ? ' · the client is emailed the new time when you save.' : '');
}

async function loadEditBusy() {
  const b = editTarget;
  const date = editDateEl.value;
  const box = document.getElementById('editAvailability');
  if (!b || !date) { box.innerHTML = ''; editBusy = []; return; }
  box.innerHTML = '<p class="reschedule-availability-title">Checking availability…</p>';
  const ranges = await fetchBusyRangesFor(date, b.staff_id, b.id);
  if (editTarget !== b || editDateEl.value !== date) return; // changed meanwhile
  editBusy = ranges;
  renderBusyRangesInto(box, ranges);
  checkEditConflict();
}

function checkEditConflict() {
  const box = document.getElementById('editAvailability');
  const save = document.getElementById('editSave');
  const s = editStartEl.value;
  const e = editEndEl.value;
  // An unchanged time is never in the way of saving a note or a name.
  if (!editTimeChanged() || !s || !e) return markConflictsIn(box, [], 0, 0, save);
  return markConflictsIn(box, editBusy, timeToMinutes(s), timeToMinutes(e), save);
}

function editTimeInput(which) {
  if (!editTarget) return;
  if (which === 'start' && editStartEl.value && editLen > 0) {
    editEndEl.value = minutesToTimeStr(Math.min(timeToMinutes(editStartEl.value) + editLen, 23 * 60 + 55));
  }
  if (which === 'end' && editStartEl.value && editEndEl.value) {
    const len = timeToMinutes(editEndEl.value) - timeToMinutes(editStartEl.value);
    if (len > 0) editLen = len;
  }
  const first = !editTimeTouched;
  editTimeTouched = true;
  renderEditWhen();
  const dayChanged = editDateEl.value !== editLastDate;
  editLastDate = editDateEl.value;
  if (first || dayChanged) loadEditBusy(); else checkEditConflict();
}
editStartEl.addEventListener('input', () => editTimeInput('start'));
editEndEl.addEventListener('input', () => editTimeInput('end'));
editDateEl.addEventListener('input', () => editTimeInput('date'));
editDateEl.addEventListener('change', () => { if (editDateEl.value !== editLastDate) editTimeInput('date'); });

// A different service has a different length: the end follows it. Not
// counted as a change of time, so if nobody touches the time the database
// works the length out itself (add-ons included).
document.getElementById('editService').addEventListener('change', (e) => {
  if (!editTarget || editTimeTouched) return;
  const svc = (currentServices || []).find((s) => String(s.id) === String(e.target.value));
  if (!svc || !svc.duration_minutes || !editStartEl.value) return;
  const minutes = String(svc.id) === String(editTarget.service_id)
    ? timeToMinutes(fmtTime(editTarget.end_time)) - timeToMinutes(fmtTime(editTarget.start_time))
    : Number(svc.duration_minutes);
  editLen = minutes;
  editEndEl.value = minutesToTimeStr(Math.min(timeToMinutes(editStartEl.value) + minutes, 23 * 60 + 55));
  renderEditWhen();
});

// ── FEES WAITING FOR A DECISION ──
//
// The fee was always manual, but only by omission: cancelling wrote a number
// into cancellation_fee and stopped, and 0012's whole invoice system was
// never connected to anything. So a late cancellation produced an amount
// nobody saw and nothing acted on - neither charged nor forgiven, just lost.
//
// This is the screen where someone decides. Charging is a press, not a
// default, because the salon does not want to bill everyone: a regular whose
// child was ill and a stranger on her third late cancellation are the same
// row in the database and completely different situations, and only a person
// can tell them apart.
let feesView = 'pending';

function feeRowHtml(r, canWaive) {
  const isNoShow = r.reason === 'no_show';
  const when = new Date(r.appointment_date + 'T00:00:00')
    .toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' });
  // "No warning at all" rather than 0 hours: a no-show is an absence, not a
  // measurement, and a 0.0 would read as though someone had timed it.
  const notice = isNoShow
    ? 'Did not turn up'
    : `Cancelled ${Math.round(Number(r.hours_notice))}h before`;

  const amount = r.invoice_amount != null ? r.invoice_amount : r.cancellation_fee;
  const money_ = amount != null ? money(amount) : null;

  let state = '';
  if (r.fee_waived) state = '<span class="ext-deposit paid">Not charged</span>';
  else if (r.fee_settled) state = '<span class="ext-deposit paid"><i class="fa-solid fa-circle-check"></i> Charged in Hano</span>';
  else if (r.invoice_id) {
    state = r.invoice_status === 'paid'
      ? '<span class="ext-deposit paid"><i class="fa-solid fa-circle-check"></i> Paid</span>'
      : (r.invoice_sent_at
        ? '<span class="ext-deposit unpaid">Invoiced, unpaid</span>'
        : '<span class="ext-deposit unpaid">Invoice made, not sent</span>');
  }

  // The fee itself is charged in Hano (an invoice there, or added to her next
  // visit) - since 2 December 2026 this system sends no invoices. Here it is
  // only recorded once that has been done, or written off.
  let actions = '';
  if (feesView === 'pending') {
    actions = `<div class="owner-booking-actions" style="margin-top:0.5rem;">
      <button type="button" class="owner-action-btn confirm" data-fee-settle="${escHtml(r.booking_id)}">
        <i class="fa-solid fa-circle-check"></i> Charged in Hano</button>
      ${canWaive
        ? `<button type="button" class="owner-action-btn" data-fee-waive="${escHtml(r.booking_id)}">Don't charge</button>`
        : '<span class="block-field-hint">Only the owner can write a fee off.</span>'}
    </div>`;
  }

  return `<div class="fees-row" data-fee-row="${escHtml(r.booking_id)}">
    <div class="owner-booking-title">${escHtml(clientName(r.customer_name))}</div>
    <div class="owner-booking-meta">${escHtml(r.service_name)} · ${escHtml(r.staff_name || '')} · ${when} ${fmtTime(r.start_time)}</div>
    <div class="owner-booking-meta"><strong>${notice}</strong>${money_ ? ' · ' + escHtml(money_) : ''}${
      r.fee_is_estimate && money_ ? ' <em>(from-price, so this is approximate)</em>' : ''}</div>
    ${!money_ && feesView === 'pending'
      ? '<div class="owner-booking-meta"><em>This service has no fixed price, so there is nothing to work the fee out from - name the amount.</em></div>'
      : ''}
    ${state ? `<div class="owner-booking-meta" style="margin-top:0.3rem;">${state}</div>` : ''}
    ${actions}
    <div class="block-status" data-fee-status="${escHtml(r.booking_id)}"></div>
  </div>`;
}

async function refreshFees() {
  const list = document.getElementById('feesList');
  const intro = document.getElementById('feesIntro');
  list.innerHTML = '<p class="owner-booking-meta">Loading…</p>';
  intro.textContent = feesView === 'pending'
    ? 'Nobody is charged automatically. To charge one, do it in Hano, then press "Charged in Hano" here.'
    : 'Fees charged in Hano, invoiced earlier, or written off.';

  const { data, error } = await fetchFeeDecisions({ pin: currentPin, view: feesView });
  if (error) {
    list.innerHTML = `<p class="req-mail-warn">Could not load these: ${escHtml(error.message)}</p>`;
    return;
  }
  const rows = data || [];
  if (!rows.length) {
    list.innerHTML = feesView === 'pending'
      ? '<p class="owner-booking-meta">Nothing waiting. Every late cancellation and no-show has been dealt with.</p>'
      : '<p class="owner-booking-meta">Nothing decided yet.</p>';
  } else {
    list.innerHTML = rows.map((r) => feeRowHtml(r, isOwnerMode)).join('');
  }
  wireFeeButtons(list, rows);

  const tabBadge = document.getElementById('feesTabBadge');
  if (tabBadge && feesView === 'pending') {
    tabBadge.hidden = rows.length === 0;
    tabBadge.textContent = rows.length || '';
  }
}

function wireFeeButtons(root, rows) {
  const byId = (id) => rows.find((r) => r.booking_id === id);

  // Charged in Hano: recorded here so the fee stops asking for a decision.
  root.querySelectorAll('[data-fee-settle]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const id = btn.dataset.feeSettle;
      if (!byId(id)) return;
      const status = root.querySelector(`[data-fee-status="${id}"]`);
      root.querySelectorAll('button').forEach((b) => (b.disabled = true));
      status.textContent = 'Saving…';
      status.style.color = 'var(--sched-text-muted)';
      const { error } = await settleCancellationFee({ pin: currentPin, bookingId: id });
      if (error) {
        status.textContent = 'Could not save: ' + error.message;
        status.style.color = '#dc2626';
        root.querySelectorAll('button').forEach((b) => (b.disabled = false));
        return;
      }
      status.textContent = '✓ Marked as charged in Hano.';
      status.style.color = '#059669';
      setTimeout(() => { refreshFees(); refreshFeesBadge(); }, 900);
    });
  });

  root.querySelectorAll('[data-fee-waive]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const id = btn.dataset.feeWaive;
      const status = root.querySelector(`[data-fee-status="${id}"]`);
      root.querySelectorAll('button').forEach((b) => (b.disabled = true));
      const { error } = await waiveCancellationFee({ pin: currentPin, bookingId: id });
      if (error) {
        status.textContent = 'Could not write it off: ' + error.message;
        status.style.color = '#dc2626';
        root.querySelectorAll('button').forEach((b) => (b.disabled = false));
        return;
      }
      status.textContent = '✓ Not charged.';
      status.style.color = '#059669';
      setTimeout(() => { refreshFees(); refreshFeesBadge(); }, 900);
    });
  });
}

async function refreshFeesBadge() {
  const badge = document.getElementById('feesBadge');
  if (!badge || !currentPin) return;
  const { data, error } = await fetchFeeDecisionsCount({ pin: currentPin });
  const n = error ? 0 : Number(data || 0);
  badge.hidden = !n;
  badge.textContent = n || '';
  setAlertWhy('fees', !n ? '' : `${n} cancellation fee${n === 1 ? '' : 's'} to decide`);
}

function openFeesModal() {
  document.getElementById('feesModal').style.display = 'flex';
  switchFeesTab('pending');
}
function closeFeesModal() { document.getElementById('feesModal').style.display = 'none'; }
function switchFeesTab(tab) {
  feesView = tab;
  document.getElementById('feesToggle').querySelectorAll('[data-fees-tab]').forEach((b) => {
    b.classList.toggle('active', b.dataset.feesTab === tab);
  });
  refreshFees();
}

// ── CANCELLING FROM THE PANEL ──
//
// Until 0049 the only way to cancel was cancel_my_booking, which needs the
// client's own email and phone as proof - fine for her cancelling on the
// website, useless for the person at the desk with her on the phone. So a
// cancellation meant editing the database by hand, or leaving a dead
// appointment sitting on the calendar holding a slot that could be sold.
//
// The fee is fetched and shown before the button that charges it, rather
// than being worked out here: the notice hours and the percentage live in app_settings
// and can be changed, and a second copy of that arithmetic in the panel
// would be the copy that goes stale. It also means the figure on screen is
// the figure the database will write.
let cancelTarget = null;

async function openCancelModal(booking) {
  cancelTarget = booking;
  const modal = document.getElementById('cancelModal');
  if (!modal) return;
  const notice = document.getElementById('cancelNotice');
  const feeBox = document.getElementById('cancelFeeBox');
  const waive = document.getElementById('cancelWaive');
  const notify = document.getElementById('cancelNotify');
  const confirm = document.getElementById('cancelConfirm');

  document.getElementById('cancelWho').textContent =
    `${clientName(booking.customer_name)} · ${booking.service_name} · `
    + `${new Date(booking.date + 'T00:00:00').toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' })} `
    + fmtTime(booking.start_time);
  document.getElementById('cancelStatus').textContent = '';
  // Both always start from the safe answer: charging is a decision someone
  // made, and telling her is the courtesy unless someone decides otherwise.
  waive.checked = false;
  notify.checked = true;
  // "We cancelled" is the common case from this screen and matches what the
  // function does with no answer at all, so an untouched dialog behaves the
  // way it reads.
  document.getElementById('cancelWhoCancelled').value = 'salon';
  feeBox.hidden = true;
  notice.className = 'cancel-notice';
  notice.textContent = 'Checking the cancellation policy…';
  confirm.disabled = true;
  modal.style.display = 'flex';

  const { data, error } = await staffCancellationQuote({ pin: currentPin, bookingId: booking.id });
  if (modal.style.display === 'none' || cancelTarget !== booking) return; // closed while we waited
  const q = Array.isArray(data) ? data[0] : data;
  if (error || !q) {
    // No quote means no honest figure to show, so the fee is not guessed at.
    // Cancelling is still allowed - the database works the fee out itself and
    // is the authority on it either way.
    notice.textContent = error
      ? `Could not check the cancellation policy (${error.message}). You can still cancel; the fee will be worked out and recorded automatically.`
      : 'Could not check the cancellation policy. You can still cancel; the fee will be worked out and recorded automatically.';
    confirm.disabled = false;
    return;
  }

  if (q.already_closed) {
    notice.textContent = 'This appointment is already cancelled or completed.';
    confirm.disabled = true;
    return;
  }

  const hours = Number(q.hours_notice);
  const notMuch = Number(q.notice_hours);
  const when = hours < 0
    ? `That appointment was ${Math.abs(Math.round(hours))} hours ago.`
    : `That is ${Math.round(hours)} hours' notice.`;

  if (!q.is_late) {
    notice.className = 'cancel-notice';
    notice.textContent = `${when} The policy asks for ${notMuch}, so there is no cancellation fee.`;
    feeBox.hidden = true;
  } else {
    notice.className = 'cancel-notice late';
    const feeHint = document.getElementById('cancelWaiveHint');
    if (q.fee == null) {
      notice.innerHTML = `${escHtml(when)} The policy asks for <strong>${notMuch}</strong>, so this counts as a late cancellation.`
        + ` This service has no fixed price, so there is nothing to work the fee out from - it is recorded as late and you settle the amount with the client.`;
      feeHint.textContent = 'Nothing is invoiced automatically either way; this only records the decision.';
    } else {
      notice.innerHTML = `${escHtml(when)} The policy asks for <strong>${notMuch}</strong>, so a late-cancellation fee of `
        + `<strong>${escHtml(money(q.fee))}</strong> applies${q.fee_is_estimate ? ' (approximate - this booking has a "from" price)' : ''}.`;
      feeHint.textContent = 'The fee is still recorded either way, marked as waived, so it shows in the late-cancellation report.';
    }
    feeBox.hidden = false;
  }
  confirm.disabled = false;
}

function closeCancelModal() {
  const modal = document.getElementById('cancelModal');
  if (modal) modal.style.display = 'none';
  cancelTarget = null;
}

// ── COMPLETE BOOKING MODAL ──
// No amount since 2 December 2026: the payment is taken in Hano, so marking a
// visit done here is only that.
let completeBookingTarget = null;
function openCompleteModal(booking) {
  completeBookingTarget = booking;
  const addonPart = booking.addons ? ` + ${booking.addons}` : '';
  completeSub.textContent = `${clientName(booking.customer_name)} - ${booking.service_name}${addonPart}`;
  completeStatus.textContent = '';
  completeModal.style.display = 'flex';
  btnSaveComplete.focus();
}

function closeCompleteModal() { completeModal.style.display = 'none'; completeBookingTarget = null; }
completeClose.addEventListener('click', closeCompleteModal);
completeModal.addEventListener('click', (e) => { if (e.target === completeModal) closeCompleteModal(); });
btnSaveComplete.addEventListener('click', async () => {
  if (!completeBookingTarget) return;
  completeStatus.textContent = 'Saving…'; completeStatus.style.color = 'var(--sched-text-muted)';
  const { error } = await completeBookingStaff({ pin: currentPin, bookingId: completeBookingTarget.id });
  if (error) { completeStatus.textContent = 'Error: ' + error.message; completeStatus.style.color = '#dc2626'; return; }
  closeCompleteModal();
  toast('✓ Completed');
  switchOwnerTab(ownerActiveTab);
  refreshGridInBackground();
});

// ── ADD BOOKING MODAL ── (manual entry — Owner Panel Bookings tab's "Add Booking")
let addBkBusyRanges = [];
const addBkDatePicker = wireOwnerDatePicker({
  btnId: 'btnAddBkDatePick', labelId: 'addBkDateLabel', popoverId: 'addBkCalendarPopover',
  prevId: 'addBkCalPrev', nextId: 'addBkCalNext', monthLabelId: 'addBkCalMonthLabel', gridId: 'addBkCalGrid',
  placeholder: 'Pick a date', onSelect: () => loadAddBookingAvailability(),
});
async function loadAddBookingAvailability() {
  const date = addBkDatePicker.value;
  const staffId = addBkStaff.value;
  if (!date || !staffId) { addBkAvailability.innerHTML = ''; addBkBusyRanges = []; checkAddBookingConflict(); return; }
  addBkAvailability.innerHTML = '<p class="reschedule-availability-title">Checking availability…</p>';
  addBkBusyRanges = await fetchBusyRangesFor(date, staffId, null);
  renderBusyRangesInto(addBkAvailability, addBkBusyRanges);
  checkAddBookingConflict();
}
function checkAddBookingConflict() {
  const r = addBkRange();
  if (!r || r.end <= r.start) return markConflictsIn(addBkAvailability, [], 0, 0, btnSaveAddBooking, { neverBlock: true });
  return markConflictsIn(addBkAvailability, addBkBusyRanges, r.start, r.end, btnSaveAddBooking, { neverBlock: true });
}

// ── THE END, SO THE LENGTH CAN BE ANYTHING ── (asked 8 December 2026)
// The end follows the service (and its add-ons) until it is changed by hand.
// After that, moving the start keeps the length, as in Edit.
const addBkEnd = document.getElementById('addBkEnd');
const addBkLenHint = document.getElementById('addBkLenHint');
let addBkEndTouched = false;
let addBkLen = null;

const addBkServiceObj = () => addBkServicesSource.find((s) => String(s.id) === String(addBkService.value));
function addBkRange() {
  if (!addBkTime.value || !addBkEnd.value) return null;
  return { start: timeToMinutes(addBkTime.value), end: timeToMinutes(addBkEnd.value) };
}
function setAddBkEnd(minutes) {
  addBkEnd.value = minutesToTimeStr(Math.min(minutes, 23 * 60 + 55));
}
function addBkEndFromService() {
  if (addBkEndTouched) { renderAddBkLen(); return; }
  const svc = addBkServiceObj();
  if (svc && addBkTime.value) setAddBkEnd(timeToMinutes(addBkTime.value) + addBkMinutes(svc));
  else addBkEnd.value = '';
  renderAddBkLen();
}
function renderAddBkLen() {
  const r = addBkRange();
  addBkLenHint.classList.remove('bad');
  if (!r) { addBkLenHint.textContent = ''; return; }
  if (r.end <= r.start) {
    addBkLenHint.textContent = 'The end has to be after the start.';
    addBkLenHint.classList.add('bad');
    return;
  }
  const svc = addBkServiceObj();
  const usual = svc ? addBkMinutes(svc) : null;
  addBkLenHint.textContent = fmtDuration(r.end - r.start)
    + (usual && usual !== r.end - r.start ? ` · the service on its own is ${fmtDuration(usual)}` : '');
}
addBkTime.addEventListener('input', () => {
  if (addBkEndTouched && addBkLen && addBkTime.value) setAddBkEnd(timeToMinutes(addBkTime.value) + addBkLen);
  addBkEndFromService();
  checkAddBookingConflict();
});
addBkEnd.addEventListener('input', () => {
  addBkEndTouched = true;
  const r = addBkRange();
  addBkLen = r && r.end > r.start ? r.end - r.start : addBkLen;
  renderAddBkLen();
  checkAddBookingConflict();
});
// How long the booking will be, the way the database works it out: longer with
// any add-on (a root touch-up goes from 90 to 120 minutes), and longer still
// with extensions (four hours).
function addBkMinutes(service) {
  if (!service) return 0;
  let minutes = service.duration_minutes;
  if (!addBkAddonIds.size) return minutes;
  if (service.duration_with_addons_minutes) minutes = service.duration_with_addons_minutes;
  const chosen = [...serviceAddonsByService.values()].flat().filter((a) => addBkAddonIds.has(String(a.id)));
  if (chosen.some((a) => a.exclusive_group === 'extensions') && service.duration_with_extensions_minutes) {
    minutes = service.duration_with_extensions_minutes;
  }
  return minutes;
}

// ── ADD-ONS IN THE NEW BOOKING FORM ──
// The service's add-ons as buttons under it: tap to add, tap again to take it
// off. Same list the booking page offers (service_addons), fetched once.
// Two of the same kind (Extensions 50g / 100-150g) are a choice, so picking
// one takes the other off. Bridal and updos have none; the database refuses
// add-ons there and anything the service does not offer.
const addBkAddonsField = document.getElementById('addBkAddonsField');
const addBkAddonsEl = document.getElementById('addBkAddons');
const addBkAddonIds = new Set();
let serviceAddonsPromise = null;
let serviceAddonsByService = new Map(); // service id -> [addon]

function loadServiceAddonsOnce() {
  if (!serviceAddonsPromise) {
    serviceAddonsPromise = fetchServiceAddons().then(({ data, error }) => {
      if (error) throw error;
      const map = new Map();
      (data || []).forEach((r) => {
        if (!r.addon || r.addon.active === false) return;
        const key = String(r.service_id);
        if (!map.has(key)) map.set(key, []);
        map.get(key).push(r.addon);
      });
      serviceAddonsByService = map;
    }).catch((e) => { serviceAddonsPromise = null; throw e; });
  }
  return serviceAddonsPromise;
}

function addonPriceLabel(a) {
  if (a.price_on_consultation) return 'price on consultation';
  const n = Number(a.price);
  if (!n) return '';
  return `${a.price_is_from ? 'from ' : '+'}${n.toLocaleString('nb-NO')} kr`;
}

function renderAddBkAddons() {
  const service = addBkServicesSource.find((s) => String(s.id) === String(addBkService.value));
  const list = service && !['Bridal', 'Special Occasions'].includes(service.category)
    ? (serviceAddonsByService.get(String(service.id)) || []) : [];
  // Anything chosen that this service does not have is dropped.
  [...addBkAddonIds].forEach((id) => { if (!list.some((a) => String(a.id) === id)) addBkAddonIds.delete(id); });
  addBkAddonsField.hidden = !list.length;
  addBkAddonsEl.innerHTML = list.map((a) => {
    const on = addBkAddonIds.has(String(a.id));
    const price = addonPriceLabel(a);
    return `<button type="button" class="addbk-addon${on ? ' is-on' : ''}" data-addon="${escHtml(String(a.id))}" aria-pressed="${on}">
      <i class="fa-solid ${on ? 'fa-check' : 'fa-plus'}"></i>${escHtml(a.name)}${price ? ` <span class="addbk-addon-price">${escHtml(price)}</span>` : ''}
    </button>`;
  }).join('') + (addBkAddonIds.size && service && addBkMinutes(service) !== service.duration_minutes
    ? `<div class="addbk-addons-note">With the add-on${addBkAddonIds.size > 1 ? 's' : ''} this booking is ${addBkMinutes(service)} minutes.</div>` : '');
}

async function refreshAddBkAddons() {
  if (!serviceAddonsByService.size) {
    try { await loadServiceAddonsOnce(); } catch { addBkAddonsField.hidden = true; return; }
  }
  renderAddBkAddons();
  // Add-ons chosen up front (an extensions order) make it longer.
  addBkEndFromService();
  checkAddBookingConflict();
}

addBkAddonsEl.addEventListener('click', (e) => {
  const btn = e.target.closest('[data-addon]');
  if (!btn) return;
  const id = btn.dataset.addon;
  if (addBkAddonIds.has(id)) {
    addBkAddonIds.delete(id);
  } else {
    const all = [...serviceAddonsByService.values()].flat();
    const picked = all.find((a) => String(a.id) === id);
    // One of a kind: picking 100-150g extensions takes 50g off, and so on.
    if (picked && picked.exclusive_group) {
      all.filter((a) => a.exclusive_group === picked.exclusive_group).forEach((a) => addBkAddonIds.delete(String(a.id)));
    }
    addBkAddonIds.add(id);
  }
  renderAddBkAddons();
  addBkEndFromService();
  checkAddBookingConflict();
});
// currentServices (used elsewhere for the main schedule grid) is sometimes
// the abbreviated fallback list with no duration_minutes — fall back to the
// Owner Panel's full fallback set so the conflict check always has a real
// duration to work with, online or off.
let addBkServicesSource = FALLBACK_SERVICES_ADMIN;
// The extensions order this booking is the appointment for, when it was opened
// from one: the booking is tied to that order once it is saved.
let addBkOrderId = null;
// The waiting-list entry this booking was opened from: taken off the list once saved.
let addBkWaitlistId = null;
const addBookingTitle = document.getElementById('addBookingTitle');

// ── CLIENTS ALREADY IN THE SYSTEM ── (asked 8 December 2026)
// Typing a name, phone number or email that is already on an appointment
// lists those clients under the fields; one tap fills in all three, so a
// regular is not typed in again (and not saved with a new spelling).
const addBkSuggest = document.getElementById('addBkSuggest');
const clientSearchCache = new Map();
let clientSuggestTimer = null;
let clientSuggestSeq = 0;
let clientSuggestRows = [];

function hideClientSuggest() {
  clearTimeout(clientSuggestTimer);
  clientSuggestSeq++;
  if (addBkSuggest) { addBkSuggest.hidden = true; addBkSuggest.innerHTML = ''; }
}
const phoneDigits = (p) => String(p || '').replace(/\D/g, '').slice(-8);

async function suggestClients(query) {
  const seq = ++clientSuggestSeq;
  let rows = clientSearchCache.get(query);
  if (!rows) {
    const { data, error } = await searchStaffBookings({ pin: currentPin, query });
    if (error) return;
    rows = data || [];
    clientSearchCache.set(query, rows);
  }
  if (seq !== clientSuggestSeq || addBookingModal.style.display === 'none') return;
  // One line per client - the newest appointment first, so it carries her
  // latest phone number and email.
  const byClient = new Map();
  rows.forEach((r) => {
    const key = phoneDigits(r.customer_phone) || String(r.customer_email || '').toLowerCase() || String(r.customer_name || '').toLowerCase();
    if (key && !byClient.has(key)) byClient.set(key, r);
  });
  // Nothing to offer once she is filled in exactly.
  const typed = { name: addBkName.value.trim().toLowerCase(), phone: phoneDigits(addBkPhone.value), email: addBkEmail.value.trim().toLowerCase() };
  clientSuggestRows = [...byClient.values()].filter((r) => !(
    String(r.customer_name || '').toLowerCase() === typed.name
    && phoneDigits(r.customer_phone) === typed.phone
    && String(r.customer_email || '').toLowerCase() === typed.email)).slice(0, 6);
  if (!clientSuggestRows.length) { addBkSuggest.hidden = true; addBkSuggest.innerHTML = ''; return; }
  addBkSuggest.innerHTML = `<div class="addbk-suggest-title">Already in the system - tap to fill in</div>` + clientSuggestRows.map((r, i) => {
    const last = r.date ? new Date(r.date + 'T00:00:00').toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }) : '';
    return `<button type="button" class="addbk-suggest-row" data-i="${i}">
      <span class="addbk-suggest-name">${escHtml(r.customer_name || '')}</span>
      <span class="addbk-suggest-contact">${escHtml([r.customer_phone, r.customer_email].filter(Boolean).join(' · '))}</span>
      ${last ? `<span class="addbk-suggest-last">Last: ${escHtml(last)}${r.service_name ? ' · ' + escHtml(r.service_name) : ''}</span>` : ''}
    </button>`;
  }).join('');
  addBkSuggest.hidden = false;
}

function onClientFieldInput(e) {
  clearTimeout(clientSuggestTimer);
  const raw = e.target.value.trim();
  let query = raw;
  if (e.target === addBkPhone) {
    query = phoneDigits(raw);
    if (query.length < 3) { hideClientSuggest(); return; }
  } else if (raw.length < 2) { hideClientSuggest(); return; }
  clientSuggestTimer = setTimeout(() => suggestClients(query), 250);
}
[addBkName, addBkPhone, addBkEmail].forEach((el) => el.addEventListener('input', onClientFieldInput));
addBkSuggest.addEventListener('mousedown', (e) => e.preventDefault()); // keep the field focused until the tap lands
addBkSuggest.addEventListener('click', (e) => {
  const row = e.target.closest('[data-i]');
  if (!row) return;
  const r = clientSuggestRows[Number(row.dataset.i)];
  if (!r) return;
  addBkName.value = r.customer_name || '';
  addBkPhone.value = r.customer_phone || '';
  addBkEmail.value = r.customer_email || '';
  [addBkPhone, addBkEmail].forEach((el) => fieldHint(el, null));
  hideClientSuggest();
});
addBookingModal.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !addBkSuggest.hidden) { e.stopPropagation(); hideClientSuggest(); } });
// Tapping anywhere else in the form puts the list away.
addBookingModal.addEventListener('focusin', (e) => {
  if (![addBkName, addBkPhone, addBkEmail].includes(e.target)) hideClientSuggest();
});
// prefill lets clicking an empty grid slot open this pre-populated with that
// slot's stylist/date/time, instead of always starting blank. An extensions
// order fills in the client, the service and a note as well.
function openAddBookingModal(prefill) {
  prefill = prefill || {};
  addBkOrderId = prefill.orderId || null;
  if (addBookingTitle) addBookingTitle.textContent = addBkOrderId ? 'Book the appointment' : 'New booking';
  addBkName.value = prefill.name || ''; addBkPhone.value = prefill.phone || '';
  addBkEmail.value = prefill.email || ''; addBkNotes.value = prefill.notes || '';
  addBkNotify.checked = true;
  addBkRemind.checked = true;
  addBkTime.value = prefill.time || '';
  addBkEndTouched = false;
  addBkLen = null;
  addBkWaitlistId = prefill.waitlistId || null;
  hideClientSuggest();
  if (prefill.date) addBkDatePicker.setValue(prefill.date); else addBkDatePicker.clear();
  addBkAvailability.innerHTML = '';
  addBkStatus.textContent = '';
  addBkServicesSource = currentServices[0]?.duration_minutes != null ? currentServices : FALLBACK_SERVICES_ADMIN;
  addBkService.innerHTML = addBkServicesSource.map((s) => `<option value="${s.id}">${s.name}</option>`).join('');
  if (prefill.serviceId && addBkServicesSource.some((s) => s.id === prefill.serviceId)) addBkService.value = prefill.serviceId;
  addBkStaff.innerHTML = currentStaff.map((s) => `<option value="${s.id}"${s.id === prefill.staffId ? ' selected' : ''}>${s.name}</option>`).join('');
  addBkAddonIds.clear();
  (prefill.addonIds || []).forEach((id) => addBkAddonIds.add(String(id)));
  renderAddBkAddons();
  refreshAddBkAddons();
  addBkEndFromService();
  addBookingModal.style.display = 'flex';
  if (prefill.date) loadAddBookingAvailability();
}
function closeAddBookingModal() { addBookingModal.style.display = 'none'; hideClientSuggest(); }
addBookingClose.addEventListener('click', closeAddBookingModal);
addBookingModal.addEventListener('click', (e) => { if (e.target === addBookingModal) closeAddBookingModal(); });
addBkStaff.addEventListener('change', loadAddBookingAvailability);
addBkService.addEventListener('change', () => {
  addBkAddonIds.clear();
  renderAddBkAddons();
  addBkEndFromService();
  checkAddBookingConflict();
});
// Addresses kept after a "did you mean", so staff are asked once.
const keptContactEmails = new Set();
[addBkPhone, addBkEmail].forEach((el) => el && el.addEventListener('input', () => fieldHint(el, null)));
addBkPhone.addEventListener('focus', preloadPhoneCheck, { once: true });
// The email is looked up when the field is left, not when Save is pressed.
addBkEmail.addEventListener('blur', () => prewarmEmail(addBkEmail.value));
// One save at a time: a second tap while the first is on its way would
// otherwise book the client twice.
let addBkSaving = false;
btnSaveAddBooking.addEventListener('click', async () => {
  if (addBkSaving) return;
  addBkSaving = true;
  btnSaveAddBooking.disabled = true;
  try { await saveAddBooking(); } finally { addBkSaving = false; btnSaveAddBooking.disabled = false; }
});
async function saveAddBooking() {
  const name = addBkName.value.trim();
  let phone = addBkPhone.value.trim();
  let email = addBkEmail.value.trim();
  const date = addBkDatePicker.value;
  const time = addBkTime.value;
  const end = addBkEnd.value;
  // Name, phone and email can all be left empty (asked 19 December 2026, 0112):
  // with no email nothing is emailed, and Hano gets the client as "Kunde".
  if (!date || !time || !end) {
    addBkStatus.textContent = 'Give the day, the start and the end.';
    addBkStatus.style.color = '#dc2626';
    return;
  }
  if (timeToMinutes(end) <= timeToMinutes(time)) {
    addBkStatus.textContent = 'The end has to be after the start.';
    addBkStatus.style.color = '#dc2626';
    return;
  }
  // Whatever is typed must be a real mobile number and email, as on the
  // booking page (js/contact-check.js); an empty box is fine.
  if (phone || email) {
    addBkStatus.textContent = 'Checking the phone number and email…';
    addBkStatus.style.color = 'var(--sched-text-muted)';
    const contact = await checkContactFields({
      phoneInput: phone ? addBkPhone : null, emailInput: addBkEmail, emailRequired: false, lang: 'en',
      confirmed: keptContactEmails, retry: () => btnSaveAddBooking.click(),
    });
    if (!contact) {
      addBkStatus.textContent = 'Check the phone number and email (see the note under the field).';
      addBkStatus.style.color = '#dc2626';
      return;
    }
    phone = contact.phone || '';
    email = contact.email || '';
  }
  fieldHint(addBkPhone, null);
  fieldHint(addBkEmail, null);
  addBkStatus.textContent = 'Saving…'; addBkStatus.style.color = 'var(--sched-text-muted)';
  // Typed in by the salon, so none of the website's booking rules apply - any
  // day, time and length (asked 8 December 2026, 0091). The one thing asked
  // first is an overlap with the same stylist; staff can still save it.
  const args = {
    p_pin: currentPin, p_service_id: addBkService.value, p_staff_id: addBkStaff.value,
    p_date: date, p_start: time, p_end: end,
    p_customer_name: name, p_customer_email: email, p_customer_phone: phone,
    p_notes: addBkNotes.value.trim() || null, p_addon_ids: addBkAddonIds.size ? [...addBkAddonIds] : null,
    p_confirmation: addBkNotify.checked, p_reminder: addBkRemind.checked, p_force: false,
  };
  let { data, error } = await supabase.rpc('staff_book_manual', args);
  if (error && /^OVERLAP:/.test(error.message || '')) {
    const what = error.message.replace(/^OVERLAP:\s*/, '').split('; ').map((s) => '  ' + s).join('\n');
    if (!window.confirm(`This overlaps:\n${what}\n\nBook it anyway?`)) {
      addBkStatus.textContent = 'Not saved - change the time, or save again to book it anyway.';
      addBkStatus.style.color = 'var(--sched-text-muted)';
      return;
    }
    ({ data, error } = await supabase.rpc('staff_book_manual', { ...args, p_force: true }));
  }
  if (error && (error.code === 'PGRST202' || /could not find the function/i.test(error.message || ''))) {
    // 0091 has not been run yet: the old way, which still follows the
    // booking rules and the service's own length.
    const svc = addBkServiceObj();
    if (svc && timeToMinutes(end) - timeToMinutes(time) !== addBkMinutes(svc)) {
      addBkStatus.textContent = 'Changing the length needs a database update (0091) that has not been run yet.';
      addBkStatus.style.color = '#dc2626';
      return;
    }
    ({ data, error } = await staffBookAppointment({
      pin: currentPin,
      serviceId: addBkService.value, staffId: addBkStaff.value, date, startTime: time,
      name, email, phone, notes: addBkNotes.value.trim(), notify: addBkNotify.checked, remind: addBkRemind.checked,
      addonIds: [...addBkAddonIds],
    }));
  }
  if (error) { addBkStatus.textContent = 'Error: ' + error.message; addBkStatus.style.color = '#dc2626'; return; }

  const bookingId = Array.isArray(data) ? data[0]?.id : data?.id;

  // Booked from the waiting list: she comes off it, and if she already had a
  // later appointment for this service, the panel offers to cancel that one
  // (0106) - the new one replaces it.
  if (addBkWaitlistId) {
    const wl = addBkWaitlistId;
    addBkWaitlistId = null;
    supabase.rpc('staff_waitlist_remove', { p_pin: currentPin, p_id: wl, p_reason: 'booked in the panel' })
      .then(() => refreshWaitlist({ quiet: true }), () => {});
    if (bookingId) offerWaitlistSwap(wl, bookingId, name);
  }

  // Closed the moment the database says yes; everything after happens behind it.
  const forOrder = addBkOrderId;
  addBkStatus.textContent = '';
  closeAddBookingModal();
  toast('✓ Booked');
  // An appointment booked from an order is tied to it, so the order list shows it
  // beside her name. If this fails the list still finds it by her phone
  // number and the extensions service.
  if (forOrder) {
    (bookingId ? linkExtensionBooking({ pin: currentPin, orderId: forOrder, bookingId }).catch(() => {}) : Promise.resolve())
      .then(() => {
        if (extModal.style.display !== 'none') refreshExtensions(extQuery());
        refreshExtBadge();
      });
  }
  if (ownerPanelModal.style.display !== 'none') switchOwnerTab(ownerActiveTab);
  // Onto the schedule now. It used to wait for the next half-minute poll, so
  // a booking made by tapping the grid seemed not to have been saved.
  refreshGridInBackground();
}

// After "Book" on the waiting list (0106): she had a later appointment for the
// same service? Ask, then cancel it - no fee, she gets the usual email. Before
// 0106 is run the question is simply not asked.
async function offerWaitlistSwap(entryId, newBookingId, name) {
  const args = { p_pin: currentPin, p_entry_id: entryId, p_new_booking_id: newBookingId };
  const { data, error } = await supabase.rpc('staff_waitlist_swap', { ...args, p_apply: false });
  const r = !error && Array.isArray(data) ? data[0] : null;
  if (!r) return;
  const day = new Date(r.old_date + 'T00:00:00').toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' });
  const what = `${r.old_service}${r.old_staff ? ' with ' + r.old_staff : ''} on ${day} at ${String(r.old_start).slice(0, 5)}`;
  if (!window.confirm(`${name} also has ${what}.\n\nCancel that one? The appointment you just booked replaces it (no fee, and they get the usual cancellation email).`)) return;
  const res = await supabase.rpc('staff_waitlist_swap', { ...args, p_apply: true });
  if (res.error) { toast('Could not cancel the old appointment: ' + res.error.message, 'bad'); return; }
  toast('✓ Old appointment cancelled');
  refreshGridInBackground();
}

// ── NEW BOOKING, FROM THE TOP BAR ──
// The stylist is the column being looked at when only one is shown, otherwise
// whoever is signed in on this device - most often the one who took the call.
// The day is the day on screen, unless that day is already over.
document.getElementById('btnNewBooking').addEventListener('click', (e) => {
  e.stopPropagation();
  closeMoreMenu();
  const who = staffFilter !== 'all' ? staffFilter : currentActorStaffId;
  openAddBookingModal({
    staffId: currentStaff.some((st) => st.id === who) ? who : undefined,
    date: selectedDate && selectedDate >= todayStr() ? selectedDate : todayStr(),
  });
});

// ── SERVICE COLORS MODAL ──
function renderColorsList() {
  colorsList.innerHTML = currentServices.map((s) => `
    <div class="colors-row">
      <div class="colors-row-name">${s.name}<span class="colors-row-cat">${s.category || ''}</span></div>
      <span class="colors-row-saved" id="saved-${s.id}">Saved</span>
      <input type="color" value="${s.color || '#9a9aa2'}" data-id="${s.id}" />
    </div>
  `).join('');
  colorsList.querySelectorAll('input[type="color"]').forEach((input) => {
    input.addEventListener('change', async () => {
      const serviceId = input.dataset.id;
      const color = input.value;
      const { error } = await updateServiceColor({ pin: currentPin, serviceId, color });
      // Reflect immediately regardless of RPC outcome (offline preview still works).
      const svc = currentServices.find((s) => s.id === serviceId);
      if (svc) svc.color = color;
      currentBookings.forEach((b) => { if (b.service_name === svc?.name) b.service_color = color; });
      if (historyBookings) historyBookings.forEach((b) => { if (b.service_name === svc?.name) b.service_color = color; });
      const savedTag = document.getElementById(`saved-${serviceId}`);
      if (savedTag) { savedTag.classList.add('visible'); setTimeout(() => savedTag.classList.remove('visible'), 1200); }
      if (viewMode === 'upcoming') renderGrid(); else renderHistory();
    });
  });
}
function openColorsModal() { renderColorsList(); colorsModal.style.display = 'flex'; }
function closeColorsModal() { colorsModal.style.display = 'none'; }
btnServiceColors.addEventListener('click', openColorsModal);
colorsClose.addEventListener('click', closeColorsModal);
colorsModal.addEventListener('click', (e) => { if (e.target === colorsModal) closeColorsModal(); });

// ── OWNER PANEL ── (replaces admin.html — same PIN field, owner_pin unlocks this)
const OWNER_TAB_RENDERERS = {
  export: renderOwnerExportTab,
  services: renderOwnerServicesTab,
  addons: renderOwnerAddonsTab,
  staff: renderOwnerStaffTab,
  bookings: renderOwnerBookingsTab,
  hours: renderOwnerHoursTab,
  activity: renderOwnerActivityTab,
  settings: renderOwnerSettingsTab,
};
let ownerActiveTab = 'bookings';
// Sections anyone with the team PIN can open. Everything else in the panel
// waits for the owner PIN or password.
const SHARED_TABS = new Set(['bookings', 'hours']);
// Where to go once the owner area has been opened.
let ownerTabAfterUnlock = 'services';

/** What to call this booking's state. A rejected request is stored as
 *  cancelled - forty availability queries depend on that - but calling it
 *  "cancelled" tells the salon the client pulled out, when in fact they
 *  turned her down. The distinction matters when reading back a day. */
function statusLabel(b) {
  if (b.rejected_at) return 'Rejected';
  return STATUS_LABELS[b.status] || b.status;
}

// The Export tab has no markup in schedule.html, so its button is added
// here, once.
function ensureExportTabButton() {
  if (!ownerTabs) return;
  const add = (tab, label, atStart) => {
    if (ownerTabs.querySelector(`[data-tab="${tab}"]`)) return;
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'owner-tab owner-only-tab';
    btn.dataset.tab = tab;
    btn.textContent = label;
    // Among the owner's sections, before the lock row.
    const lock = ownerTabs.querySelector('.owner-lock-tab');
    if (atStart) ownerTabs.insertBefore(btn, ownerTabs.firstChild);
    else if (lock) ownerTabs.insertBefore(btn, lock);
    else ownerTabs.appendChild(btn);
  };
  add('export', 'Export', false);
}

/** Owner mode on or off: the owner's sections, and the menu row's lock. */
function setOwnerMode(on) {
  isOwnerMode = !!on;
  ownerTabs.classList.toggle('is-owner', isOwnerMode);
  const icon = document.getElementById('ownerMenuIcon');
  if (icon) icon.className = isOwnerMode ? 'fa-solid fa-user-shield' : 'fa-solid fa-lock';
  if (!isOwnerMode && !SHARED_TABS.has(ownerActiveTab)) ownerActiveTab = 'bookings';
  if (isOwnerMode) fetchOwnerAhead();
  else { ownerKept.clear(); ownerAsked.clear(); }
}

// ── THE OWNER'S SECTIONS OPEN AT ONCE ── (5 December 2026)
// Each section asked the database for its list only when it was clicked. On a
// slow connection that is a second or two of "Loading…" - the browser first
// asks the database whether it may ask (once an hour per address), then asks -
// and Add-ons and Staff asked twice, one after the other. Now every list is
// fetched together as soon as the Owner part opens, and kept: clicking a
// section draws what was fetched straight away, while a fresh copy is asked
// for quietly and drawn only if something changed, and never over an open
// form. Redrawing after a save still waits for a fresh copy, as before.
const OWNER_SOURCES = {
  services: () => fetchAllServicesAdmin(currentPin),
  addons: () => fetchAddonsAdmin(currentPin),
  serviceAddons: () => fetchServiceAddonsAdmin(currentPin),
  staffAdmin: () => fetchAllStaffAdmin(currentPin),
  staffServices: () => fetchStaffServicesAdmin(currentPin),
  horizon: () => fetchBookingHorizonDays(),
};
const OWNER_SOURCE_TAB = {
  services: 'services', addons: 'addons', serviceAddons: 'addons',
  staffAdmin: 'staff', staffServices: 'staff', horizon: 'settings',
};
const ownerKept = new Map();   // source -> { res, at }
const ownerAsked = new Map();  // source -> { n, p }: the latest request
let ownerAskCount = 0;
// True only while switchOwnerTab starts a section: that draw may use what is
// kept. A redraw after a save runs without it, so it always fetches.
let ownerKeptOk = false;

function askOwner(source, fresh) {
  const last = ownerAsked.get(source);
  if (last && !fresh) return last.p;
  const n = ++ownerAskCount;
  const pin = currentPin;
  const p = Promise.resolve().then(OWNER_SOURCES[source]).catch((e) => ({ error: e })).then((res) => {
    // Only the newest answer is kept: one that set off before a save and
    // came back after it would bring the old list back.
    if (ownerAsked.get(source)?.n === n) {
      ownerAsked.delete(source);
      if (res && !res.error && isOwnerMode && currentPin === pin) ownerKept.set(source, { res, at: Date.now() });
    }
    return res || { error: new Error('No answer') };
  });
  ownerAsked.set(source, { n, p });
  return p;
}

/** A section's data: what is kept, if this draw may use it, else fetched. */
function ownerData(source) {
  if (!ownerKeptOk) return askOwner(source, true);
  const kept = ownerKept.get(source);
  if (!kept) return askOwner(source, false);  // shares a fetch already on its way
  if (Date.now() - kept.at > 3000) {
    askOwner(source, true).then((res) => {
      if (res.error || JSON.stringify(res.data) === JSON.stringify(kept.res.data)) return;
      const tab = OWNER_SOURCE_TAB[source];
      if (ownerPanelModal.style.display === 'none' || ownerActiveTab !== tab || ownerFormBusy()) return;
      drawOwnerTab(tab);
    });
  }
  return Promise.resolve(kept.res);
}

/** Someone is typing in the section, or has its add/edit form open. */
function ownerFormBusy() {
  const a = document.activeElement;
  if (a && ownerTabContent.contains(a) && /^(INPUT|SELECT|TEXTAREA)$/.test(a.tagName)) return true;
  return [...ownerTabContent.querySelectorAll('.owner-form-card')].some((f) => !f.hidden);
}

function drawOwnerTab(tab) {
  ownerKeptOk = true;
  try { (OWNER_TAB_RENDERERS[tab] || (() => {}))(); } finally { ownerKeptOk = false; }
}

/** Everything the owner's sections show, asked for together. The sections
 *  that load by date (bookings, activity, hours) are only warmed up: the
 *  browser's "may I ask?" is done in advance, so their first load is one
 *  trip instead of two. */
function fetchOwnerAhead() {
  if (!currentPin) return;
  Object.keys(OWNER_SOURCES).forEach((s) => { if (!ownerKept.has(s)) askOwner(s, false); });
  warmRpc('admin_get_bookings', 'admin_get_activity_log', 'admin_get_staff_hours_overrides', 'get_opening_hours');
}

/** Open the panel. With a section named, go straight into it; otherwise
 *  show the list of sections (on a phone) beside the last one used. */
function openOwnerPanel(tab) {
  ensureExportTabButton();
  if (tab && !SHARED_TABS.has(tab) && !isOwnerMode) { openOwnerUnlock(tab); return; }
  ownerPanelModal.style.display = 'flex';
  if (tab) { switchOwnerTab(tab); return; }
  // The section renders either way - a wide screen shows it beside the menu.
  // showOwnerMenu comes AFTER, because switchOwnerTab marks the panel as
  // viewing a section, and on a phone that would hide the menu the instant
  // the panel opened: you would land inside whichever section you used last,
  // with no list in sight.
  switchOwnerTab(ownerActiveTab);
  showOwnerMenu();
}

// ── OWNER UNLOCK ── The owner's sections ask once for the owner PIN or
// password, then stay open until Switch PIN. From then on every call is made
// with it, which the team's calls accept too.
const ownerUnlockModal = document.getElementById('ownerUnlockModal');
const ownerUnlockForm = document.getElementById('ownerUnlockForm');
const ownerUnlockInput = document.getElementById('ownerUnlockInput');
const ownerUnlockError = document.getElementById('ownerUnlockError');
const btnOwnerUnlock = document.getElementById('btnOwnerUnlock');

function openOwnerUnlock(tab) {
  ownerTabAfterUnlock = tab && !SHARED_TABS.has(tab) ? tab : 'services';
  ownerUnlockInput.value = '';
  ownerUnlockError.textContent = '';
  ownerUnlockModal.style.display = 'flex';
  warmRpc('is_owner_pin');
  // With Face ID on for the Owner part it starts by itself - the tap on
  // Owner is the tap it needs - and the password box is the way round it.
  refreshOwnerFace().then((on) => { if (on && ownerUnlockModal.style.display !== 'none') ownerFaceOpen(); });
  // With Face ID on, the keyboard would only cover it.
  setTimeout(() => { if (btnOwnerFace.hidden) ownerUnlockInput.focus(); }, 80);
}
function closeOwnerUnlock() { ownerUnlockModal.style.display = 'none'; ownerUnlockInput.value = ''; }
document.getElementById('ownerUnlockClose').addEventListener('click', closeOwnerUnlock);
ownerUnlockModal.addEventListener('click', (e) => { if (e.target === ownerUnlockModal) closeOwnerUnlock(); });
ownerUnlockForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  const value = ownerUnlockInput.value.trim();
  if (!value) { ownerUnlockError.textContent = 'Enter the owner PIN or password.'; ownerUnlockError.style.color = '#dc2626'; return; }
  btnOwnerUnlock.disabled = true;
  ownerUnlockError.textContent = 'Checking…'; ownerUnlockError.style.color = 'var(--sched-text-muted)';
  const { data, error } = await isOwnerPin(value).catch(() => ({ error: { message: 'network' } }));
  btnOwnerUnlock.disabled = false;
  // Preview mode (no database): only the stand-in owner PIN opens it.
  const unreachable = error && /fetch|network/i.test(error.message || '');
  const ok = unreachable ? value === FALLBACK_OWNER_PIN : (!error && data === true);
  if (!ok) {
    ownerUnlockError.textContent = error && !unreachable ? error.message : 'That is not the owner PIN or password.';
    ownerUnlockError.style.color = '#dc2626';
    ownerUnlockInput.select();
    return;
  }
  unlockOwnerWith(value);
  // Typed, on a phone that can do it: kept behind Face ID from now on.
  autoTurnOnFace('owner', value, { label: 'Studio Serena - Owner' }, FACE_OWNER_AUTO_OFF_KEY);
});
function unlockOwnerWith(value) {
  currentPin = value;
  savePanelSession();
  setOwnerMode(true);
  closeOwnerUnlock();
  openOwnerPanel(ownerTabAfterUnlock);
}
function closeOwnerPanel() { ownerPanelModal.style.display = 'none'; }

// ── FACE ID ──
// The phone keeps the PIN behind Face ID (js/face-unlock.js); nothing about
// the PIN changes on the server. Offered once after the PIN is typed, then
// always in the ⋮ menu; the owner turns it on for the Owner part in Settings.
const btnFaceSignIn = document.getElementById('btnFaceSignIn');
const pinOr = document.getElementById('pinOr');
const btnFaceToggle = document.getElementById('btnFaceToggle');
const faceToggleLabel = document.getElementById('faceToggleLabel');
const faceBar = document.getElementById('faceBar');
const faceBarTitle = document.getElementById('faceBarTitle');
const faceBarSub = document.getElementById('faceBarSub');
const btnFaceBarYes = document.getElementById('btnFaceBarYes');
const btnFaceBarNo = document.getElementById('btnFaceBarNo');
const btnOwnerFace = document.getElementById('btnOwnerFace');
// Saying no to the phone's own "Save a passkey?" sheet (or "Not now" on the
// bar, where a phone needs a tap first) is an answer - it is not asked again
// on this phone; the ⋮ menu still turns it on. A new name from the automatic
// version on, so nobody stays opted out by the bar that came before it.
const FACE_AUTO_OFF_KEY = 'ss_face_auto_off';
let faceBarYes = null;
let faceBarNo = null;
let faceBarTimer = null;

function showFaceBar({ title, sub = '', yes = null, yesLabel = '', no = 'Close', onNo = null, autoHide = 0 }) {
  clearTimeout(faceBarTimer);
  faceBarTitle.textContent = title;
  faceBarSub.textContent = sub;
  faceBarSub.hidden = !sub;
  faceBarYes = yes;
  faceBarNo = onNo;
  btnFaceBarYes.textContent = yesLabel;
  btnFaceBarYes.hidden = !yes;
  btnFaceBarYes.disabled = false;
  btnFaceBarNo.textContent = no;
  faceBar.hidden = false;
  if (autoHide) faceBarTimer = setTimeout(hideFaceBar, autoHide);
}
function hideFaceBar() { clearTimeout(faceBarTimer); faceBar.hidden = true; faceBarYes = null; faceBarNo = null; }
// Face ID has to start inside the tap itself, so the Yes action is called
// straight from this handler, not after anything is awaited.
btnFaceBarYes.addEventListener('click', () => {
  const yes = faceBarYes;
  if (!yes) return;
  btnFaceBarYes.disabled = true;
  yes();
});
btnFaceBarNo.addEventListener('click', () => {
  const no = faceBarNo;
  hideFaceBar();
  if (no) no();
});

// Turning it on: one Face ID, and on some phones a second to finish (they
// only hand over the key when the passkey is used, not when it is made).
function turnOnFace(slot, secret, opts, after) {
  setUpFaceUnlock(slot, secret, opts).then((r) => afterFaceSetup(slot, r, after));
}
function afterFaceSetup(slot, r, after) {
  const word = faceWord();
  if (r.ok) {
    showFaceBar({
      title: `${word} is on for this phone.`,
      sub: slot === 'owner' ? `Next time the Owner part opens with ${word} by itself.` : `Next time it signs you in by itself. The PIN still works too.`,
      autoHide: 7000,
    });
  } else if (r.needsConfirm) {
    showFaceBar({
      title: 'One more look to finish',
      sub: `The first time, this phone asks for ${word} twice.`,
      yesLabel: 'Finish',
      yes: () => finishFaceUnlock(slot).then((r2) => afterFaceSetup(slot, r2, after)),
      no: 'Cancel',
      onNo: () => { if (!hasFaceUnlock(slot)) forgetFaceUnlock(slot); refreshFaceToggle(); if (after) after(); },
    });
  } else if (r.cancelled) {
    // Half-made (the first look done, not the second) is not kept.
    if (!hasFaceUnlock(slot)) forgetFaceUnlock(slot);
    hideFaceBar();
  } else if (r.error) {
    showFaceBar({ title: r.error });
  }
  refreshFaceToggle();
  if (after) after();
}

function faceSignInOpts() {
  const me = currentStaff.find((s) => s.id === currentActorStaffId);
  return { label: me ? `Studio Serena - ${me.name}` : 'Studio Serena staff', staffId: currentActorStaffId };
}

// ── SAVED BY ITSELF AFTER THE PIN IS TYPED ──
// The PIN has just been typed, so it is kept behind Face ID there and then:
// the phone's own sheet ("Save a passkey for this site?") is the question,
// and Face ID is the answer. No bar to tap first. Next time the page opens,
// Face ID starts by itself (see the end of this section).
//
// The slot's PIN or password is passed in, with who it belongs to.
// A refusal that comes back in a split second was not a person saying no -
// it is an older phone that will only do it from a tap - so the bar with a
// button is shown instead. A real "no" is remembered.
const FACE_REFUSED_FAST_MS = 600;
async function autoTurnOnFace(slot, secret, opts, offKey) {
  if (!secret || hasFaceUnlock(slot) || localStorage.getItem(offKey)) return;
  if (!(await faceUnlockSupported())) return;
  const word = faceWord();
  let t0 = performance.now();
  let r = await setUpFaceUnlock(slot, secret, opts);
  if (r.needsConfirm) {
    // This phone hands over the key only when the passkey is used: one more
    // look, asked for straight away.
    t0 = performance.now();
    const r2 = await finishFaceUnlock(slot);
    if (r2.cancelled && performance.now() - t0 < FACE_REFUSED_FAST_MS) { afterFaceSetup(slot, r, null); return; }
    r = r2;
  }
  if (r.cancelled) {
    if (performance.now() - t0 < FACE_REFUSED_FAST_MS) {
      if (!hasFaceUnlock(slot)) forgetFaceUnlock(slot);
      offerFaceBar(slot, secret, opts, offKey);
      return;
    }
    if (!hasFaceUnlock(slot)) forgetFaceUnlock(slot);
    localStorage.setItem(offKey, '1');
    showFaceBar({
      title: `OK - no ${word} on this phone.`,
      sub: slot === 'owner' ? `It can be turned on any time in Owner → Settings.` : `It can be turned on any time from the ⋮ menu.`,
      autoHide: 5000,
    });
    refreshFaceToggle();
    return;
  }
  afterFaceSetup(slot, r, null);
}
// Where a tap is needed first: the bar, with a button.
function offerFaceBar(slot, secret, opts, offKey) {
  const word = faceWord();
  showFaceBar({
    title: slot === 'owner' ? `Open the Owner part with ${word} next time?` : `Sign in with ${word} next time?`,
    sub: 'Only on this phone. The PIN still works too.',
    yesLabel: 'Turn on',
    yes: () => turnOnFace(slot, secret, opts),
    no: 'Not now',
    onNo: () => localStorage.setItem(offKey, '1'),
  });
}
function maybeOfferFace() {
  if (!currentPin || !signInPin || signedInByFace || resumedVisit) return;
  autoTurnOnFace('signin', signInPin, faceSignInOpts(), FACE_AUTO_OFF_KEY);
}

async function refreshFaceToggle() {
  const ok = await faceUnlockSupported();
  btnFaceToggle.hidden = !ok;
  if (ok) faceToggleLabel.textContent = hasFaceUnlock('signin') ? `Turn off ${faceWord()}` : `Use ${faceWord()} to sign in`;
}
btnFaceToggle.addEventListener('click', () => {
  closeMoreMenu();
  const word = faceWord();
  if (hasFaceUnlock('signin')) {
    if (!confirm(`Turn off ${word} on this phone? You'll type the PIN to sign in.`)) return;
    forgetFaceUnlock('signin');
    // Off on purpose: not saved again by itself the next time the PIN is typed.
    localStorage.setItem(FACE_AUTO_OFF_KEY, '1');
    refreshFaceToggle();
    showFaceBar({ title: `${word} is off for this phone.`, autoHide: 5000 });
    return;
  }
  localStorage.removeItem(FACE_AUTO_OFF_KEY);
  if (!signInPin) { showFaceBar({ title: 'Tap Switch PIN and type the PIN - it is saved with ' + word + ' then.', autoHide: 6000 }); return; }
  turnOnFace('signin', signInPin, faceSignInOpts());
});

// The first screen: a Face ID button under the boxes, when this phone has it.
async function refreshFaceSignIn() {
  const on = hasFaceUnlock('signin') && await faceUnlockSupported();
  btnFaceSignIn.hidden = !on;
  pinOr.hidden = !on;
  if (on) btnFaceSignIn.querySelector('span').textContent = `Sign in with ${faceWord()}`;
  return on;
}
function showPinError(text) { pinError.textContent = text; pinError.classList.add('visible'); }

// One Face ID request at a time. A new one (a tap on the button) or a typed
// PIN calls off one still waiting - an automatic request that a phone left
// hanging without showing anything would otherwise block the button.
let faceAttempt = null;
function stopFaceAttempt() { if (faceAttempt) faceAttempt.ctrl.abort(); }
async function faceSignIn() {
  if (faceAttempt) { faceAttempt.ctrl.abort(); await faceAttempt.done.catch(() => {}); }
  if (currentPin) return;
  pinError.classList.remove('visible');
  warmSignIn();
  const ctrl = new AbortController();
  const attempt = { ctrl, done: readFaceUnlock('signin', { signal: ctrl.signal }) };
  faceAttempt = attempt;
  const r = await attempt.done;
  if (faceAttempt !== attempt) return;
  faceAttempt = null;
  // Waved away, or the PIN was typed meanwhile: the boxes are right there.
  if (r.cancelled || currentPin || pinBusy) return;
  if (r.error) { showPinError(r.error); refreshFaceSignIn(); return; }
  btnFaceSignIn.disabled = true;
  const { data, error } = await verifyStaffPin(r.secret).catch((e) => ({ error: e }));
  btnFaceSignIn.disabled = false;
  if (currentPin) return;
  // Preview (no database): the stand-in PINs, as on the typed path.
  const previewOk = !!error && (r.secret === FALLBACK_PIN || r.secret === FALLBACK_OWNER_PIN);
  if (error && !previewOk) { showPinError('Could not check the PIN - ' + (error.message || 'try again.')); return; }
  if (!previewOk && data !== true) {
    // The PIN was changed since: the kept one is no use any more.
    forgetFaceUnlock('signin');
    refreshFaceSignIn();
    showPinError(`The PIN has changed since ${faceWord()} was turned on. Type the new one - ${faceWord()} keeps it from then on.`);
    pinInput.focus();
    return;
  }
  // The face is the person who turned it on - straight in as them.
  const sid = faceUnlockStaffId('signin');
  if (sid) { currentActorStaffId = sid; localStorage.setItem(IDENTITY_KEY, sid); }
  signInPin = r.secret;
  signedInByFace = true;
  pinBusy = true;
  openSchedule(r.secret);
}
btnFaceSignIn.addEventListener('click', () => { faceSignIn(); });
// Opening the page on a phone with it turned on: Face ID starts by itself, no
// button to press. Only when the page opens - not after Switch PIN, which is
// someone choosing to type a PIN. Nor after a refresh: this tab is still
// signed in, and goes straight back in without it.
refreshFaceSignIn().then((on) => { if (on && !currentPin && !savedPanelSession) faceSignIn(); });

// The Owner lock: Face ID for the Owner part, when turned on in Settings.
async function refreshOwnerFace() {
  const on = hasFaceUnlock('owner') && await faceUnlockSupported();
  btnOwnerFace.hidden = !on;
  if (on) btnOwnerFace.querySelector('span').textContent = `Open with ${faceWord()}`;
  return on;
}
// Its own "no thanks", separate from the sign-in one.
const FACE_OWNER_AUTO_OFF_KEY = 'ss_face_owner_auto_off';
btnOwnerFace.addEventListener('click', () => { ownerFaceOpen(); });
async function ownerFaceOpen() {
  if (btnOwnerFace.disabled) return;
  const say = (t) => { ownerUnlockError.textContent = t; ownerUnlockError.style.color = '#dc2626'; };
  ownerUnlockError.textContent = '';
  btnOwnerFace.disabled = true;
  const r = await readFaceUnlock('owner');
  if (r.cancelled) { btnOwnerFace.disabled = false; return; }
  if (r.error) { btnOwnerFace.disabled = false; say(r.error); refreshOwnerFace(); return; }
  const { data, error } = await isOwnerPin(r.secret).catch(() => ({ error: { message: 'network' } }));
  btnOwnerFace.disabled = false;
  const unreachable = error && /fetch|network/i.test(error.message || '');
  if (unreachable ? r.secret === FALLBACK_OWNER_PIN : (!error && data === true)) { unlockOwnerWith(r.secret); return; }
  if (error && !unreachable) { say(error.message); return; }
  forgetFaceUnlock('owner');
  refreshOwnerFace();
  say(`The owner PIN or password has changed since ${faceWord()} was turned on - type the new one.`);
  ownerUnlockInput.focus();
}
// On a wide screen the menu and the section sit side by side, both always
// visible. A phone has room for one at a time, so it behaves like a menu you
// tap into: choosing a section replaces the list and the heading becomes that
// section's name with a back arrow.
const ownerPanelEl = document.querySelector('#ownerPanelModal .owner-panel');
const ownerBack = document.getElementById('ownerBack');
const ownerPanelHeading = document.getElementById('ownerPanelHeading');

function switchOwnerTab(tab) {
  if (tab === 'unlock' || (!SHARED_TABS.has(tab) && !isOwnerMode)) {
    openOwnerUnlock(tab === 'unlock' ? null : tab);
    return;
  }
  ownerActiveTab = tab;
  ownerTabs.querySelectorAll('.owner-tab').forEach((b) => b.classList.toggle('active', b.dataset.tab === tab));
  ownerTabContent.innerHTML = '<p class="owner-empty">Loading…</p>';
  drawOwnerTab(tab);
  const btn = ownerTabs.querySelector(`.owner-tab[data-tab="${tab}"]`);
  ownerPanelHeading.textContent = btn ? btn.textContent.trim() : 'Salon panel';
  ownerPanelEl.classList.add('owner-viewing');
  ownerTabContent.scrollTop = 0;
}

function showOwnerMenu() {
  ownerPanelEl.classList.remove('owner-viewing');
  ownerPanelHeading.textContent = 'Salon panel';
}
ownerBack.addEventListener('click', showOwnerMenu);
btnOwnerPanel.addEventListener('click', () => {
  closeMoreMenu();
  const tab = emailProblemCount > 0 ? 'settings' : null;
  if (isOwnerMode) openOwnerPanel(tab || (SHARED_TABS.has(ownerActiveTab) ? 'services' : ownerActiveTab));
  else openOwnerUnlock(tab);
});
document.getElementById('btnAllBookings').addEventListener('click', () => { closeMoreMenu(); openOwnerPanel('bookings'); });
document.getElementById('btnOpeningHours').addEventListener('click', () => { closeMoreMenu(); openOwnerPanel('hours'); });
ownerPanelClose.addEventListener('click', closeOwnerPanel);
ownerPanelModal.addEventListener('click', (e) => { if (e.target === ownerPanelModal) closeOwnerPanel(); });
ownerTabs.addEventListener('click', (e) => {
  const btn = e.target.closest('.owner-tab');
  if (btn) switchOwnerTab(btn.dataset.tab);
});

const OWNER_CATEGORIES = ['Balayage & Highlights', 'Color', 'Haircuts & Styling', 'Styling',
  'Special Occasions', 'Bridal', 'Hair Extensions', 'Consultation'];

// Real file-upload photo picker, shared by the Services and Staff forms —
// stores the uploaded file's public URL in a hidden input (still the same
// image_url/photo_url text column, just no longer hand-typed).
function ownerPhotoFieldHtml({ fileId, previewId, previewEmptyId, statusId, hiddenId, label }) {
  return `
    <div class="block-field full">
      <label>${label}</label>
      <div class="owner-photo-picker">
        <img id="${previewId}" class="owner-photo-preview" style="display:none;" alt="" />
        <div id="${previewEmptyId}" class="owner-photo-preview-empty"><i class="fa-solid fa-image"></i></div>
        <div class="owner-photo-picker-actions">
          <label class="owner-photo-upload-btn" for="${fileId}"><i class="fa-solid fa-upload"></i> Upload photo</label>
          <input type="file" id="${fileId}" accept="image/*" style="display:none;" />
          <div id="${statusId}" class="owner-photo-status"></div>
        </div>
      </div>
      <input type="hidden" id="${hiddenId}" />
    </div>
  `;
}
function setOwnerPhotoPreview({ previewId, previewEmptyId, url }) {
  const preview = document.getElementById(previewId);
  const previewEmpty = document.getElementById(previewEmptyId);
  if (url) { preview.src = url; preview.style.display = ''; previewEmpty.style.display = 'none'; }
  else { preview.removeAttribute('src'); preview.style.display = 'none'; previewEmpty.style.display = ''; }
}
function wireOwnerPhotoPicker({ fileId, previewId, previewEmptyId, statusId, hiddenId, folder }) {
  const fileInput = document.getElementById(fileId);
  const statusEl = document.getElementById(statusId);
  const hidden = document.getElementById(hiddenId);
  fileInput.addEventListener('change', async () => {
    const file = fileInput.files[0];
    if (!file) return;
    setOwnerPhotoPreview({ previewId, previewEmptyId, url: URL.createObjectURL(file) });
    statusEl.textContent = 'Uploading…'; statusEl.className = 'owner-photo-status';
    const { data: url, error } = await uploadOwnerImage({ folder, file });
    fileInput.value = '';
    if (error) { statusEl.textContent = 'Upload failed: ' + error.message; statusEl.className = 'owner-photo-status error'; return; }
    hidden.value = url;
    statusEl.textContent = '✓ Uploaded'; statusEl.className = 'owner-photo-status success';
  });
}

// Custom single-day picker for Owner Panel filter rows — same styled
// calendar-popover component used elsewhere (native <input type=date>
// can't be restyled, which is why every date field in this app uses this
// instead). Returns { get value(), clear() } so callers can read the
// selected date without re-touching the DOM themselves.
function ownerDatePickerHtml({ btnId, labelId, popoverId, prevId, nextId, monthLabelId, gridId, placeholder }) {
  return `
    <div class="calendar-pick-wrap">
      <button type="button" id="${btnId}" class="owner-date-pick-btn"><i class="fa-regular fa-calendar-days"></i> <span id="${labelId}">${placeholder}</span></button>
      <div id="${popoverId}" class="calendar-popover" style="display:none;">
        <div class="calendar-header">
          <button type="button" id="${prevId}" class="calendar-nav-btn" aria-label="Previous month"><i class="fa-solid fa-chevron-left"></i></button>
          <span class="calendar-month-label" id="${monthLabelId}"></span>
          <button type="button" id="${nextId}" class="calendar-nav-btn" aria-label="Next month"><i class="fa-solid fa-chevron-right"></i></button>
        </div>
        <div class="calendar-weekdays"><span>Mo</span><span>Tu</span><span>We</span><span>Th</span><span>Fr</span><span>Sa</span><span>Su</span></div>
        <div class="calendar-grid" id="${gridId}"></div>
      </div>
    </div>
  `;
}
function wireOwnerDatePicker({ btnId, labelId, popoverId, prevId, nextId, monthLabelId, gridId, placeholder, onSelect }) {
  const btn = document.getElementById(btnId);
  const label = document.getElementById(labelId);
  const popover = document.getElementById(popoverId);
  const monthLabel = document.getElementById(monthLabelId);
  const grid = document.getElementById(gridId);
  let viewYear, viewMonth, selected = null;

  function render() {
    monthLabel.textContent = new Date(viewYear, viewMonth, 1).toLocaleDateString('en-US', { month: 'long', year: 'numeric' });
    const firstOfMonth = new Date(viewYear, viewMonth, 1);
    const daysInMonth = new Date(viewYear, viewMonth + 1, 0).getDate();
    const leadingBlanks = (firstOfMonth.getDay() + 6) % 7;
    const today = todayStr();
    let html = '';
    for (let i = 0; i < leadingBlanks; i++) html += '<span class="calendar-day calendar-day-blank"></span>';
    for (let d = 1; d <= daysInMonth; d++) {
      const iso = toDateStr(new Date(viewYear, viewMonth, d));
      const classes = ['calendar-day'];
      if (iso === today) classes.push('is-today');
      if (iso === selected) classes.push('selected');
      html += `<button type="button" class="${classes.join(' ')}" data-date="${iso}">${d}</button>`;
    }
    grid.innerHTML = html;
    grid.querySelectorAll('.calendar-day:not(.calendar-day-blank)').forEach((cell) => {
      cell.addEventListener('click', () => {
        selected = cell.dataset.date;
        label.textContent = new Date(selected + 'T00:00:00').toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
        close();
        onSelect(selected);
      });
    });
  }
  function open() {
    const d = new Date((selected || todayStr()) + 'T00:00:00');
    viewYear = d.getFullYear(); viewMonth = d.getMonth();
    render();
    popover.style.display = 'block';
    positionPopoverNear(btn, popover);
    btn.classList.add('active');
  }
  function close() { popover.style.display = 'none'; btn.classList.remove('active'); }
  btn.addEventListener('click', (e) => {
    e.stopPropagation();
    if (popover.style.display === 'block') close(); else open();
  });
  popover.addEventListener('click', (e) => e.stopPropagation());
  document.addEventListener('click', close);
  document.getElementById(prevId).addEventListener('click', () => { viewMonth--; if (viewMonth < 0) { viewMonth = 11; viewYear--; } render(); });
  document.getElementById(nextId).addEventListener('click', () => { viewMonth++; if (viewMonth > 11) { viewMonth = 0; viewYear++; } render(); });
  return {
    get value() { return selected; },
    clear() { selected = null; label.textContent = placeholder; },
    setValue(dateStr) { selected = dateStr; label.textContent = new Date(dateStr + 'T00:00:00').toLocaleDateString('en-US', { month: 'short', day: 'numeric' }); },
  };
}

// Pill-button filter row (replaces boxy native <select> dropdowns to match
// the rest of the app's pill idiom — staff-pills, view-toggle, owner-tabs).
/** Wires an owner tab's add/edit form that stays closed until it is needed.
 *  open() is also what the list's edit buttons call once they have filled it. */
function ownerFormToggle({ formId, addBtnId, cancelBtnId, reset, focusId }) {
  const form = document.getElementById(formId);
  const addBtn = document.getElementById(addBtnId);
  const cancelBtn = document.getElementById(cancelBtnId);
  const open = () => { form.hidden = false; addBtn.hidden = true; cancelBtn.style.display = ''; ownerTabContent.scrollTop = 0; };
  const close = () => { reset(); form.hidden = true; addBtn.hidden = false; };
  addBtn.addEventListener('click', () => { reset(); open(); const f = document.getElementById(focusId); if (f) f.focus(); });
  cancelBtn.addEventListener('click', close);
  return { open, close };
}
/** A line above the list that says the save went through - the form it was
 *  typed into has closed by then, and its own status line with it. */
function ownerFlash(id, text) {
  const el = document.getElementById(id);
  if (!el) return;
  el.textContent = text; el.style.color = '#059669';
  setTimeout(() => { if (el.isConnected) el.textContent = ''; }, 3500);
}

function ownerPillRowHtml({ id, options, active }) {
  return `<div class="owner-pill-row" id="${id}">${options.map((o) => `<button type="button" class="owner-filter-pill${o.value === active ? ' active' : ''}" data-value="${o.value}">${o.label}</button>`).join('')}</div>`;
}
function wireOwnerPillRow({ id, onChange }) {
  const el = document.getElementById(id);
  el.addEventListener('click', (e) => {
    const btn = e.target.closest('.owner-filter-pill');
    if (!btn) return;
    el.querySelectorAll('.owner-filter-pill').forEach((b) => b.classList.toggle('active', b === btn));
    onChange(btn.dataset.value);
  });
  return { get value() { return el.querySelector('.owner-filter-pill.active')?.dataset.value || ''; } };
}

async function renderOwnerServicesTab() {
  const { data, error } = await ownerData('services');
  const services = !error && data ? data : FALLBACK_SERVICES_ADMIN;
  ownerTabContent.innerHTML = `
    <button type="button" class="owner-add-btn" id="btnNewService"><i class="fa-solid fa-plus"></i> Add a service</button>
    <div class="owner-form-card" id="svcForm" hidden>
    <h4 class="owner-section-title" id="svcFormTitle">New service</h4>
    <input type="hidden" id="svcId" />
    <div class="owner-form-grid">
      <div class="block-field"><label>Name (EN)</label><input type="text" id="svcName" /></div>
      <div class="block-field"><label>Name (NO)</label><input type="text" id="svcNameNo" /></div>
      <div class="block-field"><label>Category</label><select id="svcCategory">${OWNER_CATEGORIES.map((c) => `<option>${c}</option>`).join('')}</select></div>
      <div class="block-field"><label>Color</label><input type="color" id="svcColor" value="#9a9aa2" /></div>
      <div class="block-field"><label>Price (NOK)</label><input type="number" id="svcPriceFrom" /></div>
      <div class="block-field"><label>Price to (optional)</label><input type="number" id="svcPriceTo" /></div>
      <div class="block-field"><label>Duration (minutes)</label><input type="number" id="svcDuration" /></div>
      <div class="block-field"><label>Duration with any add-on (blank = same)</label><input type="number" id="svcDurationAddons" /></div>
    </div>
    ${ownerPhotoFieldHtml({ fileId: 'svcImageFile', previewId: 'svcImagePreview', previewEmptyId: 'svcImagePreviewEmpty', statusId: 'svcImageStatus', hiddenId: 'svcImageUrl', label: 'Photo' })}
    <label class="owner-checkbox-row" style="margin-bottom:0.6rem;margin-top:1rem;"><input type="checkbox" id="svcPriceIsFrom" /> Price is a "from" price (price list says "from 3,750")</label>
    <label class="owner-checkbox-row" style="margin-bottom:0.6rem;"><input type="checkbox" id="svcOnConsultation" /> Price on consultation (quoted after a consultation)</label>
    <label class="owner-checkbox-row" style="margin-bottom:0.6rem;"><input type="checkbox" id="svcFeatured" /> Featured</label>
    <label class="owner-checkbox-row" style="margin-bottom:1rem;"><input type="checkbox" id="svcActive" checked /> Active</label>
    <div class="owner-form-actions">
      <button type="button" id="btnSaveService" class="block-save-btn" style="width:auto;flex:1;">Save service</button>
      <button type="button" id="btnCancelServiceEdit" class="owner-cancel-edit-btn" style="display:none;">Cancel</button>
    </div>
    <div id="svcStatusMsg" class="owner-status-msg"></div>
    </div>
    <div id="svcListMsg" class="owner-status-msg"></div>
    <div class="owner-list" id="svcList"></div>
  `;
  wireOwnerPhotoPicker({ fileId: 'svcImageFile', previewId: 'svcImagePreview', previewEmptyId: 'svcImagePreviewEmpty', statusId: 'svcImageStatus', hiddenId: 'svcImageUrl', folder: 'services' });

  function resetServiceForm() {
    document.getElementById('svcFormTitle').textContent = 'New service';
    ['svcId', 'svcName', 'svcNameNo', 'svcPriceFrom', 'svcPriceTo', 'svcDuration', 'svcDurationAddons', 'svcImageUrl'].forEach((id) => { document.getElementById(id).value = ''; });
    document.getElementById('svcCategory').value = OWNER_CATEGORIES[0];
    document.getElementById('svcColor').value = '#9a9aa2';
    document.getElementById('svcPriceIsFrom').checked = false;
    document.getElementById('svcOnConsultation').checked = false;
    document.getElementById('svcFeatured').checked = false;
    document.getElementById('svcActive').checked = true;
    document.getElementById('btnCancelServiceEdit').style.display = 'none';
    document.getElementById('svcImageStatus').textContent = '';
    setOwnerPhotoPreview({ previewId: 'svcImagePreview', previewEmptyId: 'svcImagePreviewEmpty', url: null });
  }

  function renderServiceList() {
    const list = document.getElementById('svcList');
    if (!services.length) { list.innerHTML = '<p class="owner-empty">No services yet.</p>'; return; }
    list.innerHTML = services.map((s) => `
      <div class="owner-list-row">
        <span style="width:10px;height:10px;border-radius:50%;background:${s.color || '#9a9aa2'};flex-shrink:0;"></span>
        <div class="owner-list-row-main">
          <div class="owner-list-row-title">${s.name}</div>
          <div class="owner-list-row-meta">${s.category} · ${s.duration_minutes}min · ${s.price_on_consultation ? 'On consultation' : (s.price_from || 0) + (s.price_to ? '–' + s.price_to : '') + ' NOK'}</div>
        </div>
        ${!s.active ? '<span class="owner-status-pill" style="background:#f0f0f2;color:var(--sched-text-muted);">Inactive</span>' : ''}
        <div class="owner-list-row-actions">
          <button type="button" class="owner-icon-btn edit" data-id="${s.id}" aria-label="Edit"><i class="fa-solid fa-pen"></i></button>
          <button type="button" class="owner-icon-btn delete" data-id="${s.id}" aria-label="Delete"><i class="fa-solid fa-trash"></i></button>
        </div>
      </div>
    `).join('');
    list.querySelectorAll('.owner-icon-btn.edit').forEach((btn) => {
      btn.addEventListener('click', () => {
        const s = services.find((x) => x.id === btn.dataset.id);
        if (!s) return;
        document.getElementById('svcFormTitle').textContent = `Editing ${s.name}`;
        document.getElementById('svcId').value = s.id;
        document.getElementById('svcName').value = s.name || '';
        document.getElementById('svcNameNo').value = s.name_no || '';
        document.getElementById('svcCategory').value = s.category;
        document.getElementById('svcColor').value = s.color || '#9a9aa2';
        document.getElementById('svcPriceFrom').value = s.price_from ?? '';
        document.getElementById('svcPriceTo').value = s.price_to ?? '';
        document.getElementById('svcDuration').value = s.duration_minutes ?? '';
        document.getElementById('svcDurationAddons').value = s.duration_with_addons_minutes ?? '';
        document.getElementById('svcImageUrl').value = s.image_url || '';
        document.getElementById('svcImageStatus').textContent = '';
        setOwnerPhotoPreview({ previewId: 'svcImagePreview', previewEmptyId: 'svcImagePreviewEmpty', url: s.image_url || null });
        document.getElementById('svcPriceIsFrom').checked = !!s.price_is_from;
        document.getElementById('svcOnConsultation').checked = !!s.price_on_consultation;
        document.getElementById('svcFeatured').checked = !!s.featured;
        document.getElementById('svcActive').checked = !!s.active;
        svcFormUi.open();
      });
    });
    list.querySelectorAll('.owner-icon-btn.delete').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const s = services.find((x) => x.id === btn.dataset.id);
        if (!s || !confirm(`Delete "${s.name}"?`)) return;
        const { error: delErr } = await deleteServiceAdmin({ pin: currentPin, id: s.id });
        if (delErr) { alert('Could not delete: ' + delErr.message); return; }
        renderOwnerServicesTab();
      });
    });
  }
  const svcFormUi = ownerFormToggle({ formId: 'svcForm', addBtnId: 'btnNewService', cancelBtnId: 'btnCancelServiceEdit', reset: resetServiceForm, focusId: 'svcName' });
  renderServiceList();
  document.getElementById('btnSaveService').addEventListener('click', async () => {
    const statusEl = document.getElementById('svcStatusMsg');
    const id = document.getElementById('svcId').value || null;
    const name = document.getElementById('svcName').value.trim();
    const onConsultation = document.getElementById('svcOnConsultation').checked;
    const duration = parseInt(document.getElementById('svcDuration').value, 10);
    // 0 is a price: the free Consultation is 0 NOK. It used to be read as "no
    // price", so that service could not be saved at all, not even unchanged.
    // An empty box (or one the browser could not read as a number) is not.
    const priceRaw = document.getElementById('svcPriceFrom').value.trim();
    const priceFrom = onConsultation ? null : (priceRaw === '' ? NaN : Number(priceRaw));
    const missing = [];
    if (!name) missing.push('a name');
    if (!(duration > 0)) missing.push('the duration in minutes');
    if (!onConsultation && !(priceFrom >= 0)) missing.push('a price (0 if it is free), or tick "Price on consultation"');
    if (missing.length) {
      statusEl.textContent = `Still needed: ${missing.join(', ')}.`;
      statusEl.style.color = '#dc2626';
      return;
    }
    statusEl.textContent = 'Saving…'; statusEl.style.color = 'var(--sched-text-muted)';
    const priceToRaw = document.getElementById('svcPriceTo').value;
    const { error } = await upsertServiceAdmin({
      pin: currentPin, id,
      name, nameNo: document.getElementById('svcNameNo').value.trim(),
      category: document.getElementById('svcCategory').value,
      priceFrom, priceTo: priceToRaw ? parseFloat(priceToRaw) : null,
      priceOnConsultation: onConsultation, priceIsFrom: document.getElementById('svcPriceIsFrom').checked,
      durationMinutes: duration,
      durationWithAddonsMinutes: parseInt(document.getElementById('svcDurationAddons').value, 10) || null,
      color: document.getElementById('svcColor').value,
      imageUrl: document.getElementById('svcImageUrl').value.trim(),
      featured: document.getElementById('svcFeatured').checked,
      active: document.getElementById('svcActive').checked,
    });
    if (error) { statusEl.textContent = 'Error: ' + error.message; statusEl.style.color = '#dc2626'; return; }
    await renderOwnerServicesTab();
    ownerFlash('svcListMsg', `✓ Saved ${name}.`);
  });
}

// Mirrors the addons seed in migration 0005, for preview mode while the
// database is paused.
const FALLBACK_ADDONS_ADMIN = [
  { id: 'addon-haircut', name: 'Haircut', name_no: 'Klipp', price: 500, price_is_from: false, kind: 'addon', sort_order: 1, active: true },
  { id: 'addon-grey', name: 'Grey Coverage', name_no: 'Grådekking', price: 1200, price_is_from: false, kind: 'addon', sort_order: 2, active: true },
  { id: 'addon-toner', name: 'Toner', name_no: 'Toner', price: 1250, price_is_from: true, kind: 'combo', sort_order: 3, active: true },
];

// Which service offers which add-on, for preview mode. Mirrors the
// service_addons seed (and its two Haircut + Blowdry price overrides) so the
// tab doesn't read "0 services" against every row while Supabase is paused.
const FALLBACK_SERVICE_ADDONS_ADMIN = [
  ['svc-balayage', 'addon-haircut'], ['svc-balayage', 'addon-grey'], ['svc-balayage', 'addon-toner'],
  ['svc-half-foil', 'addon-haircut'], ['svc-half-foil', 'addon-grey'], ['svc-half-foil', 'addon-toner'],
  ['svc-full-foil', 'addon-haircut'], ['svc-full-foil', 'addon-grey'], ['svc-full-foil', 'addon-toner'],
  ['svc-reverse', 'addon-haircut'], ['svc-reverse', 'addon-grey'], ['svc-reverse', 'addon-toner'],
  ['svc-root', 'addon-haircut'], ['svc-root', 'addon-toner'],
  ['svc-allover', 'addon-haircut'], ['svc-allover', 'addon-toner'],
  ['svc-toner', 'addon-haircut'],
].map(([service_id, addon_id]) => ({ service_id, addon_id }));

// Bridal and updo bookings never carry add-ons, so those categories are left
// out of the offer checklist entirely — matches the rule book_appointment
// enforces, rather than leaving a tickbox that would be rejected on save.
const ADDON_EXCLUDED_CATEGORIES = ['Bridal', 'Special Occasions'];

// ── OWNER TAB: EXPORT ──
// Two exports and a reconciliation total. See migration 0006 for why the
// accounting file deliberately carries no names.

// Norwegian Excel reads a comma as a DECIMAL separator, not a column
// separator, so a normal comma-separated file opens as one mangled column on
// a Norwegian machine. Semicolons are what it expects. Numbers get a comma
// decimal for the same reason — 1250.50 would otherwise be read as text.
const CSV_SEP = ';';

function csvCell(value) {
  if (value === null || value === undefined) return '';
  if (typeof value === 'number') return String(value).replace('.', ',');
  const s = String(value);
  // Quote anything that would otherwise break the row apart. Inner quotes are
  // doubled, which is what every spreadsheet expects.
  return /[";\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}

function toCsv(headers, rows, keys) {
  const lines = [headers.map(csvCell).join(CSV_SEP)];
  rows.forEach((r) => lines.push(keys.map((k) => csvCell(r[k])).join(CSV_SEP)));
  return lines.join('\r\n');
}

function downloadCsv(filename, csv) {
  // The byte-order mark is what stops æ, ø and å arriving as mojibake: without
  // it Excel guesses the ANSI codepage and "Håkon" becomes something else.
  const blob = new Blob(['﻿' + csv], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  // Freed on a delay — revoking immediately can cancel the download in some
  // browsers before they have finished reading the blob.
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

const STATUS_NO = {
  pending: 'Venter', confirmed: 'Bekreftet', arrived: 'Ankommet',
  no_show: 'Møtte ikke', cancelled: 'Avlyst', completed: 'Fullført',
};

async function renderOwnerExportTab() {
  const today = new Date();
  const firstOfMonth = new Date(today.getFullYear(), today.getMonth(), 1);
  const iso = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

  ownerTabContent.innerHTML = `
    <div class="export-range-title">Dates for the two downloads</div>
    <div class="export-range export-dates">
      <label>From <input type="date" id="expFrom" value="${iso(firstOfMonth)}"></label>
      <label>To <input type="date" id="expTo" value="${iso(today)}"></label>
    </div>

    <div class="export-card">
      <div class="export-card-title">Accounting</div>
      <p class="export-card-note">
        Every appointment, when and with whom. <strong>No names, phone numbers or emails</strong>.
        Amounts are only filled in for visits before 2 December 2026 - since then the money is in
        Hano, which sends it to Tripletex.
      </p>
      <button type="button" class="owner-action-btn" id="expAccounting">
        <i class="fa-solid fa-file-arrow-down"></i> Download accounting file
      </button>
      <span class="export-status" id="expAccountingMsg"></span>
    </div>

    <div class="export-card personal">
      <div class="export-card-title">Client list</div>
      <p class="export-card-note">
        Everything above <strong>plus names, phone numbers, emails and notes</strong>. Only export
        this when you actually need it, and delete the file when you are done - each download is
        recorded in the activity log.
      </p>
      <button type="button" class="owner-action-btn reject" id="expClients">
        <i class="fa-solid fa-user-lock"></i> Download client list
      </button>
      <span class="export-status" id="expClientsMsg"></span>
    </div>

    <div class="export-card personal">
      <div class="export-card-title">Forget a client (when they ask to be deleted)</div>
      <p class="export-card-note">
        Removes the client's <strong>email, phone number, Instagram and notes</strong> from every appointment,
        takes them off the waiting list and deletes the client note. The appointments themselves stay
        with the name on them, because the bookkeeping rules require the appointment book for five
        years; the name is removed from each one automatically when it passes five years. Tell the
        client that, if they ask. This cannot be undone.
      </p>
      <div class="export-range">
        <label>Client's email <input type="email" id="forgetEmail" autocomplete="off" placeholder="name@example.com"></label>
      </div>
      <button type="button" class="owner-action-btn reject" id="forgetBtn">
        <i class="fa-solid fa-user-xmark"></i> Delete the client's details
      </button>
      <span class="export-status" id="forgetMsg"></span>
    </div>

    <div class="export-card">
      <div class="export-card-title">Price list to sign</div>
      <p class="export-card-note">
        The price list in the salon has to be dated and signed. This opens the website's price list
        with today's date and a signature line, ready to print. Print a new one whenever the prices change,
        and keep the old ones with the books.
      </p>
      <a class="owner-action-btn" href="/pricelist/sign" target="_blank" rel="noopener">
        <i class="fa-solid fa-print"></i> Open the price list to print
      </a>
    </div>

    <h4 class="owner-section-title" style="margin-top:2rem;">End of day</h4>
    <p class="export-card-note" style="margin-bottom:0.9rem;">
      Since 2 December 2026 the end of day is Hano's Z report - payments are taken there, so
      Tripletex gets its figures from Hano. The days below are from before that.
    </p>
    <div id="expTotals" class="owner-list"></div>
  `;

  const from = () => document.getElementById('expFrom').value;
  const to = () => document.getElementById('expTo').value;

  const run = async (fetcher, headers, keys, prefix, msgEl, confirmText) => {
    if (confirmText && !confirm(confirmText)) return;
    msgEl.textContent = 'Preparing…';
    msgEl.style.color = 'var(--sched-text-muted)';
    const { data, error } = await fetcher({ pin: currentPin, from: from(), to: to() });
    if (error) { msgEl.textContent = 'Error: ' + error.message; msgEl.style.color = '#dc2626'; return; }
    if (!data || !data.length) { msgEl.textContent = 'Nothing in that range.'; return; }
    const rows = data.map((r) => ({
      ...r,
      status: STATUS_NO[r.status] || r.status,
      // Said yes to offers and events by email when booking (0071).
      email_offers: r.email_offers === true ? 'Ja' : r.email_offers === false ? 'Nei' : '',
    }));
    downloadCsv(`studio-serena-${prefix}-${from()}-${to()}.csv`, toCsv(headers, rows, keys));
    msgEl.textContent = `${data.length} bookings exported.`;
    msgEl.style.color = '#059669';
  };

  document.getElementById('expAccounting').addEventListener('click', () => run(
    exportAccounting,
    ['Referanse', 'Dato', 'Fra', 'Til', 'Minutter', 'Stylist', 'Tjeneste', 'Tillegg',
      'Status', 'Forventet', 'Estimat', 'Belastet', 'Differanse', 'Booket'],
    ['booking_ref', 'date', 'start_time', 'end_time', 'duration_minutes', 'staff_name',
      'service_name', 'addons', 'status', 'expected_total', 'expected_is_estimate',
      'amount_charged', 'difference', 'booked_at'],
    'regnskap', document.getElementById('expAccountingMsg'),
  ));

  document.getElementById('expClients').addEventListener('click', () => run(
    exportClients,
    ['Referanse', 'Dato', 'Tid', 'Stylist', 'Tjeneste', 'Navn', 'Telefon', 'E-post',
      'Notater', 'Status', 'Belastet', 'Booket', 'Tilbud på e-post'],
    ['booking_ref', 'date', 'start_time', 'staff_name', 'service_name', 'customer_name',
      'customer_phone', 'customer_email', 'notes', 'status', 'amount_charged', 'booked_at',
      'email_offers'],
    'kundeliste', document.getElementById('expClientsMsg'),
    'This file contains client names, phone numbers and emails.\n\nOnly download it if you need it, and delete it when you are done. The download is recorded in the activity log.\n\nContinue?',
  ));

  document.getElementById('forgetBtn').addEventListener('click', async () => {
    const input = document.getElementById('forgetEmail');
    const msg = document.getElementById('forgetMsg');
    const email = input.value.trim();
    if (!email || !email.includes('@')) { msg.textContent = 'Type the client\'s email address first.'; msg.style.color = '#dc2626'; return; }
    if (!confirm(`Delete the contact details of ${email}?\n\nThe email, phone number, Instagram and notes are removed from every appointment, and the client is taken off the waiting list. The appointments stay in the book with the name, as the bookkeeping rules require.\n\nThis cannot be undone.`)) return;
    msg.textContent = 'Deleting…';
    msg.style.color = 'var(--sched-text-muted)';
    const { data, error } = await forgetClient({ pin: currentPin, email });
    if (error) { msg.textContent = 'Error: ' + error.message; msg.style.color = '#dc2626'; return; }
    msg.textContent = data
      ? `Done: removed from ${data} appointment${data === 1 ? '' : 's'}.`
      : 'No appointments with that email. Waiting list and messages were cleared if they were on them.';
    msg.style.color = '#059669';
    input.value = '';
  });

  const totalsEl = document.getElementById('expTotals');
  const { data: totals, error: totalsErr } = await fetchDailyTotals({ pin: currentPin, from: from(), to: to() });
  if (totalsErr) { totalsEl.innerHTML = '<p class="owner-empty">Could not load totals.</p>'; return; }
  if (!totals || !totals.length) { totalsEl.innerHTML = '<p class="owner-empty">No completed bookings in that range.</p>'; return; }

  const kr = (n) => Number(n || 0).toLocaleString('nb-NO') + ' NOK';
  totalsEl.innerHTML = totals.map((t) => {
    const off = Number(t.difference || 0);
    // A zero difference is the normal case and should read as calm, not as a
    // success worth colouring.
    const cls = off === 0 ? '' : (off > 0 ? 'over' : 'under');
    return `
      <div class="export-day">
        <div class="export-day-date">${new Date(t.date + 'T00:00:00').toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' })}</div>
        <div class="export-day-count">${t.bookings_completed} booking${Number(t.bookings_completed) === 1 ? '' : 's'}</div>
        <div class="export-day-total">${kr(t.charged_total)}</div>
        <div class="export-day-diff ${cls}">${off === 0 ? 'matches expected' : (off > 0 ? '+' : '') + kr(off)}</div>
        <div class="export-day-flag">${Number(t.overridden_count) > 0 ? `${t.overridden_count} amended` : ''}</div>
      </div>`;
  }).join('');
}

// ── OWNER TAB: ADD-ONS ──
// The catalog behind the wizard's "Can be combined with" chips. Editing a
// price here only affects FUTURE bookings — booking_addons keeps its own
// name/price snapshot, so past takings never move under the owner's feet.
async function renderOwnerAddonsTab() {
  // Both asked at once (they were one after the other: two waits).
  const [{ data, error }, { data: mapRes, error: mapError }] = await Promise.all([ownerData('addons'), ownerData('serviceAddons')]);
  const addons = !error && data ? data : FALLBACK_ADDONS_ADMIN;
  const servicesForAssignment = currentServices[0]?.duration_minutes != null ? currentServices : FALLBACK_SERVICES_ADMIN;
  const mapData = (!mapError && mapRes && mapRes.length) ? mapRes : FALLBACK_SERVICE_ADDONS_ADMIN;
  const addonServiceMap = {}; // addon_id -> Set(service_id)
  (mapData || []).forEach((row) => {
    if (!addonServiceMap[row.addon_id]) addonServiceMap[row.addon_id] = new Set();
    addonServiceMap[row.addon_id].add(row.service_id);
  });

  ownerTabContent.innerHTML = `
    <button type="button" class="owner-add-btn" id="btnNewAddon"><i class="fa-solid fa-plus"></i> Add an add-on</button>
    <div class="owner-form-card" id="adnForm" hidden>
    <h4 class="owner-section-title" id="adnFormTitle">New add-on</h4>
    <input type="hidden" id="adnId" />
    <div class="owner-form-grid">
      <div class="block-field"><label>Name (EN)</label><input type="text" id="adnName" /></div>
      <div class="block-field"><label>Name (NO)</label><input type="text" id="adnNameNo" /></div>
      <div class="block-field"><label>Price (NOK)</label><input type="number" id="adnPrice" /></div>
      <div class="block-field"><label>How the price reads</label><select id="adnKind">
        <option value="addon">Added to the service - shows as "+500 NOK"</option>
        <option value="combo">A service in its own right - shows as "From 1,250 NOK"</option>
      </select></div>
      <div class="block-field"><label>Sort order</label><input type="number" id="adnSortOrder" value="0" /></div>
    </div>
    <p style="font-size:0.72rem;color:var(--sched-text-muted);margin:0.2rem 0 0.9rem;">
      "How the price reads" only changes the wording on the client's chip - a haircut bolted onto a colour reads
      as <em>+500 NOK</em>, a toner reads as its own <em>From 1,250 NOK</em>. Either way the same amount is added to the total.
    </p>
    <label class="owner-checkbox-row" style="margin-bottom:0.6rem;"><input type="checkbox" id="adnPriceIsFrom" /> Price is a "from" price (not exact)</label>
    <label class="owner-checkbox-row" style="margin-bottom:1rem;"><input type="checkbox" id="adnActive" checked /> Active</label>
    <p style="font-size:0.72rem;text-transform:uppercase;letter-spacing:0.05em;color:var(--sched-text-muted);margin-bottom:0.6rem;">Services that offer this add-on</p>
    <div id="adnServiceChecklist" class="stf-service-checklist">
      ${OWNER_CATEGORIES.filter((c) => !ADDON_EXCLUDED_CATEGORIES.includes(c)).map((cat) => `
        <div class="stf-service-cat-label">${cat}</div>
        ${servicesForAssignment.filter((s) => s.category === cat).map((s) => `
          <label class="owner-checkbox-row"><input type="checkbox" class="adn-service-cb" value="${s.id}" /> ${s.name}</label>
        `).join('')}
      `).join('')}
    </div>
    <div class="owner-form-actions" style="margin-top:1rem;">
      <button type="button" id="btnSaveAddon" class="block-save-btn" style="width:auto;flex:1;">Save add-on</button>
      <button type="button" id="btnCancelAddonEdit" class="owner-cancel-edit-btn" style="display:none;">Cancel</button>
    </div>
    <div id="adnStatusMsg" class="owner-status-msg"></div>
    </div>
    <div id="adnListMsg" class="owner-status-msg"></div>
    <div class="owner-list" id="adnList"></div>
  `;

  function setCheckedServices(serviceIdSet) {
    document.querySelectorAll('.adn-service-cb').forEach((cb) => {
      cb.checked = !!(serviceIdSet && serviceIdSet.has(cb.value));
    });
  }

  function resetAddonForm() {
    document.getElementById('adnFormTitle').textContent = 'New add-on';
    ['adnId', 'adnName', 'adnNameNo', 'adnPrice'].forEach((id) => { document.getElementById(id).value = ''; });
    document.getElementById('adnKind').value = 'addon';
    document.getElementById('adnSortOrder').value = 0;
    document.getElementById('adnPriceIsFrom').checked = false;
    document.getElementById('adnActive').checked = true;
    document.getElementById('btnCancelAddonEdit').style.display = 'none';
    setCheckedServices(null);
  }

  function priceText(a) {
    const num = Number(a.price).toLocaleString('en-US') + ' NOK';
    return a.price_is_from ? 'From ' + num : num;
  }

  function renderAddonList() {
    const list = document.getElementById('adnList');
    if (!addons.length) { list.innerHTML = '<p class="owner-empty">No add-ons yet.</p>'; return; }
    list.innerHTML = addons.map((a) => {
      const count = (addonServiceMap[a.id] || new Set()).size;
      return `
      <div class="owner-list-row">
        <div class="owner-list-row-main">
          <div class="owner-list-row-title">${a.name}</div>
          <div class="owner-list-row-meta">${priceText(a)} · ${a.kind === 'combo' ? 'own price' : 'added on'} · ${count} service${count === 1 ? '' : 's'}</div>
        </div>
        ${!a.active ? '<span class="owner-status-pill" style="background:#f0f0f2;color:var(--sched-text-muted);">Inactive</span>' : ''}
        <div class="owner-list-row-actions">
          <button type="button" class="owner-icon-btn edit" data-id="${a.id}" aria-label="Edit"><i class="fa-solid fa-pen"></i></button>
          <button type="button" class="owner-icon-btn delete" data-id="${a.id}" aria-label="Delete"><i class="fa-solid fa-trash"></i></button>
        </div>
      </div>`;
    }).join('');

    list.querySelectorAll('.owner-icon-btn.edit').forEach((btn) => {
      btn.addEventListener('click', () => {
        const a = addons.find((x) => x.id === btn.dataset.id);
        if (!a) return;
        document.getElementById('adnFormTitle').textContent = `Editing ${a.name}`;
        document.getElementById('adnId').value = a.id;
        document.getElementById('adnName').value = a.name || '';
        document.getElementById('adnNameNo').value = a.name_no || '';
        document.getElementById('adnPrice').value = a.price ?? '';
        document.getElementById('adnKind').value = a.kind || 'addon';
        document.getElementById('adnSortOrder').value = a.sort_order ?? 0;
        document.getElementById('adnPriceIsFrom').checked = !!a.price_is_from;
        document.getElementById('adnActive').checked = !!a.active;
        setCheckedServices(addonServiceMap[a.id]);
        adnFormUi.open();
      });
    });

    list.querySelectorAll('.owner-icon-btn.delete').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const a = addons.find((x) => x.id === btn.dataset.id);
        if (!a) return;
        // Worth spelling out: deleting is not retroactive, by design.
        if (!confirm(`Delete "${a.name}"?\n\nIt stops being offered on new bookings. Bookings that already include it keep the name and price they were quoted.`)) return;
        const { error: delErr } = await deleteAddonAdmin({ pin: currentPin, id: a.id });
        if (delErr) { alert('Could not delete: ' + delErr.message); return; }
        renderOwnerAddonsTab();
      });
    });
  }
  const adnFormUi = ownerFormToggle({ formId: 'adnForm', addBtnId: 'btnNewAddon', cancelBtnId: 'btnCancelAddonEdit', reset: resetAddonForm, focusId: 'adnName' });
  renderAddonList();
  document.getElementById('btnSaveAddon').addEventListener('click', async () => {
    const statusEl = document.getElementById('adnStatusMsg');
    const name = document.getElementById('adnName').value.trim();
    const price = parseFloat(document.getElementById('adnPrice').value);
    if (!name || isNaN(price) || price < 0) {
      statusEl.textContent = 'Name and a valid price are required.';
      statusEl.style.color = '#dc2626';
      return;
    }
    statusEl.textContent = 'Saving…'; statusEl.style.color = 'var(--sched-text-muted)';
    const { data: saved, error: saveErr } = await upsertAddonAdmin({
      pin: currentPin, id: document.getElementById('adnId').value || null,
      name, nameNo: document.getElementById('adnNameNo').value.trim(),
      price, priceIsFrom: document.getElementById('adnPriceIsFrom').checked,
      kind: document.getElementById('adnKind').value,
      sortOrder: parseInt(document.getElementById('adnSortOrder').value, 10) || 0,
      active: document.getElementById('adnActive').checked,
    });
    if (saveErr) { statusEl.textContent = 'Error: ' + saveErr.message; statusEl.style.color = '#dc2626'; return; }

    // The offer list is a second call, same shape as the stylist-services save.
    const serviceIds = Array.from(document.querySelectorAll('.adn-service-cb:checked')).map((cb) => cb.value);
    const addonId = (saved && saved.id) || document.getElementById('adnId').value;
    if (addonId) {
      const { error: mapErr } = await setAddonServicesAdmin({ pin: currentPin, addonId, serviceIds });
      if (mapErr) { statusEl.textContent = 'Saved, but services failed: ' + mapErr.message; statusEl.style.color = '#dc2626'; return; }
    }
    await renderOwnerAddonsTab();
    ownerFlash('adnListMsg', `✓ Saved ${name}.`);
  });
}

async function renderOwnerStaffTab() {
  // Both asked at once (they were one after the other: two waits).
  const [{ data, error }, { data: assignData, error: assignError }] = await Promise.all([ownerData('staffAdmin'), ownerData('staffServices')]);
  const staffList = !error && data ? data : FALLBACK_STAFF_ADMIN;
  const servicesForAssignment = currentServices[0]?.duration_minutes != null ? currentServices : FALLBACK_SERVICES_ADMIN;
  const staffServiceMap = {}; // staff_id -> Set(service_id)
  (assignError || !assignData ? [] : assignData).forEach((row) => {
    if (!staffServiceMap[row.staff_id]) staffServiceMap[row.staff_id] = new Set();
    staffServiceMap[row.staff_id].add(row.service_id);
  });

  ownerTabContent.innerHTML = `
    <button type="button" class="owner-add-btn" id="btnNewStaff"><i class="fa-solid fa-plus"></i> Add a stylist</button>
    <div class="owner-form-card" id="stfForm" hidden>
    <h4 class="owner-section-title" id="stfFormTitle">New stylist</h4>
    <input type="hidden" id="stfId" />
    <div class="owner-form-grid">
      <div class="block-field"><label>Name</label><input type="text" id="stfName" /></div>
      <div class="block-field"><label>Role (EN)</label><input type="text" id="stfRole" /></div>
      <div class="block-field"><label>Role (NO)</label><input type="text" id="stfRoleNo" /></div>
      <div class="block-field"><label>Instagram URL</label><input type="text" id="stfInstagram" /></div>
      <div class="block-field full"><label>Bio (EN)</label><input type="text" id="stfBio" /></div>
      <div class="block-field full"><label>Bio (NO)</label><input type="text" id="stfBioNo" /></div>
      <div class="block-field"><label>Sort order</label><input type="number" id="stfSortOrder" value="0" /></div>
      <div class="block-field full"><label>External booking URL (if not bookable here)</label><input type="text" id="stfExternalUrl" /></div>
      <div class="block-field full"><label>External booking button text</label><input type="text" id="stfExternalLabel" placeholder="e.g. Book on Timma" /></div>
    </div>
    ${ownerPhotoFieldHtml({ fileId: 'stfPhotoFile', previewId: 'stfPhotoPreview', previewEmptyId: 'stfPhotoPreviewEmpty', statusId: 'stfPhotoStatus', hiddenId: 'stfPhotoUrl', label: 'Photo' })}
    <label class="owner-checkbox-row" style="margin-bottom:0.6rem;margin-top:1rem;"><input type="checkbox" id="stfBookable" checked /> Bookable in this system</label>
    <label class="owner-checkbox-row" style="margin-bottom:0.6rem;"><input type="checkbox" id="stfOverlap" /> Can take a second client while a balayage develops</label>
    <label class="owner-checkbox-row" style="margin-bottom:1rem;"><input type="checkbox" id="stfActive" checked /> Active</label>
    <p style="font-size:0.72rem;text-transform:uppercase;letter-spacing:0.05em;color:var(--sched-text-muted);margin-bottom:0.6rem;">Services this stylist performs</p>
    <div id="stfServiceChecklist" class="stf-service-checklist">
      ${OWNER_CATEGORIES.map((cat) => `
        <div class="stf-service-cat-label">${cat}</div>
        ${servicesForAssignment.filter((s) => s.category === cat).map((s) => `
          <label class="owner-checkbox-row"><input type="checkbox" class="stf-service-cb" value="${s.id}" /> ${s.name}</label>
        `).join('')}
      `).join('')}
    </div>
    <div class="owner-form-actions" style="margin-top:1rem;">
      <button type="button" id="btnSaveStaff" class="block-save-btn" style="width:auto;flex:1;">Save stylist</button>
      <button type="button" id="btnCancelStaffEdit" class="owner-cancel-edit-btn" style="display:none;">Cancel</button>
    </div>
    <div id="stfStatusMsg" class="owner-status-msg"></div>
    </div>
    <div id="stfListMsg" class="owner-status-msg"></div>
    <div class="owner-list" id="stfList"></div>
  `;
  wireOwnerPhotoPicker({ fileId: 'stfPhotoFile', previewId: 'stfPhotoPreview', previewEmptyId: 'stfPhotoPreviewEmpty', statusId: 'stfPhotoStatus', hiddenId: 'stfPhotoUrl', folder: 'staff' });

  function setCheckedServices(serviceIdSet) {
    document.querySelectorAll('.stf-service-cb').forEach((cb) => { cb.checked = serviceIdSet ? serviceIdSet.has(cb.value) : false; });
  }

  function resetStaffForm() {
    document.getElementById('stfFormTitle').textContent = 'New stylist';
    ['stfId', 'stfName', 'stfRole', 'stfRoleNo', 'stfInstagram', 'stfBio', 'stfBioNo', 'stfPhotoUrl', 'stfExternalUrl', 'stfExternalLabel'].forEach((id) => { document.getElementById(id).value = ''; });
    document.getElementById('stfSortOrder').value = '0';
    document.getElementById('stfBookable').checked = true;
    document.getElementById('stfOverlap').checked = false;
    document.getElementById('stfActive').checked = true;
    document.getElementById('btnCancelStaffEdit').style.display = 'none';
    document.getElementById('stfPhotoStatus').textContent = '';
    setOwnerPhotoPreview({ previewId: 'stfPhotoPreview', previewEmptyId: 'stfPhotoPreviewEmpty', url: null });
    setCheckedServices(null);
  }

  function renderStaffList() {
    const list = document.getElementById('stfList');
    if (!staffList.length) { list.innerHTML = '<p class="owner-empty">No staff yet.</p>'; return; }
    list.innerHTML = staffList.map((s) => `
      <div class="owner-list-row">
        <div class="owner-list-row-main">
          <div class="owner-list-row-title">${s.name}</div>
          <div class="owner-list-row-meta">${s.role}${s.bookable ? '' : ' · Not bookable'}${s.allow_overlap_booking ? ' · Overlap-eligible' : ''}</div>
        </div>
        ${!s.active ? '<span class="owner-status-pill" style="background:#f0f0f2;color:var(--sched-text-muted);">Inactive</span>' : ''}
        <div class="owner-list-row-actions">
          <button type="button" class="owner-icon-btn edit" data-id="${s.id}" aria-label="Edit"><i class="fa-solid fa-pen"></i></button>
        </div>
      </div>
    `).join('');
    list.querySelectorAll('.owner-icon-btn.edit').forEach((btn) => {
      btn.addEventListener('click', () => {
        const s = staffList.find((x) => x.id === btn.dataset.id);
        if (!s) return;
        document.getElementById('stfFormTitle').textContent = `Editing ${s.name}`;
        document.getElementById('stfId').value = s.id;
        document.getElementById('stfName').value = s.name || '';
        document.getElementById('stfRole').value = s.role || '';
        document.getElementById('stfRoleNo').value = s.role_no || '';
        document.getElementById('stfInstagram').value = s.instagram || '';
        document.getElementById('stfBio').value = s.bio || '';
        document.getElementById('stfBioNo').value = s.bio_no || '';
        document.getElementById('stfPhotoUrl').value = s.photo_url || '';
        document.getElementById('stfPhotoStatus').textContent = '';
        setOwnerPhotoPreview({ previewId: 'stfPhotoPreview', previewEmptyId: 'stfPhotoPreviewEmpty', url: s.photo_url || null });
        document.getElementById('stfExternalUrl').value = s.external_booking_url || '';
        document.getElementById('stfExternalLabel').value = s.external_booking_label || '';
        document.getElementById('stfSortOrder').value = s.sort_order ?? 0;
        document.getElementById('stfBookable').checked = !!s.bookable;
        document.getElementById('stfOverlap').checked = !!s.allow_overlap_booking;
        document.getElementById('stfActive').checked = !!s.active;
        setCheckedServices(staffServiceMap[s.id]);
        stfFormUi.open();
      });
    });
  }
  const stfFormUi = ownerFormToggle({ formId: 'stfForm', addBtnId: 'btnNewStaff', cancelBtnId: 'btnCancelStaffEdit', reset: resetStaffForm, focusId: 'stfName' });
  renderStaffList();
  document.getElementById('btnSaveStaff').addEventListener('click', async () => {
    const statusEl = document.getElementById('stfStatusMsg');
    const name = document.getElementById('stfName').value.trim();
    const role = document.getElementById('stfRole').value.trim();
    if (!name || !role) { statusEl.textContent = 'Name and role are required.'; statusEl.style.color = '#dc2626'; return; }
    statusEl.textContent = 'Saving…'; statusEl.style.color = 'var(--sched-text-muted)';
    const { data: savedStaff, error } = await upsertStaffAdmin({
      pin: currentPin, id: document.getElementById('stfId').value || null,
      name, role, roleNo: document.getElementById('stfRoleNo').value.trim(),
      bio: document.getElementById('stfBio').value.trim(), bioNo: document.getElementById('stfBioNo').value.trim(),
      photoUrl: document.getElementById('stfPhotoUrl').value.trim(), instagram: document.getElementById('stfInstagram').value.trim(),
      bookable: document.getElementById('stfBookable').checked,
      externalBookingUrl: document.getElementById('stfExternalUrl').value.trim(),
      externalBookingLabel: document.getElementById('stfExternalLabel').value.trim(),
      allowOverlapBooking: document.getElementById('stfOverlap').checked,
      sortOrder: parseInt(document.getElementById('stfSortOrder').value, 10) || 0,
      active: document.getElementById('stfActive').checked,
    });
    if (error) { statusEl.textContent = 'Error: ' + error.message; statusEl.style.color = '#dc2626'; return; }
    const checkedServiceIds = [...document.querySelectorAll('.stf-service-cb:checked')].map((cb) => cb.value);
    if (savedStaff?.id) {
      const { error: svcErr } = await setStaffServicesAdmin({ pin: currentPin, staffId: savedStaff.id, serviceIds: checkedServiceIds });
      if (svcErr) { statusEl.textContent = 'Saved stylist, but services failed: ' + svcErr.message; statusEl.style.color = '#dc2626'; return; }
    }
    await renderOwnerStaffTab();
    ownerFlash('stfListMsg', `✓ Saved ${name}.`);
    loadStaff();
  });
}

// Which action buttons make sense for a given current status — no point
// showing "Confirm" on a booking that's already been cancelled.
function ownerBookingActionsFor(status) {
  const actions = [];
  if (status === 'pending' || status === 'confirmed') actions.push({ type: 'move', cls: 'move', icon: 'fa-arrows-up-down-left-right', label: 'Move' });
  if (status === 'pending' || status === 'confirmed' || status === 'arrived') actions.push({ type: 'status', status: 'completed', cls: 'complete', icon: 'fa-flag-checkered', label: 'Mark done' });
  if (status !== 'cancelled' && status !== 'completed') actions.push({ type: 'status', status: 'cancelled', cls: 'cancel', icon: 'fa-xmark', label: 'Cancel' });
  return actions;
}

async function renderOwnerBookingsTab() {
  ownerTabContent.innerHTML = `
    <div class="owner-filter-row">
      <button type="button" id="btnAddBooking" class="owner-action-btn move" style="flex-shrink:0;"><i class="fa-solid fa-plus"></i> New booking</button>
      <button type="button" id="btnRefreshAdmBookings" class="owner-cancel-edit-btn owner-refresh-btn"><i class="fa-solid fa-rotate-right"></i> Refresh</button>
    </div>
    <div class="history-search-row" style="margin-bottom:0.9rem;">
      <i class="fa-solid fa-magnifying-glass history-search-icon"></i>
      <input type="text" id="admBkSearch" class="history-search-input" placeholder="Search name, phone, email or reference…" />
      <button type="button" id="admBkSearchClear" class="history-search-clear" style="display:none;" aria-label="Clear search"><i class="fa-solid fa-xmark"></i></button>
    </div>
    <div class="owner-filter-row">
      ${ownerDatePickerHtml({ btnId: 'admBkDateBtn', labelId: 'admBkDateLabel', popoverId: 'admBkDatePop', prevId: 'admBkDatePrev', nextId: 'admBkDateNext', monthLabelId: 'admBkDateMonth', gridId: 'admBkDateGrid', placeholder: 'From date' })}
      ${ownerPillRowHtml({
        id: 'admBkStatusPills', active: '',
        options: [
          { value: '', label: 'All' }, { value: 'confirmed', label: 'Confirmed' },
          { value: 'arrived', label: 'Arrived' }, { value: 'no_show', label: 'No-show' },
          { value: 'completed', label: 'Completed' }, { value: 'cancelled', label: 'Cancelled' },
        ],
      })}
    </div>
    <div id="admBkCount" class="owner-count-line"></div>
    <div id="admBkList"><p class="owner-empty">Loading…</p></div>
  `;
  const datePicker = wireOwnerDatePicker({ btnId: 'admBkDateBtn', labelId: 'admBkDateLabel', popoverId: 'admBkDatePop', prevId: 'admBkDatePrev', nextId: 'admBkDateNext', monthLabelId: 'admBkDateMonth', gridId: 'admBkDateGrid', placeholder: 'From date', onSelect: load });
  const statusPills = wireOwnerPillRow({ id: 'admBkStatusPills', onChange: load });
  const searchInput = document.getElementById('admBkSearch');
  const searchClear = document.getElementById('admBkSearchClear');
  let loadedRows = [];

  /** The fee on a late cancellation or a no-show, and what can be done about
   *  it. Priced automatically by the cancellation policy, but whether to charge it -
   *  and how much - is a judgement about a particular client, so the waiver
   *  and a different figure are both one press away.
   *
   *  Shown only where there is a fee to decide about; an ordinary booking
   *  carries none of this. */
  function cancellationFeeHtml(b) {
    if (!b.late_cancellation && b.status !== 'no_show') return '';
    const why = b.status === 'no_show' ? 'Did not turn up' : 'Cancelled late';
    // A test never costs anyone anything (0081), so no warning and no buttons.
    if (isTestBooking(b)) {
      return '<div class="owner-fee-box none"><span><i class="fa-solid fa-circle-info"></i> ' + why
        + ' &middot; test booking, so no fee</span></div>';
    }
    const notice = (b.hours_notice != null && b.status !== 'no_show')
      ? ' &middot; ' + Math.max(0, Math.round(b.hours_notice)) + 'h notice' : '';

    // Whether to charge it is the owner's call, so the buttons are hers; the
    // team sees what was decided.
    const own = isOwnerMode;
    if (b.cancellation_fee_waived) {
      return '<div class="owner-fee-box waived">'
        + '<span><i class="fa-solid fa-circle-check"></i> ' + why + notice
        + ' &middot; <strong>not charged</strong></span>'
        + (own ? '<button type="button" class="owner-fee-btn" data-fee-unwaive="' + escHtml(b.id) + '">Charge after all</button>' : '')
        + '</div>';
    }
    if (b.cancellation_fee == null) {
      // No fixed price means nothing to work the fee out from. Saying so beats an empty space.
      return '<div class="owner-fee-box none">'
        + '<span><i class="fa-solid fa-circle-info"></i> ' + why + notice
        + ' &middot; no set price, so no fee was worked out</span>'
        + (own ? '<button type="button" class="owner-fee-btn" data-fee-set="' + escHtml(b.id) + '">Set an amount</button>' : '')
        + '</div>';
    }
    const paid = b.cancellation_fee_settled;
    return '<div class="owner-fee-box' + (paid ? ' settled' : '') + '">'
      + '<span><i class="fa-solid fa-triangle-exclamation"></i> ' + why + notice
      + ' &middot; <strong>' + Number(b.cancellation_fee).toLocaleString('nb-NO') + ' kr</strong> '
      + (paid ? 'paid' : 'owed') + '</span>'
      + (paid || !own ? '' :
          '<span class="owner-fee-actions">'
          + '<button type="button" class="owner-fee-btn" data-fee-set="' + escHtml(b.id) + '">Change amount</button>'
          + '<button type="button" class="owner-fee-btn waive" data-fee-waive="' + escHtml(b.id) + '">Do not charge</button>'
          + '</span>')
      + '</div>';
  }

  function renderList() {
    const list = document.getElementById('admBkList');
    const countLine = document.getElementById('admBkCount');
    const q = searchInput.value.trim().toLowerCase().replace(/^#\s*/, '');
    const filtered = !q ? loadedRows : loadedRows.filter((b) =>
      b.customer_name.toLowerCase().includes(q) || (b.customer_phone || '').includes(q) || (b.customer_email || '').toLowerCase().includes(q)
      || (b.booking_ref || '').toLowerCase().includes(q));
    if (!filtered.length) { list.innerHTML = `<p class="owner-empty">${q ? 'No matching bookings.' : 'No bookings found.'}</p>`; countLine.textContent = ''; return; }
    countLine.textContent = `${filtered.length} booking${filtered.length === 1 ? '' : 's'}`;
    let html = '';
    let lastDate = null;
    filtered.forEach((b) => {
      if (b.date !== lastDate) {
        lastDate = b.date;
        html += `<div class="owner-date-header">${new Date(b.date + 'T00:00:00').toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' })}</div>`;
      }
      const actions = ownerBookingActionsFor(b.status);
      html += `
        <div class="owner-booking-card ${b.status}" data-id="${b.id}">
          <div class="owner-booking-top">
            <span class="owner-booking-time">${fmtTime(b.start_time)}</span>
            <div class="owner-booking-main">
              <div class="owner-booking-name">${escHtml(clientName(b.customer_name))} - ${escHtml(b.service_name)}</div>
              <div class="owner-booking-meta">${escHtml(b.staff_name)} · ${b.customer_phone || 'No phone'}${b.customer_email ? ' · ' + b.customer_email : ''}</div>
              ${b.addons ? `<div class="owner-booking-notes"><i class="fa-solid fa-plus"></i> ${escHtml(b.addons)}</div>` : ''}
              ${b.notes ? `<div class="owner-booking-notes"><i class="fa-solid fa-note-sticky"></i> ${escHtml(b.notes)}</div>` : ''}
            </div>
            <span class="sched-status ${b.rejected_at ? 'rejected' : b.status}">${statusLabel(b)}</span>
          </div>
          ${b.status === 'completed' && b.amount_charged != null
            ? `<div class="owner-booking-amount">${Number(b.amount_charged).toLocaleString('en-US')} NOK charged${expectedLabel(b) ? ` · expected ${expectedLabel(b)}` : ''}</div>`
            : (expectedLabel(b) ? `<div class="owner-booking-amount owner-booking-expected">Expected ${expectedLabel(b)}</div>` : '')}
          ${cancellationFeeHtml(b)}
          ${actions.length ? `
          <div class="owner-booking-actions">
            ${actions.map((a) => `<button type="button" class="owner-action-btn ${a.cls}" data-type="${a.type}"${a.status ? ` data-status="${a.status}"` : ''}><i class="fa-solid ${a.icon}"></i> ${a.label}</button>`).join('')}
          </div>` : ''}
        </div>
      `;
    });
    list.innerHTML = html;
    list.querySelectorAll('[data-fee-waive]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        btn.disabled = true;
        const { error } = await waiveCancellationFee({ pin: currentPin, bookingId: btn.dataset.feeWaive });
        if (error) { alert('Could not save: ' + error.message); btn.disabled = false; return; }
        load();
      });
    });
    list.querySelectorAll('[data-fee-unwaive]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        btn.disabled = true;
        const { error } = await unwaiveCancellationFee({ pin: currentPin, bookingId: btn.dataset.feeUnwaive });
        if (error) { alert('Could not save: ' + error.message); btn.disabled = false; return; }
        load();
      });
    });
    list.querySelectorAll('[data-fee-set]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        // Zero is a real answer here - it waives the fee - so it is offered
        // rather than making the owner guess which button means nothing.
        const raw = prompt('What should the client be charged, in kroner? Enter 0 to charge nothing.');
        if (raw === null) return;
        const amount = parseFloat(String(raw).replace(',', '.'));
        if (!Number.isFinite(amount) || amount < 0) { alert('Enter a number of zero or more.'); return; }
        btn.disabled = true;
        const { error } = await setCancellationFee({ pin: currentPin, bookingId: btn.dataset.feeSet, amount });
        if (error) { alert('Could not save: ' + error.message); btn.disabled = false; return; }
        load();
      });
    });
    list.querySelectorAll('.owner-booking-card').forEach((card) => {
      card.querySelectorAll('.owner-action-btn').forEach((btn) => {
        btn.addEventListener('click', async () => {
          const booking = loadedRows.find((bk) => bk.id === card.dataset.id);
          if (btn.dataset.type === 'move') { if (booking) { closeOwnerPanel(); startMoveMode(booking); } return; }
          if (btn.dataset.type === 'status' && btn.dataset.status === 'completed') { if (booking) openCompleteModal(booking); return; }
          const status = btn.dataset.status;
          if (status === 'cancelled' && !confirm('Cancel this booking?')) return;
          const { error: upErr } = await updateBookingStatusAdmin({ pin: currentPin, bookingId: card.dataset.id, status });
          if (upErr) { alert('Could not update: ' + upErr.message); return; }
          load();
        });
      });
    });
  }

  async function load() {
    const list = document.getElementById('admBkList');
    list.innerHTML = '<p class="owner-empty">Loading…</p>';
    const fromDate = datePicker.value;
    const statusFilter = statusPills.value;
    const { data, error } = await fetchBookingsAdmin({ pin: currentPin, dateFrom: fromDate, status: statusFilter });
    let rows = data;
    if (error) {
      rows = [...fallbackWindowBookings(todayStr()), ...fallbackHistoryBookings(todayStr())]
        .filter((b) => (!fromDate || b.date >= fromDate) && (!statusFilter || b.status === statusFilter));
    }
    loadedRows = (rows || []).slice().sort((a, b) => (a.date + a.start_time).localeCompare(b.date + b.start_time));
    renderList();
  }
  searchInput.addEventListener('input', () => { searchClear.style.display = searchInput.value ? '' : 'none'; renderList(); });
  searchClear.addEventListener('click', () => { searchInput.value = ''; searchClear.style.display = 'none'; renderList(); });
  document.getElementById('btnRefreshAdmBookings').addEventListener('click', load);
  document.getElementById('btnAddBooking').addEventListener('click', () => openAddBookingModal());
  load();
}

const OWNER_WEEKDAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
// The week as it is lived here: Monday to Sunday. The numbers stay Postgres's.
const OWNER_WEEK_ORDER = [1, 2, 3, 4, 5, 6, 0];
async function renderOwnerHoursTab() {
  ownerTabContent.innerHTML = `
    <div class="hrs-week">
    <h4 class="owner-section-title">Every week</h4>
    <p class="hrs-help">To close for part of a day, split it: tap <strong>Add another opening</strong> and give each part its own times. The gap between them is closed - nobody can be booked in it, online or here.</p>
    <div id="admHoursGrid" style="margin-bottom:1rem;"><p class="owner-empty">Loading…</p></div>
    <div class="hrs-save-bar">
      <button type="button" id="btnSaveHours" class="block-save-btn">Save weekly hours</button>
    </div>
    <div id="admHoursStatus" class="owner-status-msg hrs-week-status"></div>
    </div>

    <h4 class="owner-section-title">One date</h4>
    <p class="hrs-help">Different hours on one day, or closed all day - a holiday, a course, closing early. It applies to everyone that day, Hadi too.</p>
    <div class="hrs-date-form">
      <div class="block-field"><label for="dhDate">Date</label><input type="date" id="dhDate" /></div>
      <label class="hrs-closed-label"><input type="checkbox" id="dhClosed" /> Closed all day</label>
      <div id="dhPeriods"></div>
      <div class="block-field"><label for="dhNote">Reason (optional)</label><input type="text" id="dhNote" maxlength="80" placeholder="Christmas, staff course…" /></div>
    </div>
    <button type="button" id="btnSaveDateHours" class="block-save-btn" style="margin-bottom:0.6rem;">Save this date</button>
    <div id="dhStatus" class="owner-status-msg" style="margin-bottom:1rem;"></div>
    <div class="owner-list" id="dhList" style="margin-bottom:1.75rem;"></div>

    <h4 class="owner-section-title">Stylists who close at another time</h4>
    <p style="font-size:0.78rem;color:var(--sched-text-muted);margin:-0.5rem 0 1rem;">For a stylist who closes later or earlier than the salon's general hours on a specific day - e.g. Kani stays until 18:00 on Mon/Wed/Fri.</p>
    <div class="owner-form-grid">
      <div class="block-field"><label>Stylist</label><select id="hoStaff"></select></div>
      <div class="block-field"><label>Day</label><select id="hoWeekday">${OWNER_WEEK_ORDER.map((i) => `<option value="${i}">${OWNER_WEEKDAY_NAMES[i]}</option>`).join('')}</select></div>
      <div class="block-field full"><label>Closes at</label><input type="time" id="hoCloseTime" /></div>
    </div>
    <button type="button" id="btnSaveHourOverride" class="block-save-btn" style="margin-bottom:0.6rem;">Save closing time</button>
    <div id="hoStatus" class="owner-status-msg" style="margin-bottom:1.25rem;"></div>
    <div class="owner-list" id="hoList"></div>
  `;

  const hoStaff = document.getElementById('hoStaff');
  currentStaff.forEach((s) => {
    const opt = document.createElement('option');
    opt.value = s.id; opt.textContent = s.name;
    hoStaff.appendChild(opt);
  });

  async function loadHourOverrides() {
    const list = document.getElementById('hoList');
    list.innerHTML = '<p class="owner-empty">Loading…</p>';
    const { data, error } = await fetchStaffHoursOverridesAdmin(currentPin);
    if (error) { list.innerHTML = `<p class="owner-empty">Could not load: ${error.message}</p>`; return; }
    if (!data || !data.length) { list.innerHTML = '<p class="owner-empty">No overrides - everyone follows the salon\'s general hours.</p>'; return; }
    list.innerHTML = data.map((o) => `
      <div class="owner-list-row">
        <div class="owner-list-row-main">
          <div class="owner-list-row-title">${escHtml(o.staff_name)}</div>
          <div class="owner-list-row-meta">${OWNER_WEEKDAY_NAMES[o.weekday]} - closes at ${fmtTime(o.close_time)}</div>
        </div>
        <div class="owner-list-row-actions"><button type="button" class="owner-icon-btn delete" data-id="${o.id}" aria-label="Remove"><i class="fa-solid fa-trash"></i></button></div>
      </div>
    `).join('');
    list.querySelectorAll('.owner-icon-btn.delete').forEach((btn) => {
      btn.addEventListener('click', async () => {
        if (!confirm('Remove this override?')) return;
        const { error: delErr } = await deleteStaffHoursOverrideAdmin({ pin: currentPin, id: btn.dataset.id });
        if (delErr) { alert('Could not delete: ' + delErr.message); return; }
        loadHourOverrides();
      });
    });
  }
  loadHourOverrides();

  document.getElementById('btnSaveHourOverride').addEventListener('click', async () => {
    const statusEl = document.getElementById('hoStatus');
    const closeTime = document.getElementById('hoCloseTime').value;
    if (!closeTime) { statusEl.textContent = 'Pick a closing time.'; statusEl.style.color = '#dc2626'; return; }
    statusEl.textContent = 'Saving…'; statusEl.style.color = 'var(--sched-text-muted)';
    const { error } = await upsertStaffHoursOverrideAdmin({
      pin: currentPin, staffId: hoStaff.value, weekday: parseInt(document.getElementById('hoWeekday').value, 10), closeTime,
    });
    if (error) { statusEl.textContent = 'Error: ' + error.message; statusEl.style.color = '#dc2626'; return; }
    statusEl.textContent = '✓ Saved.'; statusEl.style.color = '#059669';
    document.getElementById('hoCloseTime').value = '';
    loadHourOverrides();
  });

  // ── Every week ──
  const weekEditors = {};   // weekday -> { editor, closedBox }
  const weekSaved = {};     // weekday -> what is stored, to save only what changed
  async function loadWeekly() {
    const grid = document.getElementById('admHoursGrid');
    await loadHours();
    grid.innerHTML = '';
    for (const w of OWNER_WEEK_ORDER) {
      const d = (currentBusinessHours || []).find((h) => !h.date && h.weekday === w)
        || { weekday: w, open_time: '11:00', close_time: '17:30', closed: w === 0 || w === 6 };
      const periods = periodsOf({ ...d, closed: false });
      weekSaved[w] = hoursKey(!!d.closed, periods);
      const row = document.createElement('div');
      row.className = 'hrs-row' + (d.closed ? ' is-closed' : '');
      row.dataset.weekday = w;
      row.innerHTML = `
        <span class="hrs-day">${OWNER_WEEKDAY_NAMES[w]}</span>
        <div class="hrs-periods-slot"></div>
        <label class="hrs-closed-label"><input type="checkbox" class="hrs-closed" ${d.closed ? 'checked' : ''} /> Closed</label>
      `;
      const editor = periodsEditor(row.querySelector('.hrs-periods-slot'), periods, OWNER_WEEKDAY_NAMES[w]);
      const closedBox = row.querySelector('.hrs-closed');
      closedBox.addEventListener('change', () => row.classList.toggle('is-closed', closedBox.checked));
      weekEditors[w] = { editor, closedBox };
      grid.appendChild(row);
    }
  }

  const weekStatusEl = document.getElementById('admHoursStatus');
  new MutationObserver(() => weekStatusEl.scrollIntoView({ block: 'nearest', behavior: 'smooth' }))
    .observe(weekStatusEl, { childList: true, characterData: true, subtree: true });
  document.getElementById('btnSaveHours').addEventListener('click', async () => {
    const statusEl = document.getElementById('admHoursStatus');
    const btn = document.getElementById('btnSaveHours');
    const changes = [];
    for (const w of OWNER_WEEK_ORDER) {
      const { editor, closedBox } = weekEditors[w] || {};
      if (!editor) continue;
      const closed = closedBox.checked;
      const checked = closed ? { periods: editor.read() } : checkPeriods(editor.read());
      if (checked.error) {
        statusEl.textContent = `${OWNER_WEEKDAY_NAMES[w]}: ${checked.error}`; statusEl.style.color = '#dc2626';
        return;
      }
      if (hoursKey(closed, checked.periods) !== weekSaved[w]) changes.push({ w, closed, periods: checked.periods });
    }
    if (!changes.length) { statusEl.textContent = 'Nothing has changed.'; statusEl.style.color = 'var(--sched-text-muted)'; return; }
    statusEl.textContent = 'Saving…'; statusEl.style.color = 'var(--sched-text-muted)';
    btn.disabled = true;
    for (const c of changes) {
      const { error } = await saveWeeklyHours({
        pin: currentPin, weekday: c.w, closed: c.closed, periods: c.periods, actorStaffId: currentActorStaffId,
      });
      if (error) {
        btn.disabled = false;
        statusEl.textContent = `${OWNER_WEEKDAY_NAMES[c.w]}: ${error.message}`; statusEl.style.color = '#dc2626';
        return;
      }
      weekSaved[c.w] = hoursKey(c.closed, c.periods);
    }
    btn.disabled = false;
    const said = `✓ Saved ${changes.map((c) => OWNER_WEEKDAY_NAMES[c.w]).join(', ')}.`;
    statusEl.textContent = said; statusEl.style.color = '#059669';
    await refreshAfterHoursChange();
    showHoursClashes(statusEl, todayStr(), addDays(todayStr(), 120), said);
  });

  // ── One date ──
  const dhDate = document.getElementById('dhDate');
  const dhClosed = document.getElementById('dhClosed');
  const dhPeriodsEl = document.getElementById('dhPeriods');
  const dhNote = document.getElementById('dhNote');
  dhDate.min = todayStr();
  const dateEditor = periodsEditor(dhPeriodsEl, [{ start: '11:00', end: '17:30' }], 'That day');
  const syncDateClosed = () => { dhPeriodsEl.style.display = dhClosed.checked ? 'none' : ''; };
  dhClosed.addEventListener('change', syncDateClosed);
  // Picking a date starts from what that day has now: its own hours if it
  // already has some, otherwise the weekday's.
  function fillDateForm(iso) {
    const own = (currentBusinessHours || []).find((h) => h.date === iso);
    const h = own || hoursForDate(iso);
    dhClosed.checked = !!(own && own.closed);
    dateEditor.set(periodsOf(h && !h.closed ? h : { open_time: '11:00', close_time: '17:30' }));
    dhNote.value = (own && own.note) || '';
    syncDateClosed();
  }
  dhDate.addEventListener('change', () => { if (dhDate.value) fillDateForm(dhDate.value); });

  function renderDateList() {
    const list = document.getElementById('dhList');
    const rows = (currentBusinessHours || []).filter((h) => h.date && h.date >= todayStr())
      .sort((a, b) => a.date.localeCompare(b.date));
    if (!rows.length) { list.innerHTML = '<p class="owner-empty">No dates with their own hours.</p>'; return; }
    list.innerHTML = rows.map((h) => `
      <div class="owner-list-row">
        <div class="owner-list-row-main">
          <div class="owner-list-row-title">${new Date(h.date + 'T00:00:00').toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' })}</div>
          <div class="owner-list-row-meta">${h.closed ? 'Closed all day' : escHtml(periodsOf(h).map((p) => `${p.start}–${p.end}`).join(', '))}${h.note ? ' · ' + escHtml(h.note) : ''}</div>
        </div>
        <div class="owner-list-row-actions">
          <button type="button" class="owner-icon-btn edit" data-edit="${h.date}" aria-label="Change"><i class="fa-solid fa-pen"></i></button>
          <button type="button" class="owner-icon-btn delete" data-clear="${h.date}" aria-label="Back to normal hours"><i class="fa-solid fa-trash"></i></button>
        </div>
      </div>
    `).join('');
    list.querySelectorAll('[data-edit]').forEach((btn) => btn.addEventListener('click', () => {
      dhDate.value = btn.dataset.edit;
      fillDateForm(btn.dataset.edit);
      dhDate.scrollIntoView({ block: 'center', behavior: 'smooth' });
    }));
    list.querySelectorAll('[data-clear]').forEach((btn) => btn.addEventListener('click', async () => {
      if (!confirm('Go back to the normal hours on this date?')) return;
      const { error } = await clearDateHours({ pin: currentPin, date: btn.dataset.clear, actorStaffId: currentActorStaffId });
      if (error) { alert('Could not change it: ' + error.message); return; }
      await refreshAfterHoursChange();
      renderDateList();
    }));
  }

  document.getElementById('btnSaveDateHours').addEventListener('click', async () => {
    const statusEl = document.getElementById('dhStatus');
    const date = dhDate.value;
    if (!date) { statusEl.textContent = 'Pick a date first.'; statusEl.style.color = '#dc2626'; return; }
    const closed = dhClosed.checked;
    const checked = closed ? { periods: null } : checkPeriods(dateEditor.read());
    if (checked.error) { statusEl.textContent = checked.error; statusEl.style.color = '#dc2626'; return; }
    statusEl.textContent = 'Saving…'; statusEl.style.color = 'var(--sched-text-muted)';
    const { error } = await saveDateHours({
      pin: currentPin, date, closed, periods: checked.periods, note: dhNote.value.trim(), actorStaffId: currentActorStaffId,
    });
    if (error) { statusEl.textContent = 'Error: ' + error.message; statusEl.style.color = '#dc2626'; return; }
    const pretty = new Date(date + 'T00:00:00').toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long' });
    const said = `✓ Saved - ${pretty}: ${closed ? 'closed all day' : checked.periods.map((p) => `${p.start}–${p.end}`).join(', ')}.`;
    statusEl.textContent = said; statusEl.style.color = '#059669';
    await refreshAfterHoursChange();
    renderDateList();
    showHoursClashes(statusEl, date, date, said);
  });

  await loadWeekly();
  renderDateList();
}

// ── OPENING HOURS: SHARED PIECES ──

/** Closed + openings as one comparable string. */
function hoursKey(closed, periods) {
  return closed ? 'closed' : (periods || []).map((p) => `${p.start}-${p.end}`).join(',');
}

/** Openings as typed -> sorted and checked, or the reason they cannot be saved. */
function checkPeriods(list) {
  const rows = (list || []).map((p) => ({ start: (p.start || '').slice(0, 5), end: (p.end || '').slice(0, 5) }));
  if (!rows.length) return { error: 'Add an opening time, or tick Closed.' };
  if (rows.some((p) => !p.start || !p.end)) return { error: 'Every opening needs a start and an end time.' };
  rows.sort((a, b) => a.start.localeCompare(b.start));
  for (let i = 0; i < rows.length; i++) {
    if (rows[i].end <= rows[i].start) return { error: `An opening ends before it starts (${rows[i].start} to ${rows[i].end}).` };
    if (i > 0 && rows[i].start < rows[i - 1].end) return { error: 'Two openings overlap - check the times.' };
  }
  return { periods: rows };
}

/** One day's openings as rows of two times, with "Add another opening".
 *  Underneath, in words, when the salon is closed between them. */
function periodsEditor(container, periods, label) {
  container.classList.add('hrs-periods');
  const read = () => [...container.querySelectorAll('.hrs-period')].map((row) => ({
    start: row.querySelector('.hrs-open').value, end: row.querySelector('.hrs-close').value,
  }));
  const showGaps = () => {
    const el = container.querySelector('.hrs-gaps');
    const rows = read().filter((p) => p.start && p.end).sort((a, b) => a.start.localeCompare(b.start));
    const gaps = [];
    for (let i = 1; i < rows.length; i++) if (rows[i].start > rows[i - 1].end) gaps.push(`${rows[i - 1].end}–${rows[i].start}`);
    el.textContent = gaps.length ? `Closed ${gaps.join(' and ')}` : '';
    el.hidden = !gaps.length;
  };
  const draw = (list) => {
    const rows = list.length ? list : [{ start: '11:00', end: '17:30' }];
    container.innerHTML = rows.map((p, i) => `
      <div class="hrs-period">
        <input type="time" class="hrs-open" aria-label="${escHtml(label)}, opening ${i + 1} starts" value="${escHtml(p.start || '')}" />
        <span class="hrs-to">to</span>
        <input type="time" class="hrs-close" aria-label="${escHtml(label)}, opening ${i + 1} ends" value="${escHtml(p.end || '')}" />
        <button type="button" class="hrs-period-remove" aria-label="Remove this opening" title="Remove this opening"${rows.length < 2 ? ' hidden' : ''}><i class="fa-solid fa-xmark"></i></button>
      </div>`).join('')
      + '<div class="hrs-gaps" hidden></div>'
      + (rows.length < 6 ? '<button type="button" class="hrs-add-period"><i class="fa-solid fa-plus"></i> Add another opening</button>' : '');
    container.querySelectorAll('.hrs-period-remove').forEach((btn, i) => btn.addEventListener('click', () => {
      const cur = read(); cur.splice(i, 1); draw(cur);
    }));
    const add = container.querySelector('.hrs-add-period');
    if (add) add.addEventListener('click', () => {
      const cur = read();
      cur.push({ start: '', end: '' });
      draw(cur);
      const opens = container.querySelectorAll('.hrs-open');
      opens[opens.length - 1].focus();
    });
    container.querySelectorAll('input').forEach((inp) => inp.addEventListener('input', showGaps));
    showGaps();
  };
  draw(periods || []);
  return { read, set: (list) => draw(list || []) };
}

/** After the hours change: the day strip, the grid and the closed times on it. */
async function refreshAfterHoursChange() {
  await Promise.all([
    loadHours(),
    currentPin && windowFrom && windowTo ? loadWindow(currentPin, windowFrom, windowTo).catch(() => {}) : null,
  ]);
  renderDayStrip();
  renderGrid();
}

/** Appointments already booked into time that is now closed. Nothing is
 *  cancelled - they are listed with phone numbers so someone can ring them. */
async function showHoursClashes(statusEl, from, to, saidFirst) {
  const { data, error } = await fetchHoursClashes({ pin: currentPin, dateFrom: from, dateTo: to });
  if (error || !data || !data.length) return;
  const list = data.map((b) =>
    `<div class="block-clash-row"><strong>${new Date(b.date + 'T00:00:00').toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })} ${fmtTime(b.start_time)}</strong> ${escHtml(clientName(b.customer_name))} · ${escHtml(b.service_name)} · ${escHtml(b.staff_name)}`
    + (b.customer_phone ? ` · <a href="tel:${escHtml(b.customer_phone)}">${escHtml(b.customer_phone)}</a>` : '')
    + '</div>').join('');
  statusEl.innerHTML = `${escHtml(saidFirst)} But ${data.length} appointment${data.length === 1 ? ' is' : 's are'} already booked when the salon is now closed:`
    + `<div class="block-clash-list">${list}</div>`
    + '<div class="block-clash-note">They stay on the schedule. Call them to move or cancel.</div>';
  statusEl.style.color = '#b45309';
}

const OWNER_ACTIVITY_META = {
  arrived: { icon: 'fa-check', bg: '#059669', title: (s) => `Checked in a client${s ? ' - ' + s : ''}` },
  no_show: { icon: 'fa-xmark', bg: '#dc2626', title: (s) => `Marked a no-show${s ? ' - ' + s : ''}` },
  confirmed: { icon: 'fa-rotate-left', bg: '#6b7280', title: (s) => `Undid an Arrived/No-show${s ? ' - ' + s : ''}` },
  block_created: { icon: 'fa-ban', bg: '#6b7280', title: (s) => `Blocked time - ${s || 'Whole salon'}` },
  block_removed: { icon: 'fa-rotate-left', bg: '#6b7280', title: (s) => `Removed a block - ${s || 'Whole salon'}` },
  data_export: { icon: 'fa-file-arrow-down', bg: '#6b7280', title: () => 'Downloaded an export' },
  client_data_deleted: { icon: 'fa-user-xmark', bg: '#6b7280', title: () => 'Client details deleted' },
  hours_changed: { icon: 'fa-clock', bg: '#6b7280', title: () => 'Changed the opening hours' },
};
// Anything the list above does not know yet still reads as words, not as a
// database key like "client_data_deleted".
function activityTitleFallback(action) {
  const words = String(action || 'Activity').replace(/_/g, ' ');
  return words.charAt(0).toUpperCase() + words.slice(1);
}
async function renderOwnerActivityTab() {
  ownerTabContent.innerHTML = `
    <div class="owner-filter-row">
      ${ownerDatePickerHtml({ btnId: 'admActDateBtn', labelId: 'admActDateLabel', popoverId: 'admActDatePop', prevId: 'admActDatePrev', nextId: 'admActDateNext', monthLabelId: 'admActDateMonth', gridId: 'admActDateGrid', placeholder: 'From date' })}
      ${ownerPillRowHtml({
        id: 'admActStaffPills', active: '',
        options: [{ value: '', label: 'All' }, ...currentStaff.map((s) => ({ value: s.id, label: s.name }))],
      })}
      <button type="button" id="btnRefreshActivity" class="owner-cancel-edit-btn owner-refresh-btn"><i class="fa-solid fa-rotate-right"></i> Refresh</button>
    </div>
    <div id="admActCount" class="owner-count-line"></div>
    <div id="admActList"><p class="owner-empty">Loading…</p></div>
  `;
  const datePicker = wireOwnerDatePicker({ btnId: 'admActDateBtn', labelId: 'admActDateLabel', popoverId: 'admActDatePop', prevId: 'admActDatePrev', nextId: 'admActDateNext', monthLabelId: 'admActDateMonth', gridId: 'admActDateGrid', placeholder: 'From date', onSelect: load });
  const staffPills = wireOwnerPillRow({ id: 'admActStaffPills', onChange: load });

  async function load() {
    const list = document.getElementById('admActList');
    const countLine = document.getElementById('admActCount');
    countLine.textContent = '';
    list.innerHTML = '<p class="owner-empty">Loading…</p>';
    const fromDate = datePicker.value;
    const staffIdFilter = staffPills.value;
    const { data, error } = await fetchActivityLogAdmin({ pin: currentPin, dateFrom: fromDate, staffId: staffIdFilter });
    let rows = data;
    if (error) {
      const staffName = staffIdFilter ? (currentStaff.find((s) => s.id === staffIdFilter) || {}).name : null;
      rows = fallbackActivityLog(todayStr())
        .filter((a) => (!fromDate || a.created_at.slice(0, 10) >= fromDate) && (!staffName || a.subject_name === staffName));
    }
    if (!rows || !rows.length) { list.innerHTML = '<p class="owner-empty">No activity yet.</p>'; return; }
    countLine.textContent = `${rows.length} event${rows.length === 1 ? '' : 's'}`;
    let html = '<div class="owner-timeline">';
    let lastDate = null;
    rows.forEach((a) => {
      const dateKey = a.created_at.slice(0, 10);
      if (dateKey !== lastDate) {
        lastDate = dateKey;
        html += `<div class="owner-date-header">${new Date(a.created_at).toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' })}</div>`;
      }
      const meta = OWNER_ACTIVITY_META[a.action] || { icon: 'fa-circle', bg: 'var(--sched-text-muted)', title: () => activityTitleFallback(a.action) };
      const time = new Date(a.created_at).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
      html += `
        <div class="owner-timeline-item">
          <span class="owner-timeline-icon" style="background:${meta.bg};"><i class="fa-solid ${meta.icon}"></i></span>
          <div class="owner-timeline-body">
            <div class="owner-timeline-top">
              <div>
                <div class="owner-timeline-title">${escHtml(meta.title(a.subject_name))}</div>
                ${a.detail ? `<div class="owner-timeline-detail">${escHtml(a.detail)}</div>` : ''}
              </div>
              <div class="owner-timeline-meta">
                <div class="owner-timeline-actor">${escHtml(a.actor_name || 'Unknown')}</div>
                <div class="owner-timeline-time">${time}</div>
              </div>
            </div>
          </div>
        </div>
      `;
    });
    html += '</div>';
    list.innerHTML = html;
  }
  document.getElementById('btnRefreshActivity').addEventListener('click', load);
  load();
}

// ── EMAILS THAT COULD NOT BE SENT ── (0079)
// Each one tried five times and failed. "Try again" sends it again now with
// five fresh tries; "Hide" sets it aside. Both take away the red mark.
const EMAIL_KIND = {
  booking_confirmed: 'Booking confirmation', request_received: 'Request received', reminder: 'Reminder', reminder_manual: 'Reminder (sent by hand)',
  cancelled_by_client: 'Cancellation', cancelled_by_salon: 'Cancellation by the salon', booking_links: 'Appointment link',
  booking_moved: 'Appointment moved', no_show: 'No-show', waitlist_joined: 'Waiting list',
};
async function renderEmailProblems() {
  const box = document.getElementById('emailProblems');
  if (!box) return;
  const { data, error } = await fetchEmailProblems({ pin: currentPin }).catch(() => ({ error: true }));
  const rows = !error && Array.isArray(data) ? data : [];
  emailProblemCount = rows.length;
  syncMenuAlert();
  box.hidden = !rows.length;
  if (!rows.length) { box.innerHTML = ''; return; }
  box.innerHTML = `
    <h4 class="owner-section-title"><i class="fa-solid fa-triangle-exclamation"></i> ${rows.length === 1 ? 'An email could not be sent' : rows.length + ' emails could not be sent'}</h4>
    <p class="email-problems-lead">Tried five times each. Try again once the reason below is fixed, or hide it if it is no longer needed.</p>
    ${rows.map((r) => `
      <div class="email-problem" data-id="${escHtml(String(r.id))}">
        <div class="email-problem-main">
          <strong>${escHtml(EMAIL_KIND[r.message_key] || r.message_key)}</strong> to ${escHtml(r.email || '-')}
          <div class="owner-booking-meta">${r.customer_name ? escHtml(r.customer_name) + ' · ' : ''}${r.booking_date
            ? new Date(r.booking_date + 'T00:00:00').toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' }) + (r.booking_time ? ' ' + fmtTime(String(r.booking_time)) : '') + ' · ' : ''}made ${new Date(r.created_at).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}</div>
          ${r.last_error ? `<div class="email-problem-why">${escHtml(String(r.last_error).slice(0, 200))}</div>` : ''}
        </div>
        <div class="email-problem-actions">
          <button type="button" class="owner-action-btn confirm" data-email-retry="${escHtml(String(r.id))}">Try again</button>
          <button type="button" class="owner-action-btn" data-email-hide="${escHtml(String(r.id))}">Hide</button>
        </div>
      </div>`).join('')}`;
  box.querySelectorAll('[data-email-retry], [data-email-hide]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const retry = !!btn.dataset.emailRetry;
      const id = Number(btn.dataset.emailRetry || btn.dataset.emailHide);
      box.querySelectorAll('button').forEach((b) => { b.disabled = true; });
      const { error: err } = await resolveEmailProblem({ pin: currentPin, id, retry });
      if (err) { alert('Could not save: ' + err.message); }
      renderEmailProblems();
    });
  });
}

async function renderOwnerSettingsTab() {
  // Read the live value first so the field shows what's actually in force,
  // not a placeholder the owner might save back unchanged.
  let horizon = 60;
  try {
    const { data, error } = await ownerData('horizon');
    if (!error && Number(data) > 0) horizon = Number(data);
  } catch (e) { /* keep the default */ }

  ownerTabContent.innerHTML = `
    <div id="emailProblems" class="email-problems" hidden></div>
    <h4 class="owner-section-title">Booking window</h4>
    <p style="font-size:0.78rem;color:var(--sched-text-muted);margin-bottom:0.8rem;">
      How far ahead clients can book. It rolls forward on its own every day, so there's nothing to renew.
      Keep it at or below the notice you get for holidays - if the calendar opens further ahead than you
      can see, someone can book into a week you haven't blocked yet.
    </p>
    <div class="set-row">
      <div class="block-field"><label for="setHorizon">Days ahead</label><input type="number" id="setHorizon" inputmode="numeric" min="1" max="365" value="${horizon}" /></div>
      <button type="button" id="btnSaveHorizon" class="block-save-btn">Save</button>
    </div>
    <div id="setHorizonStatus" class="owner-status-msg" style="margin-bottom:1.75rem;"></div>

    <h4 class="owner-section-title">Team PIN</h4>
    <p style="font-size:0.78rem;color:var(--sched-text-muted);margin-bottom:0.8rem;">The everyday PIN every stylist uses to open the schedule. Exactly 4 digits - the first screen has four boxes and signs in as soon as the fourth is typed.</p>
    <div class="set-row">
      <div class="block-field"><label for="setStaffPin">New team PIN</label><input type="text" id="setStaffPin" inputmode="numeric" maxlength="4" autocomplete="off" /></div>
      <button type="button" id="btnSaveStaffPinNew" class="block-save-btn">Save</button>
    </div>
    <div id="setStaffPinStatus" class="owner-status-msg" style="margin-bottom:1.75rem;"></div>

    <h4 class="owner-section-title">Owner PIN or password</h4>
    <p style="font-size:0.78rem;color:var(--sched-text-muted);margin-bottom:0.8rem;">Opens the Owner part of the panel. Keep it different from the team PIN and don't share it with the team. As 4 digits it also works on the first screen and opens the panel with the Owner part already unlocked; a longer password works only in the Owner lock (sign in with the team PIN first).</p>
    <div class="set-row">
      <div class="block-field"><label for="setOwnerPin">New owner PIN or password</label><input type="password" id="setOwnerPin" autocomplete="new-password" /></div>
      <button type="button" id="btnSaveOwnerPinNew" class="block-save-btn">Save</button>
    </div>
    <div id="setOwnerPinStatus" class="owner-status-msg"></div>

    <div id="ownerFaceSection" hidden>
      <h4 class="owner-section-title" style="margin-top:1.75rem;"><span class="face-word">Face ID</span> for the Owner part</h4>
      <p style="font-size:0.78rem;color:var(--sched-text-muted);margin-bottom:0.8rem;">Open the Owner part on this phone with your face instead of typing the password. It only works on the phone you turn it on on, and changing the owner PIN or password turns it off.</p>
      <button type="button" id="btnOwnerFaceToggle" class="block-save-btn" style="width:auto;"></button>
    </div>
  `;

  const faceSection = document.getElementById('ownerFaceSection');
  const faceBtn = document.getElementById('btnOwnerFaceToggle');
  const drawOwnerFace = () => {
    const word = faceWord();
    faceSection.querySelector('.face-word').textContent = word;
    faceBtn.innerHTML = hasFaceUnlock('owner') ? `Turn off ${word} here` : `<i class="fa-solid fa-fingerprint"></i> Turn on ${word} here`;
  };
  faceUnlockSupported().then((ok) => { if (ok) { faceSection.hidden = false; drawOwnerFace(); } });
  faceBtn.addEventListener('click', () => {
    if (hasFaceUnlock('owner')) {
      forgetFaceUnlock('owner');
      localStorage.setItem(FACE_OWNER_AUTO_OFF_KEY, '1');
      drawOwnerFace();
      showFaceBar({ title: `${faceWord()} is off for the Owner part on this phone.`, no: 'Close', autoHide: 5000 });
      return;
    }
    // In the Owner part, the PIN in use is the owner's.
    localStorage.removeItem(FACE_OWNER_AUTO_OFF_KEY);
    turnOnFace('owner', currentPin, { label: 'Studio Serena - Owner' }, drawOwnerFace);
  });

  renderEmailProblems();

  document.getElementById('btnSaveHorizon').addEventListener('click', async () => {
    const statusEl = document.getElementById('setHorizonStatus');
    const days = parseInt(document.getElementById('setHorizon').value, 10);
    if (!Number.isFinite(days) || days < 1 || days > 365) {
      statusEl.textContent = 'Enter a number of days between 1 and 365.';
      statusEl.style.color = '#dc2626';
      return;
    }
    statusEl.textContent = 'Saving…'; statusEl.style.color = 'var(--sched-text-muted)';
    const { error } = await setBookingHorizonAdmin({ pin: currentPin, days });
    if (error) { statusEl.textContent = 'Error: ' + error.message; statusEl.style.color = '#dc2626'; return; }
    // The next visit to Settings shows the new number, not the kept one.
    ownerKept.set('horizon', { res: { data: days, error: null }, at: Date.now() });
    const until = new Date();
    until.setDate(until.getDate() + days);
    statusEl.textContent = `✓ Saved - clients can now book up to ${until.toLocaleDateString('en-US', { day: 'numeric', month: 'long' })}, moving forward a day at a time.`;
    statusEl.style.color = '#059669';
  });

  document.getElementById('btnSaveStaffPinNew').addEventListener('click', async () => {
    const statusEl = document.getElementById('setStaffPinStatus');
    const val = document.getElementById('setStaffPin').value.trim();
    if (!val) { statusEl.textContent = 'Enter a PIN first.'; statusEl.style.color = '#dc2626'; return; }
    if (!/^[0-9]{4}$/.test(val)) { statusEl.textContent = 'The team PIN is 4 digits - one for each box on the first screen.'; statusEl.style.color = '#dc2626'; return; }
    statusEl.textContent = 'Saving…'; statusEl.style.color = 'var(--sched-text-muted)';
    const { error } = await setPinAdmin({ pin: currentPin, key: 'staff_pin', newValue: val });
    if (error) { statusEl.textContent = 'Error: ' + error.message; statusEl.style.color = '#dc2626'; return; }
    // Not left on the screen for anyone looking over a shoulder.
    document.getElementById('setStaffPin').value = '';
    statusEl.textContent = '✓ Saved. Everyone signs in with the new PIN from now on - phones with Face ID ask for it once.'; statusEl.style.color = '#059669';
  });
  document.getElementById('btnSaveOwnerPinNew').addEventListener('click', async () => {
    const statusEl = document.getElementById('setOwnerPinStatus');
    const val = document.getElementById('setOwnerPin').value.trim();
    if (!val) { statusEl.textContent = 'Enter a PIN first.'; statusEl.style.color = '#dc2626'; return; }
    statusEl.textContent = 'Saving…'; statusEl.style.color = 'var(--sched-text-muted)';
    const { error } = await setPinAdmin({ pin: currentPin, key: 'owner_pin', newValue: val });
    if (error) { statusEl.textContent = 'Error: ' + error.message; statusEl.style.color = '#dc2626'; return; }
    // This session was opened with the old one; carry on with the new one.
    currentPin = val;
    savePanelSession();
    document.getElementById('setOwnerPin').value = '';
    const hadFace = hasFaceUnlock('owner');
    forgetFaceUnlock('owner');
    drawOwnerFace();
    statusEl.textContent = '✓ Saved - use it next time you open the Owner part.'
      + (hadFace ? ` ${faceWord()} for it is now off on this phone - it is saved again the next time you type it in the Owner lock.` : '');
    statusEl.style.color = '#059669';
  });
}

let dayStripResizeTimer = null;
window.addEventListener('resize', () => {
  clearTimeout(dayStripResizeTimer);
  dayStripResizeTimer = setTimeout(async () => {
    if (!currentPin) return;
    const next = computeDaysAhead();
    if (next === DAYS_AHEAD) return;
    const grew = next > DAYS_AHEAD;
    DAYS_AHEAD = next;
    if (grew) await loadWindow(currentPin, windowFrom, addDays(windowFrom, DAYS_AHEAD));
    renderDayStrip();
  }, 200);
});

// ── LOAD ──
async function loadStaff() {
  // fetchBookableStaff returns every ACTIVE staff member, bookable or not
  // (the team page needs the non-bookable ones too). The schedule grid only
  // wants people who actually take appointments here — otherwise Heba,
  // Pati and now Taniya each get a column that can never hold anything.
  const { data, error } = await fetchBookableStaff();
  const rows = !error && data && data.length ? data.filter((s) => s.bookable !== false) : null;
  currentStaff = rows && rows.length ? rows : FALLBACK_STAFF;
  syncWorkDaysButton();
  // true when the real list arrived (not the preview stand-in)
  return !!(rows && rows.length);
}
async function loadServices() {
  const { data, error } = await fetchActiveServices();
  currentServices = !error && data && data.length ? data : FALLBACK_SERVICES;
  return currentServices !== FALLBACK_SERVICES;
}

// Opening hours and the per-stylist closing overrides, for the day strip's
// capacity bar. Falls back to the seeded hours so the bar still means
// something in preview mode; an empty override list just means everyone
// works to the general closing time, which is the common case anyway.
async function loadHours() {
  const [hRes, oRes] = await Promise.all([
    fetchBusinessHours().catch(() => ({ error: true })),
    fetchStaffHoursOverrides().catch(() => ({ error: true })),
  ]);
  currentBusinessHours = (!hRes.error && hRes.data && hRes.data.length) ? hRes.data : FALLBACK_BUSINESS_HOURS_SCHED;
  currentHoursOverrides = (!oRes.error && oRes.data) ? oRes.data : FALLBACK_HOURS_OVERRIDES_SCHED;
  return currentBusinessHours !== FALLBACK_BUSINESS_HOURS_SCHED;
}

// ── FETCHED WHILE THE PIN IS TYPED ──
// The stylists, services and opening hours are the same for everyone and need
// no PIN, so they are asked for as soon as the page opens. By the time the
// fourth digit is typed they are here, and signing in waits only for the PIN
// check and the day's bookings. It also opens the connection to the database
// early, so the PIN check itself does not pay for that.
// Used once, and only while fresh; a copy that came back as the preview
// stand-in (no connection when the page opened) is fetched again.
let publicData = null;
function preloadPublic() {
  publicData = { at: Date.now(), staff: loadStaff(), hours: loadHours(), services: loadServices() };
  warmSignIn();
}
// The PIN check and the calls that follow a right PIN, opened in advance so
// the answer comes back in one trip (see warmRpc in supabase-client.js).
function warmSignIn() {
  warmRpc('verify_staff_pin', 'is_owner_pin', 'get_staff_schedule', 'get_blocked_slots');
}
function takePublic(key, load) {
  const pre = publicData && Date.now() - publicData.at < 10 * 60 * 1000 ? publicData[key] : null;
  if (!pre) return load();
  return pre.then((real) => (real ? real : load())).catch(() => load());
}

// Days [from, to] fetched and put in place of what was held for them; the rest
// of the window is kept and the window widened to include them. Used to grow
// the strip a stretch at a time and for the half-minute refresh of a long
// window, so neither fetches months it already has. A part that fails keeps
// what was there rather than emptying the day.
async function loadRange(pin, from, to) {
  const [scheduleRes, blockedRes, workRes] = await Promise.all([
    fetchStaffSchedule({ pin, dateFrom: from, dateTo: to }).catch(() => ({ error: true })),
    fetchBlockedSlotsRange(from, to).catch(() => ({ error: true })),
    fetchWorkingDays({ from, to }).catch(() => ({ error: true })),
  ]);
  const outside = (r) => !r.date || r.date < from || r.date > to;
  const byTime = (a, b) => String(a.date + (a.start_time || '')).localeCompare(String(b.date + (b.start_time || '')));
  if (!scheduleRes.error && scheduleRes.data) currentBookings = currentBookings.filter(outside).concat(scheduleRes.data).sort(byTime);
  if (!blockedRes.error && blockedRes.data) currentBlocked = currentBlocked.filter(outside).concat(blockedRes.data).sort(byTime);
  if (!workRes.error && workRes.data) currentWorkingDays = currentWorkingDays.filter(outside).concat(workRes.data).sort(byTime);
  if (from < windowFrom) windowFrom = from;
  if (to > windowTo) windowTo = to;
  renderPills();
}

async function loadWindow(pin, dateFrom, dateTo) {
  windowFrom = dateFrom; windowTo = dateTo;
  const [scheduleRes, blockedRes, workRes] = await Promise.all([
    fetchStaffSchedule({ pin, dateFrom, dateTo }),
    fetchBlockedSlotsRange(dateFrom, dateTo),
    fetchWorkingDays({ from: dateFrom, to: dateTo }).catch(() => ({ error: true })),
  ]);
  currentBookings = !scheduleRes.error && scheduleRes.data ? scheduleRes.data : fallbackWindowBookings(todayStr());
  currentBlocked = !blockedRes.error && blockedRes.data ? blockedRes.data : [];
  currentWorkingDays = !workRes.error && workRes.data ? workRes.data : [];
  renderPills();
}

// ── OPENING THE PANEL ──
//
// Every RPC here is a 200-400ms round trip - measured, against a database
// that executes the query itself in well under a millisecond - so what
// governs how long this screen takes to appear is how many of those happen
// one after another, not how fast anything is.
//
// It used to await isOwnerPin before starting ANYTHING else, then wait for
// staff, then start the schedule: three round trips in a chain before the
// first booking could be drawn, with the network idle for most of it.
//
// Nothing here actually depends on the owner check except whether one menu
// button is visible, so it no longer gates the rest. The four requests go out
// together and the chain collapses to roughly a single round trip.
async function openSchedule(pin) {
  currentPin = pin;
  savePanelSession();
  selectedDate = todayStr();
  pinScreen.style.display = 'none';

  const ownerP = isOwnerPin(pin).catch(() => ({ error: true }));
  const staffP = takePublic('staff', loadStaff);
  const hoursP = takePublic('hours', loadHours);
  const servicesP = takePublic('services', loadServices);
  publicData = null;

  // Started now rather than inside enterApp, so the day's bookings are already
  // in flight while the identity picker is being shown or skipped. By the time
  // enterApp runs this has usually resolved and the grid draws immediately.
  const windowP = loadWindow(pin, todayStr(), addDays(todayStr(), computeDaysAhead()))
    .catch(() => {});

  // Signing in with the owner PIN opens the owner's sections straight away;
  // with the team PIN they wait behind the Owner lock.
  ownerP.then(({ data, error }) => {
    setOwnerMode(error ? pin === FALLBACK_OWNER_PIN : data === true);
  });
  hoursP.then(() => renderDayStrip());

  await staffP;
  if (currentActorStaffId && currentStaff.some((s) => s.id === currentActorStaffId)) {
    enterApp(pin, windowP);
  } else {
    showIdentityPicker(windowP);
  }
  // Kept referenced so an early rejection cannot surface as an unhandled
  // rejection while the identity picker is open.
  await Promise.allSettled([servicesP, windowP]);
}

// Self-reported identity for attribution ("who marked this arrived?") — not
// real auth, just picked once and remembered on this device (see the
// activity_log comment in 0001_booking_schema.sql for why this is enough).
function showIdentityPicker(pendingWindow) {
  identityList.innerHTML = currentStaff.map((s) => `<button type="button" class="identity-option" data-id="${s.id}">${s.name}</button>`).join('');
  identityList.querySelectorAll('.identity-option').forEach((btn) => {
    btn.addEventListener('click', () => {
      currentActorStaffId = btn.dataset.id;
      localStorage.setItem(IDENTITY_KEY, currentActorStaffId);
      // The schedule has been loading the whole time this picker was on
      // screen, so by the time someone taps their name it is almost always
      // already here.
      enterApp(currentPin, pendingWindow);
    });
  });
  identityScreen.style.display = 'flex';
}

// pendingWindow is the schedule request openSchedule already started. Waiting
// on it rather than issuing a second identical one is the difference between
// the grid appearing at once and it appearing a round trip later - the old
// code fetched the same window twice, once here and once on the way in.
function enterApp(pin, pendingWindow) {
  identityScreen.style.display = 'none';
  refreshFaceToggle();
  // Typed the PIN on a phone that can do Face ID: it is kept behind it now,
  // so next time the page opens with the face (the phone asks first).
  maybeOfferFace();
  scheduleApp.style.display = '';
  topbarActions.style.display = 'flex';
  const me = currentStaff.find((st) => st.id === currentActorStaffId);
  const menuWho = document.getElementById('menuWho');
  if (menuWho) { menuWho.textContent = me ? `Signed in as ${me.name}` : ''; menuWho.hidden = !me; }
  relocateStaffPills();
  DAYS_AHEAD = computeDaysAhead();
  const ready = pendingWindow
    || loadWindow(pin, todayStr(), addDays(todayStr(), DAYS_AHEAD));
  Promise.resolve(ready).then(() => {
    renderDayStrip();
    updateDayLabel();
    renderGrid();
    // The menu is closed by default, so a fee waiting for a decision would
    // otherwise be invisible until someone happened to open it. The badge is
    // the only thing that says it is there.
    refreshFeesBadge();
    refreshHanoBadge();
    refreshNewToday();
    refreshExtBadge();
    refreshEmailProblems();
    syncWorkDaysButton();
    startAutoRefresh();
    refreshWaitlist({ quiet: true });
    loadColourPatterns().then((changed) => { if (changed) renderGrid(); }, () => {});
  });
}

// ── THE DAY KEEPS ITSELF UP TO DATE ──
// A booking made online, or by whoever is on the other phone, used to appear
// only when somebody thought to reload. On a busy afternoon that means the
// grid on the counter is quietly wrong, and two people take the same slot.
//
// Every 30 seconds, and immediately whenever the tab is brought back to the
// front - coming back to it is exactly when the screen has been unwatched
// longest, and is the moment it is most likely to be stale.
const AUTO_REFRESH_MS = 30000;
let autoRefreshTimer = null;

async function refreshNow() {
  // Nothing reloads underneath an open dialog. Half the modals here are a
  // decision in progress - an amount being typed, a move being placed - and
  // redrawing the grid beneath one is how a half-finished action is lost.
  const busy = [...document.querySelectorAll('.appt-popup-overlay')]
    .some((o) => getComputedStyle(o).display !== 'none');
  if (busy || !currentPin || document.hidden) return;
  try {
    // Redrawn only when something actually changed. Rebuilding the whole day
    // every half minute for nothing is what made scrolling it stutter.
    const before = windowSignature();
    if (daysBetween(windowFrom, windowTo) <= 45) {
      await loadWindow(currentPin, windowFrom, windowTo);
    } else {
      // Swiped a long way: refreshing months every half minute would be most
      // of the phone's data. The day on screen and the weeks around it are
      // what anyone is looking at; the rest refreshes when it is reached.
      const from = addDays(selectedDate, -3) < windowFrom ? windowFrom : addDays(selectedDate, -3);
      const end = addDays(selectedDate, Math.max(DAYS_AHEAD, 14));
      await loadRange(currentPin, from, end > windowTo ? windowTo : end);
    }
    if (windowSignature() !== before) renderGrid();
    refreshHanoBadge();
    refreshNewToday();
    // The other counts change less often; every five minutes keeps the red
    // mark on the menu honest without a request every half minute.
    if (Date.now() - countsAt > 5 * 60 * 1000) {
      countsAt = Date.now();
      refreshFeesBadge();
      refreshExtBadge();
      refreshWaitlist({ quiet: true });
      loadColourPatterns().then((changed) => { if (changed) renderGrid(); }, () => {});
      refreshEmailProblems();
    }
  } catch (e) { /* a failed poll is not worth interrupting anyone over */ }
}
let countsAt = Date.now();
function windowSignature() {
  const key = (r) => String(r.id || '') + r.date + (r.staff_id || '') + (r.start_time || '');
  const sorted = (rows) => [...rows].sort((a, b) => key(a).localeCompare(key(b)));
  return JSON.stringify([sorted(currentBookings), sorted(currentBlocked), sorted(currentWorkingDays)]);
}

// The line is drawn at the minute the grid was built, so on a quiet afternoon
// it would sit there being wrong. Redrawn on its own minute tick, without
// touching the rest of the day.
function tickNowLine() {
  if (selectedDate !== todayStr()) return;
  const start = currentGridStart;
  const now = nowMinutes();
  gridWrap.querySelectorAll('.sched-now-line').forEach((l) => {
    l.style.top = `${(now - start) * PX_PER_MIN}px`;
  });
  const label = gridWrap.querySelector('.sched-now-time');
  if (label) {
    label.textContent = minutesToTimeStr(now);
    label.style.top = `${HEADER_OFFSET_PX + (now - start) * PX_PER_MIN}px`;
  }
  const dot = gridWrap.querySelector('.sched-now-dot');
  if (dot) dot.style.top = `${HEADER_OFFSET_PX + (now - start) * PX_PER_MIN}px`;
}

function startAutoRefresh() {
  if (autoRefreshTimer) return;
  setInterval(tickNowLine, 30000);
  autoRefreshTimer = setInterval(refreshNow, AUTO_REFRESH_MS);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) refreshNow(); });
}

function showGate() {
  scheduleApp.style.display = 'none';
  identityScreen.style.display = 'none';
  topbarActions.style.display = 'none';
  pinScreen.style.display = '';
  resetPinBoxes();
  pinError.classList.remove('visible');
  pinInput.focus();
  refreshFaceSignIn();
  // The stylists, services and hours are fetched again while the PIN is
  // being typed, so signing back in waits only for the day's bookings.
  preloadPublic();
}

// ── THE FOUR BOXES ──
// Typing the fourth digit signs in by itself: right, and the schedule opens;
// wrong, and the boxes shake red, empty, and wait for the next try. Each try
// is one check on the server, so the 8-tries lock there counts tries, not
// requests.
const PIN_LEN = 4;
let pinBusy = false;
let wrongTimer = null;
let pinHeld = '';
function drawPinBoxes() {
  const n = pinInput.value.length;
  pinBoxes.querySelectorAll('.pin-box').forEach((box, i) => {
    box.classList.toggle('filled', i < n);
    box.classList.toggle('active', i === Math.min(n, PIN_LEN - 1));
  });
}
function resetPinBoxes() {
  clearTimeout(wrongTimer);
  pinBusy = false;
  pinHeld = '';
  pinInput.value = '';
  pinBoxes.classList.remove('checking', 'wrong');
  drawPinBoxes();
}
pinInput.addEventListener('input', () => {
  // Nothing new goes in while a try is being checked or shaken off.
  if (pinBusy) { pinInput.value = pinHeld; return; }
  const clean = pinInput.value.replace(/\D/g, '').slice(0, PIN_LEN);
  if (clean !== pinInput.value) pinInput.value = clean;
  pinError.classList.remove('visible');
  // Typing over the red shake of a wrong try starts the next one at once.
  if (pinBoxes.classList.contains('wrong')) endWrongShake();
  drawPinBoxes();
  if (clean.length === 1) warmSignIn();
  if (clean.length === PIN_LEN) trySignIn(clean);
});
// Backspace on a box that is already empty does nothing, which is right; the
// arrow keys would only move an invisible caret, so they are left alone too.
pinBoxes.addEventListener('click', () => pinInput.focus());

// ── THE BOXES STAY IN SIGHT WHILE TYPING ── (4 December 2026)
// The card sits in the middle of the screen. On a phone the number pad then
// covers the lower half, and Safari's address bar, floating just above the
// pad, lay right on top of the boxes. While the pad is up the card is centred
// in the part of the screen still showing instead, clear of that bar; when
// the pad closes it goes back to the middle.
const pinView = window.visualViewport;
function fitPinToKeyboard() {
  if (!pinView) return;
  const typing = document.activeElement === pinInput && pinScreen.style.display !== 'none';
  // The pad is up when the part showing is clearly shorter than the window.
  // A pinch zoom shrinks it too, and is not the pad.
  const padUp = typing && pinView.scale < 1.05
    && pinView.height < document.documentElement.clientHeight - 120;
  pinScreen.classList.toggle('pin-typing', padUp);
  if (!padUp) { pinScreen.style.minHeight = ''; return; }
  const bar = document.querySelector('.sched-topbar');
  pinScreen.style.minHeight = Math.max(260, Math.round(pinView.height - (bar ? bar.offsetHeight : 56))) + 'px';
  // Safari slid the page up to show the field. With the card already in
  // view there is nothing to slide for, so it goes back to the top - in one
  // jump, not the site's smooth glide.
  const root = document.documentElement;
  const before = root.style.scrollBehavior;
  root.style.scrollBehavior = 'auto';
  window.scrollTo(0, 0);
  root.style.scrollBehavior = before;
}
if (pinView) {
  pinView.addEventListener('resize', fitPinToKeyboard);
  // The pad slides up over a moment; checked again as it settles.
  pinInput.addEventListener('focus', () => { [0, 150, 400, 750].forEach((ms) => setTimeout(fitPinToKeyboard, ms)); });
  pinInput.addEventListener('blur', () => setTimeout(fitPinToKeyboard, 60));
}

async function trySignIn(pin) {
  if (pinBusy) return;
  pinBusy = true;
  // Typed instead: a Face ID request still waiting is called off.
  stopFaceAttempt();
  pinHeld = pin;
  pinBoxes.classList.add('checking');
  const { data, error } = await verifyStaffPin(pin).catch((e) => ({ error: e }));
  pinBoxes.classList.remove('checking');
  const unreachable = !!error && /fetch|network|load failed/i.test(error.message || '');
  // Preview (no database): the stand-in PINs, as before.
  const ok = error ? (unreachable && (pin === FALLBACK_PIN || pin === FALLBACK_OWNER_PIN)) : data === true;
  if (ok) {
    signInPin = pin;
    signedInByFace = false;
    // pinBusy stays set until the gate is shown again, so a stray Enter
    // cannot sign in twice.
    openSchedule(pin);
    return;
  }
  // The server's own words when it has something to say (the 15-minute
  // lock after too many wrong tries); otherwise simply "wrong".
  showPinError(error && !unreachable && error.message ? error.message
    : unreachable ? 'No connection - check the internet and try again.'
    : 'Wrong PIN - try again.');
  pinBoxes.classList.add('wrong');
  if (navigator.vibrate) navigator.vibrate(120);
  // Ready for the next try straight away. The boxes keep their red dots for
  // the length of the shake, but the first digit typed clears them and counts
  // - it used to be swallowed until the shake had finished.
  pinBusy = false;
  pinHeld = '';
  pinInput.value = '';
  pinInput.focus();
  clearTimeout(wrongTimer);
  wrongTimer = setTimeout(endWrongShake, 420);
}
function endWrongShake() {
  clearTimeout(wrongTimer);
  pinBoxes.classList.remove('wrong');
  drawPinBoxes();
}

pinForm.addEventListener('submit', (e) => {
  e.preventDefault();
  const pin = pinInput.value.replace(/\D/g, '');
  if (pin.length === PIN_LEN) trySignIn(pin);
});

btnSwitchPin.addEventListener('click', () => {
  localStorage.removeItem(IDENTITY_KEY);
  clearPanelSession();
  resumedVisit = false;
  currentPin = null;
  signInPin = null;
  signedInByFace = false;
  hideFaceBar();
  currentActorStaffId = null;
  setOwnerMode(false);
  closeOwnerPanel();
  showGate();
});

let resizeTimer;
// On wide screens the staff-filter pills move into the topbar next to the
// menu button, freeing up the controls row below; on narrow screens they
// move back to their original spot (marked by staffPillsAnchor) since the
// topbar doesn't have room. Same element, just relocated — no re-render,
// no lost event listeners.
const STAFF_PILLS_TOPBAR_BREAKPOINT = 860;
function relocateStaffPills() {
  const inTopbar = staffPillsEl.parentElement === schedTopbar;
  const shouldBeInTopbar = window.innerWidth >= STAFF_PILLS_TOPBAR_BREAKPOINT;
  if (shouldBeInTopbar && !inTopbar) {
    schedTopbar.insertBefore(staffPillsEl, topbarActions);
  } else if (!shouldBeInTopbar && inTopbar) {
    staffPillsAnchor.after(staffPillsEl);
  }
}

window.addEventListener('resize', () => {
  clearTimeout(resizeTimer);
  resizeTimer = setTimeout(() => {
    relocateStaffPills();
    if (currentPin && viewMode === 'upcoming') renderGrid();
  }, 200);
});

// The "now" line moves on its own (tickNowLine). The whole day is redrawn only
// when the time has run past the bottom of the grid - after closing, say -
// so the line has somewhere to go.
setInterval(() => {
  if (currentPin && viewMode === 'upcoming' && selectedDate === todayStr() && nowMinutes() > currentGridEnd) renderGrid();
}, 60000);

// The PIN used to be cached in localStorage and reused to skip this screen
// on every reload - meaning anyone who picked up the device after a staff
// member had ever logged in once got straight into the schedule, no PIN
// asked. The gate is the point of a PIN; it has to be paid every time the
// page loads, not just the first time. Clears any PIN a browser is still
// holding from before this fix, so re-opening the tool doesn't skip it.
localStorage.removeItem(PIN_KEY);
preloadPublic();

// The PIN screen starts hidden (schedule.html), so a refresh in a tab that is
// still signed in goes straight to the day - no flash of the boxes, and no
// number pad popping up on a phone - while the kept PIN is checked once.
async function resumePanelSession(s) {
  pinBusy = true;
  const { data, error } = await verifyStaffPin(s.pin).catch((e) => ({ error: e }));
  if (currentPin) return;
  if (!error && data === true) {
    signInPin = s.signin || s.pin;
    signedInByFace = false;
    resumedVisit = true;
    openSchedule(s.pin);
    return;
  }
  // Changed since (or locked): forgotten, and typed like any first visit. No
  // connection: kept, so the next refresh tries again.
  const unreachable = !!error && /fetch|network|load failed/i.test(error.message || '');
  if (!unreachable) clearPanelSession();
  showGate();
  if (error) showPinError(unreachable ? 'No connection - check the internet and try again.' : (error.message || 'Type the PIN.'));
}
if (savedPanelSession) resumePanelSession(savedPanelSession);
else pinScreen.style.display = '';

// ── EXTENSIONS ORDER LIST ──
// Extensions are arranged with the client over Instagram (migration 0067):
// the consultation and the deposit (paid in Hano) are agreed there. Then the
// hair is ordered and her appointment goes in the diary. This list is the
// salon's note of each client's hair - on order, here, done or cancelled - so
// whoever is in can see whose it is, whether the deposit is paid and when her
// appointment is (0068). Saving an order goes straight on to booking the
// appointment; once that appointment is over, the order moves to Finished by
// itself.

const extModal = document.getElementById('extModal');
const extClose = document.getElementById('extClose');
const extForm = document.getElementById('extForm');
document.getElementById('extEmail')?.addEventListener('blur', (e) => prewarmEmail(e.target.value));
const extList = document.getElementById('extList');
const extSearch = document.getElementById('extSearch');
const extBadge = document.getElementById('extBadge');

// In the order they need acting on.
const EXT_GROUPS = [
  { key: 'arrived', title: 'Hair is here', hint: 'Moves to Finished by itself after the appointment' },
  { key: 'ordered', title: 'On order', hint: 'Waiting on the supplier' },
  { key: 'finished', title: 'Finished', hint: 'Last 30 days' },
];

function extGroupOf(o) {
  if (o.status === 'arrived') return 'arrived';
  if (o.status === 'ordered') return 'ordered';
  return 'finished';
}

const extEsc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => (
  { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
));

const extNok = (n) => (n == null ? '' : Number(n).toLocaleString('nb-NO') + ' NOK');

// The rows on screen, so a button on a card can reach its whole order.
const extRows = new Map();

/** A bare number typed as the length is centimetres. */
const extLength = (v) => (/^\d+$/.test(String(v ?? '').trim()) ? `${String(v).trim()} cm` : v);

/** "6/613 ombre · 50 cm · 100 g" from whatever was filled in, unescaped. */
function extDetailText(o) {
  return [o.colour, extLength(o.length_cm), o.quantity].filter(Boolean).join(' · ');
}
function extDetailLine(o) {
  return [o.colour, extLength(o.length_cm), o.quantity].filter(Boolean).map(extEsc).join(' · ');
}

/** "today, 14:00", "tomorrow, 14:00" or "Fri 12 Dec, 14:00". */
function extApptWhen(date, time) {
  const today = todayStr();
  const day = date === today ? 'today'
    : date === addDays(today, 1) ? 'tomorrow'
    : new Date(date + 'T00:00:00').toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' });
  return time ? `${day}, ${String(time).slice(0, 5)}` : day;
}

/** Beside her name: when her appointment is, or that it still needs booking.
 *  A booked one opens that day in the diary. Hair still on order three days
 *  or less before the appointment is marked, so it gets chased in time. */
function extApptChip(o) {
  if (o.status !== 'ordered' && o.status !== 'arrived') return '';
  if (!o.appt_id) {
    return '<span class="ext-appt ext-appt-none"><i class="fa-regular fa-calendar"></i> Appointment not booked</span>';
  }
  const tight = o.status === 'ordered' && o.appt_date <= addDays(todayStr(), 3);
  return `<button type="button" class="ext-appt ext-appt-booked${tight ? ' ext-appt-warn' : ''}" data-ext-goto="${extEsc(o.appt_date)}" title="Show this day in the diary">`
    + `<i class="fa-regular fa-calendar-check"></i> Appointment ${extApptWhen(o.appt_date, o.appt_time)}`
    + `${o.appt_staff ? ' · ' + extEsc(o.appt_staff) : ''}${tight ? ' · hair not here yet' : ''}</button>`;
}

/** The extensions service for this much hair: the bigger one from 100 g up. */
function extApptServiceId(o) {
  const ext = (currentServices || []).filter((s) => s.category === 'Hair Extensions');
  if (!ext.length) return undefined;
  const grams = parseInt((String(o.quantity || '').match(/\d+/) || [])[0], 10);
  const big = ext.find((s) => /100/.test(s.name));
  const small = ext.find((s) => s !== big);
  return ((grams >= 100 ? big : small) || ext[0]).id;
}

// New booking, filled in from the order: only the day and time are left.
function openApptBooking(o) {
  const detail = extDetailText(o);
  openAddBookingModal({
    orderId: o.id,
    name: o.customer_name, phone: o.customer_phone, email: o.customer_email || '',
    staffId: currentStaff.some((s) => s.id === o.staff_id) ? o.staff_id : undefined,
    serviceId: extApptServiceId(o),
    notes: 'Extensions' + (detail ? ': ' + detail : ''),
  });
}

// The appointment's day in the diary, with this screen out of the way.
function showDiaryDay(date) {
  if (!date) return;
  closeExtModal();
  if (viewMode !== 'upcoming') viewToggle.querySelector('[data-view="upcoming"]')?.click();
  selectDate(date);
}

function extDayLabel(n) {
  const d = Number(n);
  if (!Number.isFinite(d)) return '';
  if (d === 0) return 'today';
  if (d === 1) return '1 day';
  return `${d} days`;
}

const extDate = (ts) => (ts
  ? new Date(ts).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' })
  : '');

function openExtModal() {
  extModal.style.display = 'flex';
  extForm.hidden = true;
  extSearch.value = '';
  loadExtensionStaffOptions();
  refreshExtensions();
}
function closeExtModal() { extModal.style.display = 'none'; }

async function loadExtensionStaffOptions() {
  const sel = document.getElementById('extStaff');
  if (!sel || sel.options.length) return;
  // The stylist list is already loaded for the schedule itself.
  sel.innerHTML = '<option value="">-</option>'
    + (currentStaff || []).map((s) => `<option value="${extEsc(s.id)}">${extEsc(s.name)}</option>`).join('');
  if (currentActorStaffId) sel.value = currentActorStaffId;
}

function extQuery() {
  const q = extSearch.value.trim();
  return q.length >= 2 ? q : undefined;
}

async function refreshExtensions(query) {
  const { data, error } = await fetchExtensionOrders({ pin: currentPin, query });
  const rows = (!error && data) || [];
  // The list is open, so the new orders in it have now been seen.
  if (!query && !error) { markExtSeen(rows); setExtBadge(rows); }
  renderExtList(rows, !!query, error);
}

// The count on the menu (4 December 2026). Hair that has arrived for a client
// with no appointment waits for "Book appointment", so it stays until that is
// done. A new order still waiting for the hair needs nothing pressed yet: it
// shows until the list has been opened once, then goes.
const EXT_SEEN_KEY = 'serena.extOrdersSeen';
function extSeenIds() {
  try { return new Set(JSON.parse(localStorage.getItem(EXT_SEEN_KEY) || '[]')); } catch (e) { return new Set(); }
}
function markExtSeen(rows) {
  const ids = rows.filter((o) => o.status === 'ordered' && !o.appt_id).map((o) => String(o.id));
  try { localStorage.setItem(EXT_SEEN_KEY, JSON.stringify(ids)); } catch (e) { /* private mode */ }
}
function setExtBadge(rows) {
  if (!extBadge) return;
  const seen = extSeenIds();
  const toBook = rows.filter((o) => o.status === 'arrived' && !o.appt_id).length;
  const fresh = rows.filter((o) => o.status === 'ordered' && !o.appt_id && !seen.has(String(o.id))).length;
  const n = toBook + fresh;
  extBadge.hidden = n === 0;
  extBadge.textContent = n || '';
  const why = [];
  if (toBook) why.push(`Hair arrived - ${toBook} to book in`);
  if (fresh) why.push(`${fresh} new extensions order${fresh === 1 ? '' : 's'}`);
  setAlertWhy('ext', why.join(' · '));
}
async function refreshExtBadge() {
  if (!extBadge || !currentPin) return;
  const { data, error } = await fetchExtensionOrders({ pin: currentPin });
  if (!error && data) setExtBadge(data);
}

function renderExtList(rows, isSearch, error) {
  extRows.clear();
  rows.forEach((o) => extRows.set(String(o.id), o));
  if (error) { extList.innerHTML = '<p class="owner-empty">Could not load orders.</p>'; return; }
  if (!rows.length) {
    extList.innerHTML = `<p class="owner-empty">${isSearch ? 'Nothing found.' : 'No orders yet. Add one after the consultation.'}</p>`;
    return;
  }
  if (isSearch) {
    extList.innerHTML = rows.map((o) => extCard(o)).join('');
  } else {
    const grouped = {};
    rows.forEach((o) => {
      const g = extGroupOf(o);
      (grouped[g] = grouped[g] || []).push(o);
    });
    extList.innerHTML = EXT_GROUPS.filter((g) => grouped[g.key]).map((g) => `
      <div class="ext-group-title ext-group-${g.key}">
        ${g.title} <span>${grouped[g.key].length}</span>
        ${g.hint ? `<em>${g.hint}</em>` : ''}
      </div>
      ${grouped[g.key].map((o) => extCard(o)).join('')}
    `).join('');
  }
  wireExtActions(extList);
}

function extCard(o) {
  const group = extGroupOf(o);
  const open = group !== 'finished';
  const id = extEsc(o.id);
  const name = extEsc(o.customer_name);

  let when;
  if (o.status === 'ordered') when = Number(o.days_waiting) === 0 ? 'ordered today' : `ordered ${extDayLabel(o.days_waiting)} ago`;
  else if (o.status === 'arrived') when = `arrived ${extDate(o.arrived_at)}`;
  else if (o.status === 'fitted') when = `done ${extDate(o.finished_at)}`;
  else when = `cancelled ${extDate(o.finished_at)}`;

  const deposit = `<span class="ext-deposit ${o.deposit_paid ? 'paid' : 'unpaid'}">Deposit${o.deposit_amount != null ? ' ' + extNok(o.deposit_amount) : ''} ${o.deposit_paid ? 'paid' : 'not paid'}</span>`;
  const balance = open && o.balance_due != null && Number(o.balance_due) > 0
    ? `<span class="ext-balance">${extNok(o.balance_due)} left to pay</span>` : '';

  const contact = [
    o.customer_phone ? `<a href="tel:${extEsc(o.customer_phone)}"><i class="fa-solid fa-phone"></i> ${extEsc(o.customer_phone)}</a>` : '',
    o.customer_instagram ? `<a href="https://www.instagram.com/${encodeURIComponent(o.customer_instagram)}" target="_blank" rel="noopener noreferrer"><i class="fa-brands fa-instagram"></i> @${extEsc(o.customer_instagram)}</a>` : '',
    o.staff_name ? `consultation: ${extEsc(o.staff_name)}` : '',
  ].filter(Boolean).join(' · ');

  // With an appointment in the diary there is no Done: the order finishes by
  // itself once that appointment is over. Done stays for hair put in without
  // one, so such an order can still leave the list.
  let actions = '';
  if (open) {
    if (!o.appt_id) actions += `<button type="button" class="owner-action-btn move" data-ext-book="${id}"><i class="fa-regular fa-calendar-plus"></i> Book appointment</button>`;
    if (!o.deposit_paid) actions += `<button type="button" class="owner-action-btn" data-ext-mark-paid="${id}"><i class="fa-solid fa-sack-dollar"></i> Deposit paid</button>`;
    if (o.status === 'ordered') actions += `<button type="button" class="owner-action-btn confirm" data-ext-arrived="${id}"><i class="fa-solid fa-box-open"></i> It arrived</button>`;
    if (o.status === 'arrived' && !o.appt_id) actions += `<button type="button" class="owner-action-btn confirm" data-ext-finish="fitted" data-id="${id}" data-name="${name}"><i class="fa-solid fa-check"></i> Done</button>`;
    actions += `<button type="button" class="owner-action-btn" data-ext-finish="cancelled" data-id="${id}" data-name="${name}">Cancel order</button>`;
  }

  return `
    <div class="ext-card ext-card-${group}${o.status === 'cancelled' ? ' ext-card-cancelled' : ''}" data-id="${id}">
      <div class="ext-card-main">
        <div class="ext-card-name"><span class="ext-card-client">${name}</span>${extApptChip(o)}<span class="ext-waiting">${when}</span></div>
        <div class="ext-card-detail">${extDetailLine(o) || '<em>no details recorded</em>'}${o.supplier ? ' · ' + extEsc(o.supplier) : ''}</div>
        ${contact ? `<div class="ext-card-meta">${contact}</div>` : ''}
        <div class="ext-card-money">${deposit} ${balance}</div>
        ${o.notes ? `<div class="ext-card-notes"><i class="fa-solid fa-note-sticky"></i> ${extEsc(o.notes)}</div>` : ''}
      </div>
      ${actions ? `<div class="ext-card-actions">${actions}</div>` : ''}
      <div class="ext-card-status" id="extMsg-${id}"></div>
    </div>`;
}

function wireExtActions(root) {
  root.querySelectorAll('[data-ext-book]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const o = extRows.get(btn.dataset.extBook);
      if (o) openApptBooking(o);
    });
  });
  root.querySelectorAll('[data-ext-goto]').forEach((btn) => {
    btn.addEventListener('click', () => showDiaryDay(btn.dataset.extGoto));
  });
  root.querySelectorAll('[data-ext-mark-paid]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      btn.disabled = true;
      const { error } = await markDepositPaid({ pin: currentPin, id: btn.dataset.extMarkPaid });
      if (error) { btn.disabled = false; alert('Could not mark the deposit paid: ' + error.message); return; }
      refreshExtensions(extQuery());
    });
  });
  // The hair is here: marked, and the client is emailed. With an appointment
  // already booked the email names it; without one it asks the client to
  // message the salon on Instagram so the appointment can be booked by hand.
  root.querySelectorAll('[data-ext-arrived]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const o = extRows.get(btn.dataset.extArrived) || {};
      const name = o.customer_name || 'the client';
      const email = String(o.customer_email || '').trim();
      const ig = o.customer_instagram ? ` (@${o.customer_instagram})` : '';
      const ok = confirm(email
        ? `Mark ${name}'s hair as arrived?

An email goes to ${email} saying the hair is here${o.appt_id
          ? ', with the appointment that is booked.'
          : ', asking them to message you on Instagram so you can book the appointment.'}`
        : `Mark ${name}'s hair as arrived?

This order has no email, so no email goes out. Message ${name} on Instagram${ig} instead.`);
      if (!ok) return;
      btn.disabled = true;
      const { error } = await markExtensionsArrived({ pin: currentPin, id: btn.dataset.extArrived });
      if (error) { btn.disabled = false; alert('Could not mark it arrived: ' + error.message); return; }
      if (email) {
        const res = await sendMessage({
          pin: currentPin,
          key: 'extensions_arrived',
          lang: 'no',
          email,
          extensionOrderId: o.id,
          context: {
            customerName: name,
            orderDetail: extDetailText(o) || undefined,
            balanceDue: Number(o.balance_due) > 0 ? Number(o.balance_due) : undefined,
            bookingDate: o.appt_date || undefined,
            bookingTime: o.appt_time ? fmtTime(String(o.appt_time)) : undefined,
            bookingStaff: o.appt_staff || undefined,
          },
        });
        if (!(res && res.sent)) {
          const why = (res && (res.reason || (res.results && res.results.email && res.results.email.reason))) || 'unknown error';
          alert(`Marked as arrived, but the email to ${email} did not go out (${why}).

Message ${name} on Instagram${ig} instead.`);
        }
      }
      await refreshExtensions(extQuery());
      if (!extQuery()) refreshExtBadge();
    });
  });
  root.querySelectorAll('[data-ext-finish]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const outcome = btn.dataset.extFinish;
      const who = btn.dataset.name;
      const ok = confirm(outcome === 'fitted'
        ? `Mark ${who}'s extensions as done?`
        : `Cancel ${who}'s order? It moves to Finished and cannot be reopened.`);
      if (!ok) return;
      btn.disabled = true;
      const { error } = await finishExtensionOrder({ pin: currentPin, id: btn.dataset.id, outcome });
      if (error) { btn.disabled = false; alert('Could not save: ' + error.message); return; }
      await refreshExtensions(extQuery());
      refreshExtBadge();
    });
  });
}

// ── NEW ORDER ──
// What an order needs (asked for 4 December 2026): the client's name, phone
// and email, and the colour, length and quantity of the hair - all there, and
// all making sense. Length is whole centimetres and quantity whole grams, so
// the boxes take digits only. Who did the consultation, the price and the
// deposit can be filled in when known.
const EXT_NUMBERS = {
  extLength: { label: 'length', unit: 'cm', min: 10, max: 120, example: 50 },
  extQty: { label: 'quantity', unit: 'g', min: 10, max: 1000, example: 100 },
};
Object.keys(EXT_NUMBERS).forEach((id) => {
  const el = document.getElementById(id);
  el.addEventListener('input', () => {
    const clean = el.value.replace(/\D/g, '').slice(0, el.maxLength > 0 ? el.maxLength : 4);
    if (clean !== el.value) el.value = clean;
  });
});
function extProblem(id, text) {
  const el = document.getElementById(id);
  el.classList.add('is-invalid');
  el.setAttribute('aria-invalid', 'true');
  // Said under the field itself too: the line by Save can be off screen
  // while the keyboard is up on the field at fault.
  const field = el.closest('.block-field');
  let msg = field && field.querySelector('.ext-field-msg');
  if (field && !msg) { msg = document.createElement('span'); msg.className = 'block-field-hint ext-field-msg'; field.appendChild(msg); }
  if (msg) msg.textContent = text;
  const clear = () => {
    el.classList.remove('is-invalid'); el.removeAttribute('aria-invalid');
    if (msg) msg.remove();
  };
  el.addEventListener('input', clear, { once: true });
  el.addEventListener('change', clear, { once: true });
  return { id, text };
}
/** The first thing wrong with the order as typed, or null. */
function extOrderProblem() {
  const v = (id) => document.getElementById(id).value.trim();
  const name = v('extName');
  if (!name) return extProblem('extName', "Fill in the client's name.");
  if (/\d/.test(name) || (name.match(/\p{L}/gu) || []).length < 2) {
    return extProblem('extName', 'The name should be written in letters - check it.');
  }
  if (!v('extPhone')) return extProblem('extPhone', 'Fill in a phone number.');
  if (!v('extEmail')) return extProblem('extEmail', 'Fill in an email address - the client is emailed when the hair arrives.');
  const colour = v('extColour');
  if (!colour) return extProblem('extColour', 'Fill in the colour.');
  if (!/[\p{L}\d]/u.test(colour)) return extProblem('extColour', 'Write the colour as a number or a name, e.g. 6/613.');
  for (const [id, f] of Object.entries(EXT_NUMBERS)) {
    const raw = v(id);
    if (!raw) return extProblem(id, `Fill in the ${f.label} in ${f.unit === 'cm' ? 'centimetres' : 'grams'}, e.g. ${f.example}.`);
    if (!/^\d+$/.test(raw)) return extProblem(id, `The ${f.label} is a number of ${f.unit}, e.g. ${f.example} - no letters.`);
    const n = Number(raw);
    if (n < f.min || n > f.max) return extProblem(id, `${n} ${f.unit} cannot be right - the ${f.label} is between ${f.min} and ${f.max} ${f.unit}.`);
  }
  const total = v('extTotal');
  const deposit = v('extDeposit');
  if (total !== '' && !(Number(total) >= 0)) return extProblem('extTotal', 'The total is a number of kroner.');
  if (deposit !== '' && !(Number(deposit) >= 0)) return extProblem('extDeposit', 'The deposit is a number of kroner.');
  if (total !== '' && deposit !== '' && Number(deposit) > Number(total)) {
    return extProblem('extDeposit', 'The deposit is more than the total agreed - check both.');
  }
  return null;
}

document.getElementById('btnExtNew').addEventListener('click', () => {
  extForm.hidden = !extForm.hidden;
  if (!extForm.hidden) document.getElementById('extName').focus();
});

document.getElementById('btnExtSave').addEventListener('click', async () => {
  const status = document.getElementById('extFormStatus');
  const val = (id) => document.getElementById(id).value.trim();
  const num = (id) => {
    const v = document.getElementById(id).value;
    return v === '' ? null : Number(v);
  };
  const problem = extOrderProblem();
  if (problem) {
    status.textContent = problem.text;
    status.style.color = '#dc2626';
    document.getElementById(problem.id).focus();
    return;
  }
  status.textContent = 'Checking the phone number and email…';
  status.style.color = 'var(--sched-text-muted)';
  const contact = await checkContactFields({
    phoneInput: document.getElementById('extPhone'),
    emailInput: document.getElementById('extEmail'),
    emailRequired: true,
    lang: 'en', confirmed: keptContactEmails,
  });
  if (!contact) {
    status.textContent = 'Check the phone number and email (see the note under the field), then save again.';
    status.style.color = '#dc2626';
    return;
  }
  status.textContent = 'Saving…';
  status.style.color = 'var(--sched-text-muted)';

  const { data: newOrderId, error } = await addExtensionOrder({
    pin: currentPin,
    customerName: val('extName'), customerPhone: contact.phone, customerEmail: contact.email,
    customerInstagram: val('extInstagram'),
    staffId: document.getElementById('extStaff').value || null,
    colour: val('extColour'), lengthCm: val('extLength'),
    quantity: val('extQty') + ' g', supplier: val('extSupplier'),
    totalAgreed: num('extTotal'), depositAmount: num('extDeposit'),
    depositPaid: document.getElementById('extDepositPaid').checked,
    notes: val('extNotes'),
  });
  if (error) { status.textContent = 'Error: ' + error.message; status.style.color = '#dc2626'; return; }

  // Straight on to her appointment, filled in from what was just typed.
  const order = {
    id: newOrderId, customer_name: val('extName'), customer_phone: contact.phone,
    customer_email: contact.email, staff_id: document.getElementById('extStaff').value || null,
    colour: val('extColour'), length_cm: val('extLength'), quantity: val('extQty') + ' g',
  };
  ['extName', 'extPhone', 'extEmail', 'extInstagram', 'extColour', 'extLength', 'extQty', 'extSupplier', 'extTotal', 'extDeposit', 'extNotes']
    .forEach((id) => { document.getElementById(id).value = ''; });
  extForm.hidden = true;
  status.textContent = '';
  refreshExtensions();
  refreshExtBadge();
  if (newOrderId) openApptBooking(order);
});

// ── SEARCH ──
let extSearchTimer = null;
extSearch.addEventListener('input', () => {
  clearTimeout(extSearchTimer);
  extSearchTimer = setTimeout(() => refreshExtensions(extQuery()), 250);
});

document.getElementById('btnExtensions').addEventListener('click', () => {
  closeMoreMenu();
  openExtModal();
});

document.getElementById('btnFees').addEventListener('click', () => {
  closeMoreMenu();
  openFeesModal();
});
document.getElementById('feesClose').addEventListener('click', closeFeesModal);
document.getElementById('feesModal').addEventListener('click', (e) => {
  if (e.target === document.getElementById('feesModal')) closeFeesModal();
});
document.getElementById('feesToggle').querySelectorAll('[data-fees-tab]').forEach((btn) => {
  btn.addEventListener('click', () => switchFeesTab(btn.dataset.feesTab));
});
extClose.addEventListener('click', closeExtModal);
extModal.addEventListener('click', (e) => { if (e.target === extModal) closeExtModal(); });

// ── NO-SHOW NOTICE WIRING ──
document.getElementById('noShowClose').addEventListener('click', closeNoShowNotice);
document.getElementById('noShowSkip').addEventListener('click', closeNoShowNotice);

document.getElementById('editClose').addEventListener('click', closeEditModal);
document.getElementById('editCancelBtn').addEventListener('click', closeEditModal);
document.getElementById('editModal').addEventListener('click', (e) => {
  if (e.target === document.getElementById('editModal')) closeEditModal();
});
document.getElementById('editSave').addEventListener('click', async () => {
  if (!editTarget) return;
  const booking = editTarget;
  const status = document.getElementById('editStatus');
  const btn = document.getElementById('editSave');
  btn.disabled = true;
  status.textContent = 'Saving…';
  status.style.color = 'var(--sched-text-muted)';

  const serviceId = document.getElementById('editService').value;
  const notes = document.getElementById('editNotes').value.trim();
  const clientNote = document.getElementById('editClientNote').value.trim();
  const name = document.getElementById('editName').value.replace(/\s+/g, ' ').trim();
  const phone = document.getElementById('editPhone').value.trim();

  // A new time is checked before anything is saved, so a wrong one never
  // leaves half the edit behind.
  const timeChanged = editTimeChanged();
  const newDate = editDateEl.value;
  const newStart = editStartEl.value;
  const newEnd = editEndEl.value;
  if (timeChanged) {
    if (!newDate || !newStart || !newEnd || timeToMinutes(newEnd) <= timeToMinutes(newStart)) {
      status.textContent = !newDate || !newStart || !newEnd
        ? 'Give the day, the start and the end.'
        : 'The end has to be after the start.';
      status.style.color = '#dc2626';
      btn.disabled = false;
      return;
    }
    if (checkEditConflict().length) {
      status.textContent = 'That time overlaps something already booked - pick another time.';
      status.style.color = '#dc2626';
      return;
    }
    btn.disabled = true; // the check above sets the button; it stays off while saving
  }

  // Name and number first: if the number is refused, nothing else has been
  // saved yet, so fixing it and pressing Save again is all it takes.
  if (name !== (booking.customer_name || '') || phone !== (booking.customer_phone || '')) {
    // Booked without a name (0112)? It may stay without one; a name that is
    // there cannot be wiped.
    if (!name && String(booking.customer_name || '').trim()) {
      status.textContent = "Write the client's name.";
      status.style.color = '#dc2626';
      btn.disabled = false;
      return;
    }
    const { error: contactErr } = await staffUpdateBookingContact({
      pin: currentPin, bookingId: booking.id, name, phone,
    });
    if (contactErr) {
      status.textContent = /staff_update_booking_contact|schema cache/i.test(contactErr.message)
        ? 'Changing the name or number needs a database update (0074) that has not been run yet. Nothing was saved.'
        : contactErr.message;
      status.style.color = '#dc2626';
      btn.disabled = false;
      return;
    }
    booking.customer_name = name;
    booking.customer_phone = phone;
  }

  // The appointment and the client note are separate records, so they are
  // saved side by side rather than one after the other - and the note only
  // when it was actually changed.
  const serviceChanged = serviceId && serviceId !== booking.service_id;
  const noteBox = document.getElementById('editClientNote');
  const noteChanged = booking.customer_phone && !noteBox.disabled
    && clientNote !== (noteBox.dataset.original || '').trim();
  const [{ error }, noteRes] = await Promise.all([
    staffUpdateBooking({
      pin: currentPin, bookingId: booking.id,
      // Sent only when it actually changed, so an edit that is purely a note
      // never recomputes the length and price for no reason.
      serviceId: serviceChanged ? serviceId : null,
      notes,
    }),
    noteChanged
      ? setClientNote({
        pin: currentPin, phone: booking.customer_phone, note: clientNote,
        staffId: currentActorStaffId, clientName: booking.customer_name,
      })
      : Promise.resolve({ error: null }),
  ]);
  if (error) {
    status.textContent = 'Error: ' + error.message;
    status.style.color = '#dc2626';
    btn.disabled = false;
    return;
  }
  if (serviceChanged) booking.service_id = serviceId;
  if (noteChanged && !(noteRes && noteRes.error)) noteBox.dataset.original = clientNote;

  // The time last: if it is refused, everything else has been saved and
  // pressing Save again only tries the time.
  if (timeChanged) {
    const { error: timeErr } = await supabase.rpc('staff_update_booking_time', {
      p_pin: currentPin, p_booking_id: booking.id,
      p_date: newDate, p_start: newStart, p_end: newEnd,
    });
    if (timeErr) {
      status.textContent = /staff_update_booking_time|schema cache/i.test(timeErr.message)
        ? 'Saved, except the time: changing it needs a database update (0090) that has not been run yet.'
        : 'Saved, except the time: ' + timeErr.message;
      status.style.color = '#dc2626';
      btn.disabled = false;
      return;
    }
    const local = currentBookings.find((x) => x.id === booking.id);
    [booking, local].forEach((x) => {
      if (x) Object.assign(x, { date: newDate, start_time: newStart + ':00', end_time: newEnd + ':00' });
    });
  }
  // A failure on the note must not make the stylist think the appointment
  // change did not land, because it did.
  if (noteRes && noteRes.error) {
    status.textContent = 'Appointment saved, but the note for next time did not: ' + noteRes.error.message;
    status.style.color = '#b45309';
    btn.disabled = false;
    // Not saved, so the next Save tries the note again.
    noteBox.dataset.original = '(unsaved)';
    return;
  }

  status.textContent = '';
  btn.disabled = false;
  closeEditModal();
  toast(timeChanged ? '✓ Saved with the new time' : '✓ Saved');
  // The new note shows on the grid at once; the reload brings the rest
  // (a changed service changes the length and the colour).
  const local = currentBookings.find((x) => x.id === booking.id);
  if (local) { local.notes = notes; local.customer_name = booking.customer_name; local.customer_phone = booking.customer_phone; renderGrid(); }
  refreshGridInBackground();
});

document.getElementById('cancelClose').addEventListener('click', closeCancelModal);
document.getElementById('cancelKeep').addEventListener('click', closeCancelModal);
document.getElementById('cancelConfirm').addEventListener('click', async () => {
  if (!cancelTarget) return;
  const booking = cancelTarget;
  const status = document.getElementById('cancelStatus');
  const btn = document.getElementById('cancelConfirm');
  const keep = document.getElementById('cancelKeep');
  btn.disabled = true; keep.disabled = true;
  status.textContent = 'Cancelling…';
  status.style.color = 'var(--sched-text-muted)';

  const { error } = await staffCancelBooking({
    pin: currentPin,
    bookingId: booking.id,
    waiveFee: document.getElementById('cancelWaive').checked,
    notify: document.getElementById('cancelNotify').checked,
    cancelledByStaff: document.getElementById('cancelWhoCancelled').value !== 'client',
  });
  if (error) {
    status.textContent = 'Error: ' + error.message;
    status.style.color = '#dc2626';
    btn.disabled = false; keep.disabled = false;
    return;
  }

  status.textContent = '';
  btn.disabled = false; keep.disabled = false;
  closeCancelModal();
  toast('✓ Cancelled');
  // Off the grid at once (the schedule never shows cancelled bookings); the
  // reload behind it confirms it. The owner panel's lists only if it is open.
  currentBookings = currentBookings.filter((x) => x.id !== booking.id);
  renderGrid();
  refreshGridInBackground({ strip: true });
  if (ownerPanelModal.style.display !== 'none') switchOwnerTab(ownerActiveTab);
});
document.getElementById('noShowModal').addEventListener('click', (e) => {
  if (e.target.id === 'noShowModal') closeNoShowNotice();
});
document.getElementById('noShowCharge').addEventListener('change', syncNoShowFee);

document.getElementById('noShowSend').addEventListener('click', async () => {
  if (!noShowTarget) return;
  const status = document.getElementById('noShowStatus');
  const btn = document.getElementById('noShowSend');
  const charge = document.getElementById('noShowCharge').checked;
  const feeAmount = parseFloat(document.getElementById('noShowFeeAmount').value);
  // Asked to mention a fee, but with no figure. Better to stop here than to
  // tell a client she owes something without saying what.
  if (charge && (!Number.isFinite(feeAmount) || feeAmount <= 0)) {
    status.textContent = 'Enter the fee, or untick it.';
    status.style.color = '#dc2626';
    document.getElementById('noShowFeeAmount').focus();
    return;
  }
  btn.disabled = true;
  status.textContent = 'Sending…';
  status.style.color = 'var(--sched-text-muted)';

  // Routed through send-message, not send-booking-email: that function only
  // ever accepted 'confirmed' and 'rejected', so a no-show notice sent through
  // it came back a 400. send-message knows all thirteen messages.
  //
  // Always the notice - we missed you, ring us. With a fee ticked it also
  // states the amount under the cancellation policy. Never an invoice: since
  // 2 December 2026 the fee is charged in Hano, the salon's till, so this
  // system sends no invoices of its own.
  const res = await sendMessage({
    pin: currentPin,
    bookingId: noShowTarget.id,
    key: 'no_show_notice',
    lang: 'no',
    email: noShowTarget.customer_email,
    phone: noShowTarget.customer_phone,
    smsConsent: noShowTarget.sms_consent !== false,
    context: {
      customerName: noShowTarget.customer_name,
      serviceName: noShowTarget.service_name,
      staffName: noShowTarget.staff_name || '',
      date: noShowTarget.date,
      startTime: fmtTime(noShowTarget.start_time),
      note: document.getElementById('noShowNote').value.trim(),
      ...(charge ? { cancellationFee: feeAmount } : {}),
    },
  });

  if (res && res.sent) {
    status.textContent = charge
      ? '✓ Sent, mentioning the ' + feeAmount.toLocaleString('nb-NO') + ' NOK fee. Charge it in Hano.'
      : '✓ Sent.';
    status.style.color = '#059669';
    setTimeout(closeNoShowNotice, 1200);
  } else {
    status.textContent = 'Could not send: ' + ((res && res.reason) || 'unknown');
    status.style.color = '#b45309';
    btn.disabled = false;
  }
});

// ── HANO LIST ──
// This site is the diary and Hano is the till (decided 2 December 2026). Two
// days before, someone types the day's appointments into Hano - Hano then
// texts the reminder and takes the payment - and ticks each one off here. One
// that changes after it was ticked is flagged until it has been changed in
// Hano too; a cancelled one stays until it has been removed there. The same
// list goes to the salon by email at 16:00 (Edge Function hano-mail).
let hanoDate = null;
let hanoNextDates = [];
let hanoNeedsUpdate = 0;

async function refreshHanoBadge() {
  const badge = document.getElementById('hanoBadge');
  if (!badge || !currentPin) return;
  const { data, error } = await fetchHanoStatus({ pin: currentPin });
  const row = !error && data ? (Array.isArray(data) ? data[0] : data) : null;
  if (!row) { badge.hidden = true; setAlertWhy('hano', ''); return; }
  hanoNextDates = row.next_dates || [];
  hanoNeedsUpdate = Number(row.needs_update || 0);
  const notAdded = Number(row.not_added || 0);
  const n = hanoNeedsUpdate + notAdded;
  badge.hidden = !n;
  badge.textContent = n || '';
  const why = [];
  if (notAdded) why.push(`${notAdded} to put into Hano`);
  if (hanoNeedsUpdate) why.push(`${hanoNeedsUpdate} to update in Hano`);
  setAlertWhy('hano', why.join(' · '));
}

// The list keeps every day it has fetched. Stepping between days then shows
// at once instead of waiting a second or more for each one, and the days on
// screen are fetched again quietly behind it so nothing goes stale.
const hanoCache = new Map();     // iso -> rows
const hanoLoading = new Map();   // iso -> pending fetch
const HANO_STRIP_DAYS = 7;
let hanoWeekStart = null;        // first day in the strip
let hanoFilter = 'todo';         // todo | done | all
let hanoStaff = 'all';           // a stylist's name, or 'all'
let hanoQuery = '';

const hanoIsOpen = () => document.getElementById('hanoModal').style.display === 'flex';
// Still to do: not in Hano yet, or changed since it went in.
const hanoIsTodo = (r) => (r.hano_added_at ? !!r.hano_changed_at : r.status !== 'cancelled');
const hanoIsDone = (r) => !!r.hano_added_at && !r.hano_changed_at;

function hanoLoad(iso, { force = false } = {}) {
  if (!force && hanoLoading.has(iso)) return hanoLoading.get(iso);
  const p = fetchHanoList({ pin: currentPin, date: iso }).then(({ data, error }) => {
    if (hanoLoading.get(iso) === p) hanoLoading.delete(iso);
    if (error) throw error;
    hanoCache.set(iso, data || []);
    return data || [];
  }, (e) => { if (hanoLoading.get(iso) === p) hanoLoading.delete(iso); throw e; });
  hanoLoading.set(iso, p);
  return p;
}

// All the days of a week at once - they travel together, so the whole strip
// costs about as long as one day did.
function hanoLoadDays(fromIso, days, { force = false } = {}) {
  const jobs = [];
  for (let i = 0; i < days; i++) {
    const iso = addDays(fromIso, i);
    if (!force && hanoCache.has(iso)) continue;
    jobs.push(hanoLoad(iso, { force })
      .then(() => { if (!hanoIsOpen()) return; if (iso === hanoDate) renderHanoList(); else renderHanoStrip(); })
      .catch((e) => {
        if (hanoIsOpen() && iso === hanoDate && !hanoCache.has(iso)) {
          document.getElementById('hanoList').innerHTML =
            `<p class="req-mail-warn">Could not load this day: ${escHtml(e.message || String(e))}</p>`;
        }
      }));
  }
  return Promise.all(jobs);
}

function hanoDayLabel(iso) {
  const d = new Date(iso + 'T00:00:00');
  const tomorrow = addDays(todayStr(), 1);
  const prefix = iso === todayStr() ? 'Today · ' : iso === tomorrow ? 'Tomorrow · ' : '';
  return prefix + d.toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long' });
}

// One button per day: the number still to do, a tick once all of it is in
// Hano, a dash when nothing is booked, a dot while it is still loading.
function renderHanoStrip() {
  const strip = document.getElementById('hanoStrip');
  const today = todayStr();
  let html = '';
  for (let i = 0; i < HANO_STRIP_DAYS; i++) {
    const iso = addDays(hanoWeekStart, i);
    const d = new Date(iso + 'T00:00:00');
    const rows = hanoCache.get(iso);
    const booked = rows ? rows.filter((r) => r.status !== 'cancelled').length : 0;
    const todo = rows ? rows.filter(hanoIsTodo).length : 0;
    const weekend = d.getDay() === 0 || d.getDay() === 6;
    const state = !rows ? 'is-loading' : todo ? 'has-todo' : booked ? 'all-done' : 'is-empty';
    const badge = !rows ? '·' : todo ? String(todo) : booked ? '<i class="fa-solid fa-check"></i>' : '–';
    const on = iso === hanoDate;
    html += `<button type="button" class="hano-day ${state}${on ? ' is-on' : ''}${iso === today ? ' is-today' : ''}${weekend && !booked ? ' is-quiet' : ''}"
        data-day="${iso}" role="tab" aria-selected="${on}"
        title="${escHtml(hanoDayLabel(iso))}${rows ? ` - ${todo ? `${todo} to do` : booked ? 'all in Hano' : 'nothing booked'}` : ''}">
      <span class="hano-day-name">${iso === today ? 'Today' : d.toLocaleDateString('en-GB', { weekday: 'short' })}</span>
      <span class="hano-day-num">${d.getDate()}</span>
      <span class="hano-day-badge">${badge}</span>
    </button>`;
  }
  strip.innerHTML = html;
}

const HANO_CHANGE_TEXT = {
  cancelled: 'Cancelled after it went into Hano - remove it there',
  moved: 'Moved after it went into Hano - change it there',
  edited: 'Changed after it went into Hano - update it there',
};

const hanoCopyBtn = (value, what) =>
  `<button type="button" class="hano-copy" data-copy="${escHtml(value)}" aria-label="Copy ${what}" title="Copy ${what}"><i class="fa-regular fa-copy"></i></button>`;

function hanoRowHtml(r) {
  const cancelled = r.status === 'cancelled';
  const added = !!r.hano_added_at;
  const changed = added && !!r.hano_changed_at;
  const cls = ['hano-row', changed ? 'is-changed' : (added ? 'is-added' : ''), cancelled ? 'is-cancelled' : ''].join(' ');
  let action;
  if (changed && cancelled) {
    action = `<button type="button" class="owner-action-btn confirm" data-hano-off="${escHtml(r.id)}">Removed from Hano</button>`;
  } else if (changed) {
    action = `<button type="button" class="owner-action-btn confirm" data-hano-on="${escHtml(r.id)}">Updated in Hano</button>`;
  } else if (added) {
    action = `<span class="hano-done"><i class="fa-solid fa-circle-check"></i> In Hano</span>
              <button type="button" class="hano-undo" data-hano-off="${escHtml(r.id)}">Undo</button>`;
  } else {
    action = `<button type="button" class="owner-action-btn confirm" data-hano-on="${escHtml(r.id)}"><i class="fa-solid fa-check"></i> Added to Hano</button>`;
  }
  const phone = r.customer_phone ? String(r.customer_phone) : '';
  const email = r.customer_email ? String(r.customer_email) : '';
  return `<div class="${cls}" data-id="${escHtml(r.id)}">
    <div class="hano-time">${fmtTime(r.start_time)}<span class="hano-time-end">–${fmtTime(r.end_time)}</span></div>
    <div class="hano-main">
      <div class="hano-line"><strong class="hano-name">${escHtml(clientName(r.customer_name))}</strong>${hanoCopyBtn(r.customer_name || '', 'name')}</div>
      ${phone || email ? `<div class="hano-contact">${
        phone ? `<span class="hano-field"><a href="tel:${escHtml(phone)}">${escHtml(phone)}</a>${hanoCopyBtn(phone, 'phone number')}</span>` : ''}${
        email ? `<span class="hano-field"><a href="mailto:${escHtml(email)}">${escHtml(email)}</a>${hanoCopyBtn(email, 'email')}</span>` : ''}</div>` : ''}
      <div class="hano-svc">${escHtml(r.service_name)}${r.addons ? ' + ' + escHtml(r.addons) : ''}${
        r.booking_ref ? ' · #' + escHtml(String(r.booking_ref).toUpperCase()) : ''}</div>
      ${r.notes ? `<div class="hano-note">${escHtml(r.notes)}</div>` : ''}
      ${changed ? `<div class="hano-flag"><i class="fa-solid fa-triangle-exclamation"></i> ${HANO_CHANGE_TEXT[r.hano_change] || HANO_CHANGE_TEXT.edited}</div>` : ''}
    </div>
    <div class="hano-actions">${action}</div>
  </div>`;
}

function hanoMatches(r) {
  if (hanoStaff !== 'all' && r.staff_name !== hanoStaff) return false;
  const q = hanoQuery.trim().toLowerCase();
  if (!q) return true;
  const text = `${r.customer_name || ''} ${r.customer_email || ''} ${r.service_name || ''}`.toLowerCase();
  if (text.includes(q)) return true;
  const digits = q.replace(/\D/g, '');
  return digits.length >= 3 && String(r.customer_phone || '').replace(/\D/g, '').includes(digits);
}

function renderHanoList() {
  const list = document.getElementById('hanoList');
  const summary = document.getElementById('hanoSummary');
  const attention = document.getElementById('hanoAttention');
  const foot = document.getElementById('hanoFoot');
  renderHanoStrip();

  const rows = hanoCache.get(hanoDate);
  if (!rows) {
    summary.innerHTML = `<strong>${escHtml(hanoDayLabel(hanoDate))}</strong>`;
    list.innerHTML = '<div class="hano-skel"></div>'.repeat(4);
    foot.hidden = true;
    return;
  }

  const todo = rows.filter(hanoIsTodo);
  const toAdd = todo.filter((r) => !r.hano_added_at).length;
  const toChange = todo.length - toAdd;
  const done = rows.filter(hanoIsDone).length;
  summary.innerHTML = `<strong>${escHtml(hanoDayLabel(hanoDate))}</strong>${rows.length
    ? ' · ' + [toAdd ? `${toAdd} to add` : '', toChange ? `${toChange} to change` : '', done ? `${done} in Hano` : '']
        .filter(Boolean).join(' · ')
    : ' · nothing booked'}`;

  // Changes on days outside this week are easy to miss.
  const elsewhere = hanoNeedsUpdate - [...hanoCache.entries()]
    .filter(([iso]) => iso >= todayStr())
    .reduce((n, [, rs]) => n + rs.filter((r) => r.hano_added_at && r.hano_changed_at).length, 0);
  attention.hidden = elsewhere <= 0;
  if (elsewhere > 0) {
    attention.innerHTML = `<i class="fa-solid fa-triangle-exclamation"></i> ${elsewhere} appointment${elsewhere === 1 ? '' : 's'} further ahead changed after going into Hano - see the "Update Hano" emails.`;
  }

  // The stylists booked that day, plus the one picked if she has none today.
  const names = [...new Set(rows.map((r) => r.staff_name))];
  if (hanoStaff !== 'all' && !names.includes(hanoStaff)) names.push(hanoStaff);
  document.getElementById('hanoStaffChips').innerHTML = names.length > 1 || hanoStaff !== 'all'
    ? ['all', ...names].map((n) => `<button type="button" class="hano-chip${n === hanoStaff ? ' is-on' : ''}" data-staff="${escHtml(n)}">${
        n === 'all' ? 'Everyone' : escHtml(n)}</button>`).join('')
    : '';

  // The counts on the filter follow the stylist and the search.
  const pool = rows.filter(hanoMatches);
  const counts = { todo: pool.filter(hanoIsTodo).length, done: pool.filter(hanoIsDone).length, all: pool.length };
  document.querySelectorAll('#hanoFilter [data-f]').forEach((b) => {
    b.classList.toggle('is-on', b.dataset.f === hanoFilter);
    b.setAttribute('aria-pressed', String(b.dataset.f === hanoFilter));
    b.querySelector('.hano-seg-n').textContent = counts[b.dataset.f] || '';
  });

  const shown = pool.filter((r) => (hanoFilter === 'todo' ? hanoIsTodo(r) : hanoFilter === 'done' ? hanoIsDone(r) : true));
  list.classList.toggle('show-done-details', hanoFilter === 'done');

  if (!shown.length) {
    let msg;
    if (!rows.length) msg = '<i class="fa-regular fa-calendar"></i><p>Nothing is booked this day.</p>';
    else if (hanoQuery.trim()) msg = `<i class="fa-solid fa-magnifying-glass"></i><p>No one on this day matches “${escHtml(hanoQuery.trim())}”.</p>`;
    else if (hanoFilter === 'todo') msg = `<i class="fa-solid fa-circle-check hano-empty-ok"></i><p>All done - everything${
      hanoStaff !== 'all' ? ` for ${escHtml(hanoStaff)}` : ''} on this day is in Hano.</p><button type="button" class="owner-action-btn" data-show="all">Show all</button>`;
    else msg = '<p>Nothing to show.</p>';
    list.innerHTML = `<div class="hano-empty">${msg}</div>`;
  } else {
    let html = '';
    let lastStaff = null;
    shown.forEach((r) => {
      if (hanoStaff === 'all' && r.staff_name !== lastStaff) {
        html += `<div class="hano-staff">${escHtml(r.staff_name)}</div>`;
        lastStaff = r.staff_name;
      }
      html += hanoRowHtml(r);
    });
    list.innerHTML = html;
  }

  // One tap for everything shown that is not in Hano yet.
  const bulk = shown.filter((r) => !r.hano_added_at && r.status !== 'cancelled');
  foot.hidden = bulk.length < 2;
  document.getElementById('hanoAllAddedText').textContent = `Mark these ${bulk.length} as added to Hano`;
}

// ── THE HANO LIST KEEPS ITSELF UP TO DATE ── (asked 8 December 2026)
// While it is open, the day on screen is fetched again every 20 seconds and
// the whole week every minute, so a booking made online or on another phone
// appears - and a cancellation shows - without closing and opening the list.
// Only a real change redraws it, keeping the scroll where it was. A tick being
// saved is never overwritten: a fetch that was on its way when someone tapped
// is thrown away and the next one picks the change up.
const HANO_LIVE_MS = 20000;
let hanoLiveTimer = null;
let hanoLiveTicks = 0;
let hanoSaving = 0;
let hanoSaveSeq = 0;

async function hanoLiveTick() {
  if (!hanoIsOpen() || document.hidden || !currentPin || hanoSaving || !hanoDate) return;
  const seq = hanoSaveSeq;
  const whole = (++hanoLiveTicks % 3) === 0;
  const days = whole
    ? Array.from({ length: HANO_STRIP_DAYS }, (_, i) => addDays(hanoWeekStart, i))
    : [hanoDate];
  const results = await Promise.all(days.map((iso) =>
    fetchHanoList({ pin: currentPin, date: iso }).then((r) => [iso, r], () => [iso, null])));
  if (seq !== hanoSaveSeq || hanoSaving || !hanoIsOpen()) return;
  let changed = false;
  results.forEach(([iso, r]) => {
    if (!r || r.error) return;
    const rows = r.data || [];
    if (JSON.stringify(rows) !== JSON.stringify(hanoCache.get(iso) || null)) {
      hanoCache.set(iso, rows);
      changed = true;
    }
  });
  if (!changed) return;
  try { await refreshHanoBadge(); } catch { /* the list still updates */ }
  if (!hanoIsOpen() || seq !== hanoSaveSeq) return;
  const list = document.getElementById('hanoList');
  const keep = list.scrollTop;
  renderHanoList();
  list.scrollTop = keep;
}
function startHanoLive() {
  clearInterval(hanoLiveTimer);
  hanoLiveTicks = 0;
  hanoLiveTimer = setInterval(hanoLiveTick, HANO_LIVE_MS);
}
function stopHanoLive() { clearInterval(hanoLiveTimer); hanoLiveTimer = null; }
document.addEventListener('visibilitychange', () => { if (!document.hidden && hanoIsOpen()) hanoLiveTick(); });

// Ticked on screen at once, saved behind; put back if the save fails.
async function hanoSet(ids, added) {
  hanoSaving++;
  hanoSaveSeq++;
  try { await hanoSetNow(ids, added); } finally { hanoSaving--; }
}
async function hanoSetNow(ids, added) {
  const day = hanoDate;
  const before = hanoCache.get(day) || [];
  const now = new Date().toISOString();
  hanoCache.set(day, before
    // Taken out of Hano and cancelled: it has nothing left to do with Hano.
    .filter((r) => !(ids.includes(r.id) && !added && r.status === 'cancelled'))
    .map((r) => (ids.includes(r.id)
      ? { ...r, hano_added_at: added ? now : null, hano_changed_at: null, hano_change: null }
      : r)));
  renderHanoList();

  const errors = (await Promise.all(ids.map((id) =>
    setHano({ pin: currentPin, bookingId: id, added }).then((res) => res.error, (e) => e)))).filter(Boolean);
  if (errors.length) {
    toast(`Could not save${ids.length > 1 ? ` ${errors.length} of ${ids.length}` : ''}: ${errors[0].message || errors[0]}`, 'bad');
    try { await hanoLoad(day, { force: true }); } catch { hanoCache.set(day, before); }
    if (hanoIsOpen()) renderHanoList();
  }
  await refreshHanoBadge();
  if (hanoIsOpen()) renderHanoList();
}

async function hanoCopy(btn) {
  const value = btn.dataset.copy || '';
  let ok = false;
  try { await navigator.clipboard.writeText(value); ok = true; } catch {
    // No clipboard permission (an older tablet, or not https): copy the old way.
    const ta = document.createElement('textarea');
    ta.value = value;
    ta.setAttribute('readonly', '');
    ta.style.cssText = 'position:fixed;top:0;left:0;opacity:0;';
    document.body.appendChild(ta);
    ta.select();
    try { ok = document.execCommand('copy'); } catch { ok = false; }
    ta.remove();
  }
  if (!ok) { toast('Could not copy - press and hold the text to copy it instead', 'bad'); return; }
  btn.classList.add('copied');
  btn.innerHTML = '<i class="fa-solid fa-check"></i>';
  setTimeout(() => { btn.classList.remove('copied'); btn.innerHTML = '<i class="fa-regular fa-copy"></i>'; }, 1200);
}

function hanoGoTo(iso) {
  hanoDate = iso;
  if (iso < hanoWeekStart || iso >= addDays(hanoWeekStart, HANO_STRIP_DAYS)) {
    // Keep the weekday's place: a week on, the same day is selected.
    const shift = Math.floor((new Date(iso + 'T00:00:00') - new Date(hanoWeekStart + 'T00:00:00')) / 86400000 / HANO_STRIP_DAYS);
    hanoWeekStart = addDays(hanoWeekStart, shift * HANO_STRIP_DAYS);
    hanoLoadDays(hanoWeekStart, HANO_STRIP_DAYS);
    hanoLoadDays(addDays(hanoWeekStart, HANO_STRIP_DAYS), HANO_STRIP_DAYS); // the week after, ready
  }
  document.getElementById('hanoList').scrollTop = 0;
  renderHanoList();
}

async function openHanoModal() {
  document.getElementById('hanoModal').style.display = 'flex';
  startHanoLive();
  hanoQuery = '';
  document.getElementById('hanoSearch').value = '';
  if (!hanoNextDates.length) {
    hanoDate = hanoDate || addDays(todayStr(), 2);
    hanoWeekStart = todayStr();
    renderHanoList();
    await refreshHanoBadge();
  }
  // The day the list is due for (the day after tomorrow), in a week that
  // starts today.
  hanoDate = hanoNextDates[0] || addDays(todayStr(), 2);
  hanoWeekStart = todayStr();
  if (hanoDate >= addDays(hanoWeekStart, HANO_STRIP_DAYS)) hanoWeekStart = hanoDate;
  renderHanoList();
  // What is already here shows straight away; the week is fetched again
  // behind it, then the week after.
  hanoLoadDays(hanoWeekStart, HANO_STRIP_DAYS, { force: true })
    .then(() => hanoLoadDays(addDays(hanoWeekStart, HANO_STRIP_DAYS), HANO_STRIP_DAYS));
}
function closeHanoModal() { document.getElementById('hanoModal').style.display = 'none'; stopHanoLive(); }

document.getElementById('btnHano').addEventListener('click', () => { closeMoreMenu(); openHanoModal(); });
document.getElementById('hanoClose').addEventListener('click', closeHanoModal);
document.getElementById('hanoModal').addEventListener('click', (e) => {
  if (e.target === document.getElementById('hanoModal')) closeHanoModal();
});
document.getElementById('hanoPrev').addEventListener('click', () => hanoGoTo(addDays(hanoDate, -HANO_STRIP_DAYS)));
document.getElementById('hanoNext').addEventListener('click', () => hanoGoTo(addDays(hanoDate, HANO_STRIP_DAYS)));
addSwipe(document.getElementById('hanoStrip'), () => hanoGoTo(addDays(hanoDate, HANO_STRIP_DAYS)), () => hanoGoTo(addDays(hanoDate, -HANO_STRIP_DAYS)));
document.getElementById('hanoStrip').addEventListener('click', (e) => {
  const b = e.target.closest('[data-day]');
  if (b) hanoGoTo(b.dataset.day);
});
document.getElementById('hanoFilter').addEventListener('click', (e) => {
  const b = e.target.closest('[data-f]');
  if (!b) return;
  hanoFilter = b.dataset.f;
  document.getElementById('hanoList').scrollTop = 0;
  renderHanoList();
});
document.getElementById('hanoStaffChips').addEventListener('click', (e) => {
  const b = e.target.closest('[data-staff]');
  if (!b) return;
  hanoStaff = b.dataset.staff;
  renderHanoList();
});
let hanoSearchTimer = null;
document.getElementById('hanoSearch').addEventListener('input', (e) => {
  clearTimeout(hanoSearchTimer);
  hanoSearchTimer = setTimeout(() => { hanoQuery = e.target.value; renderHanoList(); }, 120);
});
document.getElementById('hanoList').addEventListener('click', (e) => {
  const copy = e.target.closest('[data-copy]');
  if (copy) { hanoCopy(copy); return; }
  const show = e.target.closest('[data-show]');
  if (show) { hanoFilter = show.dataset.show; renderHanoList(); return; }
  const on = e.target.closest('[data-hano-on]');
  if (on) { hanoSet([on.dataset.hanoOn], true); return; }
  const off = e.target.closest('[data-hano-off]');
  if (off) hanoSet([off.dataset.hanoOff], false);
});
document.getElementById('hanoAllAdded').addEventListener('click', () => {
  const rows = (hanoCache.get(hanoDate) || []).filter(hanoMatches)
    .filter((r) => (hanoFilter === 'todo' ? hanoIsTodo(r) : hanoFilter === 'done' ? hanoIsDone(r) : true))
    .filter((r) => !r.hano_added_at && r.status !== 'cancelled');
  if (!rows.length) return;
  if (!window.confirm(`Mark these ${rows.length} appointments as added to Hano?`)) return;
  hanoSet(rows.map((r) => r.id), true);
});
// Left and right arrows step through the days on a keyboard.
document.addEventListener('keydown', (e) => {
  if (!hanoIsOpen() || (e.target.closest && e.target.closest('input, textarea, select'))) return;
  if (e.key === 'ArrowLeft') { e.preventDefault(); hanoGoTo(addDays(hanoDate, -1)); }
  if (e.key === 'ArrowRight') { e.preventDefault(); hanoGoTo(addDays(hanoDate, 1)); }
  if (e.key === 'Escape') closeHanoModal();
});

// ── WORKING DAYS ──
// For stylists who choose their own days (staff.works_by_date - Hadi). He is
// not bookable online except on the days and hours opened here. Tap the days,
// set the hours, save; tap again to unselect. A day that has appointments on
// it cannot be removed, or shortened past them (the database refuses).
let wdStaffId = null;
let wdYear = 0;
let wdMonth = 0;
let wdDays = {};       // iso -> { start, end }
let wdBooked = {};     // iso -> number of appointments
const wdSelected = new Set();

function byDateStaff() { return (currentStaff || []).filter((s) => s.works_by_date); }
// "Hadi's working days", so nobody else opens it expecting their own hours
// there (4 December 2026: Working days is for Hadi only; Kani, Taniya and the
// rest close time with Block time).
function byDateNames() {
  const names = byDateStaff().map((s) => String(s.name || '').split(' ')[0]).filter(Boolean);
  return names.length > 1 ? names.slice(0, -1).join(', ') + ' and ' + names[names.length - 1] : (names[0] || '');
}
function syncWorkDaysButton() {
  const btn = document.getElementById('btnWorkDays');
  if (!btn) return;
  btn.hidden = !byDateStaff().length;
  const label = document.getElementById('workDaysMenuLabel');
  if (label && byDateStaff().length === 1) label.textContent = `${byDateNames()}'s working days`;
  else if (label) label.textContent = `Working days (${byDateNames()})`;
}

function wdStatus(text, color) {
  const el = document.getElementById('workDaysStatus');
  el.textContent = text;
  el.style.color = color || 'var(--sched-text-muted)';
}

// FASTER, WITH EDIT AND UNDO (4 December 2026). It felt slow: every open and
// every month showed "Loading…" until the server answered, and Save waited
// for the whole schedule to reload before saying anything. Now a month seen
// before shows at once and is checked again quietly behind; the next month is
// fetched ahead; a save shows straight away and the schedule catches up on its
// own. Tapping an open day edits it, and every save or removal can be undone.
const wdCache = new Map();   // "staff|year-month" -> { days, booked }
let wdLoadSeq = 0;
const wdKey = (staffId, y, m) => `${staffId}|${y}-${m}`;

async function fetchWorkMonth(staffId, y, m) {
  const from = toDateStr(new Date(y, m, 1));
  const to = toDateStr(new Date(y, m + 1, 0));
  const [wd, bk] = await Promise.all([
    fetchWorkingDays({ staffId, from, to }),
    fetchStaffSchedule({ pin: currentPin, dateFrom: from, dateTo: to, staffId }),
  ]);
  if (wd.error) throw wd.error;
  const days = {};
  (wd.data || []).forEach((r) => { days[r.date] = { start: fmtTime(r.start_time), end: fmtTime(r.end_time) }; });
  const booked = {};
  (bk.data || []).forEach((b) => { if (b.status !== 'cancelled') booked[b.date] = (booked[b.date] || 0) + 1; });
  const entry = { days, booked };
  wdCache.set(wdKey(staffId, y, m), entry);
  return entry;
}
// Fetched when the menu opens, so the window is ready by the time it is tapped.
function prefetchWorkMonth() {
  const staff = byDateStaff();
  if (!staff.length || !currentPin) return;
  const id = staff.some((st) => st.id === currentActorStaffId) ? currentActorStaffId : staff[0].id;
  const now = new Date();
  if (!wdCache.has(wdKey(id, now.getFullYear(), now.getMonth()))) fetchWorkMonth(id, now.getFullYear(), now.getMonth()).catch(() => {});
}

async function loadWorkDays() {
  const first = new Date(wdYear, wdMonth, 1);
  document.getElementById('workDaysMonth').textContent =
    first.toLocaleDateString('en-GB', { month: 'long', year: 'numeric' });
  const grid = document.getElementById('workDaysGrid');
  const cached = wdCache.get(wdKey(wdStaffId, wdYear, wdMonth));
  wdDays = cached ? { ...cached.days } : {};
  wdBooked = cached ? cached.booked : {};
  // Never blank: the month is drawn at once, faded only until its days are known.
  grid.classList.toggle('loading', !cached);
  renderWorkDays();
  const seq = ++wdLoadSeq;
  const staffId = wdStaffId;
  const y = wdYear;
  const m = wdMonth;
  try {
    const fresh = await fetchWorkMonth(staffId, y, m);
    if (seq !== wdLoadSeq) return;
    wdDays = { ...fresh.days };
    wdBooked = fresh.booked;
    renderWorkDays();
  } catch (e) {
    if (seq === wdLoadSeq) wdStatus('Could not load the days: ' + (e.message || e), '#dc2626');
  } finally {
    if (seq === wdLoadSeq) grid.classList.remove('loading');
  }
  // The month after, so "next" opens at once too.
  const ny = m === 11 ? y + 1 : y;
  const nm = m === 11 ? 0 : m + 1;
  if (!wdCache.has(wdKey(staffId, ny, nm))) fetchWorkMonth(staffId, ny, nm).catch(() => {});
}

function renderWorkDays() {
  const first = new Date(wdYear, wdMonth, 1);
  const daysInMonth = new Date(wdYear, wdMonth + 1, 0).getDate();
  const leading = (first.getDay() + 6) % 7; // Monday first
  const today = todayStr();
  let html = '';
  for (let i = 0; i < leading; i++) html += '<span class="workdays-blank"></span>';
  for (let d = 1; d <= daysInMonth; d++) {
    const iso = toDateStr(new Date(wdYear, wdMonth, d));
    const hours = wdDays[iso];
    const cls = ['workdays-day',
      hours ? 'has-hours' : '',
      wdBooked[iso] ? 'has-bookings' : '',
      wdSelected.has(iso) ? 'selected' : '',
      iso === today ? 'today' : '',
      iso < today ? 'past' : ''].filter(Boolean).join(' ');
    html += `<button type="button" class="${cls}" data-wd="${iso}" ${iso < today ? 'disabled' : ''} aria-pressed="${wdSelected.has(iso)}"
      title="${wdBooked[iso] ? wdBooked[iso] + ' appointment(s) booked' : ''}">
      <span class="workdays-num">${d}</span>${hours ? `<span class="workdays-hours">${hours.start}<br>${hours.end}</span>` : ''}</button>`;
  }
  document.getElementById('workDaysGrid').innerHTML = html;
  syncWorkDaysButtons();
}
// One listener for the whole grid rather than one per day, added once.
document.getElementById('workDaysGrid').addEventListener('click', (e) => {
  const btn = e.target.closest('[data-wd]');
  if (!btn || btn.disabled) return;
  const iso = btn.dataset.wd;
  if (wdSelected.has(iso)) wdSelected.delete(iso);
  else {
    wdSelected.add(iso);
    // Tapping an open day is editing it: its hours come up, ready to change.
    if (wdDays[iso] && [...wdSelected].every((d) => wdDays[d])) {
      document.getElementById('workDaysFrom').value = wdDays[iso].start;
      document.getElementById('workDaysTo').value = wdDays[iso].end;
    }
  }
  renderWorkDays();
});

function syncWorkDaysButtons() {
  const sel = [...wdSelected];
  const n = sel.length;
  const open = sel.filter((d) => wdDays[d]).length;
  const plural = (k) => `${k} day${k === 1 ? '' : 's'}`;
  const save = document.getElementById('workDaysSave');
  const clear = document.getElementById('workDaysClear');
  save.disabled = !n;
  document.getElementById('workDaysSaveLabel').textContent = !n ? 'Save'
    : open === n ? `Change hours (${plural(n)})`
    : `Open ${plural(n)}`;
  clear.hidden = !open;
  clear.disabled = !open;
  document.getElementById('workDaysClearLabel').textContent = `Remove ${open === 1 ? 'day' : plural(open)}`;
  const hint = document.getElementById('workDaysHint');
  hint.textContent = !n ? 'Tap the days to open. Tap an open day to change its hours or remove it.'
    : open === n ? (n === 1 ? 'Change the hours, or remove the day.' : 'Change the hours for these days, or remove them.')
    : 'Set the hours, then save.';
}

function openWorkDaysModal() {
  const staff = byDateStaff();
  if (!staff.length) return;
  const who = document.getElementById('workDaysWho');
  who.innerHTML = staff.map((s) => `<option value="${escHtml(s.id)}">${escHtml(s.name)}</option>`).join('');
  // Whoever is using the panel, if they are one of them - Hadi opening it on
  // his own phone lands on his own days.
  wdStaffId = staff.some((s) => s.id === currentActorStaffId) ? currentActorStaffId : staff[0].id;
  who.value = wdStaffId;
  document.getElementById('workDaysWhoField').hidden = staff.length < 2;
  const names = byDateNames();
  document.getElementById('workDaysTitle').textContent = staff.length === 1 ? `${names}'s working days` : 'Working days';
  document.getElementById('workDaysOnlyText').textContent = staff.length === 1
    ? `Clients can book ${names} only on the days opened here.`
    : `Clients can book ${names} only on the days opened here.`;
  const now = new Date();
  wdYear = now.getFullYear();
  wdMonth = now.getMonth();
  wdSelected.clear();
  wdStatus('');
  document.getElementById('workDaysModal').style.display = 'flex';
  loadWorkDays();
}
function closeWorkDaysModal() { document.getElementById('workDaysModal').style.display = 'none'; }

// The schedule behind the window catches up on its own; nothing waits for it.
function refreshScheduleQuietly() {
  loadWindow(currentPin, windowFrom, windowTo).then(() => renderGrid()).catch(() => {});
}

async function saveOrClearWorkDays(clear) {
  const sel = [...wdSelected].sort();
  const dates = clear ? sel.filter((d) => wdDays[d]) : sel;
  if (!dates.length) return;
  const start = document.getElementById('workDaysFrom').value;
  const end = document.getElementById('workDaysTo').value;
  if (!clear && (!start || !end || end <= start)) {
    wdStatus('The end time has to be after the start time.', '#dc2626');
    return;
  }
  const staffId = wdStaffId;
  // How each day was before, so Undo can put it back exactly.
  const before = {};
  dates.forEach((d) => { before[d] = wdDays[d] ? { ...wdDays[d] } : null; });
  wdStatus('Saving…');
  document.getElementById('workDaysSave').disabled = true;
  document.getElementById('workDaysClear').disabled = true;
  const res = clear
    ? await clearWorkingDays({ pin: currentPin, staffId, dates, actorStaffId: currentActorStaffId })
    : await setWorkingDays({ pin: currentPin, staffId, dates, start, end, actorStaffId: currentActorStaffId });
  if (res.error) {
    wdStatus(res.error.message, '#dc2626');
    syncWorkDaysButtons();
    return;
  }
  // Shown straight away, from what was just saved.
  dates.forEach((d) => { if (clear) delete wdDays[d]; else wdDays[d] = { start, end }; });
  const cached = wdCache.get(wdKey(staffId, wdYear, wdMonth));
  wdCache.set(wdKey(staffId, wdYear, wdMonth), { days: { ...wdDays }, booked: cached ? cached.booked : wdBooked });
  wdSelected.clear();
  renderWorkDays();
  const k = dates.length;
  showWorkDaysDone(clear
    ? `Removed ${k} day${k === 1 ? '' : 's'}.`
    : `${start}-${end} saved for ${k} day${k === 1 ? '' : 's'}.`, before, staffId);
  refreshScheduleQuietly();
}

function showWorkDaysDone(text, before, staffId) {
  const el = document.getElementById('workDaysStatus');
  el.style.color = '#059669';
  el.innerHTML = `<span><i class="fa-solid fa-check"></i> ${escHtml(text)}</span>
    <button type="button" class="workdays-undo" id="workDaysUndo"><i class="fa-solid fa-rotate-left"></i> Undo</button>`;
  document.getElementById('workDaysUndo').addEventListener('click', () => undoWorkDays(before, staffId), { once: true });
}

// Puts every day back as it was: a day that was not open is removed again,
// the rest get their old hours back (one call per set of hours).
async function undoWorkDays(before, staffId) {
  wdStatus('Undoing…');
  const toClear = Object.keys(before).filter((d) => !before[d]);
  const byHours = {};
  Object.keys(before).filter((d) => before[d]).forEach((d) => {
    const k = `${before[d].start}|${before[d].end}`;
    (byHours[k] = byHours[k] || []).push(d);
  });
  const calls = [];
  if (toClear.length) calls.push(clearWorkingDays({ pin: currentPin, staffId, dates: toClear, actorStaffId: currentActorStaffId }));
  Object.entries(byHours).forEach(([k, dates]) => {
    const [start, end] = k.split('|');
    calls.push(setWorkingDays({ pin: currentPin, staffId, dates, start, end, actorStaffId: currentActorStaffId }));
  });
  const results = await Promise.all(calls);
  const failed = results.find((r) => r && r.error);
  if (failed) wdStatus('Could not undo all of it: ' + failed.error.message, '#dc2626');
  else {
    if (staffId === wdStaffId) {
      Object.keys(before).forEach((d) => { if (before[d]) wdDays[d] = before[d]; else delete wdDays[d]; });
      renderWorkDays();
    }
    wdStatus('✓ Undone - back as it was.', '#059669');
  }
  // What is really there now, read back quietly.
  wdCache.clear();
  if (staffId === wdStaffId && document.getElementById('workDaysModal').style.display !== 'none') loadWorkDays();
  refreshScheduleQuietly();
}

document.getElementById('btnWorkDays').addEventListener('click', () => { closeMoreMenu(); openWorkDaysModal(); });
document.getElementById('workDaysClose').addEventListener('click', closeWorkDaysModal);
// Anyone else wanting time off: straight to Block time.
document.getElementById('workDaysToBlock').addEventListener('click', () => { closeWorkDaysModal(); openBlockModal(); });
document.getElementById('workDaysModal').addEventListener('click', (e) => {
  if (e.target === document.getElementById('workDaysModal')) closeWorkDaysModal();
});
document.getElementById('workDaysWho').addEventListener('change', (e) => {
  wdStaffId = e.target.value;
  wdSelected.clear();
  wdStatus('');
  loadWorkDays();
});
document.getElementById('workDaysPrev').addEventListener('click', () => {
  if (wdMonth === 0) { wdMonth = 11; wdYear -= 1; } else wdMonth -= 1;
  wdSelected.clear(); wdStatus(''); loadWorkDays();
});
document.getElementById('workDaysNext').addEventListener('click', () => {
  if (wdMonth === 11) { wdMonth = 0; wdYear += 1; } else wdMonth += 1;
  wdSelected.clear(); wdStatus(''); loadWorkDays();
});
addSwipe(document.getElementById('workDaysGrid'),
  () => document.getElementById('workDaysNext').click(),
  () => document.getElementById('workDaysPrev').click());
document.getElementById('workDaysSave').addEventListener('click', () => saveOrClearWorkDays(false));
document.getElementById('workDaysClear').addEventListener('click', () => saveOrClearWorkDays(true));

// ── BOOKED TODAY ── (asked 8 December 2026: "a button saying how many new
// appointments we get today"). Every appointment made today, online or in the
// panel, for any day. The count leaves out ones cancelled again; the list
// shows them crossed out. Refreshed with the schedule, every half minute.
let newTodayRows = [];
async function refreshNewToday() {
  const btn = document.getElementById('btnNewToday');
  if (!btn || !currentPin) return;
  const { data, error } = await supabase.rpc('staff_new_today', { p_pin: currentPin });
  if (error || !Array.isArray(data)) { btn.hidden = true; return; } // before 0092
  newTodayRows = data;
  const n = data.filter((r) => r.status !== 'cancelled').length;
  document.getElementById('newTodayCount').textContent = n;
  btn.classList.toggle('has-new', n > 0);
  btn.setAttribute('aria-label', `${n} new appointment${n === 1 ? '' : 's'} booked today`);
  btn.hidden = false;
  if (document.getElementById('newTodayModal').style.display === 'flex') renderNewToday();
}
function renderNewToday() {
  const rows = newTodayRows;
  const live = rows.filter((r) => r.status !== 'cancelled');
  const online = live.filter((r) => r.booked_online).length;
  document.getElementById('newTodaySub').textContent = !rows.length
    ? 'Nothing booked yet today.'
    : `${live.length} new appointment${live.length === 1 ? '' : 's'} - ${online} online, ${live.length - online} by the salon.`;
  const today = todayStr();
  const hm = (t) => String(t || '').slice(0, 5);
  document.getElementById('newTodayList').innerHTML = rows.map((r) => {
    const gone = r.status === 'cancelled';
    const day = r.date === today ? 'Today'
      : new Date(r.date + 'T00:00:00').toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' });
    const at = r.booked_at ? new Date(r.booked_at).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Oslo' }) : '';
    return `<button type="button" class="nt-row${gone ? ' is-cancelled' : ''}" data-date="${escHtml(r.date)}" title="Show this day">
      <span class="nt-when">${escHtml(day)} · ${hm(r.start_time)}-${hm(r.end_time)}</span>
      <span class="nt-who"><strong>${escHtml(clientName(r.customer_name))}</strong> · ${escHtml(r.service_name || '')}</span>
      <span class="nt-meta">${escHtml((r.staff_name || '').split(' ')[0])} · ${r.booked_online
        ? '<span class="sched-src sched-src-online">Online</span>' : '<span class="sched-src">Salon</span>'}${at ? ` · booked ${at}` : ''}${gone ? ' · <strong class="nt-cancelled">Cancelled</strong>' : ''}</span>
    </button>`;
  }).join('');
}
const newTodayModal = document.getElementById('newTodayModal');
function closeNewToday() { newTodayModal.style.display = 'none'; }
document.getElementById('btnNewToday').addEventListener('click', () => {
  renderNewToday();
  newTodayModal.style.display = 'flex';
  refreshNewToday();
});
document.getElementById('newTodayClose').addEventListener('click', closeNewToday);
newTodayModal.addEventListener('click', (e) => {
  if (e.target === newTodayModal) { closeNewToday(); return; }
  const row = e.target.closest('.nt-row');
  if (row) { closeNewToday(); selectDate(row.dataset.date); }
});
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && newTodayModal.style.display === 'flex') closeNewToday(); });

// ── KANI'S COLOUR TIMES ── (asked 8 December 2026, 0091)
// Which times the website offers for her 4-hour colours: 11:00 & 15:00,
// 12:00 & 16:00, or Either (all four until one is booked, then its partner).
// Set for every Monday, Tuesday... and changed for any single day, from the
// chip in her column heading. Only stylists with a weekly setting get the
// chip; booking by hand is never limited by it.
// The 11:00 switch: when her morning colour is at 12:00, whether the website
// may give 11:00 to a short appointment (one that is over by 12:00). Off
// unless she turns it on.
const COLOUR_PATTERN_LABEL = { '11-15': '11 & 15', '12-16': '12 & 16', either: 'Either' };
const colourWeekday = new Map(); // "staffId|weekday" -> { pattern, early }
const colourDate = new Map();    // "staffId|iso" -> { pattern, early } (null = as the week)
let colourPatternsLoaded = false;

async function loadColourPatterns() {
  const { data, error } = await supabase.rpc('get_colour_patterns');
  if (error || !Array.isArray(data)) return false; // before 0091: no chip
  const before = JSON.stringify([...colourWeekday, ...colourDate]);
  colourWeekday.clear();
  colourDate.clear();
  data.forEach((r) => {
    const v = { pattern: r.pattern || null, early: r.early_hour == null ? null : !!r.early_hour };
    if (r.date) colourDate.set(`${r.staff_id}|${r.date}`, v);
    else if (r.weekday != null) colourWeekday.set(`${r.staff_id}|${r.weekday}`, v);
  });
  colourPatternsLoaded = true;
  updateColourMenu();
  return JSON.stringify([...colourWeekday, ...colourDate]) !== before;
}
function colourPatternInfo(staffId, iso) {
  const wd = new Date(iso + 'T00:00:00').getDay();
  const wk = colourWeekday.get(`${staffId}|${wd}`) || null;
  const dt = colourDate.get(`${staffId}|${iso}`) || null;
  const weekly = wk ? wk.pattern : null;
  const day = dt ? dt.pattern : null;
  const weeklyEarly = !!(wk && wk.early);
  const dayEarly = dt && dt.early != null ? dt.early : null;
  return {
    weekly, day, pattern: day || weekly, weekday: wd,
    weeklyEarly, dayEarly, early: dayEarly != null ? dayEarly : weeklyEarly,
    changed: !!dt,
  };
}
function colourChipHtml(staff) {
  if (!colourPatternsLoaded) return '';
  const info = colourPatternInfo(staff.id, selectedDate);
  if (!info.weekly && !info.day) return '';
  const early = info.early && info.pattern !== '11-15';
  return `<button type="button" class="col-pattern${info.changed ? ' is-changed' : ''}" data-colour-staff="${escHtml(staff.id)}"
    title="Colour times on the website${early ? ', and 11:00 open for a short appointment' : ''} - tap to change">${escHtml(COLOUR_PATTERN_LABEL[info.pattern] || info.pattern)}${early ? ' +11' : ''} <i class="fa-solid fa-chevron-down"></i></button>`;
}

// ── THE COLOUR TIMES SCREEN ──
// A month calendar (asked 8 December 2026: "set it according to the calendar
// for most of the days, not day by day"). Each day shows the times the
// website offers; tap any number of days - or a weekday letter for all of
// them in the month - and choose once. The usual week is underneath.
const COLOUR_PATTERN_SHORT = { '11-15': '11·15', '12-16': '12·16', either: 'Either' };
const ctModal = document.getElementById('colourTimesModal');
let ctStaffId = null;
let ctYear = 0;
let ctMonth = 0;
let ctTab = 'cal'; // 'cal' (single days) or 'week' (the usual week)
const ctSelected = new Set();
const CT_DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
// One plain sentence for what each choice means to a client.
const CT_EXPLAIN = {
  '11-15': 'Clients can start a colour at 11:00 or 15:00.',
  '12-16': 'Clients can start a colour at 12:00 or 16:00.',
  either: 'Clients see 11:00, 12:00, 15:00 and 16:00. Once one is booked, only its pair stays (11 with 15, 12 with 16).',
};

function colourStaffList() {
  return (currentStaff || []).filter((s) => [0, 1, 2, 3, 4, 5, 6].some((wd) => colourWeekday.has(`${s.id}|${wd}`)));
}
function updateColourMenu() {
  const btn = document.getElementById('btnColourTimes');
  if (!btn) return;
  const list = colourStaffList();
  btn.hidden = !list.length;
  document.getElementById('colourMenuLabel').textContent = list.length === 1
    ? `${list[0].name.split(' ')[0]}'s colour times` : 'Colour times';
}
function ctStatus(msg, color) {
  const el = document.getElementById('ctStatus');
  el.textContent = msg || '';
  el.style.color = color || 'var(--sched-text-muted)';
  ctFooterFit();
}
// On the usual week the bottom bar only carries "Saved", so it goes when empty.
function ctFooterFit() {
  const empty = ctTab === 'week' && !document.getElementById('ctStatus').textContent;
  document.getElementById('ctFooter').hidden = empty;
}
function setColourTab(tab) {
  ctTab = tab;
  document.getElementById('ctPaneCal').hidden = tab !== 'cal';
  document.getElementById('ctPaneWeek').hidden = tab !== 'week';
  document.querySelectorAll('.ct-tabs [data-tab]').forEach((b) => {
    b.setAttribute('aria-selected', String(b.dataset.tab === tab));
  });
  ctStatus('');
  renderColourFooter();
}
function ctUsable(iso) {
  return iso >= todayStr() && !!colourPatternInfo(ctStaffId, iso).pattern;
}

function renderColourTimes() {
  const st = currentStaff.find((s) => s.id === ctStaffId);
  document.getElementById('ctTitle').textContent = st ? `${st.name.split(' ')[0]}'s colour times` : 'Colour times';
  const first = new Date(ctYear, ctMonth, 1);
  document.getElementById('ctMonth').textContent = first.toLocaleDateString('en-GB', { month: 'long', year: 'numeric' });
  const daysInMonth = new Date(ctYear, ctMonth + 1, 0).getDate();
  const leading = (first.getDay() + 6) % 7; // Monday first
  const today = todayStr();
  let html = '';
  for (let i = 0; i < leading; i++) html += '<span class="workdays-blank"></span>';
  for (let d = 1; d <= daysInMonth; d++) {
    const iso = toDateStr(new Date(ctYear, ctMonth, d));
    const info = colourPatternInfo(ctStaffId, iso);
    const usable = ctUsable(iso);
    const early = info.early && info.pattern && info.pattern !== '11-15';
    const cls = ['workdays-day', 'ct-day',
      usable ? '' : 'past',
      info.changed && info.pattern ? 'is-changed' : '',
      ctSelected.has(iso) ? 'selected' : '',
      iso === today ? 'today' : ''].filter(Boolean).join(' ');
    const label = `${d}: ${info.pattern ? COLOUR_PATTERN_LABEL[info.pattern] : 'no colours'}${early ? ', 11:00 client allowed' : ''}${info.changed ? ', changed from the usual week' : ''}`;
    html += `<button type="button" class="${cls}" data-ct="${iso}" ${usable ? '' : 'disabled'} aria-pressed="${ctSelected.has(iso)}" aria-label="${label}">`
      + `<span class="workdays-num">${d}</span>`
      + (info.pattern ? `<span class="ct-pill p-${info.pattern}">${COLOUR_PATTERN_SHORT[info.pattern] || ''}</span>` : '')
      + (early ? '<span class="ct-day-e">+11</span>' : '')
      + '</button>';
  }
  document.getElementById('ctGrid').innerHTML = html;
  // A weekday letter works only where that weekday has days to change.
  document.querySelectorAll('#ctWeekdays [data-wd]').forEach((b) => {
    const wd = Number(b.dataset.wd);
    const any = Array.from({ length: daysInMonth }, (_, i) => new Date(ctYear, ctMonth, i + 1))
      .some((dt) => dt.getDay() === wd && ctUsable(toDateStr(dt)));
    b.disabled = !any;
  });
  renderColourFooter();
  renderColourWeekly();
}

function renderColourFooter() {
  const onCal = ctTab === 'cal';
  const sel = [...ctSelected].sort();
  const n = sel.length;
  const infos = sel.map((iso) => colourPatternInfo(ctStaffId, iso));
  const shared = (f) => (infos.length && infos.every((i) => f(i) === f(infos[0])) ? f(infos[0]) : undefined);
  const pat = shared((i) => i.pattern);
  const early = shared((i) => !!i.early);
  // The choices appear once there are days to apply them to - no greyed-out
  // buttons waiting at the bottom.
  document.getElementById('ctHint').hidden = !onCal;
  document.getElementById('ctActions').hidden = !onCal || !n;
  document.querySelectorAll('#ctDaySeg [data-p]').forEach((b) => {
    b.classList.toggle('is-on', b.dataset.p === pat);
    b.setAttribute('aria-pressed', String(b.dataset.p === pat));
  });
  document.getElementById('ctExplain').textContent = pat
    ? CT_EXPLAIN[pat] || ''
    : 'These days have different times now. Tap one to give them all the same.';
  // On, Off, or Mixed when the chosen days differ (a tap then turns them all on).
  const earlySwitch = document.getElementById('ctDayEarly');
  earlySwitch.classList.toggle('is-on', early === true);
  earlySwitch.classList.toggle('is-mixed', early === undefined);
  earlySwitch.setAttribute('aria-checked', early === undefined ? 'mixed' : String(!!early));
  earlySwitch.querySelector('.ct-toggle-label').textContent = early === undefined ? 'Mixed' : (early ? 'On' : 'Off');
  // The 11:00 question only matters where the morning colour can be at 12:00.
  document.getElementById('ctEarlyRow').hidden = pat === '11-15';
  document.getElementById('ctDayReset').hidden = !infos.some((i) => i.changed);
  const fmt = (iso, o) => new Date(iso + 'T00:00:00').toLocaleDateString('en-GB', o);
  const hint = document.getElementById('ctHint');
  if (!n) {
    hint.innerHTML = '<i class="fa-regular fa-hand-pointer"></i> Tap the days to change - or <strong>Mo, Tu, We…</strong> for every such day this month.';
  } else {
    const first = fmt(sel[0], { weekday: 'short', day: 'numeric', month: 'short' });
    const last = fmt(sel[n - 1], { weekday: 'short', day: 'numeric', month: 'short' });
    hint.innerHTML = n === 1
      ? `<strong>${escHtml(first)}</strong> chosen`
      : `<strong>${n} days chosen</strong> · ${escHtml(first)} to ${escHtml(last)}`;
  }
  ctFooterFit();
}

function renderColourWeekly() {
  document.getElementById('ctWeekRows').innerHTML = [1, 2, 3, 4, 5, 6, 0]
    .filter((wd) => colourWeekday.has(`${ctStaffId}|${wd}`))
    .map((wd) => {
      const v = colourWeekday.get(`${ctStaffId}|${wd}`);
      // No 12:00 colour on an 11 & 15 day, so nothing to switch.
      const sw = v.pattern === '11-15'
        ? '<span class="ct-switch-na" title="Not needed: no 12:00 colour on 11 &amp; 15 days">-</span>'
        : `<button type="button" class="ct-switch${v.early ? ' is-on' : ''}" role="switch" aria-checked="${!!v.early}" data-week-early="${wd}"
            aria-label="${CT_DAY_NAMES[wd]}: 1-hour client at 11:00 before a 12:00 colour"><span class="ct-switch-knob"></span></button>`;
      return `<div class="ct-wk-row">
        <span class="ct-wk-name">${CT_DAY_NAMES[wd].slice(0, 3)}</span>
        <div class="ct-seg ct-seg-week" data-week="${wd}" role="group" aria-label="${CT_DAY_NAMES[wd]}">${['11-15', '12-16', 'either'].map((p) =>
          `<button type="button" data-p="${p}" class="${v.pattern === p ? 'is-on' : ''}" aria-pressed="${v.pattern === p}">${COLOUR_PATTERN_LABEL[p]}</button>`).join('')}</div>
        ${sw}
      </div>`;
    }).join('');
}

function openColourTimes(staffId, iso) {
  const list = colourStaffList();
  if (!list.length) { toast('Colour times need the database update (0091)', 'bad'); return; }
  ctStaffId = (staffId && list.some((s) => s.id === staffId)) ? staffId
    : (list.some((s) => s.id === currentActorStaffId) ? currentActorStaffId : list[0].id);
  const who = document.getElementById('ctWho');
  who.innerHTML = list.map((s) => `<option value="${escHtml(s.id)}">${escHtml(s.name)}</option>`).join('');
  who.value = ctStaffId;
  document.getElementById('ctWhoField').hidden = list.length < 2;
  const at = new Date((iso || todayStr()) + 'T00:00:00');
  ctYear = at.getFullYear();
  ctMonth = at.getMonth();
  ctSelected.clear();
  if (iso && ctUsable(iso)) ctSelected.add(iso);
  setColourTab('cal');
  renderColourTimes();
  ctModal.style.display = 'flex';
  // Fresh from the database behind what is shown.
  loadColourPatterns().then((changed) => { if (changed) { renderColourTimes(); renderGrid(); } }, () => {});
}
function closeColourTimes() { ctModal.style.display = 'none'; }
function ctShiftMonth(step) {
  ctMonth += step;
  if (ctMonth < 0) { ctMonth = 11; ctYear--; }
  if (ctMonth > 11) { ctMonth = 0; ctYear++; }
  renderColourTimes();
}

// Many days at once: one or two calls per day, a few days at a time.
async function runDayCalls(perDay) {
  let firstError = null;
  let i = 0;
  const worker = async () => {
    while (i < perDay.length) {
      const calls = perDay[i++];
      for (const [fn, args] of calls) {
        const { error } = await supabase.rpc(fn, { p_pin: currentPin, p_staff_id: ctStaffId, ...args });
        if (error) { if (!firstError) firstError = error; break; }
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(6, perDay.length) }, worker));
  return firstError;
}

// pattern / early: undefined leaves it alone. A value the same as the usual
// week is stored as "follow the week", so a later change to the week reaches it.
async function applyColourToDays({ pattern, early, reset = false }) {
  const days = [...ctSelected].sort();
  if (!days.length) return;
  const perDay = [];
  days.forEach((iso) => {
    const key = `${ctStaffId}|${iso}`;
    const info = colourPatternInfo(ctStaffId, iso);
    const had = colourDate.get(key) || { pattern: null, early: null };
    const v = { ...had };
    const calls = [];
    if (reset) {
      if (had.pattern != null) calls.push(['staff_set_colour_pattern', { p_weekday: null, p_date: iso, p_pattern: null }]);
      if (had.early != null) calls.push(['staff_set_colour_early_hour', { p_weekday: null, p_date: iso, p_on: null }]);
      v.pattern = null;
      v.early = null;
    }
    if (pattern !== undefined) {
      const val = pattern === info.weekly ? null : pattern;
      if (val !== had.pattern) calls.push(['staff_set_colour_pattern', { p_weekday: null, p_date: iso, p_pattern: val }]);
      v.pattern = val;
    }
    if (early !== undefined) {
      const val = early === info.weeklyEarly ? null : early;
      if (val !== had.early) calls.push(['staff_set_colour_early_hour', { p_weekday: null, p_date: iso, p_on: val }]);
      v.early = val;
    }
    if (v.pattern == null && v.early == null) colourDate.delete(key); else colourDate.set(key, v);
    if (calls.length) perDay.push(calls);
  });
  renderColourTimes();
  renderGrid();
  if (!perDay.length) { ctStatus('No change - already set like that'); return; }
  ctStatus('Saving…');
  const error = await runDayCalls(perDay);
  if (error) {
    // Show what the database really holds now.
    await loadColourPatterns();
    renderColourTimes();
    renderGrid();
    ctStatus('Not everything was saved: ' + (/could not find the function/i.test(error.message || '') ? 'needs a database update (0091)' : error.message), '#dc2626');
    return;
  }
  ctStatus(`✓ Saved for ${days.length} day${days.length === 1 ? '' : 's'} - the website uses it now`);
}

async function saveColourWeek(wd, change) {
  const key = `${ctStaffId}|${wd}`;
  const before = colourWeekday.get(key);
  if (!before) return;
  colourWeekday.set(key, { ...before, ...change });
  renderColourTimes();
  renderGrid();
  ctStatus('Saving…');
  const { error } = change.pattern !== undefined
    ? await supabase.rpc('staff_set_colour_pattern', { p_pin: currentPin, p_staff_id: ctStaffId, p_weekday: wd, p_date: null, p_pattern: change.pattern })
    : await supabase.rpc('staff_set_colour_early_hour', { p_pin: currentPin, p_staff_id: ctStaffId, p_weekday: wd, p_date: null, p_on: change.early });
  if (error) {
    colourWeekday.set(key, before);
    renderColourTimes();
    renderGrid();
    ctStatus('Not saved: ' + error.message, '#dc2626');
    return;
  }
  ctStatus(`✓ Saved - every ${CT_DAY_NAMES[wd]} uses this, except days changed in the calendar`);
}

document.getElementById('ctGrid').addEventListener('click', (e) => {
  const b = e.target.closest('[data-ct]');
  if (!b || b.disabled) return;
  const iso = b.dataset.ct;
  if (ctSelected.has(iso)) ctSelected.delete(iso); else ctSelected.add(iso);
  ctStatus('');
  renderColourTimes();
});
document.getElementById('ctWeekdays').addEventListener('click', (e) => {
  const b = e.target.closest('[data-wd]');
  if (!b || b.disabled) return;
  const wd = Number(b.dataset.wd);
  const days = Array.from({ length: new Date(ctYear, ctMonth + 1, 0).getDate() }, (_, i) => new Date(ctYear, ctMonth, i + 1))
    .filter((dt) => dt.getDay() === wd).map(toDateStr).filter(ctUsable);
  // All of them chosen already: the letter takes them off again.
  const all = days.every((iso) => ctSelected.has(iso));
  days.forEach((iso) => (all ? ctSelected.delete(iso) : ctSelected.add(iso)));
  ctStatus('');
  renderColourTimes();
});
document.getElementById('ctDaySeg').addEventListener('click', (e) => {
  const b = e.target.closest('[data-p]');
  if (b && !b.disabled) applyColourToDays({ pattern: b.dataset.p });
});
document.getElementById('ctDayEarly').addEventListener('click', (e) => {
  const sw = e.currentTarget;
  if (!sw.disabled) applyColourToDays({ early: !sw.classList.contains('is-on') });
});
document.getElementById('ctDayReset').addEventListener('click', () => applyColourToDays({ reset: true }));
document.getElementById('ctClearSel').addEventListener('click', () => { ctSelected.clear(); ctStatus(''); renderColourTimes(); });
document.querySelector('#colourTimesModal .ct-tabs').addEventListener('click', (e) => {
  const b = e.target.closest('[data-tab]');
  if (b && b.dataset.tab !== ctTab) setColourTab(b.dataset.tab);
});
document.getElementById('ctWeekRows').addEventListener('click', (e) => {
  const p = e.target.closest('[data-week] [data-p]');
  if (p) { saveColourWeek(Number(p.closest('[data-week]').dataset.week), { pattern: p.dataset.p }); return; }
  const chip = e.target.closest('[data-week-early]');
  if (chip) {
    const wd = Number(chip.dataset.weekEarly);
    const v = colourWeekday.get(`${ctStaffId}|${wd}`);
    if (v) saveColourWeek(wd, { early: !v.early });
  }
});
document.getElementById('ctWho').addEventListener('change', (e) => {
  ctStaffId = e.target.value;
  ctSelected.clear();
  ctStatus('');
  renderColourTimes();
});
document.getElementById('ctPrev').addEventListener('click', () => ctShiftMonth(-1));
document.getElementById('ctNext').addEventListener('click', () => ctShiftMonth(1));
addSwipe(document.getElementById('ctGrid'), () => ctShiftMonth(1), () => ctShiftMonth(-1));
document.getElementById('btnColourTimes').addEventListener('click', () => { closeMoreMenu(); openColourTimes(null, null); });
document.getElementById('ctClose').addEventListener('click', closeColourTimes);
ctModal.addEventListener('click', (e) => { if (e.target === ctModal) closeColourTimes(); });
gridWrap.addEventListener('click', (e) => {
  const chip = e.target.closest('[data-colour-staff]');
  if (!chip) return;
  e.stopPropagation();
  openColourTimes(chip.dataset.colourStaff, selectedDate);
}, true);

// ── THE WAITING LIST ── (asked 8 December 2026, 0091)
// Everyone waiting for a time, oldest first: what for, with whom, which days,
// and how many times they have been emailed about an opening. Staff can add
// someone who asked in the salon, book them (New booking, filled in - they
// come off the list once it is saved) or take them off.
const wlModal = document.getElementById('waitlistModal');
let waitlistRows = null;

function waitlistWindowText(r) {
  const f = (iso) => new Date(iso + 'T00:00:00').toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
  if (r.latest_date) return `${f(r.earliest_date)} – ${f(r.latest_date)}`;
  return r.earliest_date > todayStr() ? `from ${f(r.earliest_date)}` : 'any day';
}
// Whether they already have an appointment (0104; nothing until it is run).
function waitlistApptNote(r) {
  if (r.appt_count == null) return '';
  if (!r.appt_count) return '<div class="wl-appt none"><i class="fa-regular fa-calendar"></i> No appointment booked</div>';
  const day = new Date(r.next_appt_date + 'T00:00:00').toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' });
  const more = r.appt_count > 1 ? ` (+${r.appt_count - 1} more)` : '';
  return `<div class="wl-appt has"><i class="fa-solid fa-calendar-check"></i> Already booked: ${escHtml(day)}, ${escHtml(String(r.next_appt_start || '').slice(0, 5))} · ${
    escHtml(r.next_appt_service || '')}${r.next_appt_staff ? ` with ${escHtml(r.next_appt_staff)}` : ''}${more}</div>`;
}
function renderWaitlist() {
  const list = document.getElementById('wlList');
  const count = document.getElementById('wlCountText');
  if (waitlistRows == null) { list.innerHTML = '<div class="hano-skel"></div>'.repeat(3); count.textContent = ''; return; }
  count.textContent = waitlistRows.length ? `${waitlistRows.length} waiting` : '';
  if (!waitlistRows.length) {
    list.innerHTML = '<div class="hano-empty"><i class="fa-regular fa-bell"></i><p>Nobody is on the waiting list.</p></div>';
    return;
  }
  list.innerHTML = waitlistRows.map((r) => {
    const phone = r.customer_phone ? String(r.customer_phone) : '';
    const email = r.customer_email ? String(r.customer_email) : '';
    const since = new Date(r.created_at).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
    return `<div class="wl-row" data-id="${escHtml(r.id)}">
      <div class="wl-main">
        <div class="wl-name">${escHtml(r.customer_name)}${r.added_by_staff ? ' <span class="wl-tag">added by the salon</span>' : ''}</div>
        <div class="wl-what">${escHtml(r.service_name)} · ${escHtml(r.staff_name || 'any stylist')} · ${escHtml(waitlistWindowText(r))}</div>
        ${waitlistApptNote(r)}
        <div class="hano-contact">${phone ? `<span class="hano-field"><a href="tel:${escHtml(phone)}">${escHtml(phone)}</a></span>` : ''}${
          email ? `<span class="hano-field"><a href="mailto:${escHtml(email)}">${escHtml(email)}</a></span>` : '<span class="wl-noemail">No email - gets no automatic offers</span>'}</div>
        ${r.notes ? `<div class="hano-note">${escHtml(r.notes)}</div>` : ''}
        <div class="wl-meta">On the list since ${escHtml(since)}${r.offers ? ` · emailed about ${r.offers} opening${r.offers === 1 ? '' : 's'}` : ''}</div>
      </div>
      <div class="wl-actions">
        <button type="button" class="owner-action-btn confirm" data-wl-book="${escHtml(r.id)}"><i class="fa-solid fa-calendar-plus"></i> Book</button>
        <button type="button" class="hano-undo" data-wl-remove="${escHtml(r.id)}">Remove</button>
      </div>
    </div>`;
  }).join('');
}
async function refreshWaitlist({ quiet = false } = {}) {
  if (!currentPin) return;
  const { data, error } = await supabase.rpc('staff_waitlist', { p_pin: currentPin });
  const badge = document.getElementById('waitlistCount');
  if (error) {
    if (badge) badge.hidden = true;
    if (!quiet && wlModal.style.display !== 'none') {
      document.getElementById('wlList').innerHTML = `<p class="req-mail-warn">${
        /could not find the function/i.test(error.message || '') || error.code === 'PGRST202'
          ? 'The waiting list needs a database update (0091) that has not been run yet.'
          : 'Could not load the waiting list: ' + escHtml(error.message)}</p>`;
    }
    return;
  }
  waitlistRows = data || [];
  if (badge) { badge.hidden = !waitlistRows.length; badge.textContent = waitlistRows.length || ''; }
  if (wlModal.style.display !== 'none') renderWaitlist();
}
function openWaitlist() {
  closeMoreMenu();
  wlModal.style.display = 'flex';
  document.getElementById('wlAddForm').hidden = true;
  renderWaitlist();
  refreshWaitlist();
}
function closeWaitlist() { wlModal.style.display = 'none'; }
document.getElementById('btnWaitlist').addEventListener('click', openWaitlist);
document.getElementById('waitlistClose').addEventListener('click', closeWaitlist);
wlModal.addEventListener('click', (e) => { if (e.target === wlModal) closeWaitlist(); });

document.getElementById('wlList').addEventListener('click', async (e) => {
  const book = e.target.closest('[data-wl-book]');
  if (book) {
    const r = (waitlistRows || []).find((x) => x.id === book.dataset.wlBook);
    if (!r) return;
    closeWaitlist();
    openAddBookingModal({
      name: r.customer_name, phone: r.customer_phone || '', email: r.customer_email || '',
      serviceId: r.service_id, staffId: r.staff_id || undefined,
      date: r.earliest_date > todayStr() ? r.earliest_date : todayStr(),
      notes: r.notes || '', waitlistId: r.id,
    });
    return;
  }
  const rm = e.target.closest('[data-wl-remove]');
  if (rm) {
    const r = (waitlistRows || []).find((x) => x.id === rm.dataset.wlRemove);
    if (!r || !window.confirm(`Take ${r.customer_name} off the waiting list?`)) return;
    waitlistRows = waitlistRows.filter((x) => x.id !== r.id);
    renderWaitlist();
    const { error } = await supabase.rpc('staff_waitlist_remove', { p_pin: currentPin, p_id: r.id, p_reason: 'removed by the salon' });
    if (error) toast('Could not remove: ' + error.message, 'bad');
    refreshWaitlist({ quiet: true });
  }
});

const wlAdd = (id) => document.getElementById(id);
prettyPicker(wlAdd('wlAddFrom'));
prettyPicker(wlAdd('wlAddTo'));
wlAdd('wlAddOpen').addEventListener('click', () => {
  const f = wlAdd('wlAddForm');
  f.hidden = !f.hidden;
  if (f.hidden) return;
  ['wlAddName', 'wlAddPhone', 'wlAddEmail', 'wlAddNotes', 'wlAddTo'].forEach((id) => { wlAdd(id).value = ''; });
  wlAdd('wlAddFrom').value = todayStr();
  wlAdd('wlAddConfirm').checked = true;
  wlAdd('wlAddStatus').textContent = '';
  const services = (currentServices[0]?.duration_minutes != null ? currentServices : FALLBACK_SERVICES_ADMIN)
    .filter((s) => s.active !== false && !/consultation/i.test(s.name || ''));
  wlAdd('wlAddService').innerHTML = services.map((s) => `<option value="${escHtml(s.id)}">${escHtml(s.name)}</option>`).join('');
  wlAdd('wlAddStaff').innerHTML = '<option value="">Any stylist</option>'
    + currentStaff.map((s) => `<option value="${escHtml(s.id)}">${escHtml(s.name)}</option>`).join('');
  wlAdd('wlAddName').focus();
});
wlAdd('wlAddCancel').addEventListener('click', () => { wlAdd('wlAddForm').hidden = true; });
wlAdd('wlAddSave').addEventListener('click', async () => {
  const status = wlAdd('wlAddStatus');
  const name = wlAdd('wlAddName').value.trim();
  const phone = wlAdd('wlAddPhone').value.trim();
  const email = wlAdd('wlAddEmail').value.trim();
  const from = wlAdd('wlAddFrom').value || todayStr();
  const to = wlAdd('wlAddTo').value || null;
  if (!name || !phone) {
    status.textContent = 'A name and a phone number are needed.';
    status.style.color = '#dc2626';
    return;
  }
  if (to && to < from) {
    status.textContent = 'The last day is before the first.';
    status.style.color = '#dc2626';
    return;
  }
  const btn = wlAdd('wlAddSave');
  btn.disabled = true;
  status.textContent = 'Saving…';
  status.style.color = 'var(--sched-text-muted)';
  const { error } = await supabase.rpc('staff_waitlist_add', {
    p_pin: currentPin, p_name: name, p_phone: phone, p_email: email || null,
    p_service_id: wlAdd('wlAddService').value, p_staff_id: wlAdd('wlAddStaff').value || null,
    p_earliest: from, p_latest: to, p_notes: wlAdd('wlAddNotes').value.trim() || null,
    p_lang: 'no', p_confirm: wlAdd('wlAddConfirm').checked,
  });
  btn.disabled = false;
  if (error) {
    status.textContent = 'Not saved: ' + error.message;
    status.style.color = '#dc2626';
    return;
  }
  wlAdd('wlAddForm').hidden = true;
  toast(email ? '✓ On the waiting list' : '✓ On the waiting list - without an email they get no automatic offers');
  refreshWaitlist();
});

// ── HOLD THE PAGE STILL BEHIND AN OPEN MODAL ──
// Every modal here is shown by setting style.display on its overlay, so one
// observer covers all of them and no open/close function has to remember to
// do this. The alternative - touch-action:none on the overlay - also stops
// the panel inside it from scrolling, because touch-action resolves down the
// ancestor chain and cannot be won back by a child.
(function holdPageBehindModals() {
  const overlays = document.querySelectorAll('.appt-popup-overlay');
  if (!overlays.length) return;
  const sync = () => {
    const anyOpen = [...overlays].some((o) => {
      const d = o.style.display;
      return d && d !== 'none';
    });
    document.body.classList.toggle('modal-open', anyOpen);
  };
  overlays.forEach((o) => {
    new MutationObserver(sync).observe(o, { attributes: true, attributeFilter: ['style'] });
  });
  sync();
})();
