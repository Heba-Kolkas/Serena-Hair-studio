// hano-sync - talks to Hano's API (api.bestille.no/v2, EG) so appointments
// booked in our system can reach Hano without anyone typing them in.
//
// Actions:
//   tick    - the sync (0110): puts confirmed appointments into Hano, moves,
//             replaces or deletes them so Hano matches our system. Run by the
//             database right after a booking changes and every 5 minutes.
//   compare - read-only: our next 21 days next to Hano's.
//   check   - read-only: Hano's stylists, services, hours.
//   probe   - read-only: how Hano answers the customer calls.
// Client names are never returned.
//
// Called like hano-mail: with the x-outbox-key the message outbox uses.
// Secrets: HANO_API_KEY (from EG, added by the salon), OUTBOX_SECRET.

const HANO = 'https://api.bestille.no/v2';
const HANO_API_KEY = (Deno.env.get('HANO_API_KEY') ?? '').trim();
const OUTBOX_SECRET = Deno.env.get('OUTBOX_SECRET');

function timingSafeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

// Which form of the Authorization header Hano wants is not written down;
// the check tries the plain key first and remembers what worked.
let authForm: string | null = null;
const AUTH_FORMS: Record<string, (k: string) => string> = {
  plain: (k) => k,
  bearer: (k) => `Bearer ${k}`,
  basic: (k) => `Basic ${k}`,
  apikey: (k) => `ApiKey ${k}`,
};

async function hano(path: string, init: RequestInit = {}, form = authForm ?? 'plain') {
  const res = await fetch(`${HANO}${path}`, {
    ...init,
    headers: {
      Accept: 'application/json',
      'Content-Type': 'application/json',
      Authorization: AUTH_FORMS[form](HANO_API_KEY),
      ...(init.headers ?? {}),
    },
  });
  const text = await res.text();
  let body: unknown = text;
  try { body = JSON.parse(text); } catch { /* keep text */ }
  return { status: res.status, body };
}

function osloDate(offsetDays = 0): string {
  const d = new Date(Date.now() + offsetDays * 86400000);
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Oslo' }).format(d); // YYYY-MM-DD
}

const short = (v: unknown) => (typeof v === 'string' ? v.slice(0, 300) : v);

async function check(days: number) {
  if (!HANO_API_KEY) return { ok: false, error: 'HANO_API_KEY is not set' };

  // 1. Which Authorization form works.
  const tried: Record<string, number> = {};
  let resources: unknown = null;
  for (const form of Object.keys(AUTH_FORMS)) {
    const r = await hano('/Resource', {}, form);
    tried[form] = r.status;
    if (r.status === 200) { authForm = form; resources = r.body; break; }
    if (r.status !== 401 && r.status !== 403) { resources = short(r.body); }
  }
  if (!authForm) return { ok: false, auth_tried: tried, last_answer: resources };

  // 2. Stylists and services.
  const stylists = (Array.isArray(resources) ? resources : []).map((r: any) => ({
    id: r.Id, name: r.Name, display_name: r.DisplayName, profession: r.Profession,
    provides: (r.Provides ?? []).map((p: any) => p.Id),
    provides_combined: (r.ProvidesCombined ?? []).map((p: any) => p.Id),
  }));
  const svc = await hano('/Service');
  const services = (Array.isArray(svc.body) ? svc.body : []).map((s: any) => ({
    id: s.Id, name: s.Name, minutes: s.Duration, after: s.DurationAfterService, max: s.MaxDuration,
    price: s.Price, visible: s.Visible, online: s.BookingAllowed, combined: s.IsCombined,
    by: (s.ProvidedBy ?? []).map((p: any) => p.Id),
  }));
  const groups = await hano('/ServiceGroup');
  const combined = await hano('/CombinedService');

  // 3. Opening hours and each stylist's working hours + booked times.
  const openHours = await hano('/time/getOpenHours');
  const dates = Array.from({ length: days }, (_, i) => osloDate(i));
  const manning = await hano('/Manning/QueryManning', {
    method: 'POST',
    body: JSON.stringify({ ResourceKeyValue: stylists.map((s) => String(s.id)), Date: dates }),
  });
  const working = Array.isArray(manning.body)
    ? (manning.body as any[]).map((m) => ({
        stylist: m.ResourceKeyValue, date: String(m.Date).slice(0, 10),
        hours: (m.TimeSpans ?? []).map((t: any) => ({ from: String(t.Starts).slice(11, 16), to: String(t.Ends).slice(11, 16), type: t.Type, caption: t.Caption })),
        booked: (m.Appointments ?? []).map((a: any) => ({ from: String(a.Starts).slice(11, 16), to: String(a.Ends).slice(11, 16), service: a.Service, service_id: a.ServiceId, internal: a.Internal })),
      }))
    : short(manning.body);

  // 4. Upcoming appointments - ids, times, stylist, service only (no clients).
  const up = await hano(`/Activity/upcoming?numberOfDays=${Math.min(Math.max(days, 1), 21)}`);
  const upcoming = Array.isArray(up.body)
    ? (up.body as any[]).map((u) => ({
        id: u.Activity?.Id, start: u.Activity?.Start, end: u.Activity?.End,
        stylist_id: u.Resource?.Id, stylist: u.Resource?.Name, service_id: u.Service?.Id, service: u.Service?.Name,
        has_client: !!u.Customer?.Id,
      }))
    : short(up.body);

  // 5. What a free-time search looks like: the first service of the first
  //    stylist, tomorrow onwards (read-only).
  let sample: unknown = null;
  const first = stylists.find((s) => s.provides.length);
  if (first) {
    const q = new URLSearchParams({
      'requestDto.serviceId': String(first.provides[0]),
      'requestDto.resourceId': String(first.id),
      'requestDto.startDate': new Date(Date.now() + 86400000).toISOString(),
      'requestDto.endDate': new Date(Date.now() + 3 * 86400000).toISOString(),
    });
    const t = await hano(`/time/search?${q}`);
    const times = (t.body as any)?.Times;
    sample = {
      status: t.status, stylist: first.id, service: first.provides[0],
      times: Array.isArray(times) ? times.slice(0, 12).map((x: any) => ({ id: x.Id, from: x.StartLocal, to: x.EndLocal, services: x.ServiceIds })) : short(t.body),
      total: Array.isArray(times) ? times.length : null,
    };
  }

  return {
    ok: true, auth_form: authForm, auth_tried: tried,
    stylists, services,
    service_groups: Array.isArray(groups.body) ? (groups.body as any[]).map((g) => ({ id: g.Id, name: g.Name, services: (g.Services ?? []).map((s: any) => s.Id) })) : short(groups.body),
    combined_services: Array.isArray(combined.body) ? (combined.body as any[]).map((c) => ({ id: c.Id, name: c.Name })) : short(combined.body),
    open_hours: { status: openHours.status, body: short(openHours.body) },
    working_status: manning.status, working,
    upcoming_status: up.status, upcoming,
    free_time_sample: sample,
  };
}

