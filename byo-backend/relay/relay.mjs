// Collector relay for the nooscope app page (index.html).
//
// Some sources' APIs send no CORS headers, so a browser page can't call them. This relay makes
// the call for the page and passes the answer back with CORS headers added. It keeps nothing:
// no storage, no cache, and it never logs keys, headers or query strings.
//
// Community Archive (the caller sends its own key as `Authorization: Bearer cak_...`):
//   GET /ca/me                              -> GET {CA}/me
//   GET /ca/tweets?...                      -> GET {CA}/tweets?...
//   GET /ca/accounts/:account/tweets?...    -> GET {CA}/accounts/:account/tweets?...
//
// Substack (no key; any publication's own domain):
//   GET /substack/:host/api/v1/archive?sort&limit&cursor  -> GET https://:host/api/v1/archive?...
//   GET /substack/:host/api/v1/posts/:slug                -> GET https://:host/api/v1/posts/:slug
//   Because :host can be any domain, these are guarded so the relay can't be aimed at anything
//   else: those two paths only, HTTPS only, the host's address is checked when connecting (no
//   private, loopback or link-local addresses), redirects aren't followed, and only JSON answers
//   are passed back.
//
// Anything else -> 404. It is not an open proxy.
//
//   node relay.mjs                                   # port 8788
//   PORT=8788 ALLOW_ORIGIN=https://openresearchinstitute.org node relay.mjs
//
// One file, no dependencies, Node 18+.

import http from 'node:http';
import https from 'node:https';
import dns from 'node:dns';
import net from 'node:net';

const PORT = Number(process.env.PORT) || 8788;
const CA_BASE = process.env.CA_BASE || 'https://analytics.community-archive.org/v1';
const ALLOW_ORIGIN = process.env.ALLOW_ORIGIN || '*';
const TIMEOUT_MS = 30_000;
const MAX_BODY_BYTES = 20 * 1024 * 1024;

// Only the endpoints the collectors use (src/collectors/*/api.js).
const CA_ALLOWED = [/^\/me$/, /^\/tweets$/, /^\/accounts\/[^/]{1,64}\/tweets$/];
const SUBSTACK_ALLOWED = [/^\/api\/v1\/archive$/, /^\/api\/v1\/posts\/[A-Za-z0-9%._~-]{1,200}$/];
const SUBSTACK_QUERY = new Set(['sort', 'limit', 'cursor']);
const HOST_RE = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/i;

// Response headers worth passing back: what the collectors read for retries and error reports.
const PASS_BACK = ['content-type', 'retry-after', 'x-request-id', 'x-ratelimit-limit', 'x-ratelimit-remaining', 'x-ratelimit-reset'];

const CORS = {
    'Access-Control-Allow-Origin': ALLOW_ORIGIN,
    'Access-Control-Allow-Methods': 'GET, OPTIONS',
    'Access-Control-Allow-Headers': 'Authorization',
    'Access-Control-Expose-Headers': PASS_BACK.join(', '),
    'Access-Control-Max-Age': '86400',
    'Vary': 'Origin',
};

function reply(res, status, body) {
    res.writeHead(status, { ...CORS, 'Content-Type': 'application/json' });
    res.end(JSON.stringify(body));
}

// One line per request: time, method, path, status. No query string (it can name accounts), no headers.
function log(method, path, status) {
    console.log(`${new Date().toISOString()} ${method} ${path} ${status}`);
}

// ---------- Community Archive ----------

async function relayCa(req, caPath, search) {
    if (!CA_ALLOWED.some((re) => re.test(caPath))) return { status: 404, json: { error: { code: 'not_relayed', message: `${caPath} is not relayed.` } } };
    const auth = req.headers.authorization || '';
    if (!/^Bearer cak_\S+$/.test(auth)) return { status: 401, json: { error: { code: 'no_key', message: 'Send your Community Archive key as "Authorization: Bearer cak_...".' } } };
    let upstream;
    try {
        upstream = await fetch(CA_BASE + caPath + search, {
            headers: { Authorization: auth, Accept: 'application/json' },
            signal: AbortSignal.timeout(TIMEOUT_MS),
        });
    } catch (err) {
        const timedOut = err.name === 'TimeoutError';
        return { status: 502, json: { error: { code: timedOut ? 'upstream_timeout' : 'upstream_unreachable', message: timedOut ? `Community Archive took over ${TIMEOUT_MS / 1000}s.` : 'Could not reach Community Archive.' } } };
    }
    const headers = {};
    for (const h of PASS_BACK) { const v = upstream.headers.get(h); if (v) headers[h] = v; }
    return { status: upstream.status, headers, body: Buffer.from(await upstream.arrayBuffer()) };
}

// ---------- Substack ----------

// True for addresses the relay must never connect to: this machine, the private network,
// link-local (cloud metadata lives there), carrier-grade NAT, multicast and reserved space.
export function isPrivateAddress(ip) {
    if (net.isIPv4(ip)) {
        const [a, b] = ip.split('.').map(Number);
        return a === 0 || a === 10 || a === 127 || a >= 224
            || (a === 100 && b >= 64 && b <= 127)
            || (a === 169 && b === 254)
            || (a === 172 && b >= 16 && b <= 31)
            || (a === 192 && b === 168);
    }
    const v6 = ip.toLowerCase();
    if (v6 === '::' || v6 === '::1') return true;
    const mapped = v6.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
    if (mapped) return isPrivateAddress(mapped[1]);
    return /^f[cd]/.test(v6) || /^fe[89ab]/.test(v6) || /^ff/.test(v6);
}

