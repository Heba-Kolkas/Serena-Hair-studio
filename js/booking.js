import {
  fetchStaffForService,
  fetchBusinessHours,
  fetchBookingHorizonDays,
  fetchBlockedSlots,
  fetchBusySlots,
  fetchBusySlotsRange,
  fetchBlockedSlotsRange,
  bookAppointment,
  joinWaitlist,
  fetchBookingTerms,
  checkClientMustCall,
  fetchWorkingDays,
  bookAppointmentTest,
  clearTestBookings,
  hasUpcomingBooking,
  requestBookingLinks,
  recordEmailOffersConsent,
  setBookingLanguage,
  supabase,
} from '/js/supabase-client.js?v=80';
import { preloadPhoneCheck, checkContactFields, fieldHint } from '/js/contact-check.js?v=2';
// The first data and the pause switch: started from book.html before this
// file runs (see js/booking-start.js).
import {
  ONLINE_BOOKING_PAUSED,
  requestCatalogue,
  cachedCatalogue,
  catalogueChangedSince,
  requestTestCheck,
} from '/js/booking-start.js?v=3';

// ── STYLISTS WHO CHOOSE THEIR OWN DAYS ── (staff.works_by_date, migration 0060)
// Hadi does not work the salon's opening hours: he is bookable only on the
// days and hours he opens in the staff panel, month by month. For him those
// replace the opening hours - including on a day the salon is otherwise
// closed - and a day he has not opened is simply closed. The database applies
// the same rule when the booking is made (book_appointment_core).
const workingDays = {}; // staffId -> { iso: { open_time, close_time } }

async function loadWorkingDays(staff, from, to) {
  if (!staff || !staff.works_by_date) return;
  const res = await fetchWorkingDays({ staffId: staff.id, from, to }).catch(() => ({ error: true }));
  const map = (workingDays[staff.id] = workingDays[staff.id] || {});
  // Forget the range first, so a day he has since removed does not linger.
  for (const iso of Object.keys(map)) if (iso >= from && iso <= to) delete map[iso];
  if (res.error || !res.data) return; // unknown: offer nothing rather than guess
  res.data.forEach((r) => { map[r.date] = { open_time: r.start_time, close_time: r.end_time }; });
}

function workingDayFor(staff, iso) {
  return (staff && workingDays[staff.id] && workingDays[staff.id][iso]) || null;
}

// The salon's hours on one date: that date's own (a row with `date`), or else
// its weekday's. Times the salon is closed between openings arrive as blocked
// time, so only the first opening and the last closing are needed here.
function hoursForDate(hours, iso) {
  const list = hours || [];
  const weekday = new Date(iso + 'T00:00:00').getDay();
  return list.find((h) => h.date === iso) || list.find((h) => !h.date && h.weekday === weekday) || null;
}
// A date the salon has closed outright is closed for every stylist, even one
// who chooses his own days.
function salonClosedOn(hours, iso) {
  const h = (hours || []).find((x) => x.date === iso);
  return !!(h && h.closed);
}

// Static fallbacks so the wizard is fully browsable for UI/UX review while
// Supabase is paused — mirrors supabase/migrations/0002_seed_data.sql and
// js/team.js's bookable staff. Steps 1-4 work identically to how they'll
// look once the database is live; the final Confirm step will still fail
// (there's nowhere to actually save a booking yet), by design.
// Every bookable service is Hassan+Kani. Keratin/Hair Botox are on the list
// (again, since 0070) but never book here — they route to Taniya's Instagram
// (see EXTERNAL_TANIYA below). A few service types only run at two fixed
// times a day rather than the normal 15-min grid.
const STAFF_GENERAL = ['staff-1', 'staff-2'];
const STAFF_HASSAN = ['staff-1']; // extensions are his alone

// Services the studio offers but doesn't book through this system — the
// wizard shows them, then hands off. Mirrors services.external_booking_url /
// external_booking_label (migration 0005); the same idea already sends nail
// clients to Pati's Timma page from the team card.
// Extensions are arranged with the salon over Instagram (migration 0067).
const SALON_INSTAGRAM_URL = 'https://www.instagram.com/studioserena.hair';

const EXTERNAL_TANIYA = {
  external_booking_url: 'https://www.instagram.com/lavellaprofessional',
  external_booking_label: 'Book on Instagram',
};

// The 4-hour lightening services (balayage, both foils, reverse balayage) run
// at two starts a day, for both stylists, every weekday. Four hours either
// way leaves a clear window on the other side of the day, so a second client
// still fits without overlapping: 11:00 runs to 15:00 and frees the
// afternoon, 15:00 frees the whole morning. Mirrors staff_service_schedule
// in 0002_seed_data.sql, which is what actually governs this.
//
// Kept as a function rather than a constant because it's driven per stylist
// and weekday in the database, and this is the shape that has to match.
function getBalayageTimes(staffId, weekday) {
  return ['11:00', '15:00'];
}
// ── KANI'S COLOUR TIMES ── (0091, asked 8 December 2026)
// Which starts her four-hour colours take online: "11-15" (11:00 and 15:00),
// "12-16" (12:00 and 16:00) or "either" (all four until one is booked, then only
// its partner four hours away). Set per weekday in the staff panel, and any
// single date can differ. "early": when her morning colour is at 12:00, whether
// 11:00 may go to a short appointment that is over by 12:00.
// Mirrors colour_pattern / colour_starts / colour_early_hour in the database,
// which is what book_appointment checks. Before 0091 the read fails and every
// stylist keeps the old rules.
const colourPatternWeekday = new Map(); // "staffId|weekday" -> { pattern, early }
const colourPatternDate = new Map();    // "staffId|iso" -> { pattern, early } (null = as the week)
let colourPatternsLoad = null;          // { at, p }

function loadColourPatterns({ fresh = false } = {}) {
  if (colourPatternsLoad && !(fresh && Date.now() - colourPatternsLoad.at > 60000)) return colourPatternsLoad.p;
  const p = Promise.resolve(supabase.rpc('get_colour_patterns')).then(({ data, error }) => {
    if (error || !Array.isArray(data)) return;
    colourPatternWeekday.clear();
    colourPatternDate.clear();
    data.forEach((r) => {
      const v = { pattern: r.pattern || null, early: r.early_hour == null ? null : !!r.early_hour };
      if (r.date) colourPatternDate.set(`${r.staff_id}|${r.date}`, v);
      else if (r.weekday != null) colourPatternWeekday.set(`${r.staff_id}|${r.weekday}`, v);
    });
  }).catch(() => {});
  colourPatternsLoad = { at: Date.now(), p };
  return p;
}

function colourPatternFor(staffId, iso) {
  const wd = new Date(iso + 'T00:00:00').getDay();
  const dt = colourPatternDate.get(`${staffId}|${iso}`);
  const wk = colourPatternWeekday.get(`${staffId}|${wd}`);
  return {
    pattern: (dt && dt.pattern) || (wk && wk.pattern) || null,
    early: dt && dt.early != null ? dt.early : !!(wk && wk.early),
  };
}

const COLOUR_PATTERN_STARTS = { '11-15': [660, 900], '12-16': [720, 960], either: [660, 720, 900, 960] };
// A colour already booked decides the day (0099): the first one at 11:00 or
// 15:00 makes it 11 & 15, at 12:00 or 16:00 12 & 16, whatever the colour times
// say - so changing a day after a colour was booked keeps that colour's times.
function bookedColourPattern(pattern, busy, bridalIds) {
  if (!pattern) return null;
  const first = (busy || [])
    .filter((b) => parseTime(b.end_time) - parseTime(b.start_time) >= FOUR_HOUR_MINUTES
      && !bridalIds.has(String(b.service_id)))
    .map((b) => parseTime(b.start_time))
    .filter((t) => [660, 720, 900, 960].includes(t))
    .sort((a, b) => a - b)[0];
  if (first == null) return pattern;
  return first === 660 || first === 900 ? '11-15' : '12-16';
}
// The day's colour starts still open: the pattern's, and once a colour (not
// bridal or an updo) is booked at one of them, only its partner.
function colourStartsFor(pattern, busy, bridalIds) {
  const all = COLOUR_PATTERN_STARTS[pattern] || [];
  const booked = (busy || [])
    .filter((b) => parseTime(b.end_time) - parseTime(b.start_time) >= FOUR_HOUR_MINUTES
      && !bridalIds.has(String(b.service_id)))
    .map((b) => parseTime(b.start_time))
    .filter((t) => [660, 720, 900, 960].includes(t));
  if (!booked.length) return all;
  return all.filter((t) => booked.some((s) => t === s + 240 || t === s - 240));
}
// Whether a colour could still start once [from, to) is taken. `ranges` leaves
// consultations out: they sit inside other appointments.
function colourStartSurvives(starts, from, to, ranges) {
  return starts.some((t) => !(t < to && t + 240 > from)
    && !ranges.some(([bs, be]) => bs < t + 240 && be > t));
}

// ── PER-STYLIST DAY POLICY ──
// Mirrors the staff_day_policy table, which is what book_appointment actually
// enforces; this copy exists so the wizard draws the same slots rather than
// offering times the RPC would then refuse.
//
// Kani's Mon/Wed/Fri: one four-hour colour (11:00 or 15:00), at most two
// shorter appointments around it, and hours that move with the colour — an
// 11:00 colour means she works to 17:30, a 15:00 colour means she starts at
// 12:00, and a day with no colour ends at 17:00.
//
// On a day with nothing booked yet, her shorter work starts at 12:00 and has
// to fall entirely on one side of 15:00. A booking straddling that hour would
// rule out BOTH colour starts and cost her the most valuable slot of the day;
// either side of it leaves one still bookable.
// Her Tue/Thu: colours only, two a day — except the run-up to the afternoon
// colour, which opens to shorter work within three days of the date. Taking
// it costs the morning colour slot, which is why it only opens once that
// colour probably isn't coming.
// Hassan has no policy and is governed by business_hours as before.
const STAFF_DAY_POLICY = {
  'staff-2': {
    1: { maxLimited: 1, allowOther: true, maxOther: 2, colourHoldDays: 1, open: '11:00', close: '17:00', otherOpen: '12:00', otherSplitAt: '15:00', closeAfterEarly: '17:30', openBeforeLate: '12:00' },
    3: { maxLimited: 1, allowOther: true, maxOther: 2, colourHoldDays: 1, open: '11:00', close: '17:00', otherOpen: '12:00', otherSplitAt: '15:00', closeAfterEarly: '17:30', openBeforeLate: '12:00' },
    5: { maxLimited: 1, allowOther: true, maxOther: 2, colourHoldDays: 1, open: '11:00', close: '17:00', otherOpen: '12:00', otherSplitAt: '15:00', closeAfterEarly: '17:30', openBeforeLate: '12:00' },
    2: { maxLimited: 2, allowOther: false, lateFillDays: 3, colourHoldDays: 1, open: '11:00', close: '17:00', otherOpen: '12:00', otherSplitAt: '15:00', closeAfterEarly: '18:00', openBeforeLate: '11:00' },
    4: { maxLimited: 2, allowOther: false, lateFillDays: 3, colourHoldDays: 1, open: '11:00', close: '17:00', otherOpen: '12:00', otherSplitAt: '15:00', closeAfterEarly: '18:00', openBeforeLate: '11:00' },
  },
};

// The real staff_day_policy rows, keyed "staffId|weekday". Empty until the
// fetch lands, and empty for good if the database is unreachable - which is
// the only case the hardcoded table below was ever right for.
const dayPolicies = new Map();

function loadDayPolicyRows(rows) {
  dayPolicies.clear();
  const t = (v) => (v ? String(v).slice(0, 5) : null);
  (rows || []).forEach((r) => {
    dayPolicies.set(`${r.staff_id}|${r.weekday}`, {
      maxLimited: r.max_limited_per_day,
      allowOther: r.allow_other_services,
      maxOther: r.max_other_per_day,
      lateFillDays: r.late_fill_days,
      colourHoldDays: r.colour_hold_days,
      open: t(r.open_time),
      close: t(r.close_time),
      otherOpen: t(r.other_open_time),
      otherSplitAt: t(r.other_split_at),
      closeAfterEarly: t(r.close_after_early),
      openBeforeLate: t(r.open_before_late),
    });
  });
}

/** The day rules for this stylist on this weekday.
 *
 *  Reads the real rows first. The table below is keyed by fallback ids like
 *  'staff-2', which are never the ids the database returns - so with Supabase
 *  live this returned null for everyone and Kani's day was not shaped at all.
 *  Her short appointments fell through to a plain fifteen-minute grid, which
 *  is why they were offered at 12:15 and 12:45 instead of chaining 12:00,
 *  13:00, 14:00 from the start of her window. */
function getDayPolicy(staffId, weekday) {
  const real = dayPolicies.get(`${staffId}|${weekday}`);
  if (real) return real;
  // A stylist with rows on other weekdays but none today has no policy today,
  // rather than inheriting one from the hardcoded table.
  for (const key of dayPolicies.keys()) {
    if (key.startsWith(`${staffId}|`)) return null;
  }
  const forStaff = STAFF_DAY_POLICY[staffId];
  return (forStaff && forStaff[weekday]) || null;
}

// Kani takes clients until 18:00 on Mon/Wed/Fri — later than the salon's
// general 17:30 close on those days. Mirrors staff_hours_override.
// Hassan takes everything that isn't a four-hour colour at 13:00 or 17:00,
// every day, colour or not — the same two times his overlap pairing uses.
// Kani has no entry here and runs on the open grid inside her own hours.
// Mirrors the staff_service_schedule rows in 0002_seed_data.sql.
const HASSAN_SLOT_SERVICES = new Set([
  'svc-toner', 'svc-root', 'svc-allover', 'svc-face-framing',
  'svc-cut-blowdry', 'svc-cut-wash-blowdry',
  'svc-cut-wash-blowdry-styling', 'svc-cut-wash-mask-blowdry',
  'svc-blowdry', 'svc-wash-blowdry', 'svc-wash-blowdry-wavy',
  'svc-ext-50', 'svc-ext-100',
]);
const HASSAN_SLOT_TIMES = ['13:00', '17:00'];
// Updos are the exception: ninety minutes at 11:00 leaves the rest of his day
// free for a colour touch-up, haircut, toner or blowdry, and keeps the 15:00
// balayage bookable.
const HASSAN_UPDO_SERVICES = new Set(['svc-half-updo', 'svc-full-updo']);
const HASSAN_UPDO_TIMES = ['11:00'];
// The hour the afternoon colour starts. Once an updo is booked in Hassan's
// morning (and only then - 0103), his 13:00 slot gives way to short times one
// after another up to here, so the leftover time gets used instead of sitting
// idle — an 11:00 updo ends at 12:30 and the rest of the morning becomes
// bookable from 12:30. His 17:00 slot is untouched, which is what keeps a
// 15:00 colour and a late short appointment both on the table.
const GAP_FILL_BOUNDARY = '15:00';
// How many start times a policy stylist's day shows at once. See the note at
// the end of computeSlotsFor for why the list is deliberately short.
const POLICY_VISIBLE_SLOTS = 3;

// The real staff_service_schedule rows, once loaded: "staffId|serviceId|weekday"
// -> ['13:00', '17:00']. Empty until the fetch lands, and empty forever if the
// database is unreachable, which is when the hardcoded fallback below applies.
const staffSchedule = new Map();

function loadStaffScheduleRows(rows) {
  staffSchedule.clear();
  (rows || []).forEach((r) => {
    const key = `${r.staff_id}|${r.service_id}|${r.weekday}`;
    const t = String(r.start_time).slice(0, 5);
    const list = staffSchedule.get(key);
    if (list) list.push(t); else staffSchedule.set(key, [t]);
  });
  staffSchedule.forEach((list) => list.sort());
}

/** When a stylist may start this service on this weekday.
 *
 *  Reads the real staff_service_schedule rows first. The constants below it
 *  match on fallback ids - 'staff-1', 'svc-ext-50' - which are never the ids
 *  the database returns, so with Supabase live every one of those tests was
 *  false and the wizard fell through to the open grid. Hassan's two slots
 *  stopped applying to anything, which is why extensions offered every time
 *  of day while the booking itself still refused all but two of them. */
function getStaffFixedTimes(svc, staffId, weekday) {
  const real = staffSchedule.get(`${staffId}|${svc.id}|${weekday}`);
  if (real && real.length) return real;
  // Rows exist for this pair but not this weekday: the stylist does not do it
  // that day at all, rather than doing it at any hour.
  if (staffScheduleHasPair(staffId, svc.id)) return [];

  if (staffId === 'staff-1') {
    if (HASSAN_UPDO_SERVICES.has(svc.id)) return HASSAN_UPDO_TIMES;
    if (HASSAN_SLOT_SERVICES.has(svc.id)) return HASSAN_SLOT_TIMES;
    return svc.fixed_times;
  }
  // Kani has no fixed times of her own: her day policy shapes everything,
  // updos included.
  return svc.fixed_times;
}

function staffScheduleHasPair(staffId, serviceId) {
  const prefix = `${staffId}|${serviceId}|`;
  for (const key of staffSchedule.keys()) if (key.startsWith(prefix)) return true;
  return false;
}

function getStaffCloseOverride(staffId, weekday) {
  if (staffId === 'staff-2' && (weekday === 1 || weekday === 3 || weekday === 5)) return '18:00';
  return null;
}
// Consultation is a special case: bookable in any open slot (it's allowed to
// nest inside another booking, not blocked by the usual overlap check —
// mirrors book_appointment) as long as it doesn't start at that booking's
// exact start time (already guaranteed by the same-slot uniqueness check),
// capped at 17:00 and 2 per stylist per day.
const CONSULTATION_LATEST_START = '17:00';
const CONSULTATION_DAILY_CAP = 4;
const CONSULTATION_DURATION = 10;
// The hours a real appointment starts on. A consultation nests inside other
// bookings happily enough, but not at the moment one begins: that is when the
// client is being greeted, gowned and taken to the chair, and a ten-minute
// conversation on top of it delays the appointment it is sitting inside.
// Half an hour in, the colour is already going on and the stylist is free to
// talk - so the half hour after each of these is kept clear.
const CONSULTATION_BLOCKED_STARTS = ['11:00', '13:00', '15:00', '17:00'];
const CONSULTATION_CLEARANCE = 30;

function consultationTimeAllowed(t) {
  return !CONSULTATION_BLOCKED_STARTS.some((h) => {
    const a = parseTime(h);
    return t >= a && t < a + CONSULTATION_CLEARANCE;
  });
}
// A 4-hour lightening appointment (240min, starting 11:00 or 15:00) doesn't
// block its paired "second client" time for a stylist with
// allow_overlap_booking — mirrors the exemption carved out in the
// book_appointment RPC. Keyed in minutes. The pairing times themselves
// (13:00/17:00) are about when the colour is far enough into processing to
// leave unattended, which doesn't shift just because the full appointment now
// runs longer end-to-end.
const OVERLAP_ANCHORS = { 660: 780, 900: 1020 }; // 11:00->13:00, 15:00->17:00
const BALAYAGE_DURATION = 240;
// The length that makes a booking a four-hour appointment, whatever service
// it was booked under.
const FOUR_HOUR_MINUTES = 240;
// Bridal and updo work is treated apart from everything else in two ways:
// it never gets paired with a second client while colour processes, and it
// never carries add-ons — a client can't tack an updo or bridal styling onto
// a balayage booking, or bolt extras onto a bridal one. Enforced in the
// wizard below, in book_appointment, and in the Owner Panel's add-on
// checklist, so it can't be reintroduced by configuration.
const BRIDAL_CATEGORIES = ['Bridal', 'Special Occasions'];

// ── ADD-ONS ──
// The printed price list names exactly two extras, both on colour work —
// "a haircut added to a color service is an additional 500 kr" and "covering
// grey hair in addition to balayage is an additional 1,000 kr" (the list is
// written in kr; the site displays the same figures as NOK) — plus toner,
// which the owner confirmed rides along at its standalone rate.
//
// Field names deliberately match the `addons` table (migration 0005), so a
// fallback add-on and one fetched from the database are interchangeable
// everywhere below. `kind` only affects labelling: 'addon' is a small extra
// bolted on ("+500 NOK"), 'combo' is a second full service in the same visit
// ("From 1,250 NOK"). Both add to the total the same way.
const ADDON_HAIRCUT = { id: 'addon-haircut', name: 'Haircut', name_no: 'Klipp', price: 500, kind: 'addon' };
// A haircut with a toner costs more (the salon, 8 December 2026).
const ADDON_HAIRCUT_TONER = { ...ADDON_HAIRCUT, id: 'addon-haircut-toner', price: 950 };
const ADDON_GREY = { id: 'addon-grey', name: 'Grey Coverage', name_no: 'Grådekking', price: 1000, kind: 'addon' };
const ADDON_TONER = { id: 'addon-toner', name: 'Toner', name_no: 'Toner', price: 500, kind: 'addon' };

// Every balayage service - the three lightening ones and reverse balayage.
// No toner: toning is part of how the work is finished rather than something
// bolted on, so offering it as a paid extra invited a client to buy a step
// that was happening anyway.
const LIGHTENING_ADDONS = [ADDON_HAIRCUT, ADDON_GREY];
// Reverse balayage takes the same list. Toner is off every balayage service.
const REVERSE_ADDONS = LIGHTENING_ADDONS;
const COLOR_ADDONS = [ADDON_HAIRCUT, ADDON_TONER];

// One formatter for every price. toLocaleString builds a new one on each
// call, and with forty-odd service cards and their add-ons that came to a
// fifth of a second of a phone's time just to put commas in numbers.
const NUMBER_FMT = new Intl.NumberFormat('en-US');
function fmtNumber(n) { return NUMBER_FMT.format(Number(n)); }
function fmtPrice(n) { return fmtNumber(n) + ' NOK'; }

function addonPriceLabel(a) {
  if (a.price_on_consultation) return lang() === 'no' ? 'Pris etter konsultasjon' : 'Price on consultation';
  if (a.kind !== 'combo') return '+' + fmtPrice(a.price);
  const prefix = a.price_is_from ? (lang() === 'no' ? 'Fra ' : 'From ') : '';
  return prefix + fmtPrice(a.price);
}

// How long the appointment actually runs. A service can declare a longer
// length that kicks in the moment ANY add-on is picked — flat, not one delta
// per add-on: a root touch-up is 90 minutes alone and 120 with a haircut
// and/or a toner. Services that leave duration_with_addons_minutes unset
// never stretch, which is how balayage stays 4 hours whatever goes with it.
// Mirrors the same rule in book_appointment, which is the one that counts.

function effectiveDuration() {
  const svc = state.service;
  if (!svc) return 0;
  if (state.addons.length && svc.duration_with_addons_minutes) return svc.duration_with_addons_minutes;
  return svc.duration_minutes;
}

// Whether THIS booking is a four-hour appointment, which is not the same
// question as whether the service usually is. A root touch-up is ninety
// minutes until someone adds extensions to it, and then it competes for the
// day's four-hour slot exactly as a balayage does - while a toner with the
// same add-on is two hours and competes for nothing.
//
// Decided on the length the booking actually works out to, so there is one
// definition of "four-hour" and it is the same one used to read the bookings
// already on the day.
function isFourHourBooking(svc) {
  if (!svc) return false;
  if (svc.category === 'Bridal') return true;
  return effectiveDuration() >= FOUR_HOUR_MINUTES;
}

// What the visit is expected to cost: the service's own price plus every
// selected add-on. Mirrors the same calculation in book_appointment, which
// is the one that actually gets stored on the booking — this copy only
// drives what the summary screen shows.
//
// `isEstimate` is true when any component has no firm number: a service the
// price list quotes as "from", a consultation-priced service, or a "from"
// add-on. The figure is then a floor, not a quote, and is labelled as such.
function expectedTotal() {
  const svc = state.service;
  let total = 0;
  let isEstimate = false;
  if (!svc) return { total, isEstimate, unpricedBase: false };
  // A service quoted only at consultation contributes no figure at all. Adding
  // its add-ons to zero and printing the result told a client that Hair
  // Extensions (100-150g) with a haircut costs 500 NOK.
  const unpricedBase = !!svc.price_on_consultation && svc.price_from == null;
  total += Number(svc.price_from) || 0;
  if (svc.price_on_consultation || svc.price_is_from || svc.price_to != null) isEstimate = true;
  state.addons.forEach((a) => {
    // A consultation-priced add-on has no figure to add, but it does mean the
    // total shown is a floor rather than the real number.
    if (a.price_on_consultation) { isEstimate = true; return; }
    total += Number(a.price) || 0;
    if (a.price_is_from) isEstimate = true;
  });
  return { total, isEstimate, unpricedBase };
}

function totalLabel({ total, isEstimate, unpricedBase }) {
  const no = lang() === 'no';
  // Nothing to add to, so say what is actually known: the add-ons cost this
  // much, and the service itself is quoted at the consultation.
  if (unpricedBase) {
    const words = no ? 'pris etter konsultasjon' : 'price on consultation';
    if (!total) return no ? 'Pris etter konsultasjon' : 'Price on consultation';
    return fmtPrice(total) + (no ? ' + ' : ' + ') + words;
  }
  const num = fmtPrice(total);
  if (!isEstimate) return num;
  return (no ? 'Fra ' : 'From ') + num;
}