// ── Our side ──
const SUPABASE_URL = Deno.env.get('SUPABASE_URL')!;
const SERVICE_ROLE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '';

async function db(path: string) {
  const res = await fetch(`${SUPABASE_URL}/rest/v1/${path}`, {
    headers: { apikey: SERVICE_ROLE_KEY, Authorization: `Bearer ${SERVICE_ROLE_KEY}` },
  });
  if (!res.ok) throw new Error(`db ${res.status}: ${(await res.text()).slice(0, 200)}`);
  return await res.json();
}

// Our stylists in Hano (Hano resource ids, checked 16 Dec 2026).
const HANO_STYLIST: Record<string, number> = {
  'd7bfb0ca-37c0-419f-84f2-5194bddd8e61': 1, // Hassan K.  -> Hassan k
  'fc26fafc-67e2-4677-bf6b-6b4fd36bc7a0': 2, // Kani M.    -> Kani
  'bfa18d3d-fe40-46f3-8f91-9d7c98c28f71': 3, // Hadi Z.    -> H Z
};
// Our services -> Hano service [alone, with a haircut added, with extensions
// added]. Agreed with the salon 16 Dec 2026 (extensions as staff enter them).
const HANO_SERVICE: Record<string, [number, number?, number?]> = {
  'Balayage / Highlights': [3, 18, 26], 'Half Head Foil': [3, 18, 26], 'Full Head Foil': [3, 18, 26], 'Reverse Balayage': [3, 18, 26],
  'Face Framing Highlights': [30],
  'Root Touch-Up': [4, 13, 28], 'All-Over Color': [4, 13, 28],
  'Toner': [19, 20],
  'Haircut + Blowdry (without wash)': [2], 'Haircut + Wash + Blowdry': [2],
  'Haircut + Wash + Blowdry + Styling': [2], 'Haircut + Wash + Mask + Blowdry': [2],
  'Blowdry / Light Styling': [9], 'Wash + Blowdry': [5], 'Wash + Blowdry + Wavy Styling': [8],
  'Half Updo': [16], 'Full Updo': [16], 'Bridal Hair': [14],
  'Hair Extensions (50g)': [21], 'Hair Extensions (100-150g)': [21],
  'Consultation': [22], 'Keratin Treatment': [7], 'Hair Botox': [6],
};
function hanoServiceFor(service: string, addons: string | null): number | null {
  const m = HANO_SERVICE[service];
  if (!m) return null;
  const list = (addons ?? '').split(',').map((a) => a.trim().toLowerCase());
  if (m[2] && list.some((a) => a.startsWith('extensions'))) return m[2];
  if (m[1] && list.includes('haircut')) return m[1];
  return m[0];
}

const hhmm = (t: string) => String(t).slice(0, 5);

