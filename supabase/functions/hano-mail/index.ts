// hano-mail - the salon's own emails about Hano.
//
//   * The Hano list: at 16:00 every day, the appointments for the day after
//     tomorrow (0085; hano_days_ahead), so someone can type them into Hano
//     (Hano then texts the reminder and takes the payment).
//   * The day's report (0090): at 20:00, everything booked since the last
//     one - online or in the panel, for any upcoming day - and the moves and
//     changes, in one email. Nothing booked, nothing sent.
//   * Cancellations (and late cancellations) of appointments in the next 7
//     days the moment they happen; later ones in the 20:00 report (0092).
//   * Email limit (0089): a warning when the booking system is close to
//     Resend's daily or monthly limit, and the morning after, how many emails
//     the limit stopped (email_limit_due decides; each goes once).
//
// Called every ten minutes by pg_cron (hano_mail_tick, migration 0061) with
// the same x-outbox-key the message outbox uses. The database decides what is
// due (hano_mail_due); this only formats and sends. Self-contained on purpose,
// so it can be pasted into the Supabase dashboard's editor as it is.
//
// Secrets it reads (already set for send-message): RESEND_API_KEY,
// OUTBOX_SECRET, optional BOOKING_FROM. SUPABASE_URL and
// SUPABASE_SERVICE_ROLE_KEY are provided by Supabase.

const SUPABASE_URL = Deno.env.get('SUPABASE_URL')!;
const SERVICE_ROLE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '';
const RESEND_API_KEY = Deno.env.get('RESEND_API_KEY');
const OUTBOX_SECRET = Deno.env.get('OUTBOX_SECRET');
const EMAIL_FROM = Deno.env.get('BOOKING_FROM') ?? 'Studio Serena <bookings@studioserena.no>';

type Row = {
  date: string; start: string; end: string; staff: string; client: string;
  phone: string | null; client_email?: string | null; service: string; addons: string | null;
  notes: string | null; ref: string | null;
  source?: 'online' | 'panel'; booked_at?: string;
  in_hano?: boolean;   // already put into Hano by the sync (0110)
};
type Alert = { id: string; kind: 'new' | 'moved' | 'cancelled' | 'edited' | 'late_cancelled'; date: string; detail: string };
type Due = {
  email: string | null;
  site?: string | null;
  digest: { dates: string[]; rows: Row[] } | null;
  report?: { date: string; rows: Row[]; changes: Alert[]; alert_ids: string[] } | null;
  alerts: Alert[];
};

function timingSafeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

async function rpc(name: string, args: Record<string, unknown> = {}) {
  const res = await fetch(`${SUPABASE_URL}/rest/v1/rpc/${name}`, {
    method: 'POST',
    headers: {
      apikey: SERVICE_ROLE_KEY,
      Authorization: `Bearer ${SERVICE_ROLE_KEY}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(args),
  });
  if (!res.ok) throw new Error(`${name}: ${res.status} ${(await res.text()).slice(0, 200)}`);
  const text = await res.text(); // void functions answer 204 with no body
  return text ? JSON.parse(text) : null;
}

async function sendEmail(to: string, subject: string, html: string) {
  if (!RESEND_API_KEY) return { ok: false, reason: 'RESEND_API_KEY is not set' };
  const res = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { Authorization: `Bearer ${RESEND_API_KEY}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ from: EMAIL_FROM, to: [to], subject, html }),
  });
  if (!res.ok) return { ok: false, reason: `Resend ${res.status}: ${(await res.text()).slice(0, 200)}` };
  return { ok: true, reason: null };
}