// Mirrors supabase/migrations/0002_seed_data.sql, which is itself a
// line-for-line transcription of the owner's printed price list.
const FALLBACK_SERVICES = [
  // Balayage & Highlights — 4 hours each, add-ons never extend them.
  { id: 'svc-balayage', name: 'Balayage / Highlights', name_no: 'Balayage / Striper', category: 'Balayage & Highlights', description: 'Toner and soft styling included', description_no: 'Toner og lett styling inkludert', price_from: 3750, price_is_from: true, duration_minutes: 240, image_url: './html/Pics/Covers/balayage-and-highlights.jpeg', staff: STAFF_GENERAL, balayageSchedule: true, addons: LIGHTENING_ADDONS },
  { id: 'svc-half-foil', name: 'Half Head Foil', name_no: 'Halv Folie', category: 'Balayage & Highlights', description: 'Toner and soft styling included', description_no: 'Toner og lett styling inkludert', price_from: 3000, price_is_from: true, duration_minutes: 240, image_url: './html/Pics/Covers/balayage-and-highlights.jpeg', staff: STAFF_GENERAL, balayageSchedule: true, addons: LIGHTENING_ADDONS },
  { id: 'svc-full-foil', name: 'Full Head Foil', name_no: 'Hel Folie', category: 'Balayage & Highlights', description: 'Toner and soft styling included', description_no: 'Toner og lett styling inkludert', price_from: 3750, price_is_from: true, duration_minutes: 240, image_url: './html/Pics/Covers/balayage-and-highlights.jpeg', staff: STAFF_GENERAL, balayageSchedule: true, addons: LIGHTENING_ADDONS },
  // Two hours: Hassan at 13:00 / 17:00, Kani as a shorter appointment (0094).
  { id: 'svc-face-framing', name: 'Face Framing Highlights', name_no: 'Face framing-striper', category: 'Balayage & Highlights', price_from: 1750, price_is_from: true, duration_minutes: 120, description: 'Toner and soft styling included', description_no: 'Toner og lett styling inkludert', image_url: './html/Pics/Covers/balayage-and-highlights.jpeg', staff: STAFF_GENERAL, addons: [ADDON_HAIRCUT, ADDON_GREY] },
  // Colour — root touch-up and all-over stretch to 120 min with any add-on.
  { id: 'svc-root', name: 'Root Touch-Up', name_no: 'Ansatsfarge', category: 'Color', price_from: 1600, price_is_from: true, duration_minutes: 90, duration_with_addons_minutes: 120, image_url: './html/Pics/Covers/color.jpeg', staff: STAFF_GENERAL, addons: COLOR_ADDONS },
  { id: 'svc-allover', name: 'All-Over Color', name_no: 'Helfarge', category: 'Color', price_from: 2100, price_is_from: true, duration_minutes: 90, duration_with_addons_minutes: 120, image_url: './html/Pics/Covers/color.jpeg', staff: STAFF_GENERAL, addons: COLOR_ADDONS },
  { id: 'svc-reverse', name: 'Reverse Balayage', name_no: 'Omvendt Balayage', category: 'Color', description: 'Toner and soft styling included', description_no: 'Toner og lett styling inkludert', price_from: 3000, duration_minutes: 240, image_url: './html/Pics/Covers/color.jpeg', staff: STAFF_GENERAL, balayageSchedule: true, addons: REVERSE_ADDONS },
  { id: 'svc-toner', name: 'Toner', name_no: 'Toner', category: 'Color', price_from: 1250, price_is_from: true, duration_with_addons_minutes: 90, duration_minutes: 60, image_url: './html/Pics/Covers/color.jpeg', staff: STAFF_GENERAL, addons: [ADDON_HAIRCUT_TONER] },
  // Haircuts — every combination is its own priced line, so nothing bolts on.
  { id: 'svc-cut-blowdry', name: 'Haircut + Blowdry (without wash)', name_no: 'Klipp + Føn (uten vask)', category: 'Haircuts & Styling', price_from: 950, duration_minutes: 60, image_url: './html/Pics/Covers/haircuts-and-styling.jpeg', staff: STAFF_GENERAL },
  { id: 'svc-cut-wash-blowdry', name: 'Haircut + Wash + Blowdry', name_no: 'Klipp + Vask + Føn', category: 'Haircuts & Styling', price_from: 1150, duration_minutes: 60, image_url: './html/Pics/Covers/haircuts-and-styling.jpeg', staff: STAFF_GENERAL },
  { id: 'svc-cut-wash-blowdry-styling', name: 'Haircut + Wash + Blowdry + Styling', name_no: 'Klipp + Vask + Føn + Styling', category: 'Haircuts & Styling', price_from: 1250, duration_minutes: 60, image_url: './html/Pics/Covers/haircuts-and-styling.jpeg', staff: STAFF_GENERAL },
  { id: 'svc-cut-wash-mask-blowdry', name: 'Haircut + Wash + Mask + Blowdry', name_no: 'Klipp + Vask + Maske + Føn', category: 'Haircuts & Styling', price_from: 1350, duration_minutes: 60, image_url: './html/Pics/Covers/haircuts-and-styling.jpeg', staff: STAFF_GENERAL },
  // Styling — normal 15-minute grid.
  { id: 'svc-blowdry', name: 'Blowdry / Light Styling', name_no: 'Føn / Lett Styling', category: 'Styling', price_from: 680, duration_minutes: 60, image_url: './html/Pics/Covers/styling.jpeg', staff: STAFF_GENERAL },
  { id: 'svc-wash-blowdry', name: 'Wash + Blowdry', name_no: 'Vask + Føn', category: 'Styling', price_from: 750, duration_minutes: 60, image_url: './html/Pics/Covers/styling.jpeg', staff: STAFF_GENERAL },
  { id: 'svc-wash-blowdry-wavy', name: 'Wash + Blowdry + Wavy Styling', name_no: 'Vask + Føn + Bølgestyling', category: 'Styling', price_from: 890, duration_minutes: 60, image_url: './html/Pics/Covers/styling.jpeg', staff: STAFF_GENERAL },
  // Special occasions.
  { id: 'svc-half-updo', name: 'Half Updo', name_no: 'Halv Oppsett', category: 'Special Occasions', price_from: 1500, price_is_from: true, duration_minutes: 90, image_url: './html/Pics/Covers/bridal-and-updos.jpeg', staff: STAFF_GENERAL },
  { id: 'svc-full-updo', name: 'Full Updo', name_no: 'Helt Oppsett', category: 'Special Occasions', price_from: 2500, price_is_from: true, duration_minutes: 90, image_url: './html/Pics/Covers/bridal-and-updos.jpeg', staff: STAFF_GENERAL },
  // Bridal — quoted at consultation, with ~4,000 shown as a guideline.
  { id: 'svc-bridal', name: 'Bridal Hair', name_no: 'Brudehår', category: 'Bridal', price_from: 4000, price_on_consultation: true, duration_minutes: 240, fixed_times: ['11:00'], image_url: './html/Pics/Covers/bridal-and-updos.jpeg', staff: STAFF_GENERAL },
  // Not on the printed list, but still booked here.
  // 90 and 120, not the 180 and 240 these carried until now. Migration 0026
  // cut the real durations and these fallbacks were never brought along, so
  // preview mode - every time Supabase is unreachable - offered extensions at
  // twice their length, and the 240 figure additionally tripped
  // isFourHourBooking into treating a fitting as one of the day's big colour
  // jobs. Live bookings were always correct; only the offline copy was wrong.
  { id: 'svc-ext-50', name: 'Hair Extensions (50g)', name_no: 'Extensions (50g)', category: 'Hair Extensions', price_from: 3000, duration_minutes: 90, image_url: './html/Pics/Covers/hair-extensions.jpeg', staff: STAFF_HASSAN, addons: [ADDON_HAIRCUT] },
  { id: 'svc-ext-100', name: 'Hair Extensions (100-150g)', name_no: 'Extensions (100-150g)', category: 'Hair Extensions', price_on_consultation: true, duration_minutes: 120, image_url: './html/Pics/Covers/hair-extensions.jpeg', staff: STAFF_HASSAN, addons: [ADDON_HAIRCUT] },
  // Taniya's, booked on her Instagram (0070).
  { id: 'svc-keratin', name: 'Keratin Treatment', name_no: 'Keratinbehandling', category: 'Keratin & Hair Treatments', price_on_consultation: true, duration_minutes: 150, image_url: './html/Pics/Covers/keratin-and-treatments.jpeg', staff: [], ...EXTERNAL_TANIYA },
  { id: 'svc-botox', name: 'Hair Botox', name_no: 'Hår Botox', category: 'Keratin & Hair Treatments', price_on_consultation: true, duration_minutes: 120, image_url: './html/Pics/Covers/keratin-and-treatments.jpeg', staff: [], ...EXTERNAL_TANIYA },
  { id: 'svc-consultation', name: 'Consultation', name_no: 'Konsultasjon', category: 'Consultation', price_from: 0, duration_minutes: 10, image_url: './html/Pics/Covers/haircuts-and-styling.jpeg', staff: STAFF_GENERAL, consultationRule: true },
];
const FALLBACK_STAFF = [
  { id: 'staff-1', name: 'Hassan K.', role: 'Founder & Master Stylist', role_no: 'Grunnlegger & Mesterstylisten', photo_url: './html/Pics/Team/Hassan.jpeg', allow_overlap_booking: true },
  { id: 'staff-2', name: 'Kani M.', role: 'Senior Stylist & Makeup Artist', role_no: 'Senior Stylisten & Makeup Artist', photo_url: './html/Pics/Team/Kani.jpeg' },
];

const FALLBACK_BUSINESS_HOURS = [
  { weekday: 0, closed: true },
  { weekday: 1, open_time: '11:00', close_time: '17:30', closed: false },
  { weekday: 2, open_time: '11:00', close_time: '17:30', closed: false },
  { weekday: 3, open_time: '11:00', close_time: '17:30', closed: false },
  { weekday: 4, open_time: '11:00', close_time: '17:30', closed: false },
  { weekday: 5, open_time: '11:00', close_time: '17:30', closed: false },
  { weekday: 6, closed: true },
];

const state = {
  services: [],
  service: null,
  // Selected add-on rows themselves, not just their names — their ids go to
  // book_appointment, which prices them and writes them as real line items.
  addons: [],
  staff: null,
  staffOptions: [],
  date: null,
  startTime: null, // minutes since midnight
  name: '', email: '', phone: '', notes: '',
  lastBooking: null,
};

const wizard = document.getElementById('wizard');
const errorBox = document.getElementById('wizardError');

// One cover per category, all in html/Pics/Covers, named after the category
// they belong to. Swapping a cover means dropping a file over the one with the
// matching name - no code change, and no guessing which of forty gallery
// photos happens to be the one on the booking page.
//
// Image paths are relative ('./html/...') rather than rooted ('/html/...')
// so the pages also work when a file is opened straight from the folder,
// where a leading slash points at the root of the drive. Matches the paths
// the seed data stores, so a fallback service and a live one look the same.
const IMG_FALLBACK = '<span class="option-card-img-empty"><i class="fa-regular fa-image"></i></span>';

// The circles here are 22-64px wide, and the cover and team photos are
// 80-180 KB each. A small square copy of each sits in a thumb/ folder beside
// it (html/Pics/Covers/thumb, html/Pics/Team/thumb); a photo without one
// falls back to the full file (see the error handler below).
function thumbOf(url) {
  const m = /^(?:\.?\/)?html\/Pics\/(Covers|Team)\/([^/]+)\.jpe?g$/i.exec(url || '');
  return m ? `/html/Pics/${m[1]}/thumb/${m[2]}.jpg` : url;
}

/** "Hadi Z." -> "H", as on the team page. A letter only, so it is safe to put
 *  in the page. */
function initialsOf(name) {
  return String(name || '').split(/\s+/)
    .map((w) => w.replace(/[^\p{L}]/gu, '')).filter(Boolean)
    .slice(0, 1).map((w) => w[0].toUpperCase()).join('');
}
function initialsHtml(initials) {
  return initials ? `<span class="option-card-img-initials">${initials}</span>` : IMG_FALLBACK;
}

function imgOrFallback(url) {
  if (!url) return IMG_FALLBACK;
  return `<img src="${thumbOf(url)}" data-full="${url}" alt="" loading="lazy" decoding="async">`;
}

// Several of the service photo folders aren't in the repo, so those <img>s
// 404 and the browser paints its own broken-image icon inside every card.
// Swap a failed image for a plain tinted disc instead — missing artwork
// should look deliberate rather than broken. Registered on the document in
// the capture phase because `error` doesn't bubble, which also means it
// covers cards rendered later without re-binding anything.
document.addEventListener('error', (e) => {
  const img = e.target;
  if (!img || img.tagName !== 'IMG') return;
  // A small copy that is missing: show the full photo instead.
  if (img.dataset.full && img.getAttribute('src') !== img.dataset.full) {
    img.src = img.dataset.full;
    return;
  }
  const holder = img.closest('.option-card-img');
  if (holder) holder.innerHTML = holder.dataset.initials ? initialsHtml(holder.dataset.initials) : IMG_FALLBACK;
}, true);

function lang() { return (window._getLang && window._getLang()) || 'en'; }
function localName(obj, base) {
  const l = lang();
  return (l === 'no' && obj[base + '_no']) ? obj[base + '_no'] : obj[base];
}

function priceLabel(svc) {
  if (svc.price_from === 0) return lang() === 'no' ? 'Gratis' : 'Free';
  const no = lang() === 'no';
  // Consultation-priced with no guideline figure at all (keratin, the larger
  // extensions tier) has nothing to show but the words.
  if (svc.price_on_consultation && svc.price_from == null) {
    return no ? 'Pris etter konsultasjon' : 'Price on consultation';
  }
  // "From" only where the price list actually says so — a haircut is 950 NOK
  // flat, a balayage is from 3,750 kr. Bridal carries both a guideline
  // figure and a consultation note, so it gets the prefix and the suffix.
  const prefix = (svc.price_is_from || svc.price_to || svc.price_on_consultation) ? (no ? 'Fra ' : 'From ') : '';
  const amount = svc.price_to
    ? `${fmtNumber(svc.price_from)}–${fmtNumber(svc.price_to)} NOK`
    : fmtPrice(svc.price_from);
  const suffix = svc.price_on_consultation ? (no ? ' · etter konsultasjon' : ' · on consultation') : '';
  return prefix + amount + suffix;
}

function showError(msg) {
  errorBox.textContent = msg;
  errorBox.classList.add('visible');
  errorBox.scrollIntoView({ behavior: 'smooth', block: 'center' });
}
function clearError() {
  errorBox.classList.remove('visible');
  errorBox.textContent = '';
}

// ── BRIDAL: AN EARLIER START ──
// Bridal hair is booked online at its set start time only. A bride who has to
// be ready earlier is told, on the date and time step, to message the salon
// instead of giving up on the booking.
function renderBridalTimeNote() {
  const el = document.getElementById('bridalTimeNote');
  if (!el) return;
  const bridal = !!(state.service && state.service.category === 'Bridal');
  el.hidden = !bridal;
  if (!bridal) return;
  const no = lang() === 'no';
  el.innerHTML = '<i class="fa-brands fa-instagram" aria-hidden="true"></i> <span>'
    + (no ? 'Ønsker du et tidligere tidspunkt? ' : 'Want an earlier time? ')
    + `<a href="${SALON_INSTAGRAM_URL}" target="_blank" rel="noopener noreferrer">`
    + (no ? 'Send oss en DM på Instagram' : 'DM us on Instagram')
    + '</a></span>';
}

function showPanel(name) {
  // Back at the times or earlier: she is choosing again, not on the waiting
  // list (it hid "5. Confirm" after a Back from the waiting-list details).
  if (state.waitlist && parseInt(name, 10) <= 3) {
    state.waitlist = false;
    if (state.wlPlan && !state.wlPlan.alsoBook) state.wlPlan = null;
    applyWaitlistMode();
  }
  document.querySelectorAll('.wizard-panel').forEach((p) => p.classList.remove('active'));
  const panel = document.querySelector(`.wizard-panel[data-panel="${name}"]`);
  if (panel) panel.classList.add('active');
  document.querySelectorAll('.wizard-step-dot').forEach((dot) => {
    const step = parseInt(dot.dataset.step, 10);
    const current = parseInt(name, 10);
    const done = !isNaN(current) && step < current;
    dot.classList.toggle('active', step === current);
    dot.classList.toggle('done', done);
    // A step already done is a way back to it, like the Back buttons; the
    // others are not, so they are kept out of the tab order.
    dot.tabIndex = done ? 0 : -1;
    dot.setAttribute('aria-disabled', String(!done));
    if (step === current) dot.setAttribute('aria-current', 'step');
    else dot.removeAttribute('aria-current');
  });
  clearError();
  renderBridalTimeNote();
  if (typeof updateStickyBar === 'function') updateStickyBar();
  // A jump to the top of the new step, not a smooth scroll. "auto" alone was
  // not a jump: the site sets smooth scrolling on the whole page, so it glided,
  // and the step's content arriving mid-glide (the stylists) stopped it part
  // way - a client who chose a service far down the list landed near the end
  // of the next step. Done again on the next frames, once the step is drawn.
  jumpToWizardTop();
  requestAnimationFrame(() => requestAnimationFrame(jumpToWizardTop));
}
function jumpToWizardTop() {
  const root = document.documentElement;
  const before = root.style.scrollBehavior;
  root.style.scrollBehavior = 'auto';
  window.scrollTo(0, Math.max(0, Math.round(wizard.getBoundingClientRect().top + window.scrollY - 90)));
  root.style.scrollBehavior = before;
}

// ── STEP 1: SERVICES ──
// The services, their add-ons, who does what, the fixed start times, the day
// rules and the stylists all come from requestCatalogue() (js/booking-start.js)
// in one round. They used to come in two rounds (the services, then the rest),
// and step 2 asked for its stylists again.
let catalogueStaff = null; // { rows, byService } once loaded

// "Haircut + Wash + Blowdry" -> "haircut-wash-blowdry", for /book/<slug>
// links. The same function is in js/home.js, which makes those links.
function serviceSlug(name) {
  return String(name || '').toLowerCase()
    .replace(/æ/g, 'ae').replace(/ø/g, 'o').replace(/å/g, 'a')
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
}

// The copy kept on the phone (js/booking-start.js) is shown at once and the
// database's answer replaces it if it differs - but only while nothing has
// been chosen or typed into the search, so the list never changes under a
// client's finger. The database checks the service, stylist and time again
// when the booking is made.
async function loadServices() {
  const kept = cachedCatalogue();
  if (!kept) {
    applyCatalogue(await requestCatalogue());
    return;
  }
  applyCatalogue(kept.parts);
  const fresh = await requestCatalogue();
  const search = document.getElementById('serviceSearchInput');
  if (catalogueChangedSince(kept.sig) && !state.service && !(search && search.value)) {
    applyCatalogue(fresh);
  }
}

function applyCatalogue(parts) {
  // /book/<slug> opens on that service (vercel.json shows this page there).
  // Older links carried it as ?service=<id>, and those still work.
  const pathSlug = (location.pathname.match(/^\/book\/([a-z0-9-]+)\/?$/) || [])[1] || '';
  const preselect = new URLSearchParams(location.search).get('service') || '';
  const [svcRes, addonRes, ssRes, schedRes, polRes, staffRes] = parts;
  let data;
  if (svcRes.error || !svcRes.data || !svcRes.data.length) {
    data = FALLBACK_SERVICES; // Supabase unreachable - preview mode
  } else {
    data = svcRes.data;
  }
  // Attach each service's add-on offers, fetched alongside the services
  // rather than per-selection, so picking a service never waits on a second
  // request. A failure there costs the wizard its add-ons, never its real
  // service list.
  if (data !== FALLBACK_SERVICES) {
    try {

      // Kani's day rules, so the wizard shapes her day the way the booking
      // rules do rather than offering times they will refuse.
      if (!polRes.error && polRes.data) loadDayPolicyRows(polRes.data);

      // The fixed start times the booking rules actually enforce.
      if (!schedRes.error && schedRes.data) loadStaffScheduleRows(schedRes.data);

      // Who performs what. An add-on that is really a service in disguise -
      // extensions - carries requires_service_id, and only a stylist who does
      // THAT service may be offered alongside it.
      //
      // Without this the narrowing in loadStaffForService silently did
      // nothing: requiresStaff existed only on the hardcoded fallback add-ons,
      // so as soon as the add-ons came from the database the filter had no
      // property to read and Kani was offered for extensions she does not fit.
      const staffByService = {};
      if (!ssRes.error && ssRes.data) {
        ssRes.data.forEach((row) => {
          (staffByService[row.service_id] = staffByService[row.service_id] || []).push(row.staff_id);
        });
      }

      // The stylists for step 2, kept so choosing a service shows them at once.
      // The database only ever shows the public its active stylists, so this is
      // the same list the per-service lookup gave.
      if (!staffRes.error && staffRes.data && !ssRes.error && ssRes.data) {
        catalogueStaff = { rows: staffRes.data, byService: staffByService };
      }

      const byService = {};
      if (!addonRes.error && addonRes.data) {
        addonRes.data.forEach((row) => {
          if (!row.addon || row.addon.active === false) return;
          const a = row.addon;
          if (a.requires_service_id && staffByService[a.requires_service_id]) {
            a.requiresStaff = staffByService[a.requires_service_id];
          }
          (byService[row.service_id] = byService[row.service_id] || []).push(a);
        });
      }
      data.forEach((svc) => { svc.addons = byService[svc.id] || []; });
    } catch (e) {
      data.forEach((svc) => { svc.addons = []; });
    }
  }
  // consultationRule exists on the hardcoded fallback Consultation row and
  // nowhere else - live rows from Supabase never carried it, so every check
  // that reads svc.consultationRule silently failed once real data replaced
  // the fallback. The one that mattered most: the overlap filter's exemption
  // for consultations (line ~1776) never fired, so a consultation was judged
  // like an ordinary booking that cannot share a moment with anything else.
  // On a fully-booked day that leaves zero candidate slots - not "some", zero
  // - which is exactly "fully booked for consultations" with nothing else
  // wrong on the day at all. Matched by category, the same test the rest of
  // the file already falls back to.
  data.forEach((svc) => {
    if (svc.category === 'Consultation') svc.consultationRule = true;
  });
  // Extensions are arranged over Instagram (migration 0067): the cards stay,
  // with their prices, and hand off the way Keratin does. The extensions
  // add-on stays on the colours too; ticking it turns the way forward into
  // Instagram (see hasExtensionsAddon). The salon books the appointment
  // itself from the staff panel, and the database refuses one booked online.
  data.forEach((svc) => {
    if (svc.category === 'Hair Extensions') {
      svc.external_booking_url = SALON_INSTAGRAM_URL;
      svc.instagramOnly = true;
    }
  });
  // Keratin Treatment and Hair Botox are Taniya's, booked on her Instagram
  // (0070 puts them in the database). Until they are there, the page adds
  // the two cards itself, so they are on the list either way.
  if (data !== FALLBACK_SERVICES && !data.some(isTaniyas)) {
    const taniya = FALLBACK_SERVICES.filter(isTaniyas).map((svc) => ({ ...svc, addons: [] }));
    const at = data.findIndex((svc) => svc.category === 'Consultation');
    data = at < 0 ? data.concat(taniya) : [...data.slice(0, at), ...taniya, ...data.slice(at)];
  }
  state.services = data;
  renderServices();
  if (pathSlug || preselect) {
    const svc = data.find((s) => (pathSlug && serviceSlug(s.name) === pathSlug)
      || (preselect && (s.id === preselect || serviceSlug(s.name) === preselect)));
    if (svc) selectService(svc);
    // A name that is not on the list any more: the full list, at /book.
    else if (pathSlug) history.replaceState(null, '', '/book' + location.search);
  }
}