// Read-only: our upcoming appointments next to Hano's, for the next 21 days.
async function compare() {
  if (!HANO_API_KEY) return { ok: false, error: 'HANO_API_KEY is not set' };
  authForm = authForm ?? 'plain';
  const now = new Date();
  const today = osloDate(0);
  const last = osloDate(20);
  const nowHm = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Oslo', hour: '2-digit', minute: '2-digit', hour12: false }).format(now);

  const rows: any[] = await db(
    `bookings?select=id,booking_ref,date,start_time,end_time,status,staff_id,hano_added_at,created_at,services(name)` +
    `&date=gte.${today}&date=lte.${last}&is_test=not.is.true&order=date,start_time`);
  const addonRows: any[] = rows.length
    ? await db(`booking_addons?select=booking_id,name_at_booking&booking_id=in.(${rows.map((r) => r.id).join(',')})`)
    : [];
  const addons = new Map<string, string>();
  for (const a of addonRows) addons.set(a.booking_id, [addons.get(a.booking_id), a.name_at_booking].filter(Boolean).join(', '));

  const ours = rows
    .filter((r) => HANO_STYLIST[r.staff_id])
    .filter((r) => r.date > today || hhmm(r.start_time) > nowHm)
    .map((r) => ({
      ref: String(r.booking_ref ?? '').toUpperCase(), date: r.date, start: hhmm(r.start_time), end: hhmm(r.end_time),
      status: r.status, stylist: HANO_STYLIST[r.staff_id], service: r.services?.name ?? '?',
      addons: addons.get(r.id) ?? null, hano_service: hanoServiceFor(r.services?.name ?? '', addons.get(r.id) ?? null),
      ticked: !!r.hano_added_at,
    }));
  const notOurs = rows.filter((r) => !HANO_STYLIST[r.staff_id] && r.status !== 'cancelled').length;

  const up = await hano('/Activity/upcoming?numberOfDays=21');
  if (!Array.isArray(up.body)) return { ok: false, error: `Hano upcoming ${up.status}`, body: short(up.body) };
  const theirs = (up.body as any[]).map((u) => ({
    id: u.Activity?.Id, date: String(u.Activity?.Start).slice(0, 10),
    start: String(u.Activity?.Start).slice(11, 16), end: String(u.Activity?.End).slice(11, 16),
    stylist: u.Resource?.Id, service: u.Service?.Id, service_name: u.Service?.Name, has_client: !!u.Customer?.Id,
  })).filter((t) => t.date <= last);

  const live = ours.filter((o) => o.status !== 'cancelled');
  const cancelled = ours.filter((o) => o.status === 'cancelled');
  const usedHano = new Set<number>();
  const same: any[] = [], serviceDiffers: any[] = [], timeDiffers: any[] = [], missingInHano: any[] = [];

  for (const o of live) {
    const exact = theirs.find((t) => !usedHano.has(t.id) && t.stylist === o.stylist && t.date === o.date && t.start === o.start);
    if (exact) {
      usedHano.add(exact.id);
      const entry = { ...o, hano_id: exact.id, hano_end: exact.end, hano_service_name: exact.service_name, hano_service_id: exact.service };
      if (o.hano_service && exact.service !== o.hano_service) serviceDiffers.push(entry); else same.push(entry);
      continue;
    }
    const overlap = theirs.find((t) => !usedHano.has(t.id) && t.stylist === o.stylist && t.date === o.date && t.start < o.end && t.end > o.start);
    if (overlap) {
      usedHano.add(overlap.id);
      timeDiffers.push({ ...o, hano_id: overlap.id, hano_start: overlap.start, hano_end: overlap.end, hano_service_name: overlap.service_name });
      continue;
    }
    missingInHano.push(o);
  }
  const extraInHano = theirs.filter((t) => !usedHano.has(t.id)).map((t) => {
    const c = cancelled.find((o) => o.stylist === t.stylist && o.date === t.date && o.start === t.start);
    return { ...t, cancelled_with_us: c ? c.ref : null };
  });

  // Customer fields in Hano (names and types only), for the next step.
  const scheme = await hano('/CustomerScheme');
  const fields = Array.isArray(scheme.body) ? scheme.body : (scheme.body as any)?.Fields ?? scheme.body;

  return {
    ok: true, window: { from: today, to: last }, now_oslo: nowHm,
    counts: { ours: live.length, hano: theirs.length, same: same.length, service_differs: serviceDiffers.length,
              time_differs: timeDiffers.length, missing_in_hano: missingInHano.length, extra_in_hano: extraInHano.length,
              other_stylists_not_in_hano: notOurs },
    service_differs: serviceDiffers, time_differs: timeDiffers, missing_in_hano: missingInHano, extra_in_hano: extraInHano,
    same: same.map((s) => `${s.date} ${s.start} st${s.stylist} ${s.service}${s.addons ? ' + ' + s.addons : ''} = ${s.hano_service_name}`),
    customer_scheme: { status: scheme.status, fields: typeof fields === 'string' ? short(fields) : fields },
  };
}

// ═══ Keeping Hano in step (0110) ═══
// Our system is the one that counts. For each appointment the database hands
// over (hano_sync_claim): put it in Hano (or link the copy someone already
// typed in), move it, replace it, or delete it. Hano is told to send no
// emails; only its reminder text 24 hours before.

