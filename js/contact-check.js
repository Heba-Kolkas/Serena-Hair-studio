// ── IS THIS A REAL PHONE NUMBER AND A REAL EMAIL? ──
//
// Used wherever a client's contact details are typed in: the booking form,
// the waiting list and the staff panel. The database checks the same things
// again (migration 0065), so a page that skips this cannot save rubbish
// either; this is the part that explains the problem in words.
//
// Phone: Google's numbering rules (libphonenumber), mobile numbers only -
// the reminders go out by SMS. A bare 8-digit number is read as Norwegian;
// anything else needs its country code. Saved as +4791234567.
// Email: a strict shape check, a "did you mean gmail.com?" for the usual
// slips, and a lookup that the part after the @ exists and takes email.
//
// None of this proves the number or address belongs to her - only a code
// sent to it could. It does stop "12", "ab", "x@x" and "ada@gmial.con".

import { checkEmailDomain } from '/js/supabase-client.js?v=80';

const PHONE_LIB = '/js/vendor/libphonenumber-mobile-1.13.17.esm.js';
let phoneLib = null;

/** Starts fetching the number rules (34 KB) before they are needed. */
export function preloadPhoneCheck() {
  if (!phoneLib) phoneLib = import(PHONE_LIB).catch(() => null);
  return phoneLib;
}

// If the rules file cannot load, a plain test stands in rather than blocking
// the booking: Norwegian mobiles (4xx / 9xx), or + country code and 8-15 digits.
function roughPhone(text) {
  let d = text.replace(/[\s().\-/]/g, '').replace(/^00/, '+');
  if (/^\+47/.test(d)) d = d.slice(3);
  if (/^[49]\d{7}$/.test(d)) return { ok: true, e164: '+47' + d, pretty: '+47 ' + d };
  if (/^\+[1-9]\d{7,14}$/.test(d) && !/^\+47/.test(d)) return { ok: true, e164: d, pretty: d };
  return { ok: false, reason: 'invalid' };
}

/** { ok, e164, pretty } or { ok: false, reason: 'empty' | 'invalid' } */
export async function checkPhone(raw) {
  const text = String(raw || '').trim().replace(/^tel:\s*/i, '');
  if (!text) return { ok: false, reason: 'empty' };
  if (/[a-zæøå]/i.test(text)) return { ok: false, reason: 'invalid' };
  const lib = await preloadPhoneCheck();
  if (!lib) return roughPhone(text);
  const n = lib.parsePhoneNumberFromString(text, 'NO');
  if (!n || !n.isValid()) return { ok: false, reason: 'invalid' };
  return { ok: true, e164: n.number, pretty: n.formatInternational(), country: n.country };
}

// One rule for the shape of an address, the same as the database's: no
// spaces, one @, something before it, and after it a real-looking domain
// ending in a letters-only extension of two or more (".no", ".com").
const EMAIL_RE = /^(?=.{6,254}$)(?=[^@]{1,64}@)[A-Za-z0-9!#$%&'*+/=?^_`{|}~-]+(?:\.[A-Za-z0-9!#$%&'*+/=?^_`{|}~-]+)*@(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?\.)+(?:[A-Za-z]{2,63}|xn--[A-Za-z0-9-]{2,59})$/;

/** { ok, email } with the domain in lower case, or { ok: false } */
export function checkEmailFormat(raw) {
  const e = String(raw || '').trim();
  if (!EMAIL_RE.test(e)) return { ok: false };
  const at = e.lastIndexOf('@');
  return { ok: true, email: e.slice(0, at) + '@' + e.slice(at + 1).toLowerCase() };
}

// The providers Norwegian clients actually use. A domain one or two letters
// away from one of these is almost always a slip of the thumb.
const KNOWN = [
  'gmail.com', 'googlemail.com', 'hotmail.com', 'hotmail.no', 'hotmail.se', 'hotmail.co.uk',
  'outlook.com', 'outlook.no', 'live.no', 'live.com', 'live.se', 'msn.com', 'icloud.com',
  'me.com', 'mac.com', 'yahoo.com', 'yahoo.no', 'ymail.com', 'aol.com', 'mail.com',
  'gmx.com', 'gmx.net', 'proton.me', 'protonmail.com', 'online.no', 'getmail.no',
  'frisurf.no', 'start.no', 'lyse.net', 'altibox.no', 'telia.com', 'c2i.net', 'email.com',
  // Work addresses our clients use (steenstorm.com was typed for it, 19 Dec 2026).
  'steenstrom.com',
];
// Two letters off is only taken as a slip for the big ones: smaller real
// domains are often that close to each other.
const BIG = ['gmail.com', 'hotmail.com', 'hotmail.no', 'outlook.com', 'icloud.com', 'yahoo.com', 'live.no', 'online.no'];
const TLD_SLIPS = { con: 'com', cmo: 'com', ocm: 'com', vom: 'com', xom: 'com', comm: 'com', coom: 'com', noo: 'no' };

// Letters added, dropped, changed or swapped (optimal string alignment).
function distance(a, b) {
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
    }
  }
  return d[a.length][b.length];
}