function renderServices() {
  const wrap = document.getElementById('serviceGroups');
  const byCategory = {};
  state.services.forEach((s) => {
    (byCategory[s.category] = byCategory[s.category] || []).push(s);
  });
  const categories = Object.keys(byCategory);

  const allLabel = lang() === 'no' ? 'Alle kategorier' : 'All Categories';
  const filterBar = `
    <div class="service-filter-bar">
      <div class="service-search-wrap">
        <i class="fa-solid fa-magnifying-glass"></i>
        <input type="text" id="serviceSearchInput" placeholder="${lang() === 'no' ? 'Søk etter tjenester…' : 'Search services…'}" />
      </div>
      <div class="custom-select" id="categoryDropdown">
        <button type="button" class="custom-select-trigger" id="categoryDropdownTrigger">
          <span class="custom-select-current" id="categoryDropdownLabel">${allLabel}</span>
          <i class="fa-solid fa-chevron-down"></i>
        </button>
        <div class="custom-select-menu" id="categoryDropdownMenu">
          <button type="button" class="custom-select-option active" data-value="all">${allLabel}</button>
          ${categories.map((cat) => {
            const pic = (byCategory[cat] || []).map((x) => x.image_url).find(Boolean);
            return `<button type="button" class="custom-select-option" data-value="${cat}">`
              + (pic ? `<span class="category-tab-img"><img src="${thumbOf(pic)}" data-full="${pic}" alt="" loading="lazy" decoding="async" /></span>` : '')
              + `<span>${cat}</span></button>`;
          }).join('')}
        </div>
      </div>
    </div>
    <div class="category-tabs" id="categoryTabs" role="tablist">
      <button type="button" class="category-tab active" data-value="all">${allLabel}</button>
      ${categories.map((cat) => {
        // The category's own photo, taken from the first service in it. One
        // image per category in the catalogue, so this is that category's
        // picture rather than any particular service's.
        const pic = (byCategory[cat] || []).map((x) => x.image_url).find(Boolean);
        return `<button type="button" class="category-tab" data-value="${cat}">`
          + (pic ? `<span class="category-tab-img"><img src="${thumbOf(pic)}" data-full="${pic}" alt="" loading="lazy" decoding="async" /></span>` : '')
          + `<span>${cat}</span></button>`;
      }).join('')}
    </div>
  `;

  // One photo per category, circular, beside the heading — and the same photo
  // inside that category's tab above. Never on the cards themselves: there is
  // a single image per category, so a per-card photo repeated the same picture
  // three times and said nothing about what separated the services.
  const groups = Object.entries(byCategory).map(([cat, list]) => `
    <div class="category-group" data-category="${cat}">
      <div class="category-group-head">
        ${(byCategory[cat] || []).map((x) => x.image_url).find(Boolean)
          ? `<span class="category-group-img">${imgOrFallback((byCategory[cat] || []).map((x) => x.image_url).find(Boolean))}</span>`
          : ''}
        <div class="category-group-title">${cat}</div>
      </div>
      <div class="option-grid">
        ${list.map((s) => {
          // Externally booked services (Keratin / Hair Botox) show their card
          // but never their add-ons — they don't book through this wizard.
          // Bridal and updo bookings never take add-ons at all.
          const addons = (s.external_booking_url || BRIDAL_CATEGORIES.includes(s.category))
            ? [] : (s.addons || []);
          return `
          <div class="option-card-wrap" data-service-id="${s.id}">
            <button type="button" class="option-card${s.external_booking_url ? ' external' : ''}" data-service-id="${s.id}">
              <span class="option-card-body">
                <span class="option-card-title">${localName(s, 'name')}</span>
                ${localName(s, 'description') ? `<span class="option-card-desc">${escHtml(localName(s, 'description'))}</span>` : ''}
                <span class="option-card-meta">
                  <span class="option-card-dur">${s.duration_minutes} min</span>
                  <span class="option-card-price">${priceLabel(s)}</span>
                  ${addons.length ? `<span class="option-card-addcount">${lang() === 'no'
                    ? 'Trykk for \u00e5 velge dine tillegg'
                    : 'Tap to choose your add-ons'}</span>` : ''}
                </span>
              </span>
              <span class="option-card-check"><i class="fa-solid fa-${s.external_booking_url ? 'arrow-up-right-from-square' : 'check'}"></i></span>
            </button>
            ${addons.length ? `
            <div class="option-card-combos">
              <span class="option-card-combos-label">${lang() === 'no'
                ? 'Velg tillegg \u2014 valgfritt'
                : 'Choose your add-ons - optional'}</span>
              <div class="combo-chip-row">
                ${addons.map((a) => `
                  <button type="button" class="combo-chip" data-service-id="${s.id}" data-addon-id="${a.id}">
                    <span class="combo-chip-name">${lang() === 'no' && a.name_no ? a.name_no : a.name}</span>
                    <span class="combo-chip-price">${addonPriceLabel(a)}</span>
                  </button>
                `).join('')}
              </div>
            </div>` : ''}
          </div>
        `;
        }).join('')}
      </div>
    </div>
  `).join('');

  wrap.innerHTML = filterBar + groups;

  let selectedCategory = 'all';
  function applyServiceFilters() {
    const term = document.getElementById('serviceSearchInput').value.toLowerCase().trim();
    wrap.querySelectorAll('.category-group').forEach((group) => {
      const categoryMatches = selectedCategory === 'all' || group.dataset.category === selectedCategory;
      let anyVisible = false;
      group.querySelectorAll('.option-card-wrap').forEach((cardWrap) => {
        const title = cardWrap.querySelector('.option-card-title').textContent.toLowerCase();
        const visible = categoryMatches && (!term || title.includes(term));
        cardWrap.style.display = visible ? '' : 'none';
        if (visible) anyVisible = true;
      });
      group.style.display = anyVisible ? '' : 'none';
    });
  }
  document.getElementById('serviceSearchInput').addEventListener('input', applyServiceFilters);

  wrap.querySelectorAll('.combo-chip').forEach((chip) => {
    chip.addEventListener('click', (e) => {
      e.stopPropagation();
      const svc = state.services.find((s) => s.id === chip.dataset.serviceId);
      const wasActive = chip.classList.contains('active');
      if (state.service !== svc) selectService(svc); // resets chips for the new service
      chip.classList.toggle('active', !wasActive);

      // Alternatives, not extras: turning on one member of an exclusive group
      // turns the others off, so a client can't end up with both extensions
      // tiers on the same booking.
      const offered = svc.addons || [];
      const picked = offered.find((a) => String(a.id) === chip.dataset.addonId);
      if (picked && picked.exclusive_group && !wasActive) {
        offered.forEach((a) => {
          if (a === picked || a.exclusive_group !== picked.exclusive_group) return;
          const other = document.querySelector(`.combo-chip[data-service-id="${svc.id}"][data-addon-id="${a.id}"]`);
          if (other) other.classList.remove('active');
        });
      }

      state.addons = Array.from(
        document.querySelectorAll(`.combo-chip[data-service-id="${svc.id}"].active`)
      ).map((c) => offered.find((a) => String(a.id) === c.dataset.addonId)).filter(Boolean);
      renderExternalNotice(svc);     // extensions on a colour: continue on Instagram
      updateNext1(svc);              // adding or removing one changes the answer
      updateStickyBar(); // duration and total both move with the add-ons
    });
  });

  // Custom category dropdown — native <select> popups can't be themed (that
  // menu is rendered by the OS, not the page), so this is a real styled
  // button + menu instead.
  // Two controls, one choice. On a wide screen a row of tabs shows every
  // category at once, so a client can see the salon does bridal work without
  // going looking for it. On a phone that row would scroll off the side and
  // hide most of itself, so it becomes a dropdown instead — with the same
  // circular category photos inside it. CSS shows one and hides the other;
  // both drive the same state, so whichever the client used, the other agrees.
  const tabs = document.getElementById('categoryTabs');
  const dropdown = document.getElementById('categoryDropdown');
  const trigger = document.getElementById('categoryDropdownTrigger');
  const menu = document.getElementById('categoryDropdownMenu');

  function setCategory(value, label) {
    selectedCategory = value;
    tabs.querySelectorAll('.category-tab').forEach((t) => {
      t.classList.toggle('active', t.dataset.value === value);
    });
    menu.querySelectorAll('.custom-select-option').forEach((o) => {
      o.classList.toggle('active', o.dataset.value === value);
    });
    document.getElementById('categoryDropdownLabel').textContent = label;
    applyServiceFilters();
  }

  tabs.querySelectorAll('.category-tab').forEach((tab) => {
    tab.addEventListener('click', () => {
      setCategory(tab.dataset.value, tab.textContent.trim());
      // Keep the chosen tab on screen when the row scrolls sideways.
      tab.scrollIntoView({ behavior: 'smooth', block: 'nearest', inline: 'nearest' });
    });
  });

  // Native <select> popups can't be themed — that menu is drawn by the OS, not
  // the page — so this is a real styled button and menu.
  trigger.addEventListener('click', (e) => {
    e.stopPropagation();
    dropdown.classList.toggle('open');
  });
  menu.querySelectorAll('.custom-select-option').forEach((opt) => {
    opt.addEventListener('click', () => {
      setCategory(opt.dataset.value, opt.textContent.trim());
      dropdown.classList.remove('open');
    });
  });
  document.addEventListener('click', (e) => {
    if (!dropdown.contains(e.target)) dropdown.classList.remove('open');
  });

  wrap.querySelectorAll('.option-card').forEach((card) => {
    card.addEventListener('click', () => {
      const svc = state.services.find((s) => s.id === card.dataset.serviceId);
      selectService(svc);
    });
  });
}

function selectService(svc) {
  state.service = svc;
  state.addons = [];
  if (BRIDAL_CATEGORIES.includes(svc.category)) svc.addons = [];
  document.querySelectorAll('#serviceGroups .option-card').forEach((c) => {
    c.classList.toggle('selected', c.dataset.serviceId === svc.id);
  });
  document.querySelectorAll('#serviceGroups .option-card-wrap').forEach((w) => {
    w.classList.toggle('selected', w.dataset.serviceId === svc.id);
  });
  document.querySelectorAll('#serviceGroups .combo-chip').forEach((chip) => {
    if (chip.dataset.serviceId !== svc.id) chip.classList.remove('active');
  });
  renderExternalNotice(svc);
  updateStickyBar();
  // An externally booked service has no stylist, date or slot to pick — the
  // only way forward is the hand-off link in its notice.
  updateNext1(svc);
}

// Keratin Treatment and Hair Botox are Taniya's, and she takes those bookings
// herself on her Instagram rather than through this system (0070). The card
// is on the list like any other, and choosing it hands off here.
function renderExternalNotice(svc) {
  const existing = document.getElementById('externalNotice');
  if (existing) existing.remove();
  const card = document.querySelector(`#serviceGroups .option-card-wrap[data-service-id="${svc.id}"]`);
  if (!card) return;
  if (!svc.external_booking_url) {
    // A colour with extensions added: the extensions part starts on
    // Instagram, so the whole booking continues there.
    if (hasExtensionsAddon()) card.appendChild(extensionsInstagramNotice(EXT_ADDON_HANDOFF, externalLabel(EXT_ADDON_HANDOFF)));
    return;
  }
  const label = externalLabel(svc);
  if (svc.instagramOnly) {
    card.appendChild(extensionsInstagramNotice(svc, label));
    return;
  }
  const el = document.createElement('div');
  el.id = 'externalNotice';
  el.className = 'extensions-notice';
  const who = isTaniyas(svc)
    ? (lang() === 'no' ? 'Taniya, vår spesialist på keratin og hårbehandlinger,' : 'Taniya, our keratin and hair treatment specialist,')
    : (lang() === 'no' ? 'spesialisten vår' : 'our specialist');
  el.innerHTML = `
    <i class="fa-brands fa-instagram"></i>
    <span>${lang() === 'no'
      ? `${escHtml(localName(svc, 'name'))} bestilles direkte hos ${who} på Instagram - ikke gjennom dette skjemaet.`
      : `${escHtml(localName(svc, 'name'))} is booked directly with ${who} on Instagram, not through this form.`}
      <a class="extensions-notice-link" href="${svc.external_booking_url}" target="_blank" rel="noopener noreferrer">${label} ↗</a>
    </span>
  `;
  card.appendChild(el);
}

function externalLabel(svc) {
  if (svc.instagramOnly) return lang() === 'no' ? 'Skriv til oss på Instagram' : 'Message us on Instagram';
  if (isTaniyas(svc)) return lang() === 'no' ? 'Bestill hos Taniya på Instagram' : 'Book with Taniya on Instagram';
  return svc.external_booking_label || (lang() === 'no' ? 'Bestill direkte' : 'Book directly');
}

// Extensions ticked as an add-on on a colour. Not booked here: like the
// extensions cards, the client continues on the salon's Instagram.
const EXT_ADDON_HANDOFF = { instagramOnly: true, external_booking_url: SALON_INSTAGRAM_URL };
function hasExtensionsAddon() {
  return (state.addons || []).some((a) => a.exclusive_group === 'extensions');
}
/** Where step 1 goes instead of the next step, if anywhere. */
function handoffFor(svc) {
  if (!svc) return null;
  if (svc.external_booking_url) return svc;
  return hasExtensionsAddon() ? EXT_ADDON_HANDOFF : null;
}

// Keratin and Hair Botox: the only services that go to Taniya's Instagram.
function isTaniyas(svc) {
  return /instagram\.com\/lavellaprofessional/.test(svc.external_booking_url || '');
}

// Extensions: what the hair is, how it works, and the way to start - a
// message on Instagram, or on WhatsApp.
const EXT_IG_COPY = {
  en: {
    lead: '<em>Extensions are arranged on Instagram.</em> Send us a message to set up your consultation, where we match your colour, order your hair and take a deposit. When your hair has arrived, send us a message on Instagram and we will book your appointment for you.',
    deposit: 'The deposit is non-refundable. It pays for hair ordered in your colour, which we cannot use for anyone else.',
    call: 'Or send us a WhatsApp message on +47 45 39 76 31',
  },
  no: {
    lead: '<em>Extensions avtales på Instagram.</em> Send oss en melding for å avtale konsultasjon, der vi matcher fargen din, bestiller håret og tar et depositum. Når håret har kommet, sender du oss en melding på Instagram, så booker vi timen for deg.',
    deposit: 'Depositumet refunderes ikke. Det betaler for hår bestilt i din farge, som vi ikke kan bruke til noen andre.',
    call: 'Eller send oss en WhatsApp-melding på +47 45 39 76 31',
  },
};
function extensionsInstagramNotice(svc, label) {
  const no = lang() === 'no';
  const c = EXT_IG_COPY[no ? 'no' : 'en'];
  const el = document.createElement('div');
  el.id = 'externalNotice';
  el.className = 'extensions-panel';
  el.innerHTML = `
    <div class="extensions-panel-request">
      <p class="extensions-panel-lead">${c.lead}</p>
      <p class="extensions-panel-deposit">${c.deposit}</p>
      <a class="wizard-btn wizard-btn-next extensions-ig-btn" href="${svc.external_booking_url}" target="_blank" rel="noopener noreferrer"><i class="fa-brands fa-instagram"></i> ${label}</a>
      <a class="extensions-panel-link" href="https://wa.me/4745397631" target="_blank" rel="noopener noreferrer">${c.call}</a>
    </div>`;
  return el;
}

/** Whether step 1 is finished: a service booked elsewhere (Keratin with
 *  Taniya, extensions over Instagram) has nowhere to go from here. Every path
 *  that changes the answer calls this, so the in-panel button and the sticky
 *  one cannot drift apart. */
function updateNext1(svc) {
  const btn = document.getElementById('next1');
  if (!btn || !svc) return;
  btn.disabled = !!handoffFor(svc);

  const hint = document.getElementById('next1Hint');
  if (hint) {
    hint.onclick = null;
    hint.textContent = (!svc.external_booking_url && hasExtensionsAddon())
      ? (lang() === 'no'
        ? 'Med extensions fortsetter du på Instagram. Fjern extensions for å bestille bare fargen her.'
        : 'With extensions, you continue on Instagram. Untick extensions to book just the colour here.')
      : '';
  }

  // The sticky "Continue" at the foot of the screen makes exactly the same
  // promise as the real button, so it has to agree with it - called here
  // rather than at each of updateNext1's own call sites, which is how the
  // two drifted apart the first time: the in-panel button got disabled, the
  // sticky one below it did not.
  if (typeof updateStickyBar === 'function') updateStickyBar();
}

/** Escapes text before it goes into innerHTML. The gate's own copy is static,
 *  but this file did not have one at all, and the next person to interpolate
 *  something a client typed will reach for it. */
function escHtml(v) {
  return String(v == null ? '' : v)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

// Extensions can't be confirmed on the spot - the salon reviews every
// request. Said in the same words wherever it appears.
const PENDING_COPY = {
  en: {
    lead: 'This is a request, not a confirmed booking.',
    body: "We'll email you to confirm. Your time isn't held until then.",
  },
  no: {
    lead: 'Dette er en foresp\u00f8rsel, ikke en bekreftet time.',
    body: 'Vi sender deg en e-post for \u00e5 bekrefte. Tiden er ikke reservert f\u00f8r da.',
  },
};
function pendingCopy() { return PENDING_COPY[lang() === 'no' ? 'no' : 'en']; }

// Two other places still need this: the summary step ("you're about to send
// a request") and the success screen after it ("here's your reference, but
// it isn't confirmed"). Both are brief, single-purpose notices with no
// search fields - they never needed the redesign the step-1 panel got, only
// this markup, which the step-1 panel used to share before it grew its own.
function pendingNoticeHtml() {
  const c = pendingCopy();
  return `<i class="fa-solid fa-circle-exclamation"></i><span><strong>${c.lead}</strong> ${c.body}</span>`;
}

// Extensions need confirming whether they're the service or an add-on on a
// colour, so both paths ask the same question.
function needsConfirmation(svc) {
  // Both spellings, deliberately. requiresConsultation exists only on the
  // hardcoded fallback services used when Supabase is unreachable; the real
  // rows carry requires_confirmation, which is the column the booking function
  // itself reads to decide whether a booking comes out pending.
  //
  // Reading only the fallback spelling meant that on the live site - where the
  // services come from the database - booking extensions ON THEIR OWN showed
  // no warning at all. The booking still came back pending, so the client was
  // told nothing until the success screen, having believed she had an
  // appointment. It only ever appeared for extensions added to a colour,
  // because that path is decided by the add-on instead.
  if (svc && (svc.requiresConsultation || svc.requires_confirmation)) return true;
  return (state.addons || []).some((a) => a.requires_confirmation || a.exclusive_group === 'extensions');
}

// ── FROM A WAITING-LIST EMAIL ──
// "A time is free" links to /book/<service>?staff=<id>&date=<day>, so the
// stylist and the day come already chosen; the client presses Next.
const urlPick = (() => {
  const q = new URLSearchParams(location.search);
  const date = q.get('date');
  const offer = q.get('offer');
  return {
    staff: q.get('staff'), date: /^\d{4}-\d{2}-\d{2}$/.test(date || '') ? date : null,
    // The private code that lets this visit release her later appointment (0106).
    offer: /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(offer || '') ? offer : null,
  };
})();
function applyUrlPick(grid) {
  if (!urlPick.staff) return;
  const id = urlPick.staff;
  urlPick.staff = null;
  const card = [...grid.querySelectorAll('.option-card')].find((c) => c.dataset.staffId === id);
  if (!card) return;
  if (urlPick.date && urlPick.date >= toLocalISO(new Date())) {
    const d = new Date(urlPick.date + 'T00:00:00');
    calendarViewYear = d.getFullYear();
    calendarViewMonth = d.getMonth();
  }
  card.click();
  if (urlPick.date && urlPick.date >= toLocalISO(new Date())) {
    state.date = urlPick.date;
    state.startTime = null;
  }
  urlPick.date = null;
}

// ── STEP 2: STAFF ──
async function loadStaffForService() {
  const grid = document.getElementById('staffGrid');
  grid.innerHTML = '<p style="text-align:center;color:var(--greige);">Loading stylists…</p>';
  // Loaded with the services, so there is nothing to wait for. Only if that
  // part failed, or found no one, is the database asked here.
  let staffList = null;
  const known = catalogueStaff && catalogueStaff.byService[state.service.id];
  if (known && known.length) staffList = catalogueStaff.rows.filter((st) => known.includes(st.id));
  if (!staffList || !staffList.length) {
    try {
      const { data, error } = await fetchStaffForService(state.service.id);
      if (error) throw error;
      staffList = (data || []).map((row) => row.staff).filter(Boolean);
      if (!staffList.length) throw new Error('no staff for service');
    } catch (e) {
      // Supabase unreachable — preview mode, using each service's real staff assignment.
      const allowed = state.service.staff;
      staffList = allowed ? FALLBACK_STAFF.filter((s) => allowed.includes(s.id)) : FALLBACK_STAFF;
    }
  }

  // Some add-ons are a service in disguise and carry that service's staffing:
  // extensions are Hassan's, so choosing them narrows the list rather than
  // letting a client pick a stylist who'd then be refused at the last step.
  state.addons.forEach((a) => {
    if (!a.requiresStaff) return;
    staffList = staffList.filter((st) => a.requiresStaff.includes(st.id));
  });

  state.staffOptions = staffList;
  // Clients always choose their own stylist — no "no preference" shortcut,
  // since that used to silently default to whichever stylist sorted first
  // without actually checking who was free.
  const narrowedBy = state.addons.filter((a) => a.requiresStaff);
  if (narrowedBy.length) {
    const names = narrowedBy.map((a) => localName(a, 'name')).join(', ');
    grid.innerHTML = `<p class="staff-narrowed">${lang() === 'no'
      ? `${names} utf\u00f8res kun av stylisten under.`
      : `${names} is only done by the stylist below.`}</p>`;
  } else {
    grid.innerHTML = '';
  }

  grid.innerHTML += staffList.map((st) => `
    <button type="button" class="option-card" data-staff-id="${st.id}">
      <span class="option-card-img-wrap">
        <span class="option-card-img" data-initials="${initialsOf(st.name)}">${st.photo_url ? imgOrFallback(st.photo_url) : initialsHtml(initialsOf(st.name))}</span>
        ${st.photo_url ? '<span class="option-card-zoom" aria-hidden="true"><i class="fa-solid fa-plus"></i></span>' : ''}
      </span>
      <span class="option-card-body">
        <span class="option-card-title">${st.name}</span>
        <span class="option-card-meta"><span class="option-card-dur">${localName(st, 'role')}</span></span>
      </span>
      <span class="option-card-check"><i class="fa-solid fa-check"></i></span>
    </button>
  `).join('');
  grid.querySelectorAll('.option-card').forEach((card) => {
    card.addEventListener('click', (e) => {
      grid.querySelectorAll('.option-card').forEach((c) => c.classList.remove('selected'));
      card.classList.add('selected');
      state.staff = staffList.find((s) => s.id === card.dataset.staffId) || null;
      document.getElementById('next2').disabled = !state.staff;
      // A tap on her photo also shows it large; she is chosen either way.
      if (state.staff && e.target.closest('.option-card-img-wrap')) showStaffPhoto(state.staff);
      // Availability is per stylist, so anything already marked is now stale.
      calendarAvailability = {};
      calendarUserNavigated = false;
      // Start fetching her month now, so the calendar has its answer by the
      // time Next is pressed.
      warmCalendarMonth();
    });
  });
  applyUrlPick(grid);
}

// ── A STYLIST'S PHOTO, LARGE ──
// The disc on a stylist card is about 40px across on a phone: too small to
// see who she is. Tapping it opens the photo itself. Built on first use, so a
// client who never taps pays nothing for it.
function showStaffPhoto(st) {
  if (!st || !st.photo_url) return;
  let box = document.getElementById('staffPhotoView');
  if (!box) {
    box = document.createElement('div');
    box.id = 'staffPhotoView';
    box.className = 'staff-photo-view';
    box.hidden = true;
    box.innerHTML = '<figure class="staff-photo-view-card" role="dialog" aria-modal="true" aria-labelledby="staffPhotoViewName">'
      + '<button type="button" class="staff-photo-view-close" aria-label="Close">&times;</button>'
      + '<img alt="">'
      + '<figcaption><span class="staff-photo-view-name" id="staffPhotoViewName"></span><span class="staff-photo-view-role"></span></figcaption>'
      + '</figure>';
    document.body.appendChild(box);
    const close = () => { box.hidden = true; };
    box.addEventListener('click', (e) => {
      if (e.target === box || e.target.closest('.staff-photo-view-close')) close();
    });
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !box.hidden) close(); });
  }
  const img = box.querySelector('img');
  // Stored as ./html/..., which on /book/<service> would resolve under /book/.
  img.src = String(st.photo_url).replace(/^\.\//, '/');
  img.alt = st.name;
  box.querySelector('.staff-photo-view-name').textContent = st.name;
  box.querySelector('.staff-photo-view-role').textContent = localName(st, 'role') || '';
  box.hidden = false;
  box.querySelector('.staff-photo-view-close').focus();
}

