// /pricelist/sign - the copy that hangs in the salon.
//
// The bookkeeping rules want the salon's price list dated and signed, and the
// old ones kept with the books. This is the same page the clients see, so the
// prices can never drift from the website: it only adds the business, a
// "valid from" date and a signature line, and leaves out the site's links.
// Opened from the owner panel (Export > Price list to sign).
(() => {
  // /pricelist/sign (vercel.json shows the price list there); the older
  // /pricelist?sign=1 still works.
  const signPath = /^\/pricelist\/sign\/?$/.test(location.pathname);
  if (!signPath && new URLSearchParams(location.search).get('sign') !== '1') return;

  const robots = document.createElement('meta');
  robots.name = 'robots';
  robots.content = 'noindex';
  document.head.appendChild(robots);

  document.body.classList.add('sign-mode');
  const iso = new Date().toLocaleDateString('sv-SE', { timeZone: 'Europe/Oslo' });
  const longDate = (d) => new Date(d + 'T12:00:00').toLocaleDateString('nb-NO', { day: 'numeric', month: 'long', year: 'numeric' });

  const bar = document.createElement('div');
  bar.className = 'sign-bar';
  bar.innerHTML = `
    <label>Valid from <input type="date" id="signFrom" value="${iso}"></label>
    <button type="button" id="signPrint">Print</button>
    <span>Sign it by hand, hang it up, and keep the old one with the books.</span>`;
  document.body.prepend(bar);

  const block = document.createElement('div');
  block.className = 'sign-block';
  block.innerHTML = `
    <div class="sign-org">Salon Serena AS (Studio Serena) &middot; Org.nr. 929 908 678<br>Torshovgata 5H, 0476 Oslo</div>
    <div class="sign-date">Prisliste gjeldende fra / Price list valid from: <strong id="signFromText">${longDate(iso)}</strong></div>
    <div class="sign-lines">
      <div><span class="sign-line"></span>Signatur / Signature</div>
      <div><span class="sign-line"></span>Navn / Name</div>
    </div>`;
  const list = document.querySelector('.list');
  const cta = list && list.querySelector('.book-cta');
  if (cta) list.insertBefore(block, cta); else if (list) list.appendChild(block);

  document.getElementById('signFrom').addEventListener('change', (e) => {
    if (e.target.value) document.getElementById('signFromText').textContent = longDate(e.target.value);
  });
  document.getElementById('signPrint').addEventListener('click', () => window.print());
})();