// ── FORMATTING ──
const esc = (s: unknown) => String(s ?? '').replace(/[&<>"']/g, (c) =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c] as string));

const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
function longDay(iso: string) {
  const d = new Date(iso + 'T12:00:00Z');
  return `${DAYS[d.getUTCDay()]} ${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]}`;
}
function shortDay(iso: string) {
  const d = new Date(iso + 'T12:00:00Z');
  return `${DAYS[d.getUTCDay()].slice(0, 3)} ${d.getUTCDate()} ${MONTHS[d.getUTCMonth()].slice(0, 3)}`;
}

const C = { ink: '#2b2420', soft: '#7a6e66', rule: '#e6dfd6', card: '#fdfaf5', back: '#f6f1ea', gold: '#a8875a' };

function shell(title: string, body: string, site: string | null, tag = 'Hano', button = 'Open the Hano list in the staff panel') {
  const panel = site ? `${site.replace(/\/$/, '')}/schedule.html` : null;
  return `<!doctype html><html><body style="margin:0;background:${C.back};font-family:Helvetica,Arial,sans-serif;color:${C.ink};">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:${C.back};"><tr><td align="center" style="padding:24px 12px;">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:620px;background:${C.card};border:1px solid ${C.rule};border-radius:14px;">
      <tr><td style="padding:22px 22px 6px;">
        <div style="font-size:11px;letter-spacing:0.18em;text-transform:uppercase;color:${C.gold};">Studio Serena · ${esc(tag)}</div>
        <h1 style="margin:6px 0 0;font-size:20px;font-weight:600;">${esc(title)}</h1>
      </td></tr>
      <tr><td style="padding:8px 22px 22px;font-size:14px;line-height:1.5;">${body}
        ${panel ? `<p style="margin:22px 0 0;"><a href="${esc(panel)}" style="display:inline-block;background:${C.ink};color:#fff;text-decoration:none;padding:10px 18px;border-radius:999px;font-size:13px;">${esc(button)}</a></p>` : ''}
      </td></tr>
    </table>
    <div style="font-size:11px;color:${C.soft};margin-top:10px;">Sent by the booking system to the salon only.</div>
  </td></tr></table></body></html>`;
}

function digestEmail(d: { dates: string[]; rows: Row[] }, site: string | null, test = false) {
  const count = d.rows.length;
  const toAdd = d.rows.filter((r) => !r.in_hano).length;
  const span = d.dates.length === 1 ? longDay(d.dates[0]) : `${shortDay(d.dates[0])} – ${shortDay(d.dates[d.dates.length - 1])}`;
  const subject = `${test ? '[Test] ' : ''}Hano list for ${span} – ${
    count === 0 ? 'nothing to add'
    : toAdd === 0 ? 'all already in Hano'
    : toAdd === count ? (count === 1 ? '1 appointment' : `${count} appointments`)
    : `${toAdd} of ${count} to add`}`;

  let body = count === 0
    ? `<p style="margin:0;">Nothing is booked for ${esc(span)}, so there is nothing to put into Hano.</p>`
    : toAdd === 0
      ? `<p style="margin:0 0 6px;">Every appointment below is <strong>already in Hano</strong> – the system put them there itself. Nothing to type in.</p>`
      : toAdd < count
        ? `<p style="margin:0 0 6px;">The ones marked <strong>✓ already in Hano</strong> were put there by the system. Put the <strong>others</strong> into Hano and tick them off in the staff panel.</p>`
        : `<p style="margin:0 0 6px;">Put these into Hano so the clients get their reminder text. Tick each one off in the staff panel as you go.</p>`;

  body += rowsByDay(d.dates, d.rows);
  body += `<p style="margin:18px 0 0;color:${C.soft};font-size:12.5px;">New bookings and changes for ${d.dates.length === 1 ? 'this day' : 'these days'} after this email come in the 20:00 report; cancellations for the coming week come straight away.</p>`;
  return { subject, html: shell(`Hano list – ${span}`, body, site) };
}

// One appointment: time, client, phone and email, service. `withSource`
// adds where and when it was booked (the day's report).
function rowHtml(r: Row, withSource = false) {
  const booked = withSource && r.source
    ? `<div style="color:${C.soft};font-size:12px;">${r.source === 'online' ? 'Booked online' : 'Added in the panel'}${r.booked_at ? ` at ${esc(r.booked_at)}` : ''}</div>`
    : '';
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:0 0 6px;">
        <tr><td style="width:96px;vertical-align:top;font-weight:600;white-space:nowrap;">${esc(r.start)}–${esc(r.end)}</td>
        <td style="vertical-align:top;">
          <div><strong>${esc(r.client)}</strong></div>
          ${r.phone || r.client_email ? `<div>${[
            r.phone ? `<a href="tel:${esc(r.phone)}" style="color:${C.ink};">${esc(r.phone)}</a>` : '',
            r.client_email ? `<a href="mailto:${esc(r.client_email)}" style="color:${C.ink};">${esc(r.client_email)}</a>` : '',
          ].filter(Boolean).join(' · ')}</div>` : ''}
          <div style="color:${C.soft};">${esc(r.service)}${r.addons ? ` + ${esc(r.addons)}` : ''}${r.ref ? ` · #${esc(r.ref)}` : ''}</div>
          ${r.notes ? `<div style="color:${C.soft};font-style:italic;">Note: ${esc(r.notes)}</div>` : ''}
          ${r.in_hano ? `<div style="color:#2f7d4f;font-weight:600;">✓ already in Hano</div>` : ''}
          ${booked}
        </td></tr></table>`;
}

// Grouped by day, then by stylist.
function rowsByDay(dates: string[], all: Row[], withSource = false) {
  let html = '';
  for (const date of dates) {
    const rows = all.filter((r) => r.date === date);
    if (!rows.length) continue;
    html += `<h2 style="margin:18px 0 6px;font-size:15px;border-bottom:1px solid ${C.rule};padding-bottom:4px;">${esc(longDay(date))}</h2>`;
    let lastStaff = '';
    for (const r of rows) {
      if (r.staff !== lastStaff) {
        html += `<div style="margin:10px 0 4px;font-size:12px;letter-spacing:0.08em;text-transform:uppercase;color:${C.gold};">${esc(r.staff)}</div>`;
        lastStaff = r.staff;
      }
      html += rowHtml(r, withSource);
    }
  }
  return html;
}

// ── THE DAY'S REPORT (0090) ──
// Everything booked since the last report, for any upcoming day, plus the
// moves and changes to appointments already in Hano - one email at 20:00
// instead of one per booking.
function reportEmail(rep: { date: string; rows: Row[]; changes: Alert[] }, site: string | null) {
  const n = rep.rows.length;
  // Cancellations more than a week ahead come here rather than at once (0092).
  const cancelled = rep.changes.filter((a) => a.kind === 'cancelled');
  const changed = rep.changes.filter((a) => a.kind !== 'cancelled');
  const c = changed.length;
  const x = cancelled.length;
  const parts = [
    n ? (n === 1 ? '1 new appointment' : `${n} new appointments`) : '',
    c ? (c === 1 ? '1 change' : `${c} changes`) : '',
    x ? (x === 1 ? '1 cancellation' : `${x} cancellations`) : '',
  ].filter(Boolean).join(', ');
  const subject = `Booked today (${shortDay(rep.date)}) – ${parts}`;

  let body = n
    ? `<p style="margin:0 0 6px;">Everything booked today for the coming days. Put these into Hano and tick them off in the staff panel.</p>`
    : '';
  const dates = [...new Set(rep.rows.map((r) => r.date))].sort();
  body += rowsByDay(dates, rep.rows, true);

  if (c) {
    body += `<h2 style="margin:22px 0 8px;font-size:15px;border-bottom:1px solid ${C.rule};padding-bottom:4px;">Moved or changed – update them in Hano</h2>`;
    for (const a of changed) {
      body += `<div style="margin:0 0 10px;padding:10px 12px;border:1px solid ${C.rule};border-radius:10px;background:#fff;">
        <div style="font-size:12px;letter-spacing:0.06em;text-transform:uppercase;color:${C.gold};">${esc(ACTION[a.kind] ?? a.kind)}</div>
        <div style="margin-top:3px;">${lines(a.detail)}</div></div>`;
    }
  }
  if (x) {
    body += `<h2 style="margin:22px 0 8px;font-size:15px;border-bottom:1px solid ${C.rule};padding-bottom:4px;">Cancelled – more than a week ahead</h2>`;
    for (const a of cancelled) {
      body += `<div style="margin:0 0 10px;padding:10px 12px;border:1px solid ${C.rule};border-radius:10px;background:#fff;">
        <div style="font-size:12px;letter-spacing:0.06em;text-transform:uppercase;color:#9b3b2e;">${esc(ACTION.cancelled)}</div>
        <div style="margin-top:3px;">${lines(a.detail)}</div></div>`;
    }
  }
  body += `<p style="margin:18px 0 0;color:${C.soft};font-size:12.5px;">Cancellations for the coming week are not in this report – they come to you the moment they happen.</p>`;
  return { subject, html: shell(`Booked today – ${longDay(rep.date)}`, body, site, 'Daily report') };
}

const ACTION: Record<Alert['kind'], string> = {
  new: 'New booking – add it to Hano',
  cancelled: 'Cancelled – remove it from Hano',
  moved: 'Moved – change it in Hano',
  edited: 'Changed – update it in Hano',
  late_cancelled: 'Late cancellation – remove it from Hano if you added it',
};

// The detail can run over several lines (a late cancellation: the
// appointment, then her phone and email, then how late it was).
const lines = (s: string) => esc(s).replace(/\r?\n/g, '<br />');

// ── LATE CANCELLATIONS (0078) ──
// A client cancelled her own appointment less than the notice time before
// (24 hours). Sent the moment it happens, whether or not the day's Hano list
// has gone out, with her name, phone and email so the salon can take it out
// of Hano and get in touch.
function lateEmail(alerts: Alert[], site: string | null) {
  const first = alerts[0];
  const who = first.detail.split('\n')[0].split(' · ')[0];
  const subject = alerts.length === 1
    ? `Late cancellation: ${who} – ${shortDay(first.date)}`
    : `${alerts.length} late cancellations`;
  let body = `<p style="margin:0 0 10px;">${alerts.length === 1 ? 'A client has' : 'Clients have'} cancelled less than 24 hours before the appointment, on the website. If it is in Hano, remove it there.</p>`;
  for (const a of alerts) {
    body += `<div style="margin:0 0 10px;padding:10px 12px;border:1px solid ${C.rule};border-radius:10px;background:#fff;">
      <div style="font-size:12px;letter-spacing:0.06em;text-transform:uppercase;color:#9b3b2e;">${esc(ACTION.late_cancelled)}</div>
      <div style="margin-top:3px;">${lines(a.detail)}</div></div>`;
  }
  return { subject, html: shell(alerts.length === 1 ? 'Late cancellation' : `Late cancellations – ${alerts.length}`, body, site) };
}

function alertsEmail(alerts: Alert[], site: string | null) {
  const first = alerts[0];
  const who = first.detail.split(' · ')[0];
  const subject = alerts.length === 1
    ? `Update Hano: ${who} – ${first.kind === 'new' ? 'new booking' : first.kind} (${shortDay(first.date)})`
    : `Update Hano: ${alerts.length} changes`;
  let body = `<p style="margin:0 0 10px;">These changed after the day's Hano list went out. Make the same change in Hano so nobody gets a reminder for the wrong time.</p>`;
  for (const a of alerts) {
    body += `<div style="margin:0 0 10px;padding:10px 12px;border:1px solid ${C.rule};border-radius:10px;background:#fff;">
      <div style="font-size:12px;letter-spacing:0.06em;text-transform:uppercase;color:${a.kind === 'cancelled' ? '#9b3b2e' : C.gold};">${esc(ACTION[a.kind] ?? a.kind)}</div>
      <div style="margin-top:3px;">${lines(a.detail)}</div></div>`;
  }
  return { subject, html: shell(alerts.length === 1 ? 'Update Hano' : `Update Hano – ${alerts.length} changes`, body, site) };
}

// ── EMAIL LIMIT (0089) ──
type LimitAlert = { key: string; kind: 'near_day' | 'near_month' | 'over'; used?: number; limit: number; stopped?: number; day?: string };
type LimitDue = { to: string | null; alerts: LimitAlert[]; used_today: number; used_month: number; day_limit: number; month_limit: number };

const UPGRADE = `To lift the limit, upgrade the Resend account to Pro (about $20 a month: 50,000 emails a month and no daily limit) at <a href="https://resend.com/settings/billing" style="color:${C.ink};">resend.com</a>.`;

function osloTime(d: Date) {
  return new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Oslo', hour: '2-digit', minute: '2-digit' }).format(d);
}

function limitEmail(a: LimitAlert, site: string | null) {
  const n = (x: number | undefined) => (x ?? 0).toLocaleString('en-GB');
  const now = new Date();
  if (a.kind === 'near_day') {
    const reset = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1));
    return {
      subject: `Email limit: ${n(a.used)} of ${n(a.limit)} emails sent today`,
      html: shell("Close to today's email limit", `<p style="margin:0 0 10px;">The booking system has sent <strong>${n(a.used)}</strong> of the <strong>${n(a.limit)}</strong> emails it can send in a day on the free Resend plan.</p>
        <p style="margin:0 0 10px;">If it reaches ${n(a.limit)}, nothing more goes out today – booking confirmations, reminders, Hano lists – until the count starts again at <strong>${osloTime(reset)}</strong> tonight. If that happens, you will get an email in the morning saying how many were not sent.</p>
        <p style="margin:0;color:${C.soft};">${UPGRADE}</p>`, site, 'Emails', 'Open the staff panel'),
    };
  }
  if (a.kind === 'near_month') {
    const next = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1));
    return {
      subject: `Email limit: ${n(a.used)} of ${n(a.limit)} emails sent this month`,
      html: shell("Close to this month's email limit", `<p style="margin:0 0 10px;">The booking system has sent <strong>${n(a.used)}</strong> of the <strong>${n(a.limit)}</strong> emails it can send in a month on the free Resend plan.</p>
        <p style="margin:0 0 10px;">If it reaches ${n(a.limit)}, no emails go out at all until <strong>1 ${MONTHS[next.getUTCMonth()]}</strong>.</p>
        <p style="margin:0;color:${C.soft};">${UPGRADE}</p>`, site, 'Emails', 'Open the staff panel'),
    };
  }
  const day = a.day ? longDay(a.day) : 'yesterday';
  return {
    subject: `${n(a.stopped)} email${a.stopped === 1 ? ' was' : 's were'} not sent – the email limit was reached (${a.day ? shortDay(a.day) : 'yesterday'})`,
    html: shell('The email limit was reached', `<p style="margin:0 0 10px;">On <strong>${esc(day)}</strong> the booking system reached the limit of ${n(a.limit)} emails a day, and <strong>${n(a.stopped)}</strong> email${a.stopped === 1 ? '' : 's'} to clients could not be sent.</p>
      <p style="margin:0 0 10px;">They show in the staff panel as <strong>"emails not sent"</strong> – check them there, and send or tell the clients another way if needed. Emails are going out again now.</p>
      <p style="margin:0;color:${C.soft};">${UPGRADE}</p>`, site, 'Emails', 'Open the staff panel'),
  };
}

