// ── SHARED CHROME BEHAVIOUR ──
// Nav/footer are injected asynchronously by include.js, so everything that
// touches them waits for "partials:loaded". Reveal-on-scroll and counters
// target page-owned elements that exist at parse time, so they init immediately.

// ── SCROLL REVEAL ──
const revealObserver = new IntersectionObserver((entries) => {
  entries.forEach((e) => {
    if (e.isIntersecting) e.target.classList.add('visible');
  });
}, { threshold: 0.1 });
document.querySelectorAll('.reveal, .reveal-left').forEach((el) => revealObserver.observe(el));
// Exposed so pages that inject cards after fetching from Supabase (team/gallery)
// can observe newly-added nodes instead of them staying invisible forever.
window._observeReveal = (el) => revealObserver.observe(el);

// ── ANIMATED COUNTERS ──
const counterObs = new IntersectionObserver((entries) => {
  entries.forEach((e) => {
    if (e.isIntersecting && !e.target.dataset.counted) {
      e.target.dataset.counted = '1';
      const target = parseInt(e.target.dataset.target, 10);
      let count = 0;
      const step = Math.ceil(target / 40);
      const timer = setInterval(() => {
        count = Math.min(count + step, target);
        e.target.textContent = count;
        if (count >= target) clearInterval(timer);
      }, 40);
    }
  });
}, { threshold: 0.5 });
document.querySelectorAll('.counter').forEach((c) => counterObs.observe(c));

// ── BROKEN IMAGE FALLBACK ──
function applyImgFallback(img) {
  if (img.dataset.fallbackApplied) return;
  img.dataset.fallbackApplied = '1';
  img.style.display = 'none';
  const wrap = img.parentElement;
  if (!wrap || wrap.querySelector('.img-fallback-icon')) return;
  if (!wrap.style.position) wrap.style.position = 'relative';
  wrap.style.background = 'var(--taupe)';
  const icon = document.createElement('i');
  icon.className = 'fa-solid fa-image img-fallback-icon';
  icon.style.cssText = 'position:absolute;inset:0;display:flex;align-items:center;justify-content:center;font-size:1.8rem;color:#fff;opacity:0.55;';
  wrap.appendChild(icon);
}
window._applyImgFallback = applyImgFallback;
document.querySelectorAll('.team-img-wrap img, .team-card-photo img, .mini-stylist-card img, .gallery-cat-img-wrap img, .service-thumb img').forEach((img) => {
  if (img.complete && img.naturalWidth === 0) applyImgFallback(img);
  else img.addEventListener('error', () => applyImgFallback(img));
});

// ── LANGUAGE STATE (persisted — the old site reset to English on every reload) ──
let lang = localStorage.getItem('ss_lang') || 'en';
document.documentElement.lang = lang;

function applyLang() {
  document.documentElement.lang = lang;
  document.querySelectorAll('[data-en]').forEach((el) => {
    const val = el.getAttribute('data-' + lang);
    if (!val) return;
    // Only preserve child nodes if a CHILD is itself independently translatable
    // (e.g. a nested <em data-en="...">) — a plain <br> shouldn't trigger this
    // path, or every text node around it gets overwritten with the full string.
    const hasTranslatableChildren = Array.from(el.children).some((child) => child.hasAttribute('data-en'));
    if (hasTranslatableChildren) {
      Array.from(el.childNodes).forEach((node) => {
        if (node.nodeType === 3 && node.textContent.trim()) node.textContent = val;
      });
    } else {
      el.innerHTML = val;
    }
  });
  document.querySelectorAll('.faq-a p[data-en]').forEach((el) => {
    const val = el.getAttribute('data-' + lang);
    if (val) el.innerHTML = val;
  });
  const langBtn = document.getElementById('langToggle');
  const langBtnMob = document.getElementById('langToggleMob');
  const label = lang === 'en' ? 'NO | EN' : 'EN | NO';
  if (langBtn) langBtn.textContent = label;
  if (langBtnMob) langBtnMob.textContent = label;
  document.dispatchEvent(new CustomEvent('lang:changed', { detail: { lang } }));
}
window._applyLang = applyLang;
window._getLang = () => lang;
applyLang();

// The site is light-only. There is deliberately no theme state here: this
// used to read prefers-color-scheme and set data-theme="dark", which meant
// anyone whose phone was in dark mode got a near-black palette instead of
// the cream one. Any stale choice from that version is cleared below.
try { localStorage.removeItem('ss_theme'); } catch (e) {}
document.documentElement.removeAttribute('data-theme');

