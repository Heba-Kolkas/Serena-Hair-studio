// The database client is loaded without holding this file up: the popular
// services from the last visit are drawn first, before it has even arrived.
const client = import('/js/supabase-client.js?v=80');

// Static fallback mirrors the real pricing on /pricelist.html so the homepage
// still looks complete (and accurate) while the database is paused/unreachable,
// or before it's been seeded.
// The names matter: the card links to /book/<name as a slug>, for example
// /book/haircut-wash-blowdry, and the wizard opens on that service instead of
// the full list. js/booking.js makes the same slug from the same name.
const FALLBACK_SERVICES = [
  { id: 'svc-balayage', name: 'Balayage / Highlights', price_from: 3750, price_is_from: true, image_url: '/html/Pics/Covers/balayage-and-highlights.jpeg' },
  { id: 'svc-cut-blowdry', name: 'Haircut + Blowdry', price_from: 950, image_url: '/html/Pics/Covers/haircuts-and-styling.jpeg' },
  { id: 'svc-ext-50', name: 'Hair Extensions', price_from: 3000, image_url: '/html/Pics/Covers/hair-extensions.jpeg' },
];

function priceLabel(s) {
  if (s.price_label) return s.price_label; // static FALLBACK_SERVICES shorthand
  if (s.price_from === 0) return 'Free';
  if (s.price_on_consultation) return 'Price on Consultation';
  if (s.price_to) return 'From ' + Number(s.price_from).toLocaleString('en-US') + '–' + Number(s.price_to).toLocaleString('en-US') + ' NOK';
  // Only say "from" where the price list does — a haircut is 950 NOK flat.
  return (s.price_is_from ? 'From ' : '') + Number(s.price_from).toLocaleString('en-US') + ' NOK';
}

const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// The covers are photos of about 90 KB each, shown in a circle 72-130px wide.
// A 264px square copy of each (about 10 KB) is in html/Pics/Covers/thumb/;
// if one is missing the full photo is used instead.
function thumbOf(url) {
  const m = /^(?:\.?\/)?html\/Pics\/Covers\/([^/]+)\.jpe?g$/i.exec(url || '');
  return m ? `/html/Pics/Covers/thumb/${m[1]}.jpg` : url;
}

// The list as it was last time, kept on the phone, so a return visit shows
// the services at once instead of waiting for the database. It holds only
// what is on the card (no personal data) and is replaced whenever the
// database gives a different list.
const CACHE_KEY = 'ss_featured_v1';
const CARD_FIELDS = ['id', 'name', 'price_from', 'price_to', 'price_is_from', 'price_on_consultation', 'image_url'];
const slim = (list) => list.map((s) => Object.fromEntries(CARD_FIELDS.map((k) => [k, s[k] ?? null])));
function readCache() {
  try {
    const v = JSON.parse(localStorage.getItem(CACHE_KEY));
    return Array.isArray(v) && v.length ? v : null;
  } catch (e) { return null; }
}
function writeCache(list) {
  try { localStorage.setItem(CACHE_KEY, JSON.stringify(list)); } catch (e) { /* private mode: just no copy */ }
}

// "Haircut + Wash + Blowdry" -> "haircut-wash-blowdry". The same function is
// in js/booking.js, which opens the service the slug names.
function serviceSlug(name) {
  return String(name || '').toLowerCase()
    .replace(/æ/g, 'ae').replace(/ø/g, 'o').replace(/å/g, 'a')
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
}

function renderServices(row, services) {
  // The same list again (the database agreeing with last visit's copy) is
  // left as it is, so the photos do not flash.
  const key = JSON.stringify(slim(services));
  if (row.dataset.shown === key) return;
  row.dataset.shown = key;
  row.removeAttribute('aria-busy');
  row.innerHTML = services.map((s) => `
    <a class="service-thumb" href="/book/${serviceSlug(s.name)}">
      <span class="service-thumb-img"><img src="${esc(thumbOf(s.image_url))}" data-full="${esc(s.image_url)}" alt="${esc(s.name)}" width="96" height="96" decoding="async"></span>
      <span class="service-thumb-label">${esc(s.name)}</span>
      <span class="service-thumb-price">${esc(priceLabel(s))}</span>
      <span class="service-thumb-book">Book Now <i class="fa-solid fa-arrow-right"></i></span>
    </a>
  `).join('');
  // Each photo fades in over its grey circle once it has arrived.
  row.querySelectorAll('.service-thumb-img img').forEach((img) => {
    const shown = () => img.parentElement.classList.add('is-loaded');
    if (img.complete && img.naturalWidth) shown();
    else img.addEventListener('load', shown, { once: true });
    img.addEventListener('error', () => {
      if (img.dataset.full && img.getAttribute('src') !== img.dataset.full) { img.src = img.dataset.full; return; }
      if (window._applyImgFallback) window._applyImgFallback(img);
      shown();
    });
  });
}

async function initPopularServices() {
  const row = document.getElementById('popularServicesRow');
  if (!row) return;
  // Until then the row holds the grey placeholder cards written in index.html.
  const cached = readCache();
  if (cached) renderServices(row, cached);
  try {
    const { fetchFeaturedServices } = await client;
    const { data, error } = await fetchFeaturedServices();
    if (error || !data || !data.length) throw error || new Error('no featured services yet');
    const list = slim(data);
    writeCache(list);
    renderServices(row, list);
  } catch (e) {
    if (!cached) renderServices(row, FALLBACK_SERVICES);
  }
}

initPopularServices();

// ── PRODUCT PHOTOS SLIDESHOW (decorative — no shop, no checkout) ──
// Falls back to a static local video (index.html's .brand-slideshow-video)
// until real product photos exist in Supabase Storage.
async function initBrandSlideshow() {
  const wrap = document.getElementById('brandSlideshow');
  if (!wrap) return;
  try {
    const { fetchProductImages } = await client;
    const { data: urls, error } = await fetchProductImages();
    if (error || !urls || !urls.length) return; // keep the fallback video

    const video = wrap.querySelector('.brand-slideshow-video');
    if (video) video.remove();
    urls.forEach((url, i) => {
      const img = document.createElement('img');
      img.src = url;
      img.alt = 'Studio Serena product';
      img.loading = i === 0 ? 'eager' : 'lazy';
      if (i === 0) img.classList.add('active');
      wrap.appendChild(img);
    });

    if (urls.length > 1) {
      const dots = document.createElement('div');
      dots.className = 'brand-slideshow-dots';
      urls.forEach((_, i) => {
        const dot = document.createElement('span');
        if (i === 0) dot.classList.add('active');
        dots.appendChild(dot);
      });
      wrap.appendChild(dots);

      let current = 0;
      const imgs = wrap.querySelectorAll('img');
      const dotEls = dots.querySelectorAll('span');
      setInterval(() => {
        imgs[current].classList.remove('active');
        dotEls[current].classList.remove('active');
        current = (current + 1) % imgs.length;
        imgs[current].classList.add('active');
        dotEls[current].classList.add('active');
      }, 3500);
    }
  } catch (e) {
    // keep the "coming soon" placeholder on any failure
  }
}

initBrandSlideshow();