// DNS lookup used for the actual connection, so the address that's checked is the one connected
// to (a name can't resolve to a public address for the check and a private one for the connect).
function guardedLookup(hostname, options, callback) {
    dns.lookup(hostname, { all: true }, (err, addresses) => {
        if (err) return callback(err);
        const blocked = addresses.find((a) => isPrivateAddress(a.address));
        if (blocked) return callback(Object.assign(new Error(`${hostname} resolves to a private address`), { code: 'EPRIVATE' }));
        if (options.all) return callback(null, addresses);
        callback(null, addresses[0].address, addresses[0].family);
    });
}

function httpsGetJson(host, pathAndQuery) {
    return new Promise((resolve) => {
        const req = https.get({
            host,
            path: pathAndQuery,
            lookup: guardedLookup,
            headers: { Accept: 'application/json', 'User-Agent': 'nooscope-relay' },
            timeout: TIMEOUT_MS,
        }, (up) => {
            if (up.statusCode >= 300 && up.statusCode < 400) {
                up.resume();
                return resolve({ status: 502, json: { error: { code: 'redirected', message: `${host} answered with a redirect; not followed. Try the publication's exact address.` } } });
            }
            const type = up.headers['content-type'] || '';
            const chunks = [];
            let size = 0;
            up.on('data', (c) => {
                size += c.length;
                if (size > MAX_BODY_BYTES) { up.destroy(); return; }
                chunks.push(c);
            });
            up.on('end', () => {
                if (size > MAX_BODY_BYTES) return resolve({ status: 502, json: { error: { code: 'too_large', message: 'Answer too large.' } } });
                if (!/json/i.test(type)) return resolve({ status: up.statusCode === 404 ? 404 : 502, json: { error: { code: 'not_substack', message: `${host} didn't answer like a Substack publication.` } } });
                const headers = { 'content-type': type };
                if (up.headers['retry-after']) headers['retry-after'] = up.headers['retry-after'];
                resolve({ status: up.statusCode, headers, body: Buffer.concat(chunks) });
            });
            up.on('error', () => resolve({ status: 502, json: { error: { code: 'upstream_error', message: `Reading from ${host} failed.` } } }));
        });
        req.on('timeout', () => req.destroy(Object.assign(new Error('timeout'), { code: 'ETIMEDOUT' })));
        req.on('error', (err) => {
            if (err.code === 'EPRIVATE') return resolve({ status: 403, json: { error: { code: 'private_address', message: err.message } } });
            if (err.code === 'ENOTFOUND') return resolve({ status: 404, json: { error: { code: 'no_such_host', message: `${host} doesn't exist.` } } });
            if (err.code === 'ETIMEDOUT') return resolve({ status: 504, json: { error: { code: 'upstream_timeout', message: `${host} took over ${TIMEOUT_MS / 1000}s.` } } });
            resolve({ status: 502, json: { error: { code: 'upstream_unreachable', message: `Could not reach ${host}.` } } });
        });
    });
}

async function relaySubstack(rest, searchParams) {
    const slash = rest.indexOf('/');
    const host = (slash === -1 ? rest : rest.slice(0, slash)).toLowerCase();
    const path = slash === -1 ? '' : rest.slice(slash);
    if (!HOST_RE.test(host) || net.isIP(host)) return { status: 400, json: { error: { code: 'bad_host', message: 'Give a publication\'s domain name (not an IP address).' } } };
    if (!SUBSTACK_ALLOWED.some((re) => re.test(path))) return { status: 404, json: { error: { code: 'not_relayed', message: `${path || '/'} is not relayed.` } } };
    const query = new URLSearchParams();
    if (path === '/api/v1/archive') for (const [k, v] of searchParams) if (SUBSTACK_QUERY.has(k)) query.set(k, v);
    const qs = query.toString();
    return httpsGetJson(host, path + (qs ? `?${qs}` : ''));
}

// ---------- Server ----------

const server = http.createServer(async (req, res) => {
    const { pathname, search, searchParams } = new URL(req.url, 'http://relay');
    if (req.method === 'OPTIONS') { res.writeHead(204, CORS); res.end(); return log(req.method, pathname, 204); }

    let out;
    if (req.method !== 'GET') out = { status: 405, json: { error: { code: 'method_not_allowed', message: 'Only GET.' } } };
    else if (pathname === '/health') out = { status: 200, json: { ok: true } };
    else if (pathname.startsWith('/ca/')) out = await relayCa(req, pathname.slice('/ca'.length), search);
    else if (pathname.startsWith('/substack/')) out = await relaySubstack(pathname.slice('/substack/'.length), searchParams);
    else out = { status: 404, json: { error: { code: 'not_found', message: 'Try GET /ca/me or GET /substack/<host>/api/v1/archive.' } } };

    if (out.json) reply(res, out.status, out.json);
    else { res.writeHead(out.status, { ...CORS, ...out.headers }); res.end(out.body); }
    log(req.method, pathname.startsWith('/substack/') ? pathname.split('/').slice(0, 3).join('/') + '/…' : pathname, out.status);
});

server.listen(PORT, () => {
    console.log(`nooscope collector relay on http://localhost:${PORT}  (CA -> ${CA_BASE}; Substack -> https://<host>; allow origin: ${ALLOW_ORIGIN})`);
});