/** "ada@gmial.com" -> "ada@gmail.com"; null when nothing looks mistyped. */
export function suggestEmail(email) {
  const at = email.lastIndexOf('@');
  if (at < 1) return null;
  const local = email.slice(0, at);
  let domain = email.slice(at + 1).toLowerCase();
  if (KNOWN.includes(domain)) return null;
  const parts = domain.split('.');
  const tld = parts[parts.length - 1];
  if (TLD_SLIPS[tld]) {
    parts[parts.length - 1] = TLD_SLIPS[tld];
    domain = parts.join('.');
    if (KNOWN.includes(domain)) return `${local}@${domain}`;
  }
  let best = null;
  for (const k of KNOWN) {
    const dd = distance(domain, k);
    if (!best || dd < best.d) best = { k, d: dd };
  }
  if (best && best.d === 1) return `${local}@${best.k}`;
  if (domain.length >= 7) {
    const big = BIG.map((k) => ({ k, d: distance(domain, k) })).sort((a, b) => a.d - b.d)[0];
    if (big.d === 2) return `${local}@${big.k}`;
  }
  return TLD_SLIPS[tld] ? `${local}@${domain}` : null;
}

// One lookup per domain per visit. The big providers are not asked at all -
// gmail.com takes email - so most addresses cost no network call. Anything
// else is looked up once, and the answer is kept; a lookup that timed out or
// failed is not kept, so it is tried again next time.
const domainLookups = new Map();
function lookupDomain(email) {
  const domain = email.slice(email.lastIndexOf('@') + 1).toLowerCase();
  if (KNOWN.includes(domain)) return Promise.resolve({ ok: true });
  if (domainLookups.has(domain)) return domainLookups.get(domain);
  const p = (async () => {
    try {
      const res = await Promise.race([
        checkEmailDomain(email),
        new Promise((r) => setTimeout(() => r({ data: { ok: true, unknown: true } }), 3000)),
      ]);
      const data = res && res.data;
      if (!data || res.error) return { ok: true, unknown: true };
      return data;
    } catch {
      return { ok: true, unknown: true };
    }
  })();
  domainLookups.set(domain, p);
  p.then((d) => { if (d.unknown) domainLookups.delete(domain); });
  return p;
}

/** Asks whether the domain exists and takes email. Never rejects on a failed lookup. */
export async function checkEmailReachable(email) {
  return lookupDomain(email);
}

/** Starts the email lookup as soon as the field is left, so by the time Save
 *  is pressed the answer is usually already here. Safe to call with anything. */
export function prewarmEmail(raw) {
  const fm = checkEmailFormat(raw);
  if (fm.ok && !suggestEmail(fm.email)) lookupDomain(fm.email);
}

export const CONTACT_TEXT = {
  en: {
    phoneEmpty: 'Please enter your mobile number.',
    phoneBad: 'That doesn\'t look like a real mobile number. A Norwegian number has 8 digits, like 912 34 567. A number from another country needs its country code, like +46 70 123 45 67.',
    emailBad: 'Please check your email address. It should look like name@example.com.',
    emailNoDomain: (d) => `We can't find "${d}". Please check what comes after the @.`,
    emailNoMail: (d) => `"${d}" doesn't receive email. Please use another address.`,
    emailSuggest: (s) => `Did you mean <strong>${s}</strong>?`,
    useIt: 'Yes, use that',
    keepMine: 'No, mine is right',
    checking: 'Checking…',
  },
  no: {
    phoneEmpty: 'Skriv inn mobilnummeret ditt.',
    phoneBad: 'Det ser ikke ut som et ekte mobilnummer. Et norsk nummer har 8 sifre, som 912 34 567. Et nummer fra et annet land trenger landskode, som +46 70 123 45 67.',
    emailBad: 'Sjekk e-postadressen din. Den skal se slik ut: navn@eksempel.no.',
    emailNoDomain: (d) => `Vi finner ikke «${d}». Sjekk det som står etter @.`,
    emailNoMail: (d) => `«${d}» tar ikke imot e-post. Bruk en annen adresse.`,
    emailSuggest: (s) => `Mente du <strong>${s}</strong>?`,
    useIt: 'Ja, bruk den',
    keepMine: 'Nei, min er riktig',
    checking: 'Sjekker…',
  },
};

