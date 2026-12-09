// Vercel Web Analytics (9 December 2026): counts visits to the public pages,
// so the salon can see how many people look at the site. No cookies, nothing
// stored on the visitor's device. Switched on in Vercel -> Analytics; until
// then the script below simply is not there and nothing happens.
//
// The address is cleaned before anything is sent: only utm_ campaign tags are
// kept from the query (the test link and any other code are dropped), and the
// staff panel and the private appointment / waiting-list links are never sent.
(function () {
  var host = location.hostname;
  if (host === 'localhost' || host === '127.0.0.1') return;
  window.va = window.va || function () { (window.vaq = window.vaq || []).push(arguments); };
  window.va('beforeSend', function (event) {
    try {
      var url = new URL(event.url);
      if (/^\/(schedule|appointments|waitlist-leave|pricelist\/sign)(\/|\.html|$)/.test(url.pathname)) return null;
      var keep = new URLSearchParams();
      url.searchParams.forEach(function (v, k) { if (/^utm_/i.test(k)) keep.set(k, v); });
      url.search = keep.toString();
      url.hash = '';
      var out = {};
      for (var k in event) out[k] = event[k];
      out.url = url.toString();
      return out;
    } catch (e) { return null; }
  });
  var s = document.createElement('script');
  s.defer = true;
  s.src = '/_vercel/insights/script.js';
  document.head.appendChild(s);
})();
