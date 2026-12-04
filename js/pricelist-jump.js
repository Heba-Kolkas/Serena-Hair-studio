// The price list's bar of shortcuts on a phone (pricelist.html, .jump).
// The buttons jump to their group by themselves; this marks the group that is
// on screen, keeps its button in view inside the bar, and gives the bar a
// shadow once it is stuck to the top. Nothing happens on a wider screen,
// where the bar is hidden.
(() => {
  const bar = document.querySelector('.jump');
  if (!bar) return;
  const links = [...bar.querySelectorAll('a[href^="#"]')];
  const groups = links.map((a) => document.getElementById(a.getAttribute('href').slice(1))).filter(Boolean);
  if (!groups.length) return;
  const phone = window.matchMedia('(max-width: 600px)');

  let current = null;
  const mark = (id) => {
    if (id === current) return;
    current = id;
    links.forEach((a) => {
      const on = a.getAttribute('href') === '#' + id;
      a.classList.toggle('on', on);
      if (on) a.setAttribute('aria-current', 'true');
      else a.removeAttribute('aria-current');
      if (on && bar.scrollWidth > bar.clientWidth) {
        const left = a.offsetLeft - (bar.clientWidth - a.offsetWidth) / 2;
        bar.scrollTo({ left: Math.max(0, left), behavior: 'smooth' });
      }
    });
  };

  let pending = false;
  const update = () => {
    pending = false;
    if (!phone.matches) return;
    const barRect = bar.getBoundingClientRect();
    const line = barRect.bottom + 24;
    let id = groups[0].id;
    for (const g of groups) if (g.getBoundingClientRect().top <= line) id = g.id;
    // At the very end the last group may never reach the line; it is the one
    // being read.
    if (window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 4) id = groups[groups.length - 1].id;
    mark(id);
    bar.classList.toggle('stuck', barRect.top <= 0.5);
  };
  const schedule = () => {
    if (!pending) { pending = true; requestAnimationFrame(update); }
  };
  window.addEventListener('scroll', schedule, { passive: true });
  window.addEventListener('resize', schedule, { passive: true });
  schedule();
})();