// ── STEP 3: DATE & TIME ──
function parseTime(str) {
  const [h, m] = str.split(':').map(Number);
  return h * 60 + m;
}
function formatTime(mins) {
  const h24 = Math.floor(mins / 60);
  const m = mins % 60;
  const ampm = h24 >= 12 ? 'PM' : 'AM';
  const h12 = h24 % 12 === 0 ? 12 : h24 % 12;
  return `${h12}:${String(m).padStart(2, '0')} ${ampm}`;
}
function toPgTime(mins) {
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:00`;
}

// ── CALENDAR WIDGET (replaces the native <input type="date">) ──
const MONTH_NAMES = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const MONTH_NAMES_NO = ['Januar', 'Februar', 'Mars', 'April', 'Mai', 'Juni', 'Juli', 'August', 'September', 'Oktober', 'November', 'Desember'];
const today = new Date();
today.setHours(0, 0, 0, 0);
// A rolling window: "today + N days", never a fixed end date, so it advances
// on its own and there is nothing to renew. The real N comes from the owner's
// setting below; 60 is only the value used until that request lands (and if
// it never does, in preview mode). book_appointment enforces the same limit,
// so this just decides which dates get drawn.
const DEFAULT_BOOKING_HORIZON_DAYS = 60;
let maxBookableDate = new Date(today);
maxBookableDate.setDate(maxBookableDate.getDate() + DEFAULT_BOOKING_HORIZON_DAYS);
let calendarViewYear = today.getFullYear();
let calendarViewMonth = today.getMonth();
let calendarBusinessHours = FALLBACK_BUSINESS_HOURS;

async function initDateInput() {
  document.getElementById('calPrev').addEventListener('click', () => shiftCalendarMonth(-1));
  document.getElementById('calNext').addEventListener('click', () => shiftCalendarMonth(1));
  renderCalendar();
  // Both asked for at once; they used to go one after the other.
  const horizon = fetchBookingHorizonDays().catch(() => ({ error: true }));
  try {
    const { data, error } = await fetchBusinessHours();
    if (error || !data || !data.length) throw error || new Error('no hours');
    calendarBusinessHours = data;
  } catch (e) {
    calendarBusinessHours = FALLBACK_BUSINESS_HOURS; // Supabase unreachable - preview mode
  }
  try {
    const { data, error } = await horizon;
    const days = Number(data);
    if (!error && Number.isFinite(days) && days > 0) {
      maxBookableDate = new Date(today);
      maxBookableDate.setDate(maxBookableDate.getDate() + days);
    }
  } catch (e) {
    // Keep the default rather than opening the calendar wider than the
    // server will actually accept.
  }
  renderCalendar();
}

// ── MONTH AVAILABILITY ──
// dateIso -> true when that day still has at least one open slot. Only ever
// holds the month currently on screen, and is recomputed whenever the month,
// the stylist, the service or the chosen add-ons change — all four move the
// answer, the last because add-ons can lengthen the appointment.
let calendarAvailability = {};
let calendarReason = {};  // dateIso -> 'full' | 'unavailable', for the label
let calendarAvailabilityKey = '';  // guards against a slow request overwriting a newer one
let calendarUserNavigated = false; // set the moment the client uses the arrows

function monthBoundsForView() {
  const first = new Date(calendarViewYear, calendarViewMonth, 1);
  const last = new Date(calendarViewYear, calendarViewMonth + 1, 0);
  return { first, last, from: toLocalISO(first), to: toLocalISO(last) };
}

// A day counts as bookable if it's in range, not closed, and has a slot left.
function anyBookableDayInView() {
  const { last } = monthBoundsForView();
  for (let d = 1; d <= last.getDate(); d++) {
    const cellDate = new Date(calendarViewYear, calendarViewMonth, d);
    if (cellDate < today || cellDate > maxBookableDate) continue;
    if (calendarAvailability[toLocalISO(cellDate)]) return true;
  }
  return false;
}

// One stylist's month: time off, bookings, and (for a stylist who opens her
// own days) her working days. Shared for two minutes, so choosing a stylist
// can start it, arriving at the calendar reuses it, and going back and forth
// between months does not ask again each time. The database checks the time
// itself when the booking is made.
const MONTH_SHARE_MS = 120000;
const monthFetches = new Map();
// Time off is the same list for every stylist, so one request per month serves them all.
const blockedRangeFetches = new Map();
function blockedRangeFetch(from, to, fresh) {
  const key = from + '|' + to;
  const hit = blockedRangeFetches.get(key);
  if (hit && Date.now() - hit.at < (fresh ? 60000 : MONTH_SHARE_MS)) return hit.p;
  const p = fetchBlockedSlotsRange(from, to).catch(() => ({ error: true }));
  blockedRangeFetches.set(key, { at: Date.now(), p });
  return p;
}
function monthFetch(staff, from, to, { fresh = false } = {}) {
  const key = [staff.id, from, to].join('|');
  const hit = monthFetches.get(key);
  // fresh: a re-check, so anything over a minute old is asked for again.
  if (hit && Date.now() - hit.at < (fresh ? 60000 : MONTH_SHARE_MS)) return hit;
  const entry = {
    at: Date.now(),
    // The answer, once it is in (v), and the one before it meanwhile (prev),
    // so a full day can be explained at once instead of after a round trip.
    v: null,
    prev: hit ? (hit.v || hit.prev) : null,
    p: Promise.all([
      blockedRangeFetch(from, to, fresh),
      fetchBusySlotsRange(staff.id, from, to).catch(() => ({ error: true })),
      loadWorkingDays(staff, from, to),
      loadColourPatterns({ fresh }),
    ]),
  };
  entry.p.then((v) => { entry.v = v; }, () => {});
  monthFetches.set(key, entry);
  return entry;
}
// A month already in, for this stylist and the month of `iso` (10 minutes at most).
function monthCacheFor(staff, iso) {
  const d = new Date(iso + 'T00:00:00');
  const from = toLocalISO(new Date(d.getFullYear(), d.getMonth(), 1));
  const to = toLocalISO(new Date(d.getFullYear(), d.getMonth() + 1, 0));
  const hit = monthFetches.get([staff.id, from, to].join('|'));
  const v = hit && (hit.v || hit.prev);
  if (!v || Date.now() - hit.at > 600000) return null;
  const [bRes, buRes] = v;
  if (bRes.error || !bRes.data || buRes.error || !buRes.data) return null;
  return {
    blocked: bRes.data.filter((b) => b.date === iso && (!b.staff_id || b.staff_id === staff.id)),
    busy: buRes.data.filter((b) => b.date === iso),
  };
}
// The other stylists' months start loading with the calendar, so tapping a
// full day can name who else is free straight away.
function otherStylists() {
  return (state.staffOptions || []).filter((st) => st.id !== (state.staff && state.staff.id));
}
function warmOtherStylists() {
  if (!state.staff || !state.service) return;
  const { from, to } = monthBoundsForView();
  otherStylists().forEach((st) => monthFetch(st, from, to));
}
function warmCalendarMonth() {
  if (!state.staff) return;
  const { from, to } = monthBoundsForView();
  monthFetch(state.staff, from, to);
  warmOtherStylists();
}
// The month last fetched, kept so tapping a day can show its times at once
// (see generateSlots): { staffId, from, to, at, blocked, busy }.
let monthData = null;

async function loadCalendarAvailability({ allowAutoAdvance = false, hops = 0, fresh = false } = {}) {
  // Before a stylist and service are picked there's nothing to compute
  // against — leave every open day selectable rather than guessing.
  if (!state.staff || !state.service) {
    calendarAvailability = {};
    calendarReason = {};
    renderCalendar();
    return;
  }

  const { last, from, to } = monthBoundsForView();
  const key = [state.staff.id, state.service.id, state.addons.map((a) => a.id).join('+'), from].join('|');
  calendarAvailabilityKey = key;

  let blocked = [];
  let busy = [];
  try {
    const fetched = monthFetch(state.staff, from, to, { fresh });
    warmOtherStylists();
    const [bRes, buRes] = await fetched.p;
    // fetchBlockedSlotsRange isn't staff-scoped (schedule.html wants every
    // stylist's blocks), so narrow it here: this stylist's own time off, plus
    // whole-salon closures, which carry a null staff_id.
    if (!bRes.error && bRes.data) {
      blocked = bRes.data.filter((b) => !b.staff_id || b.staff_id === state.staff.id);
    }
    if (!buRes.error && buRes.data) busy = buRes.data;
    monthData = (!bRes.error && bRes.data && !buRes.error && buRes.data)
      ? { staffId: state.staff.id, from, to, at: fetched.at, blocked, busy }
      : null;
  } catch (e) {
    // Supabase unreachable — preview mode. Nothing is known to be taken, so
    // no day gets marked full. Better to under-mark than to invent one.
    blocked = [];
    busy = [];
  }

  // A newer month/stylist/service was requested while this was in flight.
  if (calendarAvailabilityKey !== key) return;

  const blockedBy = {};
  const busyBy = {};
  blocked.forEach((b) => { (blockedBy[b.date] = blockedBy[b.date] || []).push(b); });
  busy.forEach((b) => { (busyBy[b.date] = busyBy[b.date] || []).push(b); });

  const map = {};
  for (let d = 1; d <= last.getDate(); d++) {
    const iso = toLocalISO(new Date(calendarViewYear, calendarViewMonth, d));
    const { slots, reason } = computeSlotsFor(iso, calendarBusinessHours, blockedBy[iso], busyBy[iso]);
    // false = nothing left, and calendarReason says whether that's a sell-out
    // or time off, so the day can be labelled honestly.
    map[iso] = slots.length > 0;
    calendarReason[iso] = slots.length ? null : reason;
  }
  calendarAvailability = map;

  // Availability arrives after the calendar is already interactive, so a
  // client can pick a day and see its times before this lands. If the day
  // they picked turns out to be full, take the selection and the times away
  // again — otherwise the calendar says "fully booked" while the slots
  // underneath still invite a booking the server would only reject at the
  // very end.
  if (state.date && map[state.date] === false) {
    state.date = null;
    state.startTime = null;
    document.getElementById('next3').disabled = true;
    const slotGrid = document.getElementById('slotGrid');
    if (slotGrid) {
      slotGrid.innerHTML = '<p class="slot-empty" data-en="That day just filled up - please pick another date." data-no="Den dagen ble nettopp fullbooket - velg en annen dato.">That day just filled up - please pick another date.</p>';
    }
  }

  renderCalendar();

  // Nothing left in this month: move on rather than making the client find
  // that out a tap at a time. Only on arrival at the step, and never once
  // they've used the arrows themselves — deliberately going back to a full
  // month should show it as full, not bounce them forward again. Capped at
  // two hops so a quiet stretch can't run the calendar off into next year.
  const viewingMaxMonth = calendarViewYear === maxBookableDate.getFullYear()
    && calendarViewMonth === maxBookableDate.getMonth();
  if (allowAutoAdvance && !calendarUserNavigated && hops < 2 && !viewingMaxMonth && !anyBookableDayInView()) {
    stepCalendarMonth(1);
    await loadCalendarAvailability({ allowAutoAdvance: true, hops: hops + 1 });
    return;
  }

  // The month after this one starts loading now, so the arrow shows it with
  // its full days already marked instead of a pause.
  const nextFirst = new Date(calendarViewYear, calendarViewMonth + 1, 1);
  if (state.staff && nextFirst <= maxBookableDate) {
    monthFetch(state.staff, toLocalISO(nextFirst), toLocalISO(new Date(calendarViewYear, calendarViewMonth + 2, 0)));
  }
}

// Month arithmetic on its own, so the auto-advance above can reuse it without
// being mistaken for the client having navigated.
function stepCalendarMonth(delta) {
  calendarViewMonth += delta;
  if (calendarViewMonth < 0) { calendarViewMonth = 11; calendarViewYear--; }
  if (calendarViewMonth > 11) { calendarViewMonth = 0; calendarViewYear++; }
}

function shiftCalendarMonth(delta) {
  calendarUserNavigated = true;
  stepCalendarMonth(delta);
  renderCalendar();
  loadCalendarAvailability();
}

function renderCalendar() {
  const label = document.getElementById('calMonthLabel');
  const names = lang() === 'no' ? MONTH_NAMES_NO : MONTH_NAMES;
  label.textContent = `${names[calendarViewMonth]} ${calendarViewYear}`;

  const viewingCurrentMonth = calendarViewYear === today.getFullYear() && calendarViewMonth === today.getMonth();
  const viewingMaxMonth = calendarViewYear === maxBookableDate.getFullYear() && calendarViewMonth === maxBookableDate.getMonth();
  document.getElementById('calPrev').disabled = viewingCurrentMonth;
  document.getElementById('calNext').disabled = viewingMaxMonth;

  const firstOfMonth = new Date(calendarViewYear, calendarViewMonth, 1);
  const daysInMonth = new Date(calendarViewYear, calendarViewMonth + 1, 0).getDate();
  const leadingBlanks = (firstOfMonth.getDay() + 6) % 7; // Monday-first grid

  const grid = document.getElementById('calendarGrid');
  const no = lang() === 'no';
  const labelFor = (iso) => (calendarReason[iso] === 'unavailable'
    ? (no ? 'Stengt - vi er borte' : 'Closed - we are away')
    : calendarReason[iso] === 'consultation-none'
      ? (no ? 'Ingen konsultasjonstider denne dagen' : 'No consultation times this day')
      : (no ? 'Fullbooket' : 'Fully booked'));
  let cells = '';
  for (let i = 0; i < leadingBlanks; i++) cells += '<span class="calendar-day calendar-day-blank"></span>';
  for (let d = 1; d <= daysInMonth; d++) {
    const cellDate = new Date(calendarViewYear, calendarViewMonth, d);
    const iso = toLocalISO(cellDate);
    const dayHours = hoursForDate(calendarBusinessHours, iso);
    const closed = state.staff && state.staff.works_by_date
      ? (!workingDayFor(state.staff, iso) || salonClosedOn(calendarBusinessHours, iso))
      : (!dayHours || dayHours.closed);
    const outOfRange = cellDate < today || cellDate > maxBookableDate || closed;
    // Distinct from out-of-range on purpose: a closed Sunday is simply not a
    // working day, whereas a full day is one the salon works and has sold
    // out. Only the second gets the mark.
    const full = !outOfRange && calendarAvailability[iso] === false;
    const open = !outOfRange && calendarAvailability[iso] === true;
    const selected = state.date === iso;
    cells += `<button type="button" class="calendar-day${selected ? ' selected' : ''}${full ? ' calendar-day-full' : ''}${open ? ' calendar-day-open' : ''}"`
      // A full day can be tapped (9 December 2026): it shows the waiting list.
      + ` data-date="${iso}"${outOfRange ? ' disabled' : ''}`
      + (full ? ` title="${labelFor(iso)}" aria-label="${d} - ${labelFor(iso)}"` : '')
      + `>${d}</button>`;
  }
  grid.innerHTML = cells;

  grid.querySelectorAll('.calendar-day:not(.calendar-day-blank)').forEach((cell) => {
    cell.addEventListener('click', () => {
      grid.querySelectorAll('.calendar-day').forEach((c) => c.classList.remove('selected'));
      cell.classList.add('selected');
      state.date = cell.dataset.date;
      state.startTime = null;
      document.getElementById('next3').disabled = true;
      generateSlots();
    });
  });
}

// ── SHARED AVAILABILITY MATH ──
// The slot grid and the calendar must agree exactly: a day the calendar shows
// as open has to produce at least one slot when it's tapped, and a day it
// marks fully booked has to produce none. Both call this, so the two can't
// drift apart as the booking rules change.
//
// `blocked` and `busy` are the ranges for this one date. Returns the open
// start times in minutes, and — when there are none — why.
// The free stretches inside a window, once what's already booked is taken out.
// Returns [start, end] pairs in order.
function freeIntervals(windowStart, windowEnd, ranges) {
  const inside = (ranges || [])
    .map(([a, z]) => [Math.max(a, windowStart), Math.min(z, windowEnd)])
    .filter(([a, z]) => z > a)
    .sort((x, y) => x[0] - y[0]);
  const out = [];
  let cursor = windowStart;
  inside.forEach(([a, z]) => {
    if (a > cursor) out.push([cursor, a]);
    cursor = Math.max(cursor, z);
  });
  if (cursor < windowEnd) out.push([cursor, windowEnd]);
  return out;
}

// Slots inside a window, without leaving crumbs.
//
// Within each free stretch, appointments chain back-to-back from where the
// stretch begins, plus one that finishes flush against where it ends. That
// second one matters: chaining alone would leave a tail nobody can use when
// the stretch isn't an exact multiple of the service, and offering every
// fifteen minutes instead would strand quarter-hours all over the day.
//
// Chaining from each free stretch rather than from the window as a whole is
// what keeps the day tight as it fills: book 12:00-13:30 and the next offer is
// 13:30, not 14:00.
//
// The flush start may begin BEFORE the window opens, as long as the salon is
// open: a two-hour colour finishing at 15:00 has to start at 13:00, and
// refusing it because the window nominally opens at 13:30 would mean that
// service simply can't be booked.
// ── SHORT SERVICES PACK AGAINST THE COLOUR ──
//
// Kani's day is built around one four-hour colour. The short services either
// side of it are not laid on a grid from the top of the window; they are
// stacked against the colour, so the last one before it finishes exactly as
// it begins and the first one after it starts exactly as it ends. Anything
// else strands an hour that is too short to sell and too long to ignore.
//
// `packAgainst` carries the minutes where a colour edge sits - the split that
// protects a colour start, and the start of any four-hour booking already on
// the day. A free interval that ENDS on one of those chains backwards from
// that edge; every other interval chains forwards from its own start.
//
// The old "flush" slot is gone. It appended one extra start at z - duration
// on top of the forward chain, which is precisely a gap-maker: a 15:00 and a
// 16:30 haircut in a window closing at 17:30 leaves 16:00-16:30 dead. Chains
// now run clean from one edge, in one direction, with no crumbs.
function windowSlots(windowStart, windowEnd, duration, earliestAllowed, ranges, packAgainst) {
  const out = [];
  freeIntervals(windowStart, windowEnd, ranges).forEach(([a, z]) => {
    if (packAgainst && packAgainst.has(z)) {
      for (let t = z - duration; t >= a; t -= duration) out.push(t);
    } else {
      for (let t = a; t + duration <= z; t += duration) out.push(t);
    }
  });
  // A window narrower than the service itself still offers the one start that
  // fits, so an odd short gap is not silently unbookable.
  const wide = windowEnd - duration;
  if (wide < windowStart && wide >= earliestAllowed && !out.includes(wide)) out.push(wide);
  return out.sort((a, b) => a - b);
}

// ── DON'T CALL HER IN FOR ONE APPOINTMENT ──
//
// While a stylist has nothing booked on a day, the slot furthest from the
// colour is withheld: it is the one that would have her open the salon at
// 11:00, or still be there at 17:00, for a single haircut. Once she has one
// booking that day she is in the building anyway, and the withheld slot opens
// - which is why booking the 14:00 makes the 11:00 appear.
//
// Only withheld at an edge of her own working day. Where the policy already
// pushes short work an hour past opening (Mon/Wed/Fri start at 12:00, not
// 11:00), that protection is already in place and doing it twice would just
// lose an hour. And never withheld down to a single choice: one time on offer
// for a whole day is not an offer.
function withholdLoneCallIn(starts, opts) {
  const { hasBookings, duration, dayOpen, dayClose, boundaries } = opts;
  if (hasBookings || !boundaries || boundaries.size === 0) return starts;
  let out = starts.slice();
  // Both ends of the day, independently: the very first start of her shift,
  // and the one that runs right up to closing. Either alone would have her
  // there for a single appointment at the edge of the day.
  const first = out[0];
  const last = out[out.length - 1];
  if (out.length > 2 && first === dayOpen) out = out.filter((t) => t !== first);
  if (out.length > 2 && last + duration === dayClose) out = out.filter((t) => t !== last);
  return out;
}

function computeSlotsFor(dateIso, hours, blocked, busy, staffOverride) {
  const svc = state.service;
  const staff = staffOverride || state.staff;
  if (!svc || !staff) return { slots: [], reason: 'unknown' };

  const weekday = new Date(dateIso + 'T00:00:00').getDay();
  let dayHours = hoursForDate(hours, dateIso);
  // A stylist who chooses their own days: that day's opened hours, or closed.
  if (staff.works_by_date) {
    const wd = salonClosedOn(hours, dateIso) ? null : workingDayFor(staff, dateIso);
    dayHours = wd ? { weekday, open_time: wd.open_time, close_time: wd.close_time, closed: false } : null;
  }
  if (!dayHours || dayHours.closed || !dayHours.open_time || !dayHours.close_time) {
    return { slots: [], reason: 'closed' };
  }
  // Saturdays and Sundays are never booked online, for any stylist - even one
  // who has opened a weekend day. Staff can still book them in the panel (the
  // salon, 5 December 2026; book_appointment refuses them the same way).
  if (weekday === 0 || weekday === 6) return { slots: [], reason: 'closed' };

  let open = parseTime(dayHours.open_time);
  const staffCloseOverride = getStaffCloseOverride(staff.id, weekday);
  let close = staffCloseOverride ? parseTime(staffCloseOverride) : parseTime(dayHours.close_time);

  // Bookings of the four-hour colour family already on this day, and where
  // the first one starts — both the caps and the working hours hang off it.
  // Bridal counts here too: it is four hours of her day exactly as a colour
  // is, so Mon/Wed/Fri hold one four-hour appointment, not one colour plus a
  // bride.
  // Measured from the booking itself rather than looked up from its service.
  // A root touch-up with extensions on it is four hours long and occupies the
  // day exactly as a balayage does, but its service row still says ninety
  // minutes - so the service is the wrong thing to ask.
  const bookedIsFourHour = (b) =>
    (parseTime(b.end_time) - parseTime(b.start_time)) >= FOUR_HOUR_MINUTES;
  const limitedToday = (busy || []).filter(bookedIsFourHour);
  const otherToday = (busy || []).filter((b) => b.service_id && !bookedIsFourHour(b));
  const colourStart = limitedToday.length
    ? Math.min(...limitedToday.map((b) => parseTime(b.start_time)))
    : null;

  // Bridal is four hours at a fixed 11:00 — the same shape as a colour, not
  // the shape of short work. So it sits outside the day policy entirely: it
  // isn't held back by a colour-only day, doesn't wait for the hour her
  // shorter work starts, and isn't built from her windows. Booking one still
  // rules out the 11:00 colour, because the block simply overlaps it.
  const isBridalService = svc.category === 'Bridal';

  const blockedRanges = (blocked || []).map((b) => [parseTime(b.start_time), parseTime(b.end_time)]);
  const busyRanges = (busy || []).map((b) => [parseTime(b.start_time), parseTime(b.end_time)]);
  const allRanges = blockedRanges.concat(busyRanges);

  // Every protection on her day — short work not starting until 12:00, the
  // finish-by-15:00 rule, the cap — exists for one purpose: keep a four-hour
  // colour start alive. Each of them costs bookable hours, and that price is
  // only worth paying while a colour can still actually happen.
  //
  // Once every colour start is blocked, they are guarding an empty room. A
  // 12:00 booking rules out the 11:00 colour and a 16:00 booking rules out
  // the 15:00 one; hold the rules after that and the whole middle of the day
  // is unsellable for nothing. So when no colour can start any more, the
  // protections drop and her day opens end to end, packed against whatever
  // is already booked.
  // Her colour times (0091): which starts are left today, measured without
  // consultations, exactly as the database does.
  const bridalIds = new Set((state.services || [])
    .filter((x) => BRIDAL_CATEGORIES.includes(x.category)).map((x) => String(x.id)));
  const consultIds = new Set((state.services || [])
    .filter((x) => x.consultationRule).map((x) => String(x.id)));
  const { pattern: chosenPattern, early: earlyHour } = colourPatternFor(staff.id, dateIso);
  const colourPattern = bookedColourPattern(chosenPattern, busy, bridalIds);
  const colourStarts = colourPattern ? colourStartsFor(colourPattern, busy, bridalIds) : null;
  const solidRanges = blockedRanges.concat((busy || [])
    .filter((b) => !consultIds.has(String(b.service_id)))
    .map((b) => [parseTime(b.start_time), parseTime(b.end_time)]));

  const noColourPossible = colourStart == null && (colourStarts
    ? !colourStartSurvives(colourStarts, 0, 0, solidRanges)
    : !getBalayageTimes(staff.id, weekday).map(parseTime).some(
      // Consultations left out: one sits inside a colour, never in its way.
      (t) => !solidRanges.some(([bs, be]) => t < be && (t + BALAYAGE_DURATION) > bs),
    ));

  const daysAhead = Math.round(
    (new Date(dateIso + 'T00:00:00') - new Date(toLocalISO(new Date()) + 'T00:00:00')) / 86400000,
  );

  const policy = getDayPolicy(staff.id, weekday);
  // ...and the hold has a deadline as well as a condition. A colour that
  // hasn't booked by the day before isn't coming, and every hour still being
  // held for it is an hour that now can't be sold to anybody. So the hold
  // lapses on its own and the day opens, colour still bookable if one does
  // turn up.
  const colourHoldOver = noColourPossible
    || (policy && policy.colourHoldDays != null && colourStart == null
        && daysAhead <= policy.colourHoldDays);
  // A 12 & 16 or Either day with no colour yet: short work may go anywhere
  // that still leaves a colour start free (checked per time below), instead of
  // starting at 12:00 and keeping to one side of 15:00.
  const freeShortWork = !!(policy && colourPattern && colourPattern !== '11-15'
    && colourStart == null && !colourHoldOver && !isFourHourBooking(svc));
  if (policy) {
    if (policy.open) open = parseTime(policy.open);
    if (policy.close) close = parseTime(policy.close);

    if (isFourHourBooking(svc)) {
      if (policy.maxLimited != null && limitedToday.length >= policy.maxLimited) {
        return { slots: [], reason: 'colour-taken' };
      }
    } else if (!svc.consultationRule) {
      // (A consultation sits inside an appointment already booked, so it takes
      // no place of her own: none of this applies to it.)
      // Colours only, until the date is close enough that the colour probably
      // isn't coming — from then on the day is an ordinary mixed one and
      // everything below applies unchanged.
      if (!policy.allowOther) {
        if (policy.lateFillDays == null || daysAhead > policy.lateFillDays) {
          return { slots: [], reason: 'colour-only-day' };
        }
      }
      if (policy.maxOther != null && !colourHoldOver
          && otherToday.filter((b) => !consultIds.has(String(b.service_id))).length >= policy.maxOther) {
        return { slots: [], reason: 'others-full' };
      }
    }

    // Her hours shift with the colour: early colour extends the finish, late
    // colour delays the start.
    if (colourStart != null) {
      if ((colourStart <= open || (colourPattern && colourStart < 13 * 60)) && policy.closeAfterEarly) close = parseTime(policy.closeAfterEarly);
      else if (colourStart > open && policy.openBeforeLate) open = parseTime(policy.openBeforeLate);
    } else if (!isFourHourBooking(svc) && !svc.consultationRule && policy.otherOpen
               && !colourHoldOver && !freeShortWork) {
      // A colour can still happen today, so the day has to leave room for one.
      open = parseTime(policy.otherOpen);
    }
  }
  const duration = effectiveDuration();

  // The morning colour is at 12:00 (a 12 & 16 day, or an Either day not
  // already settled on 11 & 15): before 12:00 only with her 11:00 switch on,
  // and only for something finished by 12:00. Otherwise short work starts at
  // 12:00, so it chains from there rather than from a time it may not use.
  const morningAt12 = !!(colourStarts && (colourPattern === '12-16' || colourPattern === 'either')
    && colourStarts.some((t) => t !== 660 && t !== 900));
  const shortWork = !isFourHourBooking(svc) && !svc.consultationRule;
  if (morningAt12 && shortWork && open < 12 * 60 && !(earlyHour && open + duration <= 12 * 60)) open = 12 * 60;

  const now = new Date();
  const isToday = toLocalISO(now) === dateIso;
  const nowMins = now.getHours() * 60 + now.getMinutes();

  // Consultations are capped per stylist per day (CONSULTATION_DAILY_CAP).
  if (svc.consultationRule) {
    const existing = busyRanges.filter(([s, e]) => (e - s) === CONSULTATION_DURATION).length;
    if (existing >= CONSULTATION_DAILY_CAP) return { slots: [], reason: 'consultation-cap' };
  }
  // A consultation goes only inside an appointment the stylist already has
  // (the salon, 8 December 2026): during a colour there is time to talk, while
  // on a day with nothing booked she would come in for ten minutes. Not in the
  // first half hour of that appointment - the client is being greeted and
  // started - and finished before it ends. book_appointment refuses the rest.
  let consultHosts = null;
  if (svc.consultationRule) {
    consultHosts = (busy || []).filter((b) => !consultIds.has(String(b.service_id)))
      .map((b) => [parseTime(b.start_time), parseTime(b.end_time)]);
    if (!consultHosts.length) return { slots: [], reason: 'consultation-none' };
  }

  // Some services (haircuts/toner/colour touch-ups) only run at two fixed
  // times a day instead of the usual 15-min grid; the 4-hour lightening
  // services have fixed times that vary per stylist and weekday (see
  // getBalayageTimes) rather than a flat list. Fixed times are owner-curated
  // on purpose, so — unlike the dynamic grid below — they're not required to
  // finish before closing: a 15:00 balayage (240min) legitimately runs until
  // 19:00 even though the salon stops taking new arrivals at 17:30.
  // Consultation uses the normal dynamic grid too, but 17:00 caps its latest
  // START time (not "must finish by", as the close time means for the rest).
  // A shorter service on an as-yet-uncoloured day must finish by the split or
  // start after it, so one colour start survives whichever side it lands.
  const splitAt = (policy && policy.otherSplitAt && colourStart == null && !colourHoldOver
                   && !isFourHourBooking(svc) && !freeShortWork)
    ? parseTime(policy.otherSplitAt)
    : null;

  // ...and once one shorter booking exists, every later one must stay on the
  // SAME side of the split.
  //
  // One short booking always leaves a colour start alive — before the split
  // leaves the afternoon colour, after it leaves the morning one. Two on
  // opposite sides leave none, and the day ends up with no four-hour start and
  // several unsellable hours between the two small bookings. So the first
  // booking of the day chooses the side and the rest follow it.
  //
  // Both halves stay sellable, and a colour always survives, whichever way the
  // day happens to go.
  //
  // Consultations don't count — they nest inside other bookings rather than
  // taking a slot of their own. Bridal doesn't either: it is four hours and is
  // counted with the colours.
  const consultationIds = new Set(
    (state.services || []).filter((x) => x.consultationRule).map((x) => String(x.id)),
  );
  let sideLock = null;
  if (splitAt != null) {
    for (const b of otherToday) {
      if (consultationIds.has(String(b.service_id))) continue;
      if (parseTime(b.end_time) <= splitAt) { sideLock = 'early'; break; }
      if (parseTime(b.start_time) >= splitAt) { sideLock = 'late'; break; }
    }
  }

  const staffFixed = getStaffFixedTimes(svc, staff.id, weekday);

  // After an updo, the rest of Hassan's morning is open (the salon, 9 December
  // 2026; book_appointment does the same, 0103). An updo at 11:00 is over at
  // 12:30 and his next fixed time is 13:00, so 12:30 - 13:00 sat empty. Only
  // when an updo is booked that day, the time from its end up to 15:00 works
  // like ordinary short appointments, one after the other with no overlap:
  // 12:30 and 13:30 for an hour's service. His 17:00 stays. Nothing else opens
  // his morning, and updos and bridal never use these times themselves.
  // (Before, this compared the time list by identity, which never matched
  // once the real schedule had loaded, so it never ran.)
  let gapFilled = null;
  const hasFixedTimes = staffScheduleHasPair(staff.id, svc.id) || staffFixed === HASSAN_SLOT_TIMES;
  if (hasFixedTimes && staffFixed && staffFixed.length && !isFourHourBooking(svc)
      && !BRIDAL_CATEGORIES.includes(svc.category) && !svc.consultationRule) {
    const boundary = parseTime(GAP_FILL_BOUNDARY);
    const updoIds = new Set((state.services || [])
      .filter((x) => x.category === 'Special Occasions').map((x) => String(x.id)));
    const updoEnd = (busy || [])
      .filter((bk) => updoIds.has(String(bk.service_id)))
      .map((bk) => parseTime(bk.end_time))
      .filter((e) => e <= boundary)
      .reduce((a, e) => Math.max(a, e), 0);
    if (updoEnd > 0) {
      gapFilled = windowSlots(updoEnd, boundary, duration, open, solidRanges);
      staffFixed.forEach((ft) => {
        const t = parseTime(ft);
        if (t >= boundary) gapFilled.push(t);
      });
      gapFilled.sort((a, b) => a - b);
    }
  }

  // On a policy day the shorter services are shaped by her windows, so build
  // them the same crumb-free way rather than stepping a grid through them.
  let policyWindows = null;
  if (policy && !isFourHourBooking(svc) && !svc.consultationRule) {
    const dayOpen = parseTime(dayHours.open_time);
    // Where the colour edges are: the split that protects an as-yet-unbooked
    // colour start, and the start of every four-hour booking already on the
    // day. Short services stack backwards onto these.
    const packAgainst = new Set();
    if (splitAt != null) packAgainst.add(splitAt);
    limitedToday.forEach((b) => packAgainst.add(parseTime(b.start_time)));

    // Consultations are left out here (0101): they sit inside appointments,
    // so the times run on past them - 15:00, 16:00, 17:00 rather than
    // 15:00 and then 16:55 after a 16:45 consultation. The check at the end
    // still drops a time a consultation would not fit inside.
    policyWindows = splitAt != null
      ? (sideLock === 'late' ? [] : windowSlots(open, splitAt, duration, dayOpen, solidRanges, packAgainst))
        .concat(sideLock === 'early' ? [] : windowSlots(splitAt, close, duration, dayOpen, solidRanges, packAgainst))
      : windowSlots(open, close, duration, dayOpen, solidRanges, packAgainst);

    // Consultations nest inside other bookings rather than occupying the day,
    // so they don't count as "she is in the building anyway".
    const hasShortBookings = otherToday.some((b) => !consultationIds.has(String(b.service_id)));
    policyWindows = withholdLoneCallIn(policyWindows, {
      hasBookings: hasShortBookings,
      duration,
      dayOpen,
      dayClose: close,
      boundaries: packAgainst,
    });
  }

  // A service with its own rows in staff_service_schedule uses those times,
  // whatever its length. Extensions (100-150g) is 240 minutes, so the
  // four-hour test below claimed it and offered the balayage hours - 11:00 and
  // 15:00 - when the schedule says 13:00 and 17:00 and the booking itself
  // refuses anything else. Length is not what decides a service's start times;
  // the schedule rows are, which is the order book_appointment_core uses.
  const scheduledTimes = staffScheduleHasPair(staff.id, svc.id)
    ? getStaffFixedTimes(svc, staff.id, weekday)
    : null;

  const patternColour = !!(colourStarts && isFourHourBooking(svc) && !isBridalService
    && (scheduledTimes || svc.balayageSchedule));
  const candidates = patternColour
    ? colourStarts.filter((t) => t >= open)
    : gapFilled
    ? gapFilled
    : scheduledTimes
    ? scheduledTimes.map(parseTime).filter((t) => t >= open)
    : (svc.balayageSchedule || (isFourHourBooking(svc) && !isBridalService))
    ? getBalayageTimes(staff.id, weekday).map(parseTime).filter((t) => t >= open)
    : policyWindows
      ? policyWindows
      : staffFixed
          ? staffFixed.map(parseTime).filter((t) => t >= open)
          : svc.consultationRule
            ? (() => {
                const arr = [];
                const latest = parseTime(CONSULTATION_LATEST_START);
                for (let t = open; t <= latest; t += 15) {
                  if (consultationTimeAllowed(t)) arr.push(t);
                }
                return arr;
              })()
            : (() => { const arr = []; for (let t = open; t + duration <= close; t += 15) arr.push(t); return arr; })();

  // A stylist with allow_overlap_booking can take a second, non-bridal client
  // at 13:00/17:00 while their own 11:00/15:00 lightening appointment
  // (240min) processes unattended — that specific pairing is exempt from the
  // overlap check below. A consultation can nest inside ANY other booking's
  // block; it just can't share that booking's exact start time (guaranteed by
  // the slot UI itself, since two bookings can't be picked at the same
  // minute).
  const overlapEligible = !!staff.allow_overlap_booking
    && !isFourHourBooking(svc)
    && !BRIDAL_CATEGORIES.includes(svc.category);

  // A four-hour colour at 13:00 finishes at 17:00, and he is at that chair
  // then - so the 17:00 client he usually takes beside his 15:00 colour is
  // not offered (the salon, 5 December 2026; book_appointment refuses it the
  // same way, 0086). Bridal is not a colour and does not count.
  const bridalServiceIds = new Set((state.services || [])
    .filter((x) => BRIDAL_CATEGORIES.includes(x.category)).map((x) => String(x.id)));
  const colourAt13 = (busy || []).some((b) => parseTime(b.start_time) === 13 * 60
    && bookedIsFourHour(b) && !bridalServiceIds.has(String(b.service_id)));

  // Online, Hassan's four-hour colours start at 11:00 or 15:00, never 13:00
  // (the salon, 5 December 2026). His schedule already says so; this keeps it
  // true whatever the schedule rows become. book_appointment refuses it too.
  const noColourAt13 = !!staff.allow_overlap_booking && isFourHourBooking(svc)
    && !BRIDAL_CATEGORIES.includes(svc.category);

  // ...and the pairing works the other way round too (0105): his colour at
  // 11:00 / 15:00 goes in beside a client already booked at 13:00 / 17:00, so a
  // cancelled colour opens again exactly as the day was (10 December: his 11:00
  // on 11 Dec stayed shut because the 13:00 client was still there). Not beside
  // an updo, bridal or consultation, and never beside blocked time.
  const colourBesideClient = !!staff.allow_overlap_booking && duration === BALAYAGE_DURATION
    && !BRIDAL_CATEGORIES.includes(svc.category);
  const pairableClients = (busy || [])
    .filter((b) => !bookedIsFourHour(b) && !bridalServiceIds.has(String(b.service_id))
      && !consultationIds.has(String(b.service_id)))
    .map((b) => [parseTime(b.start_time), parseTime(b.end_time)]);
  const besideClient = (t, s, e) => colourBesideClient && OVERLAP_ANCHORS[t] === s
    && pairableClients.some(([cs, ce]) => cs === s && ce === e)
    && !blockedRanges.some(([bs, be]) => bs === s && be === e);

  // A consultation already booked sits inside the new appointment if it
  // starts 30 minutes or more into it and is over by its end (0101): then it
  // is no obstacle. 10 December: Kani's 16:45 consultation hid her 15:00 colour.
  const bookedConsults = (busy || [])
    .filter((b) => consultationIds.has(String(b.service_id)))
    .map((b) => [parseTime(b.start_time), parseTime(b.end_time)]);
  const nestsInside = (t, s, e) => bookedConsults.some(([cs, ce]) => cs === s && ce === e)
    && s >= t + CONSULTATION_CLEARANCE && e <= t + duration;

  const slots = candidates.filter((t) => {
    if (isToday && t <= nowMins) return false;
    if (consultHosts && !consultHosts.some(([s, e]) => t >= s + CONSULTATION_CLEARANCE && t + duration <= e)) return false;
    if (noColourAt13 && t === 13 * 60) return false;
    if (morningAt12 && shortWork && t < 12 * 60
        && !(earlyHour && t + duration <= 12 * 60)) return false;
    if (freeShortWork && !svc.consultationRule
        && !colourStartSurvives(colourStarts, t, t + duration, solidRanges)) return false;
    if (splitAt != null && t < splitAt && (t + duration) > splitAt) return false;
    return !allRanges.some(([s, e]) => {
      if (!(t < e && (t + duration) > s)) return false; // no overlap, not a conflict anyway
      // A new consultation nests inside any appointment, but not inside
      // another consultation, and not at the minute something starts (0102).
      if (svc.consultationRule && s !== t
          && !bookedConsults.some(([cs, ce]) => cs === s && ce === e)) return false;
      if (nestsInside(t, s, e)) return false; // a consultation already there, inside this one
      if (overlapEligible && (e - s) === BALAYAGE_DURATION && OVERLAP_ANCHORS[s] === t
        && !(t === 17 * 60 && colourAt13)) return false; // exempt pairing
      if (besideClient(t, s, e)) return false; // the same pairing, colour booked second
      return true;
    });
  });

  // Offer her day three times at a time rather than laying the whole thing out
  // at once. Clients pick the first time that suits them, so a long list
  // scatters bookings across the day and leaves holes between them that nothing
  // short enough can ever fill. Three keeps the day packing, and each one taken
  // brings the next into view — nothing is withheld, it just arrives in an
  // order that doesn't strand time.
  //
  // WHICH three matters as much as how many. The three offered are the ones
  // NEAREST to work already booked, not the earliest on the clock.
  //
  // The difference is her afternoon. With a colour at 15:00 and her day open
  // from 11:00, offering 11:00, 12:00, 13:00 means a client takes 11:00, nobody
  // else books, and Kani sits in the salon from 12:00 to 15:00 with nothing to
  // do. Offering 12:00, 13:00, 14:00 packs the work against the colour, so her
  // hours stay together and she comes in later on a quiet day. Same number of
  // bookings, three hours less waiting.
  //
  // With nothing booked there is nothing to pack against, so it falls back to
  // earliest-first, which is what a client expects to see.
  //
  // Colour, bridal and consultations are left alone: the first two have two
  // curated times anyway, and a consultation nests inside other bookings, so
  // it can't strand anything.
  if (policy && slots.length > POLICY_VISIBLE_SLOTS
      && !isFourHourBooking(svc) && !svc.consultationRule) {
    // Gap between this slot and the nearest thing already in the day. Touching
    // it is 0; an empty day leaves every slot equal and the sort stable, so
    // the earliest survive.
    const distanceToWork = (t) => {
      let best = Infinity;
      for (const [bs, be] of solidRanges) {
        const gap = t >= be ? t - be : (bs >= t + duration ? bs - (t + duration) : 0);
        if (gap < best) best = gap;
      }
      return best;
    };
    const chosen = slots
      .map((t) => ({ t, d: distanceToWork(t) }))
      .sort((a, b) => (a.d - b.d) || (a.t - b.t))
      .slice(0, POLICY_VISIBLE_SLOTS)
      .map((x) => x.t)
      .sort((a, b) => a - b);
    return { slots: chosen, reason: null };
  }

  if (slots.length) return { slots, reason: null };

  // A block that swallows the whole working day is time off — a holiday, or
  // the stylist away — not a day that sold out. Distinguished by the block
  // covering business hours end to end, which is exactly what an "all day"
  // block in the Owner Panel writes (00:00–23:59).
  const closedOff = blockedRanges.some(([s, e]) => s <= open && e >= close);
  return { slots, reason: closedOff ? 'unavailable' : 'full' };
}

// ── WHEN THE CHOSEN STYLIST HAS NOTHING THAT DAY ──
// Stylists take holidays separately, so "Hassan is away that week" doesn't
// mean the salon is shut — Kani may well be in. A dead end that only says
// "fully booked" hides that, and the client either gives up or rings to ask.
//
// Two different offers, because there are two different situations. If
// another stylist is free on the very day the client picked, say so and let
// them switch in one tap. If she isn't free that day either, don't go quiet —
// give her soonest opening instead. Silence is what loses the booking.
//
// Returns one entry per other stylist: either sameDay, or the next date they
// can take, or nothing at all if we couldn't find out.
// Who else could do it: free on that day, or else their first free day this
// month. Worked out from the months already loaded (see warmOtherStylists).
function alternativeFor(st, v, dateIso, last) {
  const [bRes, buRes] = v;
  // Claiming a stylist is free when we can't actually tell would send the
  // client somewhere that then turns out to be full. Stay quiet instead.
  if (buRes.error || !buRes.data) return null;
  const blockedBy = {};
  const busyBy = {};
  ((!bRes.error && bRes.data) || [])
    .filter((b) => !b.staff_id || b.staff_id === st.id)
    .forEach((b) => { (blockedBy[b.date] = blockedBy[b.date] || []).push(b); });
  buRes.data.forEach((b) => { (busyBy[b.date] = busyBy[b.date] || []).push(b); });
  const openOn = (d) => computeSlotsFor(d, calendarBusinessHours, blockedBy[d], busyBy[d], st).slots.length > 0;

  if (openOn(dateIso)) return { staff: st, sameDay: true, nextDate: null };
  for (let d = 1; d <= last.getDate(); d++) {
    const cell = new Date(calendarViewYear, calendarViewMonth, d);
    if (cell < today || cell > maxBookableDate) continue;
    const cIso = toLocalISO(cell);
    if (cIso <= dateIso) continue;
    if (openOn(cIso)) return { staff: st, sameDay: false, nextDate: cIso };
  }
  return null;
}
// null = not loaded yet.
function alternativesNow(dateIso) {
  const others = otherStylists();
  if (!others.length) return [];
  const { last, from, to } = monthBoundsForView();
  const out = [];
  for (const st of others) {
    const hit = monthFetches.get([st.id, from, to].join('|'));
    const v = hit && (hit.v || hit.prev);
    if (!v) return null;
    const r = alternativeFor(st, v, dateIso, last);
    if (r) out.push(r);
  }
  return out;
}
async function findAlternatives(dateIso) {
  const others = otherStylists();
  if (!others.length) return [];
  const { from, to } = monthBoundsForView();
  await Promise.all(others.map((st) => monthFetch(st, from, to).p.catch(() => {})));
  return alternativesNow(dateIso) || [];
}

// The earliest day in the month on screen that the chosen stylist can still
// take. Uses the availability already loaded for the calendar, so it's free.
function nextOpeningForCurrentStylist(afterIso) {
  const dates = Object.keys(calendarAvailability)
    .filter((d) => calendarAvailability[d] && d > afterIso)
    .sort();
  return dates[0] || null;
}

function prettyDate(dateIso) {
  return new Date(dateIso + 'T00:00:00').toLocaleDateString(
    lang() === 'no' ? 'nb-NO' : 'en-US',
    { weekday: 'long', month: 'long', day: 'numeric' },
  );
}

function switchToStylist(staffId, dateIso) {
  const st = (state.staffOptions || []).find((x) => x.id === staffId);
  if (!st) return;
  state.staff = st;
  // Keep step 2 honest about who's now selected, so going back doesn't show a
  // different stylist ticked than the one actually being booked.
  document.querySelectorAll('#staffGrid .option-card').forEach((c) => {
    c.classList.toggle('selected', c.dataset.staffId === st.id);
  });
  if (dateIso) state.date = dateIso;
  state.startTime = null;
  document.getElementById('next3').disabled = true;
  calendarAvailability = {};
  calendarReason = {};
  renderCalendar();
  generateSlots();
  loadCalendarAvailability();
}

// ── THE WAITING LIST ──
// A small button under the times (and on a day with none) opens a popup
// (9 December 2026). It asks which dates suit her, whether any stylist is
// fine, and whether she also wants to book a free time just in case:
//
//   * Yes - she picks a time and books as normal, giving her details once on
//     the Details step, and is put on the list after the booking (state.wlPlan,
//     alsoBook). She types nothing twice.
//   * No - she goes to the Details step to give her name, email and phone, and
//     the last button there says "Join the waiting list".
//
// The consent sentence in the popup is sent with the request and stored
// verbatim against her row. Norwegian law treats an unsolicited electronic
// message as marketing needing prior consent; a message she asked for is not
// that - but only if the asking was recorded.
const WL_CONSENT = {
  en: 'By joining, you ask us to email you if a time opens up. You can leave the list at any time.',
  no: 'Ved å melde deg på ber du oss sende deg en e-post hvis en time blir ledig. Du kan melde deg av når som helst.',
};
const wlMulti = () => (state.staffOptions || []).length > 1;
const wlWho = (plan) => {
  const no = lang() === 'no';
  if (plan && plan.anyStaff) return no ? 'hvilken som helst stylist' : 'any stylist';
  return state.staff ? state.staff.name.split(' ')[0] : '';
};
function wlDatesText(plan) {
  if (!plan) return '';
  const no = lang() === 'no';
  return (no ? 'Fra ' : 'From ') + prettyDate(plan.from)
    + (plan.to ? (no ? ' til ' : ' to ') + prettyDate(plan.to) : '');
}

function waitlistOnOffer() {
  if (!state.service || !state.staff) return false;
  // The waiting list stays closed while booking is paused, test link or not.
  if (TEST_PASS) return false;
  // Already chose "book one too": the note above the times says so.
  if (state.wlPlan && state.wlPlan.alsoBook) return false;
  return true;
}
function renderWaitlistOffer(grid, opts) {
  if (!waitlistOnOffer()) return;
  if (document.getElementById('waitlistOffer')) return;
  const no = lang() === 'no';
  const el = document.createElement('div');
  const full = !!(opts && opts.full);
  el.id = 'waitlistOffer';
  el.className = 'waitlist-offer' + (full ? ' is-full' : '');
  // On a day with no times it is the first thing offered, so it says what it does.
  el.innerHTML = full
    ? `<button type="button" class="waitlist-open" id="waitlistOpen">
      <i class="fa-regular fa-bell"></i>
      ${no ? 'Sett deg på ventelisten' : 'Join the waiting list'}
    </button>
    <span class="waitlist-offer-sub">${no ? 'Vi sender deg en e-post hvis en tid blir ledig.' : 'We email you if a time opens up.'}</span>`
    : `<button type="button" class="waitlist-open" id="waitlistOpen">
      <i class="fa-regular fa-bell"></i>
      ${no ? 'Ingen tid som passer? Sett deg på ventelisten' : 'No time that suits you? Join the waiting list'}
    </button>`;
  grid.appendChild(el);
  el.querySelector('#waitlistOpen').addEventListener('click', openWaitlistPopup);
}

function openWaitlistPopup() {
  if (!state.service || !state.staff) return;
  const no = lang() === 'no';
  const plan = state.wlPlan || {};
  const today = toLocalISO(new Date());
  // From today: what she is waiting for is something sooner than she can get now.
  const from0 = plan.from && plan.from >= today ? plan.from : today;
  const who = state.staff.name.split(' ')[0];
  const opener = document.activeElement;
  const wrap = document.createElement('div');
  wrap.className = 'other-booking-modal';
  wrap.innerHTML = `
    <div class="other-booking-box wl-box" role="dialog" aria-modal="true" aria-labelledby="wlpTitle">
      <div class="wl-box-head">
        <span class="other-booking-icon"><i class="fa-regular fa-bell"></i></span>
        <h3 id="wlpTitle">${no ? 'Bli med på ventelisten' : 'Join the waiting list'}</h3>
        <p class="wl-box-what">${escHtml(localName(state.service, 'name'))} ${no ? 'hos' : 'with'} ${escHtml(who)}</p>
      </div>
      <p class="wl-q">${no ? 'Hvilke datoer passer for deg?' : 'Which dates suit you?'}</p>
      <div class="wl-dates">
        <label>${no ? 'Fra' : 'From'}<input type="date" id="wlpFrom" min="${today}" value="${from0}"></label>
        <label>${no ? 'Til (valgfritt)' : 'Until (optional)'}<input type="date" id="wlpTo" min="${today}" value="${plan.to || ''}"></label>
      </div>
      ${wlMulti() ? `<label class="waitlist-chip"><input type="checkbox" id="wlpAny"${plan.anyStaff ? ' checked' : ''}><span>${no ? 'Hvilken som helst stylist passer' : 'Any stylist is fine'}</span></label>` : ''}
      <p class="wl-q">${no ? 'Vil du booke en ledig tid i tillegg, for sikkerhets skyld?' : 'Book a free time as well, just in case?'}</p>
      <div class="wl-choices" role="radiogroup">
        <label class="wl-choice"><input type="radio" name="wlpBook" value="yes"${plan.alsoBook === true ? ' checked' : ''}>
          <span><strong>${no ? 'Ja, book en time også' : 'Yes, book one too'}</strong>
          ${no ? 'Velg en ledig tid nå, så er du sikret en plass. Blir en tid før den ledig, sender vi deg en e-post.' : 'Pick a free time now, so you are sure of a place. If a time before it opens up, we email you.'}</span></label>
        <label class="wl-choice"><input type="radio" name="wlpBook" value="no"${plan.alsoBook === false ? ' checked' : ''}>
          <span><strong>${no ? 'Nei, bare ventelisten' : 'No, just the waiting list'}</strong>
          ${no ? 'Deretter fyller du inn navn, e-post og telefon. Vi sender deg en e-post når en tid blir ledig.' : 'Next you give your name, email and phone. We email you when a time opens up.'}</span></label>
      </div>
      <p class="wl-consent-line">${WL_CONSENT[no ? 'no' : 'en']}</p>
      <p class="wl-error" id="wlpError" hidden></p>
      <div class="other-booking-actions">
        <button type="button" class="wizard-btn wizard-btn-next" id="wlpGo">${no ? 'Fortsett' : 'Continue'}</button>
        <button type="button" class="other-booking-back" id="wlpCancel">${no ? 'Avbryt' : 'Cancel'}</button>
      </div>
    </div>`;
  document.body.appendChild(wrap);
  document.body.classList.add('other-booking-open');
  const focusables = () => Array.from(wrap.querySelectorAll('input, button'));
  (wrap.querySelector('input[name="wlpBook"]:checked') || document.getElementById('wlpGo')).focus();

  const close = () => {
    document.removeEventListener('keydown', onKey, true);
    wrap.remove();
    document.body.classList.remove('other-booking-open');
    if (opener && opener.focus) opener.focus();
  };
  const onKey = (e) => {
    if (e.key === 'Escape') { e.preventDefault(); close(); return; }
    if (e.key !== 'Tab') return;
    // Keep the keyboard inside the popup until it is answered.
    const f = focusables();
    const i = f.indexOf(document.activeElement);
    if (e.shiftKey && i <= 0) { e.preventDefault(); f[f.length - 1].focus(); }
    else if (!e.shiftKey && i === f.length - 1) { e.preventDefault(); f[0].focus(); }
  };
  document.addEventListener('keydown', onKey, true);
  wrap.addEventListener('click', (e) => { if (e.target === wrap) close(); });
  document.getElementById('wlpCancel').addEventListener('click', close);
  document.getElementById('wlpGo').addEventListener('click', () => {
    const err = document.getElementById('wlpError');
    const from = document.getElementById('wlpFrom').value || today;
    const to = document.getElementById('wlpTo').value || null;
    const choice = wrap.querySelector('input[name="wlpBook"]:checked');
    const fail = (msg) => { err.textContent = msg; err.hidden = false; };
    if (from < today) return fail(no ? '«Fra»-datoen har allerede vært.' : 'The "from" date has already passed.');
    if (to && to < from) return fail(no ? '«Til»-datoen er før «Fra»-datoen.' : 'The "until" date is before the "from" date.');
    if (!choice) return fail(no ? 'Velg ja eller nei: vil du booke en time i tillegg?' : 'Choose yes or no: do you want to book a time as well?');
    const any = document.getElementById('wlpAny');
    state.wlPlan = { from, to, anyStaff: !!(any && any.checked), alsoBook: choice.value === 'yes' };
    close();
    if (state.wlPlan.alsoBook) {
      // Back to the times (from the Details step if "Change" was pressed
      // there), with a note saying she joins the list when she books.
      const offer = document.getElementById('waitlistOffer');
      if (offer) offer.remove();
      if (state.waitlist) showPanel('3');
      renderWlPlanNote();
      const note = document.getElementById('wlPlanNote');
      if (note) note.scrollIntoView({ behavior: 'smooth', block: 'center' });
    } else {
      renderWlPlanNote();
      startWaitlist();
    }
  });
}

// On the times step after "Yes, book one too".
function renderWlPlanNote() {
  const note = document.getElementById('wlPlanNote');
  if (!note) return;
  const plan = state.wlPlan;
  if (!plan || !plan.alsoBook) { note.hidden = true; note.innerHTML = ''; return; }
  const no = lang() === 'no';
  note.hidden = false;
  note.innerHTML = `<i class="fa-regular fa-bell" aria-hidden="true"></i>
    <div><strong>${no ? 'Du settes på ventelisten når du booker' : 'You join the waiting list when you book'}</strong>
    <span>${escHtml(wlDatesText(plan))} · ${escHtml(wlWho(plan))}. ${no ? 'Velg en ledig dag og tid - blir en tid før den ledig, sender vi deg en e-post.' : 'Now pick a free day and time - if a time before it opens up, we email you.'}</span>
    <span class="wl-plan-links"><button type="button" data-wl="change">${no ? 'Endre' : 'Change'}</button>
    <button type="button" data-wl="remove">${no ? 'Ikke sett meg på listen' : 'Don\u2019t add me to the list'}</button></span></div>`;
  note.querySelector('[data-wl="change"]').onclick = openWaitlistPopup;
  note.querySelector('[data-wl="remove"]').onclick = () => {
    state.wlPlan = null;
    renderWlPlanNote();
    renderSoonerCard();
    renderWaitlistOffer(document.getElementById('slotGrid'));
  };
}

// "No, just the waiting list": the Details step, in waiting-list mode.
function startWaitlist() {
  state.waitlist = true;
  // A time picked before is not part of a waiting-list request.
  state.startTime = null;
  document.querySelectorAll('#slotGrid .slot-btn.selected').forEach((b) => b.classList.remove('selected'));
  document.getElementById('next3').disabled = true;
  preloadPhoneCheck();
  applyWaitlistMode();
  showPanel('4');
}

// The Details step in either mode: a booking, or joining the waiting list.
// Text that changes with the mode keeps its booking wording in data-base-*,
// and data-en / data-no always hold the current wording, so the language
// switch shows the right one.
function swapCopy(el, alt, on) {
  if (!el) return;
  if (el.dataset.baseEn === undefined) { el.dataset.baseEn = el.dataset.en || ''; el.dataset.baseNo = el.dataset.no || ''; }
  el.dataset.en = on ? alt.en : el.dataset.baseEn;
  el.dataset.no = on ? alt.no : el.dataset.baseNo;
  el.textContent = el.dataset[lang() === 'no' ? 'no' : 'en'];
}
function applyWaitlistMode() {
  const on = !!state.waitlist;
  const no = lang() === 'no';
  const show = (id, yes) => { const el = document.getElementById(id); if (el) el.hidden = !yes; };
  document.body.classList.toggle('is-waitlist', on);
  show('waitlistBanner', on);
  show('waitlistYou', on);
  show('waitlistConsent', on);
  // Offers and Instagram belong to a booking; the waiting list needs neither.
  show('rowEmailOffers', !on);
  show('rowInstagram', !on);
  swapCopy(document.getElementById('detailsTitleA'), { en: 'Join the', no: 'Bli med på' }, on);
  swapCopy(document.getElementById('detailsTitleB'), { en: 'Waiting List', no: 'Ventelisten' }, on);
  swapCopy(document.getElementById('custNotesLabel'), { en: 'Anything else? (optional)', no: 'Noe mer? (valgfritt)' }, on);
  swapCopy(document.getElementById('next4'), { en: 'Join the waiting list', no: 'Sett meg på ventelisten' }, on);
  const notes = document.getElementById('custNotes');
  if (on) {
    if (notes) notes.placeholder = no ? 'For eksempel: helst formiddag, eller bare tirsdager' : 'For example: mornings only, or Tuesdays only';
    if (state.service) {
      const plan = state.wlPlan;
      document.getElementById('waitlistWhat').textContent = localName(state.service, 'name');
      document.getElementById('waitlistWho').textContent = (plan && plan.anyStaff
        ? (no ? 'Hvilken som helst stylist' : 'Any stylist')
        : (no ? 'hos ' : 'with ') + wlWho(plan)) + (plan ? ' · ' + wlDatesText(plan) : '');
    }
  } else {
    applyNotesPlaceholder();
  }
}

async function submitWaitlist() {
  const no = lang() === 'no';
  const plan = state.wlPlan || { from: toLocalISO(new Date()), to: null, anyStaff: false };
  const from = plan.from;
  const to = plan.to;
  const anyStaff = !!plan.anyStaff;
  const btn = document.getElementById('next4');
  checkingDetails = true;
  btn.disabled = true;
  btn.textContent = no ? 'Sender…' : 'Sending…';
  let error = null;
  try {
    ({ error } = await joinWaitlist({
      name: state.name, phone: state.phone, email: state.email,
      serviceId: state.service.id,
      staffId: (state.staff && !anyStaff) ? state.staff.id : null,
      earliest: from, latest: to,
      consentText: WL_CONSENT[no ? 'no' : 'en'],
      // The salon sends no SMS: openings go by email only.
      consentSms: false,
      lang: no ? 'no' : 'en',
      notes: state.notes || null,
    }));
  } catch (e) {
    error = e;
  } finally {
    checkingDetails = false;
    btn.disabled = false;
    applyWaitlistMode();
  }
  if (error) {
    showError((no ? 'Noe gikk galt: ' : 'Something went wrong: ') + (error.message || error));
    return;
  }
  state.waitlistJoinedPlan = { from, to, anyStaff };
  state.waitlistJoined = state.service.id;
  const who = (state.staff && !anyStaff) ? state.staff.name.split(' ')[0] : (no ? 'hvilken som helst stylist' : 'any stylist');
  const fromTxt = from ? prettyDate(from) : '';
  document.getElementById('waitlistDoneWhat').textContent = localName(state.service, 'name')
    + (no ? ' hos ' : ' with ') + who
    + (fromTxt ? (no ? ', fra ' : ', from ') + fromTxt : '')
    + (to ? (no ? ' til ' : ' to ') + prettyDate(to) : '');
  showPanel('waitlist-done');
}

async function renderDeadEndHelp(grid, dateIso, opts) {
  // Everything is worked out first and drawn in one go (9 December 2026: it
  // used to appear piece by piece). The other stylists' months are normally
  // in already; only if not is there a short wait, with a quiet line meanwhile.
  const run = slotsRun;
  let alts = alternativesNow(dateIso);
  if (!alts) {
    const wait = document.createElement('p');
    wait.className = 'slot-checking';
    wait.textContent = lang() === 'no' ? 'Ser etter andre ledige tider…' : 'Looking for other free times…';
    grid.appendChild(wait);
    alts = await findAlternatives(dateIso);
    // Another day was tapped meanwhile: these suggestions belong to this one.
    if (run !== slotsRun) return;
    wait.remove();
  }
  const sameDay = alts.filter((a) => a.sameDay);
  const laterOnly = alts.filter((a) => !a.sameDay && a.nextDate);
  // Suppressed when the caller has already led with it — repeating the same
  // date twice on one screen reads as a bug.
  const nextOpen = (opts && opts.skipNextOpen) ? null : nextOpeningForCurrentStylist(dateIso);

  // Nothing else to suggest: the waiting list on its own, which is the one
  // thing such a day is for.
  if (!sameDay.length && !laterOnly.length && !nextOpen) {
    renderWaitlistOffer(grid, { full: true });
    return;
  }

  const firstName = (st) => st.name.split(' ')[0];
  const no = lang() === 'no';
  const bits = [];
  const buttons = [];

  if (sameDay.length) {
    const names = sameDay.map((a) => escHtml(firstName(a.staff))).join(no ? ' og ' : ' and ');
    bits.push(`<p class="slot-alt-lead">${no
      ? `${names} har ledige tider den dagen.`
      : `${names} ${sameDay.length === 1 ? 'has' : 'have'} free times that day.`}</p>`);
    sameDay.forEach((a) => buttons.push(`<button type="button" class="slot-alt-btn" data-staff="${a.staff.id}">${no
      ? `Bestill hos ${escHtml(firstName(a.staff))}`
      : `Book with ${escHtml(firstName(a.staff))}`}</button>`));
  } else if (laterOnly.length === 1) {
    // One stylist: the date goes in the sentence and the button just says
    // "Book with Kani", so it fits beside the waiting list on a phone.
    const a = laterOnly[0];
    bits.push(`<p class="slot-alt-lead">${no
      ? `Første ledige dag hos ${escHtml(firstName(a.staff))} er ${escHtml(prettyDate(a.nextDate))}.`
      : `${escHtml(firstName(a.staff))}'s first free day is ${escHtml(prettyDate(a.nextDate))}.`}</p>`);
    buttons.push(`<button type="button" class="slot-alt-btn" data-staff="${a.staff.id}" data-date="${a.nextDate}">${no
      ? `Bestill hos ${escHtml(firstName(a.staff))}`
      : `Book with ${escHtml(firstName(a.staff))}`}</button>`);
  } else if (laterOnly.length) {
    // Several: each button carries its own short date.
    const shortDate = (iso) => new Date(iso + 'T00:00:00')
      .toLocaleDateString(no ? 'nb-NO' : 'en-US', { weekday: 'short', day: 'numeric', month: 'short' });
    bits.push(`<p class="slot-alt-lead">${no
      ? 'Andre stylister har ledige dager snart:'
      : 'Other stylists have free days soon:'}</p>`);
    laterOnly.forEach((a) => buttons.push(`<button type="button" class="slot-alt-btn" data-staff="${a.staff.id}" data-date="${a.nextDate}" aria-label="${escHtml(`${firstName(a.staff)} - ${prettyDate(a.nextDate)}`)}">${escHtml(firstName(a.staff))} · ${escHtml(shortDate(a.nextDate))}</button>`));
  }

  // The waiting list sits in the same row: short beside another button, in
  // full when it is the only one.
  if (waitlistOnOffer()) {
    const alone = !buttons.length;
    buttons.push(`<div class="waitlist-offer in-row" id="waitlistOffer"><button type="button" class="waitlist-open" id="waitlistOpen"${alone ? '' : ` aria-label="${no ? 'Sett deg på ventelisten' : 'Join the waiting list'}"`}><i class="fa-regular fa-bell"></i> ${alone
      ? (no ? 'Sett deg på ventelisten' : 'Join the waiting list')
      : (no ? 'Venteliste' : 'Waiting list')}</button></div>`);
  }
  if (buttons.length) bits.push(`<div class="slot-alt-row">${buttons.join('')}</div>`);

  if (nextOpen) {
    const mine = state.staff ? firstName(state.staff) : '';
    bits.push(`<button type="button" class="slot-alt-link" data-staff="${state.staff ? state.staff.id : ''}" data-date="${nextOpen}">${no
      ? `Neste ledige dag hos ${escHtml(mine)}: ${escHtml(prettyDate(nextOpen))}`
      : `Next free day with ${escHtml(mine)}: ${escHtml(prettyDate(nextOpen))}`}</button>`);
  }

  const wrap = document.createElement('div');
  wrap.className = 'slot-alt';
  wrap.innerHTML = bits.join('');
  wrap.querySelectorAll('[data-staff]').forEach((btn) => {
    btn.addEventListener('click', () => switchToStylist(btn.dataset.staff, btn.dataset.date || null));
  });
  const wl = wrap.querySelector('#waitlistOpen');
  if (wl) wl.addEventListener('click', openWaitlistPopup);
  grid.appendChild(wrap);
}

let slotsRun = 0;
let monthRecheck = null; // the background re-check of the month, while it runs
async function generateSlots() {
  const grid = document.getElementById('slotGrid');
  const run = ++slotsRun;
  if (!state.date || !state.staff || !state.service) {
    grid.innerHTML = state.staff && state.service && !state.date
      ? `<p class="slot-pick-day">${lang() === 'no' ? 'Velg en ledig dag for å se tidene.' : 'Pick a free day to see the times.'}</p>`
      : '<p style="text-align:center;color:var(--greige);grid-column:1/-1;">Checking availability…</p>';
    return;
  }

  // The month on screen was fetched for this stylist - the calendar's full
  // days come from it - with the same bookings query the one-day lookup runs,
  // so the day's times are worked out from it at once instead of asking
  // again. It used to count for one minute only: a client who took longer
  // than that to choose then waited on four database calls for every day she
  // tapped. Now the times show at once for ten minutes, and once the month is
  // over a minute old it is checked again behind them; if anything changed,
  // the times are redrawn. The database still checks the time when the
  // booking is made.
  let hours;
  let blocked;
  let busy;
  const m = monthData;
  const age = m ? Date.now() - m.at : Infinity;
  if (m && m.staffId === state.staff.id && state.date >= m.from && state.date <= m.to
      && age < 600000) {
    hours = calendarBusinessHours;
    blocked = m.blocked.filter((b) => b.date === state.date);
    busy = m.busy.filter((b) => b.date === state.date);
    if (age > 60000 && !monthRecheck) {
      const before = m.at;
      monthRecheck = loadCalendarAvailability({ fresh: true }).catch(() => {}).finally(() => {
        monthRecheck = null;
        if (run === slotsRun && monthData && monthData.at !== before
            && state.date && !state.startTime) generateSlots();
      });
    }
  } else if (monthCacheFor(state.staff, state.date)) {
    // This stylist's month is already in (e.g. "Book with Kani" from a full
    // day): no need to ask again.
    const c = monthCacheFor(state.staff, state.date);
    hours = calendarBusinessHours;
    blocked = c.blocked;
    busy = c.busy;
  } else {
    grid.innerHTML = '<p style="text-align:center;color:var(--greige);grid-column:1/-1;">Checking availability…</p>';

  // Each source falls back on its own. They used to share one try/catch, so a
  // failed opening-hours lookup threw away the blocked slots and bookings that
  // HAD come back — and the day would then offer times that were already
  // taken. Opening hours have a real static fallback; the other two don't, so
  // an empty list there means "nothing known", not "nothing booked".
    const [hRes, bRes, buRes] = await Promise.all([
      fetchBusinessHours().catch(() => ({ error: true })),
      fetchBlockedSlots(state.staff.id, state.date).catch(() => ({ error: true })),
      fetchBusySlots(state.staff.id, state.date).catch(() => ({ error: true })),
      loadWorkingDays(state.staff, state.date, state.date),
      loadColourPatterns(),
    ]);
    // Another day or stylist was picked while this was on its way.
    if (run !== slotsRun) return;
    hours = (!hRes.error && hRes.data && hRes.data.length) ? hRes.data : FALLBACK_BUSINESS_HOURS;
    blocked = (!bRes.error && bRes.data) ? bRes.data : [];
    busy = (!buRes.error && buRes.data) ? buRes.data : [];
  }

  const { slots, reason } = computeSlotsFor(state.date, hours, blocked, busy);

  if (reason === 'closed') {
    grid.innerHTML = '<p class="slot-empty" data-en="Closed on this day - please pick another date." data-no="Stengt denne dagen - velg en annen dato.">Closed on this day - please pick another date.</p>';
    return;
  }
  if (reason === 'colour-only-day') {
    const who = state.staff ? state.staff.name.split(' ')[0] : '';
    const no = lang() === 'no';
    // This day isn't sold out — it's reserved. So the useful answer is the
    // soonest day she CAN take this, offered as the headline rather than as a
    // consolation at the bottom of a list of other stylists.
    const next = nextOpeningForCurrentStylist(state.date);
    grid.innerHTML = `<p class="slot-empty">${no
      ? `${who} tar kun lange fargetimer denne dagen.`
      : `${who} only takes long colour appointments on this day.`}</p>`
      // Her name goes on the button. Without it the client cannot tell that
      // this option keeps her with Kani, so the screen reads as one dead end
      // and one alternative rather than as the two real choices it is: wait a
      // day for Kani, or come in on this day with Hassan.
      + (next
        ? `<button type="button" class="slot-alt-primary" id="colourOnlyJump">${no
            ? `Bestill hos <strong>${who}</strong> - første ledige dag er <strong>${prettyDate(next)}</strong>`
            : `Book with <strong>${who}</strong> - her earliest day is <strong>${prettyDate(next)}</strong>`}</button>`
        : '');
    const jump = document.getElementById('colourOnlyJump');
    if (jump) {
      jump.addEventListener('click', () => switchToStylist(state.staff ? state.staff.id : '', next));
    }
    // The nextOpen line is already the headline above, so don't repeat it.
    await renderDeadEndHelp(grid, state.date, { skipNextOpen: true });
    return;
  }
  // The client only needs to know the day is full, not which rule filled it
  // (9 December 2026).
  const fullLine = () => {
    const who = state.staff ? state.staff.name.split(' ')[0] : '';
    return `<p class="slot-empty">${lang() === 'no'
      ? `${escHtml(who)} er fullbooket ${escHtml(prettyDate(state.date))}.`
      : `${escHtml(who)} is fully booked on ${escHtml(prettyDate(state.date))}.`}</p>`;
  };
  if (reason === 'others-full' || reason === 'colour-taken') {
    grid.innerHTML = fullLine();
    await renderDeadEndHelp(grid, state.date);
    return;
  }
  if (reason === 'consultation-cap') {
    grid.innerHTML = '<p class="slot-empty" data-en="This stylist has no more consultation times this day - please try another date." data-no="Denne stylisten har ingen flere konsultasjonstider denne dagen - prøv en annen dato.">This stylist has no more consultation times this day - please try another date.</p>';
    return;
  }
  if (reason === 'consultation-none') {
    const who = state.staff ? state.staff.name.split(' ')[0] : '';
    grid.innerHTML = `<p class="slot-empty">${lang() === 'no'
      ? `En konsultasjon legges inn mens ${who} allerede har en kunde, og ${who} har ingen timer denne dagen ennå. Velg gjerne en annen dato.`
      : `A consultation is fitted in while ${who} is already with a client, and ${who} has nothing booked this day yet. Please pick another date.`}</p>`;
    return;
  }
  if (reason === 'unavailable') {
    const who = state.staff ? state.staff.name.split(' ')[0] : '';
    grid.innerHTML = `<p class="slot-empty">${lang() === 'no'
      ? `${escHtml(who)} jobber ikke ${escHtml(prettyDate(state.date))}.`
      : `${escHtml(who)} isn't working on ${escHtml(prettyDate(state.date))}.`}</p>`;
    await renderDeadEndHelp(grid, state.date);
    return;
  }
  if (!slots.length) {
    grid.innerHTML = fullLine();
    await renderDeadEndHelp(grid, state.date);
    return;
  }

  const noLang = lang() === 'no';
  const heading = `<p class="slot-heading">${noLang
    ? `${slots.length === 1 ? 'Ledig tid' : 'Ledige tider'} ${escHtml(prettyDate(state.date))}`
    : `${slots.length === 1 ? 'Free time on' : 'Free times on'} ${escHtml(prettyDate(state.date))}`}<span>${noLang ? 'Trykk på en tid for å velge den' : 'Tap a time to choose it'}</span></p>`;
  grid.innerHTML = heading + slots.map((t) => `<button type="button" class="slot-btn" data-mins="${t}">${formatTime(t)}</button>`).join('');
  grid.querySelectorAll('.slot-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      grid.querySelectorAll('.slot-btn').forEach((b) => b.classList.remove('selected'));
      btn.classList.add('selected');
      state.startTime = parseInt(btn.dataset.mins, 10);
      document.getElementById('next3').disabled = false;
    });
  });
  // The waiting list is always on offer under the times, not only on a full day
  // (8 December 2026): a client who wants a time that is gone can ask for it.
  renderWaitlistOffer(grid);
}

function toLocalISO(d) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

// ── STEP 5: SUMMARY ──
function renderSummary() {
  const card = document.getElementById('summaryCard');
  const dateLabel = new Date(state.date + 'T00:00:00').toLocaleDateString(lang() === 'no' ? 'nb-NO' : 'en-US', { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' });
  const total = expectedTotal();
  card.innerHTML = `
    <div class="summary-row"><span>Service</span><span>${localName(state.service, 'name')}</span></div>
    <div class="summary-row"><span>Stylist</span><span>${state.staff ? state.staff.name : '-'}</span></div>
    <div class="summary-row"><span>Date</span><span>${dateLabel}</span></div>
    <div class="summary-row"><span>Time</span><span>${formatTime(state.startTime)}</span></div>
    <div class="summary-row"><span>Duration</span><span>${effectiveDuration()} min</span></div>
    <div class="summary-row"><span>Price</span><span>${priceLabel(state.service)}</span></div>
    ${state.addons.map((a) => `
      <div class="summary-row"><span>+ ${lang() === 'no' && a.name_no ? a.name_no : a.name}</span><span>${addonPriceLabel(a)}</span></div>
    `).join('')}
    ${state.addons.length ? `
      <div class="summary-row summary-row-total">
        <span>${lang() === 'no' ? 'Estimert total' : 'Estimated total'}</span>
        <span>${totalLabel(total)}</span>
      </div>` : ''}
    <div class="summary-row"><span>Name</span><span>${state.name}</span></div>
    <div class="summary-row"><span>Email</span><span>${state.email}</span></div>
    <div class="summary-row"><span>Phone</span><span>${state.phone}</span></div>
  `;
  const pending = document.getElementById('summaryPending');
  if (pending) {
    pending.hidden = !needsConfirmation(state.service);
    if (!pending.hidden) pending.innerHTML = pendingNoticeHtml();
  }
  renderSoonerCard();
}

// ── CONFIRM ──
// ── THE CANCELLATION POLICY ──
// Its wording comes from the database rather than being written here, so what
// she reads and what is recorded against her booking can never drift apart.
// If it cannot be loaded, booking is blocked rather than allowed through
// unagreed: a booking with no acceptance is exactly the one that gets disputed.
let termsVersion = null;
const FALLBACK_TERMS = {
  no: 'Avbestilling må skje senest 24 timer før timen. Avbestiller du senere enn dette, '
    + 'eller ikke møter opp, faktureres full pris for behandlingen.',
  en: 'Cancellations must be made at least 24 hours before your appointment. If you cancel '
    + 'later than that, or do not turn up, the full price of the service is charged.',
};

async function loadBookingTerms() {
  const wrap = document.getElementById('termsCheckWrap');
  const textEl = document.getElementById('termsText');
  if (!wrap || !textEl) return;

  const { data, error } = await fetchBookingTerms().catch(() => ({ error: true }));
  const row = (!error && data) ? (Array.isArray(data) ? data[0] : data) : null;
  if (row) {
    termsVersion = row.version;
    textEl.dataset.no = row.text_no;
    textEl.dataset.en = row.text_en;
  } else {
    termsVersion = null;
    textEl.dataset.no = FALLBACK_TERMS.no;
    textEl.dataset.en = FALLBACK_TERMS.en;
  }
  textEl.textContent = textEl.dataset[lang() === 'no' ? 'no' : 'en'];
}

function termsAccepted() {
  const box = document.getElementById('termsAccept');
  return !!(box && box.checked);
}

async function confirmBooking() {
  if (!termsAccepted()) {
    showError(lang() === 'no'
      ? 'Du må godta avbestillingsreglene før du kan booke.'
      : 'Please accept the cancellation policy before booking.');
    const wrap = document.getElementById('termsCheckWrap');
    if (wrap) {
      wrap.classList.add('terms-check-missing');
      wrap.scrollIntoView({ behavior: 'smooth', block: 'center' });
      setTimeout(() => wrap.classList.remove('terms-check-missing'), 2200);
    }
    return;
  }
  const btn = document.getElementById('confirmBtn');
  btn.disabled = true;
  btn.textContent = lang() === 'no' ? 'Bestiller…' : 'Booking…';

  // She already has an appointment coming up: is she sure, and should the
  // other one go? More than one is fine. Never blocks the booking: if the
  // check fails, she books as normal.
  // Came from a waiting-list email and this replaces her later appointment
  // (0106): she has just seen which one, so the general question is not asked.
  // Either way, straight after booking she chooses what to cancel (0108).
  const swapCase = swapApplies();
  const other = swapCase ? 'none' : await askAboutOtherBooking();
  if (other === 'back') {
    btn.disabled = false;
    btn.textContent = lang() === 'no' ? 'Bekreft bestilling' : 'Confirm Booking';
    return;
  }
  state.cancelOther = other === 'replace' ? 'replace' : (swapCase ? 'swap' : false);

  try {
    // Add-ons travel as ids, not as text smuggled into `notes` —
    // book_appointment re-validates each one against the service's offer
    // list, snapshots its name and price onto the booking, and stores the
    // expected total. `notes` goes back to being only what the client typed.
    // Through the private test link the booking goes to book_appointment_test,
    // which marks it TEST; everyone else gets book_appointment (closed while paused).
    const send = TEST_PASS ? (a) => bookAppointmentTest({ pass: TEST_PASS, ...a }) : bookAppointment;
    const { data, error } = await send({
      serviceId: state.service.id,
      staffId: state.staff.id,
      date: state.date,
      startTime: toPgTime(state.startTime),
      name: state.name,
      email: state.email,
      phone: state.phone,
      notes: state.notes,
      addonIds: state.addons.map((a) => a.id),
      termsVersion,
      firstName: state.firstName,
      lastName: state.lastName,
      instagram: state.instagram,
      smsConsent: state.smsConsent,
    });
    if (error) throw error;
    state.lastBooking = data;
    document.getElementById('successRef').textContent = '#' + (data.booking_ref || '').toUpperCase();

    // book_appointment returns the row, so trust its status rather than
    // guessing from the service: anything it left pending needs saying.
    const isPending = data.status === 'pending';
    const notice = document.getElementById('pendingNotice');
    if (notice) {
      notice.hidden = !isPending;
      if (isPending) notice.innerHTML = pendingNoticeHtml();
    }
    const heading = document.querySelector('.wizard-panel[data-panel="success"] .wizard-panel-title');
    const blurb = document.getElementById('successBlurb');
    if (isPending) {
      if (heading) heading.innerHTML = lang() === 'no' ? 'Foresp\u00f8rsel <em>Sendt</em>' : "Request <em>Received</em>";
      if (blurb) blurb.textContent = lang() === 'no'
        ? 'Ta vare på referansen under.'
        : 'Keep the reference below.';
    }
    wireIcsDownload(data);
    // The language the site is in, so every email about this booking comes in
    // it (0078): the confirmation waits for this, then goes at once. Like the
    // offers yes below, never waited for and never allowed to spoil the booking.
    if (data.id) setBookingLanguage(data.id, data.booking_ref, lang()).catch(() => {});
    // Her yes to offers by email, kept with the booking. A failure here must
    // never spoil the booking she has just made, so it is not waited for.
    if (state.emailOffers && data.id) recordEmailOffersConsent(data.id, data.booking_ref).catch(() => {});
    showOtherBookingNote(data);
    const card = document.getElementById('soonerCard');
    // Booking takes her off the waiting list for this service (0100). If she
    // asked to stay on for an earlier time - the popup's "book a time as
    // well", or joining the list first and then booking a free time too - she
    // is put back on straight after, for the days before this appointment.
    const plan = state.wlPlan && state.wlPlan.alsoBook ? state.wlPlan
      : (state.waitlistJoined === state.service.id && state.waitlistJoinedPlan ? state.waitlistJoinedPlan : null);
    const wantsSooner = !plan && !!card && !card.hidden && document.getElementById('soonerToggle').checked;
    renderSoonerDone(plan || wantsSooner ? 'adding' : null);
    showPanel('success');
    // After the booking, never before it: the appointment is what matters.
    if (plan) joinSooner(plan);
    else if (wantsSooner) joinSooner();
  } catch (e) {
    const msg = (e && e.message) || 'Something went wrong confirming your booking.';
    if (/slot|available|blocked/i.test(msg)) {
      showError(msg + ' Please pick another time.');
      showPanel('3');
      generateSlots();
    } else {
      showError(msg);
    }
  } finally {
    btn.disabled = false;
    btn.textContent = lang() === 'no' ? 'Bekreft bestilling' : 'Confirm Booking';
  }
}

// ── WANT IT SOONER? ──
// She can book a time AND wait for an earlier one (9 December 2026). On the
// Confirm step a switch, off unless she turns it on, says so in plain words:
// she keeps this appointment, and if an earlier time with the same stylist
// opens up (any day from today until the day before it) she is emailed and
// chooses whether to swap. Booking that time, the page sees this appointment
// and offers to help her cancel it. Not offered when there is nothing earlier
// to wait for (today or tomorrow), or when she joined the list on this visit.
function soonerWindow() {
  const today = toLocalISO(new Date());
  const d = new Date(state.date + 'T00:00:00');
  d.setDate(d.getDate() - 1);
  return { today, dayBefore: toLocalISO(d) };
}
function soonerCopy() {
  const no = lang() === 'no';
  const who = state.staff ? state.staff.name.split(' ')[0] : '';
  return {
    title: no ? 'Vil du ha en tidligere time? (valgfritt)' : 'Want it sooner? (optional)',
    sub: no
      ? `Du beholder denne timen. Blir en tidligere tid hos ${who} ledig, sender vi deg en e-post, og du velger selv om du vil bytte. Du kan melde deg av når som helst.`
      : `You keep this appointment. If an earlier time with ${who} opens up, we email you and you choose whether to swap. You can stop this at any time.`,
  };
}
// ── SWAPPING FROM A WAITING-LIST EMAIL (0106) ──
// "A time has opened" promises: book it here and we release your old time.
// Its button carries a private code (offer=). With it the page learns which
// later appointment of hers this replaces (same service) and shows it on the
// Confirm step. Straight after booking her other appointments are listed with
// that one ticked, and it is cancelled when she presses Cancel - no fee
// (0108: nothing is cancelled unless she presses it). Without the code (or for
// a service the salon confirms by hand) nothing here happens, and the usual
// "you already have an appointment" question is asked as before.
const swap = { info: null };
if (urlPick.offer) {
  supabase.rpc('waitlist_offer_info', { p_offer: urlPick.offer }).then(({ data, error }) => {
    const row = !error && Array.isArray(data) ? data[0] : null;
    if (row && row.swap_date) { swap.info = row; renderSwapCard(); }
  }, () => {});
}
function swapApplies() {
  const i = swap.info;
  if (!i || !state.service || !state.date || state.startTime == null) return false;
  if (String(state.service.id) !== String(i.offer_service_id) || needsConfirmation(state.service)) return false;
  const chosen = `${state.date} ${toPgTime(state.startTime).slice(0, 5)}`;
  return chosen < `${i.swap_date} ${String(i.swap_start).slice(0, 5)}`;
}
// A service named by the database (always in English) in the page's language.
function serviceNameLocal(name) {
  const s = (state.services || []).find((x) => x.name === name);
  return s ? localName(s, 'name') : (name || '');
}
function swapWhenText() {
  const i = swap.info;
  const no = lang() === 'no';
  const who = i.swap_staff ? `${no ? ' hos' : ' with'} ${i.swap_staff.split(' ')[0]}` : '';
  return `${serviceNameLocal(i.swap_service)}${who}, ${prettyDate(i.swap_date)} ${no ? 'kl.' : 'at'} ${String(i.swap_start).slice(0, 5)}`;
}
function renderSwapCard() {
  const box = document.getElementById('swapCard');
  if (!box) return;
  const on = swapApplies();
  box.hidden = !on;
  if (!on) { box.innerHTML = ''; return; }
  const no = lang() === 'no';
  box.innerHTML = `<i class="fa-solid fa-arrow-right-arrow-left" aria-hidden="true"></i>
    <div><strong>${no ? 'Du har en senere time' : 'You have a later appointment'}</strong>
    <span>${escHtml(swapWhenText())}. ${no
      ? 'Når du har bekreftet, spør vi om du vil avbestille den - uten gebyr. Ingenting avbestilles uten at du sier ja.'
      : 'After you confirm, we ask whether you want to cancel it - with no fee. Nothing is cancelled unless you say yes.'}</span></div>`;
}

function renderSoonerCard() {
  renderSwapCard();
  const card = document.getElementById('soonerCard');
  if (!card) return;
  // Chose "Yes, book one too" in the waiting-list popup: say so instead.
  const plan = state.wlPlan && state.wlPlan.alsoBook ? state.wlPlan : null;
  const planBox = document.getElementById('wlPlanConfirm');
  if (planBox) {
    planBox.hidden = !plan;
    if (plan) {
      const no = lang() === 'no';
      // Only times before this appointment can be offered (0098): if her
      // dates start on or after it, say so now rather than after booking.
      const { dayBefore } = soonerWindow();
      const useless = plan.from > dayBefore;
      planBox.classList.toggle('is-warning', useless);
      planBox.innerHTML = `<i class="fa-regular fa-bell" aria-hidden="true"></i>
        <div><strong>${useless
          ? (no ? 'Ventelisten blir ikke brukt' : 'The waiting list will not be used')
          : (no ? 'Du settes også på ventelisten' : 'You also join the waiting list')}</strong>
        <span>${useless
          ? (no ? `Datoene du valgte (${escHtml(wlDatesText(plan).toLowerCase())}) starter samme dag som eller etter denne timen, så det er ingenting tidligere å vente på.`
                : `The dates you chose (${escHtml(wlDatesText(plan).toLowerCase())}) start on or after this appointment, so there is nothing earlier to wait for.`)
          : `${escHtml(wlDatesText(plan))} · ${escHtml(wlWho(plan))}. ${no ? `Blir en tid før ${escHtml(prettyDate(state.date))} ledig, sender vi deg en e-post. Timen du booker nå står uansett.` : `If a time before ${escHtml(prettyDate(state.date))} opens up, we email you. The appointment you book now stays either way.`}`}</span>
        <span class="wl-plan-links">${useless ? `<button type="button" data-wl="change">${no ? 'Endre datoene' : 'Change the dates'}</button>` : ''}<button type="button" data-wl="remove">${no ? 'Ikke sett meg på listen' : 'Don’t add me to the list'}</button></span></div>`;
      planBox.querySelector('[data-wl="remove"]').onclick = () => { state.wlPlan = null; renderWlPlanNote(); renderSoonerCard(); };
      const ch = planBox.querySelector('[data-wl="change"]');
      if (ch) ch.onclick = () => openWaitlistPopup();
    }
  }
  const { today, dayBefore } = state.date ? soonerWindow() : {};
  const show = !plan && !TEST_PASS && !!state.service && !!state.staff && !!state.date
    && dayBefore > today && state.waitlistJoined !== state.service.id;
  card.hidden = !show;
  if (!show) { document.getElementById('soonerToggle').checked = false; return; }
  const c = soonerCopy();
  document.getElementById('soonerTitle').textContent = c.title;
  document.getElementById('soonerSub').textContent = c.sub;
}
function renderSoonerDone(mode) {
  const box = document.getElementById('soonerDone');
  if (!box) return;
  const no = lang() === 'no';
  const who = state.staff ? state.staff.name.split(' ')[0] : '';
  const bell = '<i class="fa-regular fa-bell" aria-hidden="true"></i>';
  box.hidden = false;
  if (mode === 'adding') {
    box.innerHTML = bell + '<span>' + (no ? 'Setter deg på ventelisten…' : 'Adding you to the waiting list…') + '</span>';
  } else if (mode === 'ok') {
    const any = state.soonerAnyStaff;
    box.innerHTML = bell + '<span>' + (no
      ? `<strong>Du står også på ventelisten.</strong> Blir en tid ${any ? '' : `hos ${escHtml(who)} `}ledig før ${escHtml(prettyDate(state.date))}, sender vi deg en e-post. Timen din står som den er til du eventuelt bytter.`
      : `<strong>You are also on the waiting list.</strong> If a time ${any ? '' : `with ${escHtml(who)} `}opens up before ${escHtml(prettyDate(state.date))}, we will email you. Your appointment stays as it is unless you swap.`) + '</span>';
  } else if (mode === 'nothing-earlier') {
    box.innerHTML = bell + '<span>' + (no
      ? 'Timen din er før datoene du valgte for ventelisten, så det er ingenting tidligere å vente på, og du står ikke på listen.'
      : 'Your appointment is before the dates you chose for the waiting list, so there is nothing earlier to wait for, and you are not on the list.') + '</span>';
  } else if (mode === 'error') {
    box.innerHTML = bell + '<span>' + (no ? 'Vi fikk ikke satt deg på ventelisten. ' : 'We could not add you to the waiting list. ')
      + `<button type="button" class="sooner-retry" id="soonerRetry">${no ? 'Prøv igjen' : 'Try again'}</button></span>`;
    document.getElementById('soonerRetry').onclick = () => joinSooner(state.wlPlan && state.wlPlan.alsoBook ? state.wlPlan : null);
  } else if (mode === 'still') {
    box.innerHTML = bell + '<span>' + (no
      ? 'Du står fortsatt på ventelisten. Blir en tidligere tid ledig, sender vi deg en e-post.'
      : 'You are still on the waiting list. If an earlier time opens up, we will email you.') + '</span>';
  } else {
    box.hidden = true;
    box.innerHTML = '';
  }
}
// plan: the waiting-list popup's answers ("Yes, book one too"); without it,
// the "Want it sooner?" switch. Either way only times before this appointment
// are worth telling her about (and the list only offers those, 0098).
async function joinSooner(plan) {
  const no = lang() === 'no';
  const { today, dayBefore } = soonerWindow();
  const c = soonerCopy();
  const earliest = plan ? plan.from : today;
  const latest = plan && plan.to && plan.to < dayBefore ? plan.to : dayBefore;
  if (earliest > latest) { renderSoonerDone('nothing-earlier'); return; }
  state.soonerAnyStaff = !!(plan && plan.anyStaff);
  renderSoonerDone('adding');
  const { error } = await joinWaitlist({
    name: state.name, phone: state.phone, email: state.email,
    serviceId: state.service.id, staffId: state.soonerAnyStaff ? null : state.staff.id,
    earliest, latest,
    // What she read when she agreed: the popup's sentence, or the switch.
    consentText: plan ? WL_CONSENT[no ? 'no' : 'en'] : c.title + ' ' + c.sub,
    consentSms: false,
    lang: no ? 'no' : 'en',
  }).catch((e) => ({ error: e }));
  if (error) { renderSoonerDone('error'); return; }
  state.waitlistJoined = state.service.id;
  renderSoonerDone('ok');
}

// ── ANOTHER APPOINTMENT ALREADY BOOKED ──
// Before booking, the page asks the database only whether this email AND
// phone number already have an appointment coming up: yes or no, never when
// or for what (has_upcoming_booking, 0069). If yes, she is asked whether she
// is sure. She may keep both - more than one is fine - or book this one and
// cancel another. Then, straight after booking, the page lists her other
// appointments and she ticks which to cancel; they are cancelled there and
// then (0108, the salon's choice: anyone who knows both her email and her
// phone number and has just booked could do the same - accepted).
const IG_LINK = '<a href="https://www.instagram.com/studioserena.hair" target="_blank" rel="noopener noreferrer">@studioserena.hair</a>';
const OTHER_COPY = {
  en: {
    title: 'You already have an appointment with us',
    body: 'Do you want to book this one as well? You are welcome to have more than one. If it replaces another appointment, you choose which one to cancel straight after booking.',
    both: 'Book it and keep both',
    replace: 'Book it, then choose what to cancel',
    replaceHint: 'Nothing is cancelled until you choose.',
    back: 'Go back',
    note: `<strong>Cancelling your other appointment</strong> We have emailed you a link to your appointments. Open it and press Cancel under the other one. No access to your email? Message us on Instagram ${IG_LINK}.`,
    noteFailed: `<strong>Cancelling your other appointment</strong> Use the link in the email you got when you booked it, or message us on Instagram ${IG_LINK} and we will cancel it for you.`,
    loading: 'Finding your other appointments…',
    chooseTitle: 'Do you want to cancel any of your other appointments?',
    chooseSub: 'Your new appointment is booked. Tick the ones you want to cancel - the others stay booked.',
    oneTitle: 'Do you want to cancel your other appointment?',
    oneSub: 'Your new appointment is booked. You also have this one:',
    yesCancel: 'Yes, cancel it',
    noKeep: 'No, keep both',
    doNothing: 'If you leave this page without choosing, all your appointments stay booked.',
    keptOne: '<strong>You keep both appointments.</strong> Nothing was cancelled.',
    pendingWarn: 'Your new time still has to be confirmed by the salon. If you cancel another appointment now and the new one cannot be confirmed, you lose both - you may want to wait for our email first.',
    noFee: 'no fee',
    lateFee: 'less than 24 hours away - the late-cancellation fee applies',
    cancelTicked: 'Cancel the ticked ones',
    keepAll: 'Keep them all',
    keptAll: '<strong>You keep all your appointments.</strong> Nothing was cancelled.',
    tickOne: 'Tick the appointment you want to cancel first.',
    cancelling: 'Cancelling…',
    cancelled: 'Cancelled',
    kept: 'Kept',
    feeIs: (kr) => `late-cancellation fee ${kr} kr`,
    doneEmail: 'You will get an email confirming each cancellation.',
    failedOne: `We could not cancel this one. Use the link in its email, or message us on Instagram ${IG_LINK}.`,
    noneFound: `<strong>No other appointment found</strong> We could not find another appointment with this email and phone number. If you booked it with other details, use the link in its email, or message us on Instagram ${IG_LINK}.`,
  },
  no: {
    title: 'Du har allerede en time hos oss',
    body: 'Vil du bestille denne også? Du kan gjerne ha mer enn én time. Skal den erstatte en annen time, velger du hvilken som skal avbestilles rett etter bestillingen.',
    both: 'Bestill og behold begge',
    replace: 'Bestill, og velg hva som skal avbestilles',
    replaceHint: 'Ingenting avbestilles før du har valgt.',
    back: 'Gå tilbake',
    note: `<strong>Avbestille den andre timen</strong> Vi har sendt deg en lenke til timene dine på e-post. Åpne den og trykk Avbestill under den andre timen. Har du ikke tilgang til e-posten? Send oss en melding på Instagram ${IG_LINK}.`,
    noteFailed: `<strong>Avbestille den andre timen</strong> Bruk lenken i e-posten du fikk da du bestilte den, eller send oss en melding på Instagram ${IG_LINK}, så avbestiller vi for deg.`,
    loading: 'Henter de andre timene dine…',
    chooseTitle: 'Vil du avbestille noen av de andre timene dine?',
    chooseSub: 'Den nye timen din er bestilt. Huk av de du vil avbestille - de andre beholder du.',
    oneTitle: 'Vil du avbestille den andre timen din?',
    oneSub: 'Den nye timen din er bestilt. Du har også denne:',
    yesCancel: 'Ja, avbestill den',
    noKeep: 'Nei, behold begge',
    doNothing: 'Går du fra siden uten å velge, beholder du alle timene dine.',
    keptOne: '<strong>Du beholder begge timene.</strong> Ingenting ble avbestilt.',
    pendingWarn: 'Den nye timen din må fortsatt bekreftes av salongen. Avbestiller du en annen time nå og den nye ikke kan bekreftes, mister du begge - det kan være lurt å vente på e-posten vår først.',
    noFee: 'uten gebyr',
    lateFee: 'mindre enn 24 timer til - gebyret for sen avbestilling gjelder',
    cancelTicked: 'Avbestill de avhukede',
    keepAll: 'Behold alle',
    keptAll: '<strong>Du beholder alle timene dine.</strong> Ingenting ble avbestilt.',
    tickOne: 'Huk av timen du vil avbestille først.',
    cancelling: 'Avbestiller…',
    cancelled: 'Avbestilt',
    kept: 'Beholdt',
    feeIs: (kr) => `gebyr for sen avbestilling ${kr} kr`,
    doneEmail: 'Du får en e-post som bekrefter hver avbestilling.',
    failedOne: `Vi fikk ikke avbestilt denne. Bruk lenken i e-posten for timen, eller send oss en melding på Instagram ${IG_LINK}.`,
    noneFound: `<strong>Fant ingen annen time</strong> Vi fant ingen annen time med denne e-postadressen og dette telefonnummeret. Har du bestilt den med andre opplysninger, bruk lenken i e-posten for timen, eller send oss en melding på Instagram ${IG_LINK}.`,
  },
};

/** 'none' (no other appointment, or the check did not answer), 'both',
 *  'replace' or 'back'. */
async function askAboutOtherBooking() {
  let has = false;
  try {
    const res = await Promise.race([
      hasUpcomingBooking(state.email, state.phone),
      new Promise((resolve) => setTimeout(() => resolve({ data: false }), 5000)),
    ]);
    has = !res.error && res.data === true;
  } catch (e) { has = false; }
  if (!has) return 'none';

  const c = OTHER_COPY[lang() === 'no' ? 'no' : 'en'];
  const opener = document.activeElement;
  const wrap = document.createElement('div');
  wrap.className = 'other-booking-modal';
  wrap.innerHTML = `
    <div class="other-booking-box" role="dialog" aria-modal="true" aria-labelledby="otherBookingTitle" aria-describedby="otherBookingBody">
      <span class="other-booking-icon"><i class="fa-regular fa-calendar-check"></i></span>
      <h3 id="otherBookingTitle">${c.title}</h3>
      <p id="otherBookingBody">${c.body}</p>
      <div class="other-booking-actions">
        <button type="button" class="wizard-btn wizard-btn-next" data-other="both">${c.both}</button>
        <button type="button" class="wizard-btn wizard-btn-back" data-other="replace">${c.replace}</button>
        <span class="other-booking-hint">${c.replaceHint}</span>
        <button type="button" class="other-booking-back" data-other="back">${c.back}</button>
      </div>
    </div>`;
  document.body.appendChild(wrap);
  document.body.classList.add('other-booking-open');
  const buttons = Array.from(wrap.querySelectorAll('button'));
  buttons[0].focus();

  return new Promise((resolve) => {
    const close = (answer) => {
      document.removeEventListener('keydown', onKey, true);
      wrap.remove();
      document.body.classList.remove('other-booking-open');
      if (opener && opener.focus) opener.focus();
      resolve(answer);
    };
    const onKey = (e) => {
      if (e.key === 'Escape') { e.preventDefault(); close('back'); return; }
      if (e.key !== 'Tab') return;
      // Keep the keyboard inside the question until it is answered.
      const i = buttons.indexOf(document.activeElement);
      const next = e.shiftKey ? (i <= 0 ? buttons.length - 1 : i - 1) : (i === buttons.length - 1 ? 0 : i + 1);
      e.preventDefault();
      buttons[next].focus();
    };
    document.addEventListener('keydown', onKey, true);
    wrap.addEventListener('click', (e) => {
      if (e.target === wrap) { close('back'); return; }
      const b = e.target.closest('[data-other]');
      if (b) close(b.dataset.other);
    });
  });
}

// ── HER OTHER APPOINTMENTS, RIGHT AFTER BOOKING (0108) ──
// She chose "Book this one, cancel another", or came from a waiting-list
// email: the success page lists her other appointments still to come (same
// email AND phone number - my_other_appointments, only for whoever has just
// made this booking) and she ticks the ones to cancel. Each one is really
// cancelled there and then, by the same rules as the Cancel button in her
// email (cancel_my_other_appointment), and the page says which are done - the
// "cancelled" email she gets is then true. The one a waiting-list email
// replaces is ticked already and goes with no fee (waitlist_swap), as the email
// promised. Nothing is cancelled unless she presses Cancel. If her list cannot
// be fetched, she is emailed her links instead, as before.
async function showOtherBookingNote(booking) {
  const old = document.getElementById('otherBookingNote');
  if (old) old.remove();
  const mode = state.cancelOther;
  state.cancelOther = false;
  if (!mode || !booking || !booking.id) return;
  const ref = document.getElementById('successRef');
  if (!ref) return;
  const no = lang() === 'no';
  const c = OTHER_COPY[no ? 'no' : 'en'];
  const note = document.createElement('div');
  note.id = 'otherBookingNote';
  note.className = 'notice-pending other-booking-note other-chooser';
  note.innerHTML = `<p aria-live="polite">${c.loading}</p>`;
  ref.insertAdjacentElement('afterend', note);

  const { data, error } = await supabase.rpc('my_other_appointments', {
    p_booking_id: booking.id, p_booking_ref: booking.booking_ref,
  }).then((r) => r, (e) => ({ error: e }));
  const rows = !error && Array.isArray(data) ? data.map((r) => ({ ...r })) : [];
  const hhmm = (t) => String(t || '').slice(0, 5);

  // The appointment the waiting-list email replaces: ticked, no fee.
  const info = mode === 'swap' ? swap.info : null;
  if (info) {
    let hit = rows.find((r) => r.appt_date === info.swap_date && hhmm(r.appt_start) === hhmm(info.swap_start));
    if (!hit) {
      hit = { id: null, appt_date: info.swap_date, appt_start: info.swap_start,
              service_name: info.swap_service, staff_name: info.swap_staff, late: false };
      rows.push(hit);
      rows.sort((a, b) => `${a.appt_date} ${hhmm(a.appt_start)}`.localeCompare(`${b.appt_date} ${hhmm(b.appt_start)}`));
    }
    hit.swap = true;
    hit.tick = true;
  }

  if (!rows.length) {
    if (error && mode === 'replace') {
      // The list could not be fetched: email her the links, as before.
      note.innerHTML = `<p>${c.note}</p>`;
      const res = await requestBookingLinks(state.email, lang()).catch(() => ({ error: {} }));
      if (res.error) note.innerHTML = `<p>${c.noteFailed}</p>`;
    } else if (mode === 'replace') {
      note.innerHTML = `<p>${c.noneFound}</p>`;
    } else {
      note.remove();
    }
    return;
  }
  const pending = booking.status === 'pending';
  // Just one other appointment: a plain yes or no, no boxes to tick.
  const single = rows.length === 1;

  const when = (r) => `${escHtml(serviceNameLocal(r.service_name))}${r.staff_name ? `${no ? ' hos' : ' with'} ${escHtml(String(r.staff_name).split(' ')[0])}` : ''}, ${escHtml(prettyDate(r.appt_date))} ${no ? 'kl.' : 'at'} ${hhmm(r.appt_start)}`;
  const tag = (r) => r.swap ? ` <em class="other-tag">(${c.noFee})</em>`
    : r.late ? ` <em class="other-tag is-late">(${c.lateFee})</em>` : '';
  note.innerHTML = `<p><strong>${single ? c.oneTitle : c.chooseTitle}</strong>${single ? c.oneSub : c.chooseSub}</p>
    ${pending ? `<p class="other-pending-warn">${c.pendingWarn}</p>` : ''}
    <ul class="other-list">${rows.map((r, i) => single
      ? `<li data-i="${i}" class="is-one"><i class="fa-regular fa-calendar" aria-hidden="true"></i><span>${when(r)}${tag(r)}</span></li>`
      : `<li data-i="${i}"><label><input type="checkbox" data-i="${i}"${r.tick ? ' checked' : ''}><span>${when(r)}${tag(r)}</span></label></li>`).join('')}</ul>
    <div class="other-actions">
      <button type="button" class="wizard-btn wizard-btn-next" data-act="cancel">${single ? c.yesCancel : c.cancelTicked}</button>
      <button type="button" class="wizard-btn wizard-btn-back" data-act="keep">${single ? c.noKeep : c.keepAll}</button>
    </div>
    <p class="other-donothing">${c.doNothing}</p>
    <p class="other-result" aria-live="polite"></p>`;
  const result = note.querySelector('.other-result');
  const actions = note.querySelector('.other-actions');

  note.querySelector('[data-act="keep"]').onclick = () => { note.innerHTML = `<p>${single ? c.keptOne : c.keptAll}</p>`; };
  note.querySelector('[data-act="cancel"]').onclick = async () => {
    const ticked = single ? [0] : rows.map((r, i) => i).filter((i) => note.querySelector(`input[data-i="${i}"]`).checked);
    if (!ticked.length) { result.textContent = c.tickOne; return; }
    result.textContent = c.cancelling;
    actions.querySelectorAll('button').forEach((b) => { b.disabled = true; });
    note.querySelectorAll('.other-list input').forEach((b) => { b.disabled = true; });
    // The waiting-list one first, so it is still the one the email meant.
    ticked.sort((a, b) => (rows[b].swap ? 1 : 0) - (rows[a].swap ? 1 : 0));
    let anyDone = false;
    let anyFailed = false;
    for (const i of ticked) {
      const r = rows[i];
      const li = note.querySelector(`li[data-i="${i}"]`);
      const out = await cancelOtherAppointment(booking, r);
      if (out.ok) {
        anyDone = true;
        li.className = 'is-cancelled';
        li.innerHTML = `<i class="fa-solid fa-check" aria-hidden="true"></i><span><b>${c.cancelled}:</b> ${when(r)}${
          out.fee ? ` <em class="other-tag is-late">(${c.feeIs(Math.round(out.fee))})</em>` : r.swap ? ` <em class="other-tag">(${c.noFee})</em>` : ''}</span>`;
      } else {
        anyFailed = true;
        li.className = 'is-failed';
        li.innerHTML = `<i class="fa-solid fa-xmark" aria-hidden="true"></i><span>${when(r)}<br>${c.failedOne}</span>`;
      }
    }
    // What she left unticked stays booked: say so plainly.
    rows.forEach((r, i) => {
      if (ticked.includes(i)) return;
      const li = note.querySelector(`li[data-i="${i}"]`);
      li.className = 'is-kept';
      li.innerHTML = `<i class="fa-regular fa-calendar-check" aria-hidden="true"></i><span><b>${c.kept}:</b> ${when(r)}</span>`;
    });
    actions.remove();
    const dn = note.querySelector('.other-donothing');
    if (dn) dn.remove();
    result.innerHTML = anyDone ? c.doneEmail : (anyFailed ? '' : c.keptAll);
  };
}

/** Cancel one of her other appointments. The one a waiting-list email
 *  replaces goes through waitlist_swap (no fee, as promised); if that cannot
 *  be done, or for any other, the usual rules apply. */
async function cancelOtherAppointment(booking, r) {
  if (r.swap && urlPick.offer) {
    const res = await supabase.rpc('waitlist_swap', {
      p_offer: urlPick.offer, p_booking_id: booking.id, p_booking_ref: booking.booking_ref,
    }).then((x) => x, (e) => ({ error: e }));
    const row = !res.error && Array.isArray(res.data) ? res.data[0] : null;
    if (row && row.swapped) { swap.info = null; return { ok: true }; }
  }
  if (!r.id) return { ok: false };
  const res = await supabase.rpc('cancel_my_other_appointment', {
    p_booking_id: booking.id, p_booking_ref: booking.booking_ref, p_other_id: r.id,
  }).then((x) => x, (e) => ({ error: e }));
  if (res.error) return { ok: false };
  const row = Array.isArray(res.data) ? res.data[0] : null;
  return { ok: true, fee: row && row.cancellation_fee ? Number(row.cancellation_fee) : null };
}

function wireIcsDownload(booking) {
  const link = document.getElementById('icsDownload');
  const start = new Date(`${booking.date}T${booking.start_time}`);
  const end = new Date(`${booking.date}T${booking.end_time}`);
  const fmt = (d) => d.toISOString().replace(/[-:]/g, '').split('.')[0] + 'Z';
  const ics = [
    'BEGIN:VCALENDAR', 'VERSION:2.0', 'BEGIN:VEVENT',
    `UID:${booking.id}@studioserena.no`,
    `DTSTART:${fmt(start)}`, `DTEND:${fmt(end)}`,
    `SUMMARY:Studio Serena - ${localName(state.service, 'name')}`,
    'LOCATION:Torshovgata 5H, 0476 Oslo',
    `DESCRIPTION:Booking reference ${booking.booking_ref}`,
    'END:VEVENT', 'END:VCALENDAR',
  ].join('\r\n');
  const blob = new Blob([ics], { type: 'text/calendar' });
  link.href = URL.createObjectURL(blob);
  link.download = 'studio-serena-appointment.ics';
}

// ── STICKY CONFIRM BAR (step 1) ──
// Choosing a service near the top of a twenty-card list used to mean
// scrolling the whole way down to find Next. This mirrors that button at the
// bottom of the screen the moment something is selected, showing what's
// selected and what it comes to, and hides itself whenever the real Next is
// already on screen so the client never sees two of them.
const stickyBar = document.getElementById('wizardSticky');
const stickyNextBtn = document.getElementById('stickyNext');
const stickyExternalLink = document.getElementById('stickyExternal');
let next1OnScreen = false;

function updateStickyBar() {
  if (!stickyBar) return;
  const panel1 = document.querySelector('.wizard-panel[data-panel="1"]');
  const onStep1 = panel1 && panel1.classList.contains('active');
  const svc = state.service;

  if (!onStep1 || !svc || next1OnScreen) {
    stickyBar.hidden = true;
    document.body.classList.remove('has-sticky-bar');
    return;
  }

  document.getElementById('stickyName').textContent = localName(svc, 'name');

  // An externally booked service can't go forward in the wizard, so the bar
  // carries the hand-off link instead of a dead Continue button.
  const handoff = handoffFor(svc);
  if (handoff) {
    document.getElementById('stickyMeta').textContent = svc.external_booking_url
      ? (lang() === 'no' ? 'Bestilles på Instagram' : 'Booked on Instagram')
      : (lang() === 'no' ? 'Extensions bestilles på Instagram' : 'Extensions are booked on Instagram');
    stickyNextBtn.hidden = true;
    stickyExternalLink.hidden = false;
    stickyExternalLink.href = handoff.external_booking_url;
    stickyExternalLink.textContent = externalLabel(handoff);
  } else {
    const total = expectedTotal();
    const parts = [`${effectiveDuration()} min`, totalLabel(total)];
    if (state.addons.length) {
      parts.push(state.addons.length === 1
        ? (lang() === 'no' ? '1 tillegg' : '1 add-on')
        : `${state.addons.length} ${lang() === 'no' ? 'tillegg' : 'add-ons'}`);
    }
    document.getElementById('stickyMeta').textContent = parts.join(' · ');
    stickyNextBtn.disabled = false;
    stickyNextBtn.hidden = false;
    stickyExternalLink.hidden = true;
  }

  stickyBar.hidden = false;
  document.body.classList.add('has-sticky-bar');
}

if (stickyNextBtn) {
  // Defers to the real button so there is only ever one path forward.
  stickyNextBtn.addEventListener('click', () => document.getElementById('next1').click());
}

// Watching the real Next button is what keeps the two from ever both showing.
if (window.IntersectionObserver) {
  const next1El = document.getElementById('next1');
  if (next1El) {
    new IntersectionObserver((entries) => {
      next1OnScreen = entries[0].isIntersecting;
      updateStickyBar();
    }, { threshold: 0.5 }).observe(next1El);
  }
}

// ── WIRING ──
document.getElementById('next1').addEventListener('click', () => { showPanel('2'); loadStaffForService(); });
document.getElementById('next2').addEventListener('click', () => {
  showPanel('3');
  // The phone-number rules load while she looks at the calendar, so the
  // details step never waits on them.
  preloadPhoneCheck();
  // Add-ons can change the duration, so any slot chosen earlier has to be
  // re-validated against the current length rather than trusted — and so does
  // the whole month's availability, since a longer appointment fits fewer
  // days. allowAutoAdvance only here: arriving at the step is the one moment
  // where skipping a sold-out month is helpful rather than disorienting.
  loadCalendarAvailability({ allowAutoAdvance: true });
  // With no day picked yet this says "Pick a free day to see the times".
  generateSlots();
});
document.getElementById('next3').addEventListener('click', () => {
  // The phone rules are fetched while she types her name, not when she presses Next.
  preloadPhoneCheck();
  // A time was picked: this is a booking, not the waiting list.
  state.waitlist = false;
  applyWaitlistMode();
  showPanel('4');
});
document.getElementById('wlChange').addEventListener('click', openWaitlistPopup);
document.getElementById('wlBackToTimes').addEventListener('click', () => {
  state.waitlist = false;
  state.wlPlan = null;
  applyWaitlistMode();
  showPanel('3');
});

// A message under a field goes as soon as she starts correcting it.
['custPhone', 'custEmail'].forEach((id) => {
  const el = document.getElementById(id);
  if (el) el.addEventListener('input', () => fieldHint(el, null));
});
// Addresses she kept after a "did you mean", so she is asked only once.
const keptEmails = new Set();
let checkingDetails = false;
document.getElementById('next4').addEventListener('click', async function onDetailsNext() {
  if (checkingDetails) return;
  // Two name fields rather than one. A single box collects "Ada", "ada n" and
  // "Ada Nordmann Hansen" from the same person on different visits, and the
  // history search then shows her as three clients.
  const firstName = document.getElementById('custFirstName').value.trim();
  const lastName = document.getElementById('custLastName').value.trim();
  const name = [firstName, lastName].filter(Boolean).join(' ');
  let email = document.getElementById('custEmail').value.trim();
  let phone = document.getElementById('custPhone').value.trim();
  const notes = document.getElementById('custNotes').value.trim();
  // Optional, and stored bare: @ and a pasted profile URL are both stripped
  // server-side, so she can type it however she has it to hand.
  const instagram = (document.getElementById('custInstagram') || {}).value?.trim() || '';
  // The salon sends no texts, so nobody is asked to agree to any. Offers and
  // events go by email, and only to someone who ticked the box for them.
  const smsConsent = false;
  const emailOffers = !!(document.getElementById('custEmailOffers') || {}).checked;

  if (!firstName || !lastName) { showError('Please give both your first and last name.'); return; }
  if (!email || !phone) { showError('Please fill in your email and phone.'); return; }
  clearError();

  // A real mobile number and a real email address (js/contact-check.js).
  // The database refuses anything else too; this says what is wrong, under
  // the field. The phone is saved in one form, +4791234567.
  const next4 = document.getElementById('next4');
  const label = next4.innerHTML;
  checkingDetails = true;
  next4.disabled = true;
  next4.textContent = lang() === 'no' ? 'Sjekker…' : 'Checking…';
  let checked = null;
  try {
    checked = await checkContactFields({
      phoneInput: document.getElementById('custPhone'),
      emailInput: document.getElementById('custEmail'),
      lang: lang(),
      confirmed: keptEmails,
      retry: () => onDetailsNext(),
    });
  } finally {
    checkingDetails = false;
    next4.disabled = false;
    next4.innerHTML = label;
  }
  if (!checked) return;
  phone = checked.phone;
  email = checked.email;

  // Kept in step with the two fields so anything still reading the old single
  // input, including the summary, sees the same full name.
  const hidden = document.getElementById('custName');
  if (hidden) hidden.value = name;

  state.name = name; state.email = email; state.phone = phone; state.notes = notes;
  state.firstName = firstName; state.lastName = lastName; state.instagram = instagram;
  state.smsConsent = smsConsent;
  state.emailOffers = emailOffers;

  // Joining the waiting list ends here: no summary, no booking.
  if (state.waitlist) { submitWaitlist(); return; }

  // A gated client is told here, not at the last step. She has given her phone
  // number, which is the first moment we can know — and being turned away after
  // filling in everything is a worse experience than being turned away now.
  // A failed lookup lets her through: the RPC is the real gate, and the salon
  // would rather take a booking it can cancel than turn away a good client
  // because a network call failed.
  checkClientMustCall({ phone, serviceId: state.service.id })
    .then(({ data, error }) => {
      if (error || !data) return;
      showMustCallNotice();
    })
    .catch(() => {});

  renderSummary();
  showPanel('5');
});

// Deliberately warm, and it never says why. She may well be a good client who
// had a bad month, and the salon is asking her to ring — not accusing her.
function showMustCallNotice() {
  const card = document.getElementById('summaryCard');
  const btn = document.getElementById('confirmBtn');
  if (btn) btn.disabled = true;
  const wrap = document.getElementById('termsCheckWrap');
  if (wrap) wrap.hidden = true;
  if (!card) return;
  const no = lang() === 'no';
  card.insertAdjacentHTML('beforebegin', `
    <div class="notice-pending" id="mustCallNotice">
      <strong>${no ? 'Denne timen booker vi sammen med deg' : 'Let us book this one with you'}</strong>
      <p>${no
        ? 'Denne behandlingen tar flere timer, så vi setter den opp direkte med deg. Send oss en WhatsApp-melding på '
          + '<a href="https://wa.me/4745397631" target="_blank" rel="noopener noreferrer">+47 45 39 76 31</a>, så finner vi en tid som passer.'
        : 'This treatment takes several hours, so we arrange it with you directly. Send us a WhatsApp message on '
          + '<a href="https://wa.me/4745397631" target="_blank" rel="noopener noreferrer">+47 45 39 76 31</a> and we will find a time that suits you.'}</p>
    </div>`);
}
document.getElementById('confirmBtn').addEventListener('click', confirmBooking);
document.querySelectorAll('[data-back]').forEach((btn) => {
  btn.addEventListener('click', () => showPanel(btn.dataset.back));
});
document.querySelectorAll('.wizard-step-dot').forEach((dot) => {
  dot.addEventListener('click', () => {
    if (dot.classList.contains('done')) showPanel(dot.dataset.step);
  });
});

function applyNotesPlaceholder() {
  const notes = document.getElementById('custNotes');
  if (!notes) return;
  const val = notes.dataset[lang() === 'no' ? 'placeholderNo' : 'placeholderEn'];
  if (val) notes.placeholder = val;
}
document.addEventListener('lang:changed', () => {
  const t = document.getElementById('termsText');
  if (t && t.dataset.no) t.textContent = t.dataset[lang() === 'no' ? 'no' : 'en'];
  if (state.services.length) {
    // renderServices() rebuilds every card, so the .selected / .active
    // classes go with it. State survives, so put the highlighting back
    // rather than letting the two disagree.
    const keptService = state.service;
    const keptAddons = state.addons.slice();
    renderServices();
    if (keptService) {
      selectService(keptService); // clears state.addons as part of a fresh pick
      keptAddons.forEach((a) => {
        const chip = document.querySelector(`.combo-chip[data-service-id="${keptService.id}"][data-addon-id="${a.id}"]`);
        if (!chip) return;
        chip.classList.add('active');
        state.addons.push(a);
      });
      renderExternalNotice(keptService);
      updateNext1(keptService);
    }
  }
  renderCalendar();
  applyNotesPlaceholder();
  renderBridalTimeNote();
  applyWaitlistMode();
  renderSoonerCard();
  renderWlPlanNote();
});
applyNotesPlaceholder();

// Online booking is paused (1 October 2026). The switch, ONLINE_BOOKING_PAUSED,
// is in js/booking-start.js, with how to reopen.

// ── PRIVATE TEST LINK (migration 0064) ──
// book.html?test=<secret> opens the booking steps while booking is paused, for
// the owner to try everything. The database checks the secret on every
// booking, so nothing in this code gives it away. It is kept for this tab only
// and taken out of the address bar, so a screenshot or a shared link does not
// carry it.
const TEST_PASS = (() => {
  const fromUrl = new URLSearchParams(location.search).get('test');
  if (fromUrl) {
    sessionStorage.setItem('ss_test_pass', fromUrl);
    const u = new URL(location.href);
    u.searchParams.delete('test');
    history.replaceState(null, '', u.pathname + u.search + u.hash);
  }
  return fromUrl || sessionStorage.getItem('ss_test_pass') || '';
})();

function showPausedPanel() {
  // Not showPanel(): that scrolls to the wizard, which on arrival just hides
  // the page heading above it.
  document.getElementById('wizardSteps').style.display = 'none';
  document.querySelector('.wizard-panel[data-panel="paused"]').classList.add('active');
}
function startWizard() {
  initDateInput();
  loadBookingTerms();
  loadServices();
  showPanel('1');
}

// The test banner says what this is, and clears the test bookings when done.
function showTestBanner() {
  const bar = document.createElement('div');
  bar.className = 'test-mode-banner';
  bar.innerHTML = `
    <div><strong><i class="fa-solid fa-flask"></i> Test mode</strong>
      Bookings made here are marked TEST, stay off the Hano list, and only work through your private link.</div>
    <button type="button" id="testClear"><i class="fa-solid fa-trash-can"></i> Delete all test bookings</button>
    <span id="testClearMsg"></span>`;
  const steps = document.getElementById('wizardSteps');
  steps.parentNode.insertBefore(bar, steps);
  document.getElementById('testClear').addEventListener('click', async () => {
    if (!confirm('Delete every test booking? Real bookings are never touched.')) return;
    const msg = document.getElementById('testClearMsg');
    msg.textContent = 'Deleting…';
    const { data, error } = await clearTestBookings({ pass: TEST_PASS });
    msg.textContent = error ? 'Could not delete: ' + error.message : `${data || 0} test booking${data === 1 ? '' : 's'} deleted.`;
  });
}

if (TEST_PASS) {
  // The services start loading while the link is checked, not after.
  requestCatalogue();
  // Started by js/booking-start.js alongside the services; this is that request.
  requestTestCheck(TEST_PASS).then(({ data: ok }) => {
    if (ok === true) { showTestBanner(); startWizard(); return; }
    sessionStorage.removeItem('ss_test_pass');
    if (ONLINE_BOOKING_PAUSED) showPausedPanel(); else startWizard();
  });
} else if (ONLINE_BOOKING_PAUSED) {
  showPausedPanel();
} else {
  startWizard();
}
