// ── MY APPOINTMENTS ── (/appointments and /appointments/<code>)
//
// An appointment opens only from the private link in the client's own email
// (migration 0069). Typing an email address and a phone number used to show
// every booking for them and let whoever typed them cancel - so anyone who
// knew both could. Now:
// - /appointments/<code> shows that one appointment, with Cancel.
// - /appointments asks for an email address and sends fresh links to it, and
//   only to it. The page says the same thing whether or not that address has
//   a booking, so it cannot be used to find out who is a client.
// Email only: the salon has no SMS. Anyone who cannot get into her email
// messages the salon on Instagram.
import { getBookingByLink, cancelBookingByLink, requestBookingLinks } from '/js/supabase-client.js';

const PHONE = '+47 45 39 76 31';
const PHONE_HREF = 'tel:+4745397631';
const IG_URL = 'https://www.instagram.com/studioserena.hair';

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

// ── THE LINK ──
// /appointments/<code>; ?b=<code> is accepted as well.
const token = (location.pathname.match(/^\/appointments\/([a-f0-9]{32,128})\/?$/i) || [])[1]
  || new URLSearchParams(location.search).get('b') || '';

let booking = null;      // what the link opened, once loaded
let state = 'idle';      // idle | loading | shown | missing | failed
let confirming = false;  // the "are you sure" step under Cancel
let justCancelled = false;
let cancelError = '';
let sentTo = '';         // the address the last "email me my link" went to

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
    view.innerHTML = `<p class="appt-loading">${t('Opening your appointment…', 'Åpner timen din…')}</p>`;
    lookup.hidden = true;
    return;
  }
  if (state === 'missing' || state === 'failed') {
    view.innerHTML = `
      <div class="appt-notice">
        <i class="fa-regular fa-calendar-xmark"></i>
        <h2>${state === 'failed'
          ? t('We could not open your appointment', 'Vi fikk ikke åpnet timen din')
          : t('This link does not work any more', 'Denne lenken virker ikke lenger')}</h2>
        <p>${state === 'failed'
          ? t('Please try again in a moment.', 'Prøv igjen om litt.')
          : t('A link works until 30 days after the appointment. For an appointment coming up, get a new link below.',
              'En lenke virker til 30 dager etter timen. Gjelder det en time som kommer, kan du få en ny lenke under.')}</p>
      </div>`;
    lookup.hidden = false;
    lookupTitle.hidden = false;
    renderSent();
    return;
  }
  view.innerHTML = cardHtml(booking);
  lookup.hidden = true;
  wireCard();
}

function priceTag(b) {
  if (b.amount_charged != null) return `<span class="appt-card-price">${t('Paid', 'Betalt')} ${kr(b.amount_charged)}</span>`;
  if (b.expected_total == null) return '';
  return `<span class="appt-card-price">${b.expected_total_is_estimate ? t('From ', 'Fra ') : ''}${kr(b.expected_total)}</span>`;
}