/** A message right under a field; null clears it. */
export function fieldHint(input, html, kind = 'bad') {
  if (!input) return null;
  const row = input.parentElement;
  let el = row.querySelector(':scope > .field-hint');
  if (!html) {
    if (el) el.remove();
    input.classList.remove('field-bad');
    input.removeAttribute('aria-invalid');
    return null;
  }
  if (!el) {
    el = document.createElement('div');
    el.setAttribute('role', 'alert');
    input.insertAdjacentElement('afterend', el);
  }
  el.className = `field-hint ${kind}`;
  el.innerHTML = html;
  input.classList.toggle('field-bad', kind === 'bad');
  if (kind === 'bad') input.setAttribute('aria-invalid', 'true'); else input.removeAttribute('aria-invalid');
  return el;
}

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

/**
 * The whole check for one phone field and one email field, with the messages
 * shown under them. Resolves to { phone, email } (cleaned) or null when
 * something needs fixing. `emailRequired: false` lets an empty email through.
 * `confirmed` remembers addresses kept after a "did you mean" (pass a Set).
 */
export async function checkContactFields({ phoneInput, emailInput, lang = 'en', emailRequired = true, confirmed = new Set(), retry }) {
  const t = CONTACT_TEXT[lang === 'no' ? 'no' : 'en'];
  let ok = true;
  let phone = null;
  let email = '';

  if (phoneInput) {
    const ph = await checkPhone(phoneInput.value);
    if (!ph.ok) {
      fieldHint(phoneInput, esc(ph.reason === 'empty' ? t.phoneEmpty : t.phoneBad));
      ok = false;
    } else {
      fieldHint(phoneInput, null);
      phoneInput.value = ph.pretty;
      phone = ph.e164;
    }
  }

  const rawEmail = emailInput ? emailInput.value.trim() : '';
  if (emailInput && (rawEmail || emailRequired)) {
    const fm = checkEmailFormat(rawEmail);
    if (!fm.ok) {
      fieldHint(emailInput, esc(t.emailBad));
      ok = false;
    } else {
      const sug = suggestEmail(fm.email);
      if (sug && !confirmed.has(fm.email)) {
        const hint = fieldHint(emailInput,
          `${t.emailSuggest(esc(sug))} <span class="field-hint-actions">
             <button type="button" data-hint="use">${esc(t.useIt)}</button>
             <button type="button" data-hint="keep">${esc(t.keepMine)}</button></span>`, 'ask');
        hint.querySelector('[data-hint="use"]').addEventListener('click', () => {
          emailInput.value = sug; fieldHint(emailInput, null); if (retry) retry();
        });
        hint.querySelector('[data-hint="keep"]').addEventListener('click', () => {
          confirmed.add(fm.email); fieldHint(emailInput, null); if (retry) retry();
        });
        ok = false;
      } else if (ok) {
        const dom = await checkEmailReachable(fm.email);
        const d = fm.email.slice(fm.email.lastIndexOf('@') + 1);
        if (!dom.ok) {
          fieldHint(emailInput, esc(dom.reason === 'no_mail' ? t.emailNoMail(d) : dom.reason === 'bad_format' ? t.emailBad : t.emailNoDomain(d)));
          ok = false;
        } else {
          fieldHint(emailInput, null);
          emailInput.value = fm.email;
          email = fm.email;
        }
      } else {
        email = fm.email;
      }
    }
  } else if (emailInput) {
    fieldHint(emailInput, null);
  }

  if (!ok) {
    const first = [phoneInput, emailInput].find((i) => i && i.classList.contains('field-bad'))
      || (emailInput && emailInput.parentElement.querySelector('.field-hint'));
    if (first) first.scrollIntoView({ behavior: 'smooth', block: 'center' });
    return null;
  }
  return { phone, email };
}