async function rpc(name: string, args: Record<string, unknown> = {}) {
  const res = await fetch(`${SUPABASE_URL}/rest/v1/rpc/${name}`, {
    method: 'POST',
    headers: { apikey: SERVICE_ROLE_KEY, Authorization: `Bearer ${SERVICE_ROLE_KEY}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(args),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`${name} ${res.status}: ${text.slice(0, 200)}`);
  return text ? JSON.parse(text) : null;
}

type Item = {
  id: string; op: 'put' | 'remove'; ref: string; hano_activity_id: number | null; hano_resource_id: number;
  staff_id: string; date: string; start_time: string; end_time: string; service_id: string; service: string;
  addons: string | null; sig: string; old_sig: string | null;
  customer_name: string | null; customer_phone: string | null; customer_email: string | null;
};
type HanoAppt = { id: number; date: string; start: string; end: string; resource: number; service: number; customer: number | null };

const toMin = (hm: string) => Number(hm.slice(0, 2)) * 60 + Number(hm.slice(3, 5));
const phone8 = (p: unknown) => String(p ?? '').replace(/\D/g, '').slice(-8);
const overlaps = (a: { start: string; end: string }, b: { start: string; end: string }) => a.start < b.end && a.end > b.start;

// Oslo wall-clock -> UTC instant (ISO).
function osloToUtc(date: string, hm: string): string {
  const guess = Date.parse(`${date}T${hm}:00Z`);
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Europe/Oslo', hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
  }).formatToParts(new Date(guess)).map((p) => [p.type, p.value]));
  const shown = Date.parse(`${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}:00Z`);
  return new Date(guess - (shown - guess)).toISOString();
}
// UTC instant -> Oslo date + HH:MM.
function utcToOslo(iso: string): { date: string; hm: string } {
  const d = new Date(/[zZ]|[+-]\d\d:?\d\d$/.test(iso) ? iso : iso + 'Z');
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Europe/Oslo', hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
  }).formatToParts(d).map((x) => [x.type, x.value]));
  return { date: `${p.year}-${p.month}-${p.day}`, hm: `${p.hour}:${p.minute}` };
}

// Per run: Hano's next 21 days, and which Hano appointments are already ours.
let upcomingCache: HanoAppt[] | null = null;
const takenHano = new Set<number>();
async function hanoUpcoming(): Promise<HanoAppt[]> {
  if (upcomingCache) return upcomingCache;
  const r = await hano('/Activity/upcoming?numberOfDays=21');
  if (!Array.isArray(r.body)) throw new Error(`Hano upcoming ${r.status}`);
  upcomingCache = (r.body as any[]).map((u) => ({
    id: u.Activity?.Id, date: String(u.Activity?.Start).slice(0, 10),
    start: String(u.Activity?.Start).slice(11, 16), end: String(u.Activity?.End).slice(11, 16),
    resource: u.Resource?.Id, service: u.Service?.Id, customer: u.Customer?.Id ?? null,
  }));
  return upcomingCache;
}

const phoneCache = new Map<number, string>();
async function customerPhone(customerId: number | null): Promise<string> {
  if (!customerId) return '';
  if (phoneCache.has(customerId)) return phoneCache.get(customerId)!;
  const r = await hano(`/customer/${customerId}/GetCustomerEmailAndPhone`);
  // Whatever shape it has, take the first value that looks like a phone number.
  const vals = r.status === 200 ? JSON.stringify(r.body).match(/"[^"]*"\s*:\s*"([^"]*\d{8,}[^"]*)"/g) ?? [] : [];
  const p = vals.map((v) => phone8(v.split(':').slice(1).join(':'))).find((x) => x.length === 8) ?? '';
  phoneCache.set(customerId, p);
  return p;
}

// Is Hano's customer the same person as our client? Phone or email decides;
// for linking (not deleting) the full name counts too.
const clientCache = new Map<number, { phone: string; email: string; name: string }>();
async function sameClient(customerId: number | null, it: Item, nameCounts: boolean): Promise<boolean> {
  if (!customerId) return false;
  let c = clientCache.get(customerId);
  if (!c) {
    const ep = await hano(`/customer/${customerId}/GetCustomerEmailAndPhone`);
    const cu = nameCounts ? await hano(`/Customer/${customerId}`) : { status: 0, body: null };
    const f = (cu.body as any)?.Fields ?? {};
    c = {
      phone: phone8((ep.body as any)?.Phone) || await customerPhone(customerId),
      email: String((ep.body as any)?.Email ?? '').trim().toLowerCase(),
      name: `${f.name ?? (cu.body as any)?.Name ?? ''} ${f.surname ?? ''}`.trim().toLowerCase().replace(/\s+/g, ' '),
    };
    clientCache.set(customerId, c);
  }
  const p = phone8(it.customer_phone), e = (it.customer_email ?? '').trim().toLowerCase();
  const n = (it.customer_name ?? '').trim().toLowerCase().replace(/\s+/g, ' ');
  return (p.length === 8 && c.phone === p) || (!!e && c.email === e) || (nameCounts && !!n && !!c.name && c.name === n);
}

function idsFrom(body: unknown): number[] {
  const list = Array.isArray(body) ? body
    : body && typeof body === 'object'
      ? ((Object.values(body as Record<string, unknown>).find(Array.isArray) as unknown[] | undefined)
         ?? ((body as any).Id ? [body] : []))
      : [];
  return (list as any[]).map((c) => Number(c?.Id ?? c?.id ?? c?.CustomerId)).filter((n) => Number.isFinite(n) && n > 0);
}

async function findCustomers(it: Item): Promise<number[]> {
  const ids = new Set<number>();
  const p = phone8(it.customer_phone);
  if (p.length === 8) {
    const r = await hano(`/customer/GetCustomerByMobile?mobile=${p}`);
    if (r.status === 200) idsFrom(r.body).forEach((i) => ids.add(i));
  }
  const email = (it.customer_email ?? '').trim();
  if (!ids.size && email) {
    const r = await hano('/customer/search', { method: 'POST', body: JSON.stringify({ Field: 'email', Value: email, IgnorePassword: true }) });
    if (r.status === 200) idsFrom(r.body).forEach((i) => ids.add(i));
  }
  return [...ids];
}

async function createCustomer(it: Item): Promise<number> {
  const parts = (it.customer_name ?? '').trim().split(/\s+/).filter(Boolean);
  const first = parts[0] ?? 'Kunde';
  const last = parts.slice(1).join(' ') || '-';
  const r = await hano('/Customer', {
    method: 'POST',
    body: JSON.stringify({
      Name: first, SmsCountryId: 1, IgnoreMandatoryFieldConstraints: true,
      // (Hano names its customer fields in lower case)
      Fields: { name: first, surname: last, phone2: phone8(it.customer_phone), email: (it.customer_email ?? '').trim() },
    }),
  });
  const id = (r.body as any)?.Customer?.Id;
  if (r.status === 200 && (r.body as any)?.Success !== false && id) return id;
  throw new Error(`Hano would not add the client (${r.status}): ${JSON.stringify((r.body as any)?.Message ?? (r.body as any)?.Errors ?? r.body).slice(0, 200)}`);
}

async function customerAppointments(customerId: number): Promise<HanoAppt[]> {
  const r = await hano(`/customer/${customerId}/activities`);
  if (!Array.isArray(r.body)) return [];
  return (r.body as any[]).map((a) => {
    const s = utcToOslo(a.Starts), e = utcToOslo(a.Ends);
    return { id: a.Id, date: s.date, start: s.hm, end: e.hm, resource: a.ResourceId, service: a.ServiceId, customer: customerId };
  });
}

// An appointment for this client already in Hano on that day, not tied to
// another of ours: the same stylist at the same start, or (same client
// checked by phone) at another time or with another stylist.
async function findInHano(it: Item, customers: number[] | null): Promise<HanoAppt | null> {
  const ours = { start: it.start_time, end: it.end_time };
  const up = (await hanoUpcoming()).filter((u) => !takenHano.has(u.id) && u.date === it.date);
  // Same stylist and time - but only if it is the same client (another
  // client can have that time in Hano).
  for (const u of up.filter((u) => u.resource === it.hano_resource_id && u.start === it.start_time)) {
    if (await sameClient(u.customer, it, true)) return u;
  }
  for (const u of up.filter((u) => u.resource === it.hano_resource_id && u.start !== it.start_time && overlaps(u, ours))) {
    if (await sameClient(u.customer, it, true)) return u;
  }
  for (const c of customers ?? await findCustomers(it)) {
    const mine = (await customerAppointments(c)).filter((a) => !takenHano.has(a.id) && a.date === it.date);
    const best = mine.find((a) => a.resource === it.hano_resource_id && a.start === it.start_time)
      ?? mine.find((a) => overlaps(a, ours)) ?? (mine.length === 1 ? mine[0] : undefined);
    if (best) return best;
  }
  return null;
}

async function moveInHano(activityId: number, it: Item, serviceId: number) {
  const r = await hano('/Activity/move', {
    method: 'POST',
    body: JSON.stringify({ ActivityId: activityId, Starts: `${it.date}T${it.start_time}:00`, ResourceId: it.hano_resource_id, ServiceId: serviceId, WantResource: true }),
  });
  if (r.status !== 200) {
    const why = JSON.stringify(r.body);
    if (/planning rules/i.test(why)) {
      throw new Error(`Hano would not move it to ${it.date} ${it.start_time} (the stylist already has someone then, or Hano's planning rules) - move it in Hano by hand`);
    }
    throw new Error(`Hano would not move it (${r.status}): ${why.slice(0, 200)}`);
  }
  const check = await hano(`/Activity/${activityId}`);
  const s = check.status === 200 ? utcToOslo((check.body as any).Starts) : null;
  if (!s || s.date !== it.date || s.hm !== it.start_time || (check.body as any).ResourceId !== it.hano_resource_id) {
    throw new Error(`Hano did not take the move (now ${s ? s.date + ' ' + s.hm : 'unknown'})`);
  }
}

async function findSlot(it: Item, serviceIds: number[]): Promise<number | null> {
  const from = new Date(Date.parse(osloToUtc(it.date, it.start_time)) - 60 * 60000).toISOString();
  const to = new Date(Date.parse(osloToUtc(it.date, it.start_time)) + 60 * 60000).toISOString();
  for (const svc of serviceIds) {
    const q = new URLSearchParams({
      'requestDto.serviceId': String(svc), 'requestDto.resourceId': String(it.hano_resource_id),
      'requestDto.startDate': from, 'requestDto.endDate': to,
      'requestDto.ignoreSearchRestrictionOptions': 'true', 'requestDto.ignoreDurationAfterServiceRestriction': 'true',
    });
    const r = await hano(`/time/search?${q}`);
    const t = ((r.body as any)?.Times ?? []).find((x: any) => String(x.StartLocal).slice(0, 16) === `${it.date}T${it.start_time}`
      && (!x.ResourceId || x.ResourceId === it.hano_resource_id));
    if (t?.Id) return t.Id;
  }
  // No free time: the stylist already has someone then (Hassan and Kani work
  // on two clients at once, which our system allows). Hano's week schedule
  // still gives that quarter-hour's id, taken or not.
  return await scheduleSlot(it, serviceIds[0]);
}

let openHours: Map<string, number> | null = null;   // 'HH:MM' -> Hano OpenHourId
async function scheduleSlot(it: Item, serviceId: number): Promise<number | null> {
  if (!openHours) {
    const r = await hano('/time/getOpenHours');
    openHours = new Map((Array.isArray(r.body) ? r.body : []).map((h: any) => [String(h.StartsLocal).slice(11, 16), h.OpenHourId]));
  }
  const oh = openHours.get(it.start_time);
  if (!oh) return null;   // not on Hano's quarter-hours
  const q = new URLSearchParams({
    starts: `${it.date}T00:00:00`, ends: `${it.date}T23:59:00`,
    resourceId: String(it.hano_resource_id), serviceId: String(serviceId),
  });
  const r = await hano(`/time/generateSchedule?${q}`);
  if (!Array.isArray(r.body) || !r.body.length) return null;
  const rows = (r.body as any[]).filter((x) => x.ResourceId === it.hano_resource_id);
  const day = Math.min(...rows.map((x) => x.DayId));          // the first day asked for = it.date
  const slot = rows.find((x) => x.DayId === day && x.OpenHourId === oh && !x.Closed && !x.DenyBooking);
  // Hano's API will not put two clients on one stylist at once (staff can,
  // by hand, in Hano) - say so plainly instead of trying.
  if (slot?.Occupied) throw new Error(DOUBLE_BOOKED);
  return slot?.ServiceTimeId ?? null;
}
const DOUBLE_BOOKED = 'The stylist already has someone at this time in Hano - Hano only lets staff double-book by hand, so type this one in Hano';

async function createInHano(it: Item, serviceId: number, minutes: number, customers: number[] | null): Promise<number> {
  const found = customers ?? await findCustomers(it);
  const customerId = found[0] ?? await createCustomer(it);
  const base = HANO_SERVICE[it.service]?.[0];
  const slot = await findSlot(it, [...new Set([serviceId, base ?? serviceId, 22])]);
  if (!slot) throw new Error(`Hano has no time for this stylist at ${it.date} ${it.start_time} (not working then in Hano?)`);
  const r = await hano('/Activity', {
    method: 'POST',
    body: JSON.stringify({
      CustomerId: customerId,
      Activities: [{ TimeId: slot, ServiceId: serviceId, ServiceDurationMinutes: minutes }],
      SendTextConfirmation: false, SendEmailConfirmation: false,   // our system confirms
      SendTextReminder: true, TextReminderHour: 24,                 // Hano's reminder text stays
      SendEmailReminder: false, EmailReminderHour: 0,               // no Hano emails
      RequireResource: true,
      CustomerMobilePhone: phone8(it.customer_phone) || undefined,
    }),
  });
  const b = r.body as any;
  const item = b?.Items?.find((x: any) => x?.Success && x?.Id) ?? b?.Items?.[0];
  if (r.status !== 200 || b?.Success === false || !item?.Id) {
    throw new Error(`Hano would not add it (${r.status}): ${(b?.ErrorMessages ?? []).join('; ') || JSON.stringify(b).slice(0, 200)}`);
  }
  // Make sure it landed where ours is; if not, take it out again.
  const check = await hano(`/Activity/${item.Id}`);
  const s = check.status === 200 ? utcToOslo((check.body as any).Starts) : null;
  if (!s || s.date !== it.date || s.hm !== it.start_time || (check.body as any).ResourceId !== it.hano_resource_id) {
    await hano(`/Activity/${item.Id}`, { method: 'DELETE' });
    throw new Error(`Hano put it at the wrong place (${s ? s.date + ' ' + s.hm : '?'}, stylist ${(check.body as any)?.ResourceId}) - taken out again`);
  }
  return item.Id;
}

async function putOne(it: Item): Promise<{ id: number; note: string }> {
  const serviceId = hanoServiceFor(it.service, it.addons);
  if (!serviceId) throw new Error(`"${it.service}" has no matching service in Hano`);
  const minutes = toMin(it.end_time) - toMin(it.start_time);

  if (it.hano_activity_id) {
    const cur = await hano(`/Activity/${it.hano_activity_id}`);
    if (cur.status === 200) {
      takenHano.add(it.hano_activity_id);
      const [, , oS, oE, oSvc] = (it.old_sig ?? '').split('|');
      const sameLength = oS && oE && toMin(oE) - toMin(oS) === minutes && oSvc === it.service_id;
      if (sameLength) {
        await moveInHano(it.hano_activity_id, it, serviceId);
        return { id: it.hano_activity_id, note: 'moved' };
      }
      // A different length or service: Hano cannot change that, so replace it.
      const del = await hano(`/Activity/${it.hano_activity_id}`, { method: 'DELETE' });
      if (![200, 204, 404].includes(del.status)) throw new Error(`Hano would not remove the old version (${del.status})`);
      const id = await createInHano(it, serviceId, minutes, null);
      return { id, note: 'replaced' };
    }
    // Gone from Hano (someone deleted it there): put it back.
  }

  const customers = await findCustomers(it);
  const found = await findInHano(it, customers);
  if (found) {
    takenHano.add(found.id);
    if (found.start !== it.start_time || found.resource !== it.hano_resource_id) {
      await moveInHano(found.id, it, serviceId);
      return { id: found.id, note: `was in Hano at ${found.start}, moved to ${it.start_time}` };
    }
    return { id: found.id, note: 'already in Hano' };
  }
  const id = await createInHano(it, serviceId, minutes, customers);
  takenHano.add(id);
  return { id, note: 'added' };
}

async function removeOne(it: Item): Promise<{ id: null; note: string }> {
  const ids: number[] = [];
  if (it.hano_activity_id) ids.push(it.hano_activity_id);
  else {
    // Not linked: only remove one that is clearly this client's, at this
    // stylist and time, and not another of our live appointments.
    const up = (await hanoUpcoming()).filter((u) => !takenHano.has(u.id) && u.date === it.date
      && u.resource === it.hano_resource_id && u.start === it.start_time);
    for (const u of up) if (await sameClient(u.customer, it, false)) ids.push(u.id);
    if (!ids.length) {
      for (const c of await findCustomers(it)) {
        for (const a of await customerAppointments(c)) {
          if (!takenHano.has(a.id) && a.date === it.date && a.resource === it.hano_resource_id && a.start === it.start_time) ids.push(a.id);
        }
      }
    }
    if (ids.length) {
      // Someone rebooked the same time with us (same client)? Then it is theirs.
      const live: any[] = await db(`bookings?select=id&staff_id=eq.${it.staff_id}&date=eq.${it.date}` +
        `&start_time=eq.${it.start_time}:00&status=in.(confirmed,arrived,pending)&is_test=not.is.true`);
      if (live.length) return { id: null, note: 'a live appointment has this time - left alone' };
    }
  }
  if (!ids.length) return { id: null, note: 'not in Hano' };
  for (const id of [...new Set(ids)]) {
    const r = await hano(`/Activity/${id}`, { method: 'DELETE' });
    if (![200, 204, 404].includes(r.status)) throw new Error(`Hano would not delete it (${r.status}): ${JSON.stringify(r.body).slice(0, 200)}`);
    takenHano.add(id);
  }
  return { id: null, note: ids.length > 1 ? `deleted ${ids.length}` : 'deleted' };
}

async function tick(limit: number) {
  if (!HANO_API_KEY) return { ok: false, error: 'HANO_API_KEY is not set' };
  authForm = authForm ?? 'plain';
  upcomingCache = null; takenHano.clear(); phoneCache.clear(); clientCache.clear();
  const items: Item[] = await rpc('hano_sync_claim', { p_limit: limit }) ?? [];
  if (!items.length) return { ok: true, done: [] };
  // Hano appointments already tied to one of ours are never matched again.
  const linked: any[] = await db(`bookings?select=hano_activity_id&hano_activity_id=not.is.null&date=gte.${osloDate(0)}`);
  linked.forEach((l) => takenHano.add(l.hano_activity_id));
  for (const it of items) if (it.hano_activity_id) takenHano.delete(it.hano_activity_id);

  const done: unknown[] = [];
  for (const it of items) {
    try {
      const r = it.op === 'remove' ? await removeOne(it) : await putOne(it);
      await rpc('hano_sync_done', { p_id: it.id, p_ok: true, p_op: it.op, p_activity_id: r.id, p_sig: it.sig, p_error: null });
      done.push({ ref: it.ref, op: it.op, when: `${it.date} ${it.start_time}`, stylist: it.hano_resource_id, ok: true, note: r.note, hano_id: r.id });
    } catch (e) {
      const msg = String((e as Error)?.message ?? e);
      await rpc('hano_sync_done', { p_id: it.id, p_ok: false, p_op: it.op, p_activity_id: null, p_sig: null, p_error: msg }).catch(() => {});
      done.push({ ref: it.ref, op: it.op, when: `${it.date} ${it.start_time}`, stylist: it.hano_resource_id, ok: false, error: msg });
    }
  }
  return { ok: true, done };
}

// Read-only look at how Hano answers the customer calls (no names returned).
async function probe() {
  authForm = authForm ?? 'plain';
  const up = await hanoUpcoming();
  const out: Record<string, unknown> = {};
  const cid = up.find((u) => u.customer)?.customer;
  if (cid) {
    const ep = await hano(`/customer/${cid}/GetCustomerEmailAndPhone`);
    out.email_phone_shape = { status: ep.status, keys: ep.body && typeof ep.body === 'object' ? Object.keys(ep.body as object) : typeof ep.body, phone_found: (await customerPhone(cid)).length === 8 };
    const c = await hano(`/Customer/${cid}`);
    const f = (c.body as any)?.Fields ?? {};
    out.customer_fields = { status: c.status, top: c.body && typeof c.body === 'object' ? Object.keys(c.body as object) : null,
      field_names: Object.keys(f), send_sms_value: f.Field6 ?? null, send_post_value: f.Address2 ?? null, sms_country: (c.body as any)?.SmsCountryId };
    const acts = await hano(`/customer/${cid}/activities`);
    out.activities = { status: acts.status, count: Array.isArray(acts.body) ? acts.body.length : null,
      first_keys: Array.isArray(acts.body) && acts.body[0] ? Object.keys(acts.body[0]) : null };
    const phone = await customerPhone(cid);
    if (phone) {
      const m = await hano(`/customer/GetCustomerByMobile?mobile=${phone}`);
      out.by_mobile = { status: m.status, shape: Array.isArray(m.body) ? 'array' : m.body && typeof m.body === 'object' ? Object.keys(m.body as object) : typeof m.body,
        ids_found: idsFrom(m.body).length, includes_same: idsFrom(m.body).includes(cid) };
    }
  }
  return out;
}

Deno.serve(async (req) => {
  if (req.method !== 'POST') return json({ error: 'POST only' }, 405);
  const given = req.headers.get('x-outbox-key') ?? '';
  if (!OUTBOX_SECRET || !timingSafeEqual(given, OUTBOX_SECRET)) return json({ error: 'Forbidden' }, 403);
  let body: any = {};
  try { body = await req.json(); } catch { /* empty */ }
  try {
    if (body.action === 'check') return json(await check(Number(body.days) || 10));
    if (body.action === 'compare') return json(await compare());
    if (body.action === 'probe') return json(await probe());
    // Read-only: is a Hano appointment the same client as one of ours? Answers
    // yes/no per detail only, never the details themselves.
    if (body.action === 'same_client') {
      authForm = authForm ?? 'plain';
      const a = await hano(`/Activity/${Number(body.hano_id)}`);
      const cid = (a.body as any)?.CustomerId;
      const ep = cid ? await hano(`/customer/${cid}/GetCustomerEmailAndPhone`) : { status: 0, body: null };
      const cu = cid ? await hano(`/Customer/${cid}`) : { status: 0, body: null };
      const [b] = await db(`bookings?select=customer_name,customer_phone,customer_email&booking_ref=ilike.${encodeURIComponent(String(body.ref))}`);
      const hp = phone8((ep.body as any)?.Phone), hm = String((ep.body as any)?.Email ?? '').trim().toLowerCase();
      const hn = `${(cu.body as any)?.Fields?.name ?? (cu.body as any)?.Name ?? ''} ${(cu.body as any)?.Fields?.surname ?? ''}`.trim().toLowerCase();
      const on = String(b?.customer_name ?? '').trim().toLowerCase();
      return json({
        hano_activity: a.status, hano_has_phone: hp.length === 8, hano_has_email: !!hm,
        phone_same: !!hp && hp === phone8(b?.customer_phone), email_same: !!hm && hm === String(b?.customer_email ?? '').trim().toLowerCase(),
        first_name_same: !!hn && hn.split(' ')[0] === on.split(' ')[0], full_name_same: !!hn && hn === on,
      });
    }
    // Read-only look at Hano's schedule/time endpoints (diagnostics).
    if (body.action === 'get' && /^\/(time|day|Resource|Service)\b/.test(String(body.path ?? ''))) {
      const r = await hano(String(body.path));
      return json({ status: r.status, body: r.body });
    }
    if (body.action === 'tick') return json(await tick(Math.min(Math.max(Number(body.limit) || 12, 1), 40)));
    return json({ error: 'Unknown action' }, 400);
  } catch (e) {
    return json({ ok: false, error: String((e as Error)?.message ?? e) }, 500);
  }
});