// ── NAV/FOOTER-DEPENDENT WIRING ──
function initChrome() {
  const navbar = document.getElementById('navbar');
  const scrollProgress = document.getElementById('scroll-progress');
  const backTop = document.getElementById('back-top');

  // One update per animation frame, from a passive listener that never holds
  // the scroll. Everything is read first and written after, and the bar moves
  // with a transform (style.css): it used to set its width on every scroll
  // event, so each read of the page height that followed made the browser lay
  // the whole page out again. A transform leaves the layout clean, so reading
  // the height here costs nothing.
  //
  // The page's height is measured only when it changes size (ResizeObserver
  // runs after layout, when measuring is free), not on every frame. While a
  // page is still filling in - the booking steps, the team, the gallery - each
  // scroll frame's height read made the browser lay the whole page out again
  // first, and that came to half a second of a phone's time on the booking page.
  let pending = false;
  let scrollable = 0;
  const measure = () => {
    scrollable = document.documentElement.scrollHeight - document.documentElement.clientHeight;
  };
  const update = () => {
    pending = false;
    const y = window.scrollY;
    if (navbar) navbar.classList.toggle('scrolled', y > 60);
    if (backTop) backTop.classList.toggle('visible', y > 400);
    if (scrollProgress) {
      const ratio = scrollable > 0 ? Math.min(1, y / scrollable) : 0;
      scrollProgress.style.transform = `scaleX(${ratio.toFixed(4)})`;
    }
  };
  const schedule = () => {
    if (!pending) { pending = true; requestAnimationFrame(update); }
  };
  window.addEventListener('scroll', schedule, { passive: true });
  if ('ResizeObserver' in window) {
    new ResizeObserver(() => { measure(); schedule(); }).observe(document.body);
  } else {
    measure();
    window.addEventListener('resize', () => { measure(); schedule(); }, { passive: true });
  }
  schedule();
  if (backTop) backTop.addEventListener('click', () => window.scrollTo({ top: 0, behavior: 'smooth' }));

  // The footer has its own "Back to top". While the footer is on screen the
  // floating button steps aside (style.css, body.footer-in-view) instead of
  // sitting on top of it.
  const footerTop = document.getElementById('footerTop');
  if (footerTop) footerTop.addEventListener('click', () => window.scrollTo({ top: 0, behavior: 'smooth' }));
  const footerEnd = document.querySelector('.site-footer');
  if (footerEnd && 'IntersectionObserver' in window) {
    new IntersectionObserver((entries) => {
      document.body.classList.toggle('footer-in-view', entries[0].isIntersecting);
    }).observe(footerEnd);
  }

  const hamburger = document.getElementById('hamburger');
  const mobileMenu = document.getElementById('mobileMenu');
  const closeMenu = document.getElementById('closeMenu');
  if (hamburger && mobileMenu) {
    hamburger.addEventListener('click', (e) => {
      e.stopPropagation();
      mobileMenu.classList.toggle('open');
    });
  }
  if (closeMenu && mobileMenu) closeMenu.addEventListener('click', () => mobileMenu.classList.remove('open'));
  // Dropdown UX: click anywhere outside it to close.
  document.addEventListener('click', (e) => {
    if (mobileMenu && mobileMenu.classList.contains('open') && !mobileMenu.contains(e.target) && e.target !== hamburger) {
      mobileMenu.classList.remove('open');
    }
  });
  if (mobileMenu) {
    mobileMenu.querySelectorAll('a').forEach((a) => a.addEventListener('click', () => mobileMenu.classList.remove('open')));
  }

  const langBtn = document.getElementById('langToggle');
  if (langBtn) {
    langBtn.addEventListener('click', () => {
      lang = lang === 'en' ? 'no' : 'en';
      localStorage.setItem('ss_lang', lang);
      applyLang();
    });
  }
  const langBtnMob = document.getElementById('langToggleMob');
  if (langBtnMob) langBtnMob.addEventListener('click', () => { if (langBtn) langBtn.click(); });

  // Highlight current page in nav. "here" is the page's own address: "/" for
  // home, /team and the like for a home-page section, and only the first part
  // otherwise, so /book/haircut-wash-blowdry still lights Services and a
  // private /appointments/<code> link still counts as My Appointments.
  markActive(currentPlace());

  // Bell dot: lit up if the last "My Appointments" lookup this session found
  // an upcoming booking. Set by js/appointments.js — no extra query per page.
  const bellDot = document.getElementById('navBellDot');
  if (bellDot && parseInt(sessionStorage.getItem('ss_upcoming_count') || '0', 10) > 0) {
    bellDot.hidden = false;
  }

  // On "My appointments" itself the bell pointed at the page already open, so
  // pressing it only reloaded it and looked like a dead button. Show it as
  // the current page instead, and take the visitor to the top of it.
  const bell = document.getElementById('navBell');
  if (bell && currentPlace() === '/appointments') {
    bell.classList.add('is-current');
    bell.setAttribute('aria-current', 'page');
    bell.addEventListener('click', (e) => {
      e.preventDefault();
      window.scrollTo({ top: 0, behavior: 'smooth' });
      const field = document.getElementById('lookupEmail');
      if (field && field.offsetParent) field.focus({ preventScroll: true });
    });
  }

  applyLang(); // re-apply now that nav/footer text nodes with data-en exist
}

