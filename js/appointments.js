// ── MY APPOINTMENTS ── (/appointments and /appointments/<code>)
//
// Her appointments open only from the private link in her own email
// (migration 0069). Typing an email address and a phone number used to show
// every booking for them and let whoever typed them cancel - so anyone who
// knew both could. Now:
// - /appointments/<code> shows every appointment booked with the same email
//   address as the one the link was sent for (0078): the ones coming up, each
//   with Cancel, and the ones she has already had. Any of her links does it,
//   the ones already sitting in old emails included.
// - /appointments asks for an email address and sends one fresh link to it,
//   and only to it. The page says the same thing whether or not that address
//   has a booking, so it cannot be used to find out who is a client.
// Email only: the salon has no SMS. Anyone who cannot get into her email
// messages the salon on Instagram.
import {
  getMyAppointments, cancelMyAppointment,
  getBookingByLink, cancelBookingByLink, requestBookingLinks,
} from '/js/supabase-client.js?v=80';

const PHONE = '+47 45 39 76 31';
const PHONE_HREF = 'https://wa.me/4745397631';   // the number is reached on WhatsApp, not by calling
const IG_URL = 'https://www.instagram.com/studioserena.hair';
const PAST_SHOWN = 5; // earlier appointments shown before "Show all"

const view = document.getElementById('apptView');
const lookup = document.getElementById('apptLookup');
const lookupTitle = document.getElementById('lookupTitle');
const form = document.getElementById('lookupForm');
const emailInput = document.getElementById('lookupEmail');
const lookupBtn = document.getElementById('lookupBtn');
const errorBox = document.getElementById('lookupError');
const sentBox = document.getElementById('lookupSent');

// The email + phone lookup kept these for the session. Nothing is kept now.
sessionStorage.removeItem('ss_lookup_email');
sessionStorage.removeItem('ss_lookup_phone');

function lang() { return (window._getLang && window._getLang()) === 'no' ? 'no' : 'en'; }
const t = (en, no) => (lang() === 'no' ? no : en);

function esc(v) {
  return String(v ?? '').replace(/[&<>"']/g, (c) => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
  ));
}

function kr(n) { return Number(n).toLocaleString('nb-NO') + ' kr'; }

function whenText(date, time) {
  const d = new Date(`${date}T12:00:00`);
  const sameYear = d.getFullYear() === new Date().getFullYear();
  const day = d.toLocaleDateString(lang() === 'no' ? 'nb-NO' : 'en-GB', {
    weekday: 'long', day: 'numeric', month: 'long', ...(sameYear ? {} : { year: 'numeric' }),
  });
  return `${day.charAt(0).toUpperCase()}${day.slice(1)} ${t('at', 'kl.')} ${String(time || '').slice(0, 5)}`;
}

const STATUS = {
  pending: ['Awaiting confirmation', 'Venter på bekreftelse'],
  confirmed: ['Confirmed', 'Bekreftet'],
  arrived: ['Checked in', 'Ankommet'],
  completed: ['Completed', 'Fullført'],
  cancelled: ['Cancelled', 'Avbestilt'],
  no_show: ['Missed', 'Ikke møtt'],
};
const statusWord = (s) => (STATUS[s] ? t(STATUS[s][0], STATUS[s][1]) : s);

// The service and add-ons in the page's language (0078 sends both).
const serviceName = (b) => (lang() === 'no' ? b.service_name_no || b.service_name : b.service_name);
const addonNames = (b) => (lang() === 'no' ? b.addons_no || b.addons : b.addons);

// ── THE LINK ──
// /appointments/<code>; ?b=<code> is accepted as well.
const token = (location.pathname.match(/^\/appointments\/([a-f0-9]{32,128})\/?$/i) || [])[1]
  || new URLSearchParams(location.search).get('b') || '';

let rows = null;          // every appointment the link opens, once loaded
let single = false;       // the database is older than 0078: only the link's own one
let state = 'idle';       // idle | loading | shown | missing | failed
let confirming = '';      // the booking_ref showing the "are you sure" step
const cancelledNow = new Set(); // refs cancelled on this page, this visit
const cancelErrors = {};  // ref -> message
let showAllPast = false;
let sentTo = '';          // the address the last "email me my link" went to