function cardHtml(b) {
  const upcoming = !b.is_past && (b.status === 'pending' || b.status === 'confirmed');
  let footer = '';
  if (justCancelled) {
    footer = `<p class="appt-done"><i class="fa-solid fa-check"></i> ${t(
      'Your appointment is cancelled. We have emailed you a confirmation.',
      'Timen din er avbestilt. Vi har sendt deg en bekreftelse på e-post.')}</p>`;
  }
  if (b.status === 'cancelled' && b.late_cancellation && b.cancellation_fee != null) {
    footer += `<p class="appt-fee-note">${t(
      `Cancelled less than ${b.notice_hours} hours before, so a late-cancellation fee of ${kr(b.cancellation_fee)} applies.`,
      `Avbestilt mindre enn ${b.notice_hours} timer før, så det gjelder et gebyr for sen avbestilling på ${kr(b.cancellation_fee)}.`)}</p>`;
  }
  if (b.can_cancel) {
    footer += confirming ? confirmHtml(b) : `
      <div class="appt-actions">
        <button type="button" class="appt-cancel-btn" data-act="ask">${t('Cancel appointment', 'Avbestill timen')}</button>
      </div>
      <p class="appt-change">${t(
        'Want a different time? Cancel this one and book a new time, or message us on Instagram.',
        'Vil du ha en annen tid? Avbestill denne og bestill en ny, eller send oss en melding på Instagram.')}</p>`;
  } else if (upcoming) {
    footer += `<p class="appt-change">${t(
      `To change or cancel it now, call us on <a href="${PHONE_HREF}">${PHONE}</a>.`,
      `For å endre eller avbestille nå, ring oss på <a href="${PHONE_HREF}">${PHONE}</a>.`)}</p>`;
  }
  if (cancelError) footer += `<p class="appt-error" role="alert">${esc(cancelError)}</p>`;

  return `
    ${b.first_name ? `<p class="appt-hello">${t('Hi', 'Hei')} ${esc(b.first_name)}</p>` : ''}
    <article class="appt-card">
      <div class="appt-card-info">
        <div class="appt-card-service">${esc(b.service_name || t('Appointment', 'Time'))}</div>
        <div class="appt-card-meta">${esc(whenText(b.date, b.start_time))}${b.staff_name ? ` · ${t('with', 'med')} ${esc(b.staff_name)}` : ''}</div>
        ${b.addons ? `<div class="appt-card-addons">+ ${esc(b.addons)}</div>` : ''}
        <div class="appt-card-tags">
          <span class="appt-card-status ${esc(b.status)}">${esc(statusWord(b.status))}</span>
          ${priceTag(b)}
          ${b.booking_ref ? `<span class="appt-card-ref">${t('Ref', 'Ref.')} ${esc(b.booking_ref)}</span>` : ''}
        </div>
        <div class="appt-card-place"><i class="fa-solid fa-location-dot"></i> Torshovgata 5H, 0476 Oslo</div>
      </div>
      ${footer ? `<div class="appt-card-foot">${footer}</div>` : ''}
    </article>
    <p class="appt-more"><a href="/book">${t('Book another appointment', 'Bestill en ny time')}</a>
      <span aria-hidden="true">·</span>
      <button type="button" class="appt-linklike" data-act="other">${t('Links to my other appointments', 'Lenker til de andre timene mine')}</button></p>`;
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
        `If something has come up, call us on <a href="${PHONE_HREF}">${PHONE}</a> first - we would much rather help.`,
        `Har det skjedd noe, ring oss gjerne på <a href="${PHONE_HREF}">${PHONE}</a> først - vi hjelper deg heller.`)}</span>`;
  }
  return `
    <div class="appt-confirm${b.is_late ? ' late' : ''}" role="alertdialog" aria-live="assertive">
      <p>${msg}</p>
      <div class="appt-actions">
        <button type="button" class="appt-cancel-btn danger" data-act="cancel">${b.is_late
          ? t('Cancel anyway', 'Avbestill likevel') : t('Yes, cancel it', 'Ja, avbestill')}</button>
        <button type="button" class="appt-keep-btn" data-act="keep">${t('Keep my appointment', 'Behold timen')}</button>
      </div>
    </div>`;
}

function wireCard() {
  view.querySelectorAll('[data-act]').forEach((btn) => btn.addEventListener('click', async () => {
    const act = btn.dataset.act;
    if (act === 'ask') { confirming = true; cancelError = ''; render(); focusFirst('[data-act="keep"]'); return; }
    if (act === 'keep') { confirming = false; render(); focusFirst('[data-act="ask"]'); return; }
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
      const { error } = await cancelBookingByLink(token).catch(() => ({ error: {} }));
      if (error) {
        confirming = false;
        cancelError = cancelMessage(error.message);
        await load();
        return;
      }
      confirming = false;
      justCancelled = true;
      cancelError = '';
      await load();
    }
  }));
}

function focusFirst(sel) {
  const el = view.querySelector(sel);
  if (el) el.focus();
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
  return t(`That did not work. Please try again, or call us on ${PHONE} and we will cancel it for you.`,
    `Det gikk ikke. Prøv igjen, eller ring oss på ${PHONE}, så avbestiller vi for deg.`);
}

async function load() {
  if (!booking) { state = 'loading'; render(); }
  const { data, error } = await getBookingByLink(token).catch(() => ({ error: {} }));
  if (error) {
    state = booking ? 'shown' : 'failed';
  } else {
    const row = Array.isArray(data) ? data[0] : data;
    booking = row || null;
    state = row ? 'shown' : 'missing';
  }
  // The bell in the nav shows a dot while there is an appointment to come.
  if (booking) {
    const active = !booking.is_past && (booking.status === 'pending' || booking.status === 'confirmed');
    sessionStorage.setItem('ss_upcoming_count', active ? '1' : '0');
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
        `If <b>${esc(sentTo)}</b> has an appointment coming up with us, we have sent it a link to each one. It can take a few minutes, so check your spam folder too.`,
        `Har <b>${esc(sentTo)}</b> en time hos oss som kommer, har vi sendt en lenke til hver av dem. Det kan ta noen minutter, så sjekk søppelpost også.`)}</p>
      <p>${t('Nothing there? Message us on Instagram', 'Ingenting der? Send oss en melding på Instagram')}
        <a href="${IG_URL}" target="_blank" rel="noopener noreferrer">@studioserena.hair</a>.</p>
    </div>`;
}

function requestMessage(m) {
  const msg = String(m || '');
  if (/Enter the email address/i.test(msg)) return t('Enter the email address you booked with.', 'Skriv inn e-postadressen du bestilte med.');
  if (/already sent links/i.test(msg)) {
    return t('We have already sent links to this address. Check your inbox and spam folder, or try again in an hour.',
      'Vi har allerede sendt lenker til denne adressen. Sjekk innboksen og søppelpost, eller prøv igjen om en time.');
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