// Never lets a problem here stop the Hano list or its alerts.
async function emailLimit(site: string | null) {
  try {
    const lim: LimitDue = await rpc('email_limit_due');
    if (!lim?.to || !lim.alerts?.length) return { used_today: lim?.used_today, used_month: lim?.used_month, sent: 0 };
    const results = [];
    for (const a of lim.alerts) {
      const m = limitEmail(a, site);
      const r = await sendEmail(lim.to, m.subject, m.html);
      if (r.ok) await rpc('email_limit_alert_sent', { p_key: a.key });
      results.push({ key: a.key, ...r });
    }
    return { used_today: lim.used_today, used_month: lim.used_month, results };
  } catch (e) {
    return { error: String((e as Error).message ?? e) };
  }
}

// ── HANDLER ──
Deno.serve(async (req) => {
  if (req.method !== 'POST') return json({ error: 'POST only' }, 405);
  const given = req.headers.get('x-outbox-key') ?? '';
  if (!OUTBOX_SECRET || !timingSafeEqual(given, OUTBOX_SECRET)) return json({ error: 'Forbidden' }, 403);

  let action = 'tick';
  try { action = (await req.json()).action ?? 'tick'; } catch { /* empty body = tick */ }

  try {
    if (action === 'test') {
      // A sample of the next list, sent now, marked [Test]. Claims nothing,
      // so the real one still goes at 16:00.
      const p: Due = await rpc('hano_mail_preview');
      if (!p.email) return json({ ok: false, reason: 'No hano_email set' });
      const m = digestEmail(p.digest ?? { dates: [], rows: [] }, p.site ?? null, true);
      return json({ ...(await sendEmail(p.email, m.subject, m.html)), to: p.email, subject: m.subject });
    }

    const due: Due = await rpc('hano_mail_due');
    const out: Record<string, unknown> = {};
    out.limit = await emailLimit(due.site ?? null);
    if (!due.email) return json({ ok: false, reason: 'No hano_email set', ...out });

    if (due.digest) {
      const m = digestEmail(due.digest, due.site ?? null);
      const r = await sendEmail(due.email, m.subject, m.html);
      if (r.ok) await rpc('hano_mail_sent', { p_dates: due.digest.dates, p_alert_ids: [], p_recipient: due.email, p_count: due.digest.rows.length });
      else await rpc('hano_mail_failed', { p_dates: due.digest.dates });
      out.digest = { ...r, dates: due.digest.dates, rows: due.digest.rows.length };
    }

    if (due.report) {
      const m = reportEmail(due.report, due.site ?? null);
      const r = await sendEmail(due.email, m.subject, m.html);
      if (r.ok) {
        await rpc('hano_report_sent', {
          p_date: due.report.date, p_alert_ids: due.report.alert_ids ?? [],
          p_recipient: due.email, p_count: due.report.rows.length,
        });
      } else await rpc('hano_report_failed', { p_date: due.report.date });
      out.report = { ...r, rows: due.report.rows.length, changes: due.report.changes.length };
    }

    // Late cancellations in an email of their own, so the subject says so.
    const late = (due.alerts ?? []).filter((a) => a.kind === 'late_cancelled');
    const other = (due.alerts ?? []).filter((a) => a.kind !== 'late_cancelled');

    if (late.length) {
      const m = lateEmail(late, due.site ?? null);
      const r = await sendEmail(due.email, m.subject, m.html);
      if (r.ok) await rpc('hano_mail_sent', { p_dates: [], p_alert_ids: late.map((a) => a.id), p_recipient: due.email, p_count: 0 });
      out.late = { ...r, count: late.length };
    }

    if (other.length) {
      const m = alertsEmail(other, due.site ?? null);
      const r = await sendEmail(due.email, m.subject, m.html);
      if (r.ok) await rpc('hano_mail_sent', { p_dates: [], p_alert_ids: other.map((a) => a.id), p_recipient: due.email, p_count: 0 });
      out.alerts = { ...r, count: other.length };
    }
    return json({ ok: true, ...out });
  } catch (e) {
    return json({ ok: false, error: String((e as Error).message ?? e) }, 500);
  }
});