const isActive = (b) => b.status === 'pending' || b.status === 'confirmed';

function upcomingRows() {
  return (rows || [])
    .filter((b) => !b.is_past && (isActive(b)
      // A cancellation stays on the list while she is here to see it went
      // through, and while it carries a late-cancellation fee she should know of.
      || (b.status === 'cancelled' && !b.was_declined
        && (cancelledNow.has(b.booking_ref) || (b.late_cancellation && b.cancellation_fee != null)))))
    .sort((a, b) => `${a.date} ${a.start_time}`.localeCompare(`${b.date} ${b.start_time}`));
}

function pastRows() {
  return (rows || [])
    .filter((b) => b.is_past && ['confirmed', 'arrived', 'completed'].includes(b.status))
    .sort((a, b) => `${b.date} ${b.start_time}`.localeCompare(`${a.date} ${a.start_time}`));
}

function render() {
  if (!token) {
    view.hidden = true;
    lookup.hidden = false;
    lookupTitle.hidden = true;
    renderSent();
    return;
  }
  view.hidden = false;
  if (state === 'loading' || state === 'idle') {
    view.innerHTML = `<p class="appt-loading">${t('Opening your appointments…', 'Åpner timene dine…')}</p>`;
    lookup.hidden = true;
    return;
  }
  if (state === 'missing' || state === 'failed') {
    view.innerHTML = `
      <div class="appt-notice">
        <i class="fa-regular fa-calendar-xmark"></i>
        <h2>${state === 'failed'
          ? t('We could not open your appointments', 'Vi fikk ikke åpnet timene dine')
          : t('This link does not work any more', 'Denne lenken virker ikke lenger')}</h2>
        <p>${state === 'failed'
          ? t('Please try again in a moment.', 'Prøv igjen om litt.')
          : t('Get a new link below - it shows all your appointments.',
              'Få en ny lenke under - den viser alle timene dine.')}</p>
      </div>`;
    lookup.hidden = false;
    lookupTitle.hidden = false;
    renderSent();
    return;
  }
  view.innerHTML = listHtml();
  lookup.hidden = true;
  wireList();
}

function priceTag(b) {
  if (b.amount_charged != null) return `<span class="appt-card-price">${t('Paid', 'Betalt')} ${kr(b.amount_charged)}</span>`;
  if (b.expected_total == null) return '';
  return `<span class="appt-card-price">${b.expected_total_is_estimate ? t('From ', 'Fra ') : ''}${kr(b.expected_total)}</span>`;
}

function listHtml() {
  const me = (rows || []).find((b) => b.from_link) || (rows || [])[0];
  const up = upcomingRows();
  const past = pastRows();
  const pastShown = showAllPast ? past : past.slice(0, PAST_SHOWN);

  let html = me && me.first_name ? `<p class="appt-hello">${t('Hi', 'Hei')} ${esc(me.first_name)}</p>` : '';

  html += `<h2 class="appt-section-title">${t('Coming up', 'Kommende timer')}</h2>`;
  html += up.length
    ? `<div class="appt-list">${up.map(upcomingCardHtml).join('')}</div>`
    : `<p class="appt-empty">${t('You have no appointments coming up.', 'Du har ingen timer fremover.')}
        <a href="/book">${t('Book a time', 'Bestill en time')}</a></p>`;

  if (past.length) {
    html += `<h2 class="appt-section-title">${t('Your earlier appointments', 'Timene du har hatt')}</h2>
      <div class="appt-list">${pastShown.map(pastCardHtml).join('')}</div>`;
    if (past.length > pastShown.length) {
      html += `<p class="appt-more"><button type="button" class="appt-linklike" data-act="more">${t(
        `Show all ${past.length}`, `Vis alle ${past.length}`)}</button></p>`;
    }
  }

  html += `<p class="appt-more"><a href="/book">${t('Book another appointment', 'Bestill en ny time')}</a></p>`;
  if (single) {
    // The database is older than 0078 and gave this one appointment only.
    html += `<p class="appt-more"><button type="button" class="appt-linklike" data-act="other">${t(
      'Links to my other appointments', 'Lenker til de andre timene mine')}</button></p>`;
  }
  return html;
}

