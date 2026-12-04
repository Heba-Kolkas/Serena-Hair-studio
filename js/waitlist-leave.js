// ── LEAVE THE WAITING LIST ── (/waitlist-leave/<code>, linked from the emails)
// This used to be a <script type="module"> written inside the page. The
// site's Content-Security-Policy (vercel.json) allows scripts from this site's
// own files only, never inline ones, so on the live site the browser refused to
// run it and the button did nothing. Same code, in a file the policy allows.
//
// Deliberately a confirmation rather than a one-click removal on load.
// Mail clients and security scanners fetch every link in an email to check
// it, and a page that removes on GET would take people off the list who
// never touched it.
import { supabase } from '/js/supabase-client.js?v=80';

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// The code is the last part of the address: /waitlist-leave/<code>. Emails
// sent before December 2026 carried it as ?t=<code>, and those still work.
const token = (location.pathname.match(/^\/waitlist-leave\/([A-Za-z0-9_-]+)\/?$/) || [])[1]
  || new URLSearchParams(location.search).get('t') || '';
const view = document.getElementById('view');

if (!token) {
  view.innerHTML = '<h1>Link not recognised</h1>'
    + '<p class="muted">This link is missing its code. Use the link in the email exactly as it was sent, '
    + 'or message us on Instagram <strong>@studioserena.hair</strong> and we will take you off.</p>'
    + '<a class="back" href="/book">See available times</a>';
} else {
  document.getElementById('go').addEventListener('click', async (e) => {
    const btn = e.currentTarget;
    btn.disabled = true;
    btn.textContent = 'One moment…';
    const { error } = await supabase.rpc('leave_waitlist', { p_token: token });
    if (error) {
      view.innerHTML = '<h1>That did not work</h1>'
        + '<p class="bad">' + esc(error.message || 'Something went wrong.') + '</p>'
        + '<p class="muted">Message us on Instagram <strong>@studioserena.hair</strong> and we will take you off by hand.</p>';
      return;
    }
    view.innerHTML = '<h1>Done</h1>'
      + '<p class="ok">You are off the waiting list.</p>'
      + '<p class="muted">We will not email you about openings again. If you change your mind, '
      + 'you can join again from the booking page any time.</p>'
      + '<a class="back" href="/book">See available times</a>';
  });
}
