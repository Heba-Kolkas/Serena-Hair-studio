// check-email - does the part after the @ exist, and does it accept email?
//
// The booking form checks the shape of an address itself; this answers what
// the shape cannot: "ada@gmal.co" looks fine and goes nowhere. Only the domain
// is looked up (through public DNS-over-HTTPS), never the whole address, and
// nothing is stored or logged.
//
// Answers { ok: true } when the domain has mail servers (MX), or no MX but an
// address record (mail then goes there, RFC 5321). { ok: false, reason } when
// the domain does not exist or says it takes no mail (null MX, RFC 7505).
// If DNS cannot be reached it answers { ok: true, unknown: true }: the form
// must never turn a client away because a lookup failed.

import { serve } from 'https://deno.land/std@0.208.0/http/server.ts';

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...CORS, 'Content-Type': 'application/json' } });

const DOMAIN_RE = /^(?=.{4,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+(?:[a-z]{2,63}|xn--[a-z0-9-]{2,59})$/;

type Answer = { type: number; data: string };
type DnsReply = { Status: number; Answer?: Answer[] };

async function ask(name: string, type: 'MX' | 'A' | 'AAAA'): Promise<DnsReply | null> {
  const resolvers = [
    `https://cloudflare-dns.com/dns-query?name=${encodeURIComponent(name)}&type=${type}`,
    `https://dns.google/resolve?name=${encodeURIComponent(name)}&type=${type}`,
  ];
  for (const url of resolvers) {
    try {
      const r = await fetch(url, { headers: { Accept: 'application/dns-json' }, signal: AbortSignal.timeout(2500) });
      if (r.ok) return await r.json() as DnsReply;
    } catch (_) { /* try the next resolver */ }
  }
  return null;
}

serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
  if (req.method !== 'POST') return json({ error: 'POST only' }, 405);

  let email = '';
  try { email = String((await req.json())?.email ?? ''); } catch (_) { /* empty body */ }
  const at = email.lastIndexOf('@');
  const domain = (at > 0 ? email.slice(at + 1) : '').trim().toLowerCase().replace(/\.$/, '');
  if (!DOMAIN_RE.test(domain)) return json({ ok: false, reason: 'bad_format' });

  const mx = await ask(domain, 'MX');
  if (!mx) return json({ ok: true, unknown: true });
  if (mx.Status === 3) return json({ ok: false, reason: 'no_domain' });          // NXDOMAIN
  if (mx.Status !== 0) return json({ ok: true, unknown: true });                  // SERVFAIL etc.

  const records = (mx.Answer || []).filter((a) => a.type === 15);
  if (records.length) {
    // "0 ." is the null MX: this domain says it receives no email at all.
    const nullMx = records.every((a) => /^\s*0\s+\.?\s*$/.test(a.data));
    return nullMx ? json({ ok: false, reason: 'no_mail' }) : json({ ok: true });
  }
  // No MX: mail falls back to the domain's own address, if it has one.
  const [a, aaaa] = await Promise.all([ask(domain, 'A'), ask(domain, 'AAAA')]);
  if (!a && !aaaa) return json({ ok: true, unknown: true });
  const hasAddress = [a, aaaa].some((r) => r && r.Status === 0 && (r.Answer || []).some((x) => x.type === 1 || x.type === 28));
  return hasAddress ? json({ ok: true }) : json({ ok: false, reason: 'no_mail' });
});