function upcomingCardHtml(b) {
  const ref = b.booking_ref;
  let footer = '';
  if (cancelledNow.has(ref) && b.status === 'cancelled') {
    footer = `<p class="appt-done"><i class="fa-solid fa-check"></i> ${t(
      'This appointment is cancelled. We have emailed you a confirmation.',
      'Timen er avbestilt. Vi har sendt deg en bekreftelse på e-post.')}</p>`;
  }
  if (b.status === 'cancelled' && b.late_cancellation && b.cancellation_fee != null) {
    footer += `<p class="appt-fee-note">${t(
      `Cancelled less than ${b.notice_hours} hours before, so a late-cancellation fee of ${kr(b.cancellation_fee)} applies.`,
      `Avbestilt mindre enn ${b.notice_hours} timer før, så det gjelder et gebyr for sen avbestilling på ${kr(b.cancellation_fee)}.`)}</p>`;
  }
  if (b.can_cancel) {
    footer += confirming === ref ? confirmHtml(b) : `
      <div class="appt-actions">
        <button type="button" class="appt-cancel-btn" data-act="ask" data-ref="${esc(ref)}">${t('Cancel appointment', 'Avbestill timen')}</button>
      </div>
      <p class="appt-change">${t(
        'Want a different time? Cancel this one and book a new time, or message us on Instagram.',
        'Vil du ha en annen tid? Avbestill denne og bestill en ny, eller send oss en melding på Instagram.')}</p>`;
  } else if (isActive(b)) {
    footer += `<p class="appt-change">${t(
      `To change or cancel it now, send us a WhatsApp message on <a href="${PHONE_HREF}" target="_blank" rel="noopener noreferrer">${PHONE}</a>.`,
      `For å endre eller avbestille nå, send oss en WhatsApp-melding på <a href="${PHONE_HREF}" target="_blank" rel="noopener noreferrer">${PHONE}</a>.`)}</p>`;
  }
  if (cancelErrors[ref]) footer += `<p class="appt-error" role="alert">${esc(cancelErrors[ref])}</p>`;

  return `
    <article class="appt-card${b.status === 'cancelled' ? ' is-cancelled' : ''}" data-card="${esc(ref)}">
      <div class="appt-card-info">
        <div class="appt-card-service">${esc(serviceName(b) || t('Appointment', 'Time'))}</div>
        <div class="appt-card-meta">${esc(whenText(b.date, b.start_time))}${b.staff_name ? ` · ${t('with', 'hos')} ${esc(b.staff_name)}` : ''}</div>
        ${addonNames(b) ? `<div class="appt-card-addons">+ ${esc(addonNames(b))}</div>` : ''}
        <div class="appt-card-tags">
          <span class="appt-card-status ${esc(b.status)}">${esc(statusWord(b.status))}</span>
          ${b.status === 'cancelled' ? '' : priceTag(b)}
          ${ref ? `<span class="appt-card-ref">${t('Ref', 'Ref.')} ${esc(ref)}</span>` : ''}
        </div>
        <div class="appt-card-place"><i class="fa-solid fa-location-dot"></i> Torshovgata 5H, 0476 Oslo</div>
      </div>
      ${footer ? `<div class="appt-card-foot">${footer}</div>` : ''}
    </article>`;
}

function pastCardHtml(b) {
  return `
    <article class="appt-card is-past">
      <div class="appt-card-info">
        <div class="appt-card-service">${esc(serviceName(b) || t('Appointment', 'Time'))}</div>
        <div class="appt-card-meta">${esc(whenText(b.date, b.start_time))}${b.staff_name ? ` · ${t('with', 'hos')} ${esc(b.staff_name)}` : ''}</div>
        ${addonNames(b) ? `<div class="appt-card-addons">+ ${esc(addonNames(b))}</div>` : ''}
        ${b.amount_charged != null ? `<div class="appt-card-tags">${priceTag(b)}</div>` : ''}
      </div>
    </article>`;
}