// ── HOME-PAGE SECTIONS AT THEIR OWN ADDRESSES ──
// /team, /gallery, /reviews, /location and /faq are the home page, opened at
// that section (vercel.json shows the home page at each of them). On the home
// page itself the links scroll there and change the address without loading
// the page again; from any other page they are ordinary links.
const SECTIONS = ['team', 'gallery', 'reviews', 'location', 'faq'];

function sectionOf(p) {
  const m = /^\/([a-z]+)\/?$/.exec(p || '');
  return m && SECTIONS.includes(m[1]) ? m[1] : null;
}

function currentPlace() {
  const p = location.pathname.replace(/\.html$/, '').replace(/\/index$/, '/');
  if (p === '/' || p === '') return '/';
  const sec = sectionOf(p);
  return sec ? '/' + sec : '/' + p.split('/')[1];
}

function markActive(here) {
  document.querySelectorAll('.nav-links a, .mobile-menu a').forEach((a) => {
    a.classList.toggle('nav-active', a.getAttribute('href') === here);
  });
}

function onHomePage() { return !!document.getElementById(SECTIONS[0]); }

// The section starts right under the fixed nav bar. Worked out here rather
// than left to scrollIntoView, where the page's scroll-padding and the
// sections' scroll-margin add up to a gap of empty page above it.
function goToSection(sec, smooth) {
  const el = document.getElementById(sec);
  if (!el) return;
  const nav = document.getElementById('navbar');
  const navH = nav ? nav.getBoundingClientRect().height : 0;
  const y = Math.max(0, Math.round(el.getBoundingClientRect().top + window.scrollY - navH));
  window.scrollTo({ top: y, behavior: smooth ? 'smooth' : 'instant' });
}

document.addEventListener('click', (e) => {
  if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
  const a = e.target.closest && e.target.closest('a[href]');
  if (!a || a.target === '_blank' || !onHomePage()) return;
  const href = a.getAttribute('href');
  const sec = sectionOf(href);
  if (!sec && href !== '/') return;
  e.preventDefault();
  if (sec) goToSection(sec, true);
  else window.scrollTo({ top: 0, behavior: 'smooth' });
  const to = sec ? '/' + sec : '/';
  if (location.pathname !== to) history.pushState(null, '', to);
  markActive(to);
});

// Back and forward between sections: the browser puts the scroll back, and
// the nav follows the address.
window.addEventListener('popstate', () => { if (onHomePage()) markActive(currentPlace()); });

// Opened at /team and the like: go to that section. Once the page has loaded
// and again when the preloader lifts, since photos above it change where it is.
// An old link with #team in it gets the clean address instead.
(() => {
  const legacy = sectionOf('/' + location.hash.replace(/^#/, ''));
  if (legacy && (location.pathname === '/' || location.pathname === '/index.html')) {
    history.replaceState(null, '', '/' + legacy);
  }
  const sec = sectionOf(location.pathname);
  if (!sec) return;
  // Never pull the page back once the visitor has started scrolling it.
  let moved = false;
  ['wheel', 'touchstart', 'keydown'].forEach((ev) => window.addEventListener(ev, () => { moved = true; }, { once: true, passive: true }));
  const go = () => { if (!moved && location.pathname === '/' + sec) goToSection(sec, false); };
  document.addEventListener('partials:loaded', go);
  window.addEventListener('load', () => {
    go();
    // Photos and reviews arriving above the section move it: follow it for a
    // moment, until the visitor scrolls herself.
    if ('ResizeObserver' in window) {
      const ro = new ResizeObserver(() => go());
      ro.observe(document.body);
      setTimeout(() => ro.disconnect(), 2500);
    }
    setTimeout(go, 700);
  });
})();

if (document.querySelector('[data-include]')) {
  document.addEventListener('partials:loaded', initChrome);
} else {
  // Page has no partials (shouldn't normally happen) — wire up whatever's inline.
  initChrome();
}

// ── PRELOADER (index.html only, harmless no-op elsewhere) ──
window.addEventListener('load', () => {
  setTimeout(() => {
    const preloader = document.getElementById('preloader');
    if (preloader) {
      preloader.classList.add('hidden');
      setTimeout(() => preloader.remove(), 500);
    }
    document.body.style.overflow = '';
    document.documentElement.style.overflow = '';
  }, 600);
});