function confirmHtml(b) {
  let msg;
  if (!b.is_late) {
    msg = `<strong>${t('Cancel this appointment?', 'Avbestille timen?')}</strong> ${t('There is nothing to pay.', 'Det koster ingenting.')}`;
  } else {
    const fee = b.fee != null
      ? `${kr(b.fee)}${b.fee_is_estimate ? t(' (about - we will confirm the exact amount)', ' (omtrent - vi bekrefter nøyaktig beløp)') : ''}`
      : t('a late-cancellation fee', 'et gebyr for sen avbestilling');
    msg = `<strong>${t('This is a late cancellation.', 'Dette er en sen avbestilling.')}</strong> `
      + t(`Your appointment is less than ${b.notice_hours} hours away, so under our cancellation policy ${fee} will be charged.`,
          `Timen din er om mindre enn ${b.notice_hours} timer, så etter avbestillingsreglene våre belastes ${fee}.`)
      + `<span class="appt-confirm-tip">${t(
        `If something has come up, send us a WhatsApp message on <a href="${PHONE_HREF}" target="_blank" rel="noopener noreferrer">${PHONE}</a> first - we would much rather help.`,
        `Har det skjedd noe, send oss gjerne en WhatsApp-melding på <a href="${PHONE_HREF}" target="_blank" rel="noopener noreferrer">${PHONE}</a> først - vi hjelper deg heller.`)}</span>`;
  }
  return `
    <div class="appt-confirm${b.is_late ? ' late' : ''}" role="alertdialog" aria-live="assertive">
      <p>${msg}</p>
      <div class="appt-actions">
        <button type="button" class="appt-cancel-btn danger" data-act="cancel" data-ref="${esc(b.booking_ref)}">${b.is_late
          ? t('Cancel anyway', 'Avbestill likevel') : t('Yes, cancel it', 'Ja, avbestill')}</button>
        <button type="button" class="appt-keep-btn" data-act="keep" data-ref="${esc(b.booking_ref)}">${t('Keep my appointment', 'Behold timen')}</button>
      </div>
    </div>`;
}

function wireList() {
  view.querySelectorAll('[data-act]').forEach((btn) => btn.addEventListener('click', async () => {
    const act = btn.dataset.act;
    const ref = btn.dataset.ref || '';
    if (act === 'ask') {
      confirming = ref;
      delete cancelErrors[ref];
      render();
      focusIn(ref, '[data-act="keep"]');
      return;
    }
    if (act === 'keep') { confirming = ''; render(); focusIn(ref, '[data-act="ask"]'); return; }
    if (act === 'more') { showAllPast = true; render(); return; }
    if (act === 'other') {
      lookup.hidden = false;
      lookupTitle.hidden = false;
      renderSent();
      lookup.scrollIntoView({ behavior: 'smooth', block: 'start' });
      emailInput.focus({ preventScroll: true });
      return;
    }
    if (act === 'cancel') {
      view.querySelectorAll('.appt-confirm button').forEach((b) => { b.disabled = true; });
      btn.textContent = t('Cancelling…', 'Avbestiller…');
      const { error } = await (single ? cancelBookingByLink(token) : cancelMyAppointment(token, ref))
        .catch(() => ({ error: {} }));
      confirming = '';
      if (error) {
        cancelErrors[ref] = cancelMessage(error.message);
      } else {
        delete cancelErrors[ref];
        cancelledNow.add(ref);
      }
      await load();
      focusIn(ref, '.appt-done, .appt-error');
    }
  }));
}

function focusIn(ref, sel) {
  const card = ref ? view.querySelector(`[data-card="${CSS.escape(ref)}"]`) : view;
  const el = card && card.querySelector(sel);
  if (!el) return;
  if (!el.matches('button, a')) el.setAttribute('tabindex', '-1');
  el.focus();
}

function cancelMessage(m) {
  const msg = String(m || '');
  if (/already started/i.test(msg)) {
    return t('This appointment has already started, so it cannot be cancelled here.', 'Timen har allerede begynt, så den kan ikke avbestilles her.');
  }
  if (/already cancelled or finished/i.test(msg)) {
    return t('This appointment is already cancelled or finished.', 'Denne timen er allerede avbestilt eller ferdig.');
  }
  if (/does not work/i.test(msg)) {
    return t('This link does not work any more.', 'Denne lenken virker ikke lenger.');
  }
  return t(`That did not work. Please try again, or send us a WhatsApp message on ${PHONE} and we will cancel it for you.`,
    `Det gikk ikke. Prøv igjen, eller send oss en WhatsApp-melding på ${PHONE}, så avbestiller vi for deg.`);
}

// Before 0078 is in the database there is no list to ask for: the link's own
// appointment is shown on its own instead, as it always was.
const noSuchFunction = (e) => !!e && (e.code === 'PGRST202' || /could not find the function/i.test(e.message || ''));

async function fetchRows() {
  if (!single) {
    const res = await getMyAppointments(token).catch(() => ({ error: {} }));
    if (!noSuchFunction(res.error)) return res;
    single = true;
  }
  const res = await getBookingByLink(token).catch(() => ({ error: {} }));
  if (res.error) return res;
  return { data: (res.data || []).map((b) => ({ ...b, from_link: true })), error: null };
}

async function load() {
  if (!rows) { state = 'loading'; render(); }
  const { data, error } = await fetchRows();
  if (error) {
    state = rows ? 'shown' : 'failed';
  } else {
    rows = Array.isArray(data) ? data : (data ? [data] : []);
    state = rows.length ? 'shown' : 'missing';
  }
  // The bell in the nav shows a dot while there is an appointment to come.
  if (rows && rows.length) {
    const count = rows.filter((b) => !b.is_past && isActive(b)).length;
    sessionStorage.setItem('ss_upcoming_count', String(count));
  }
  render();
}

// ── EMAIL ME MY LINK ──
function showError(msg) {
  errorBox.textContent = msg;
  errorBox.classList.add('visible');
}
function clearError() {
  errorBox.classList.remove('visible');
  errorBox.textContent = '';
}

function renderSent() {
  if (!sentTo) { sentBox.hidden = true; return; }
  sentBox.hidden = false;
  sentBox.innerHTML = `
    <i class="fa-regular fa-envelope"></i>
    <div>
      <strong>${t('Check your email', 'Sjekk e-posten din')}</strong>
      <p>${t(
        `If <b>${esc(sentTo)}</b> has booked with us, we have sent it a link to your appointments. It can take a few minutes, so check your spam folder too.`,
        `Har <b>${esc(sentTo)}</b> bestilt time hos oss, har vi sendt en lenke til timene dine. Det kan ta noen minutter, så sjekk søppelpost også.`)}</p>
      <p>${t('Nothing there? Message us on Instagram', 'Ingenting der? Send oss en melding på Instagram')}
        <a href="${IG_URL}" target="_blank" rel="noopener noreferrer">@studioserena.hair</a>.</p>
    </div>`;
}

function requestMessage(m) {
  const msg = String(m || '');
  if (/Enter the email address/i.test(msg)) return t('Enter the email address you booked with.', 'Skriv inn e-postadressen du bestilte med.');
  if (/already sent links/i.test(msg)) {
    return t('We have already sent a link to this address. Check your inbox and spam folder, or try again in an hour.',
      'Vi har allerede sendt en lenke til denne adressen. Sjekk innboksen og søppelpost, eller prøv igjen om en time.');
  }
  if (/cannot send links just now/i.test(msg)) {
    return t('We cannot send links just now. Message us on Instagram @studioserena.hair and we will help.',
      'Vi kan ikke sende lenker akkurat nå. Send oss en melding på Instagram @studioserena.hair, så hjelper vi deg.');
  }
  return t('Something went wrong. Please try again, or message us on Instagram @studioserena.hair.',
    'Noe gikk galt. Prøv igjen, eller send oss en melding på Instagram @studioserena.hair.');
}

form.addEventListener('submit', async (e) => {
  e.preventDefault();
  clearError();
  const email = emailInput.value.trim();
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) {
    showError(t('Enter the email address you booked with.', 'Skriv inn e-postadressen du bestilte med.'));
    emailInput.focus();
    return;
  }
  lookupBtn.disabled = true;
  lookupBtn.textContent = t('Sending…', 'Sender…');
  const { error } = await requestBookingLinks(email, lang()).catch(() => ({ error: {} }));
  lookupBtn.disabled = false;
  lookupBtn.textContent = t('Email me my link', 'Send meg lenken');
  if (error) { showError(requestMessage(error.message)); return; }
  sentTo = email;
  form.reset();
  renderSent();
});

// The words follow the language switch in the nav.
document.addEventListener('lang:changed', () => {
  if (!lookupBtn.disabled) lookupBtn.textContent = t('Email me my link', 'Send meg lenken');
  if (errorBox.classList.contains('visible')) clearError();
  render();
});

render();
if (token) load();
