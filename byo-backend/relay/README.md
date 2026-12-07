# Collector relay

The app page (`index.html`) collects in the browser. Some sources' APIs don't allow calls from browser pages (they send no CORS headers): Community Archive and Substack. This relay makes those calls for the page and hands the answers back. It keeps nothing.

The whole relay is [`relay.mjs`](relay.mjs): one file, no dependencies, Node 18+.

```
node relay.mjs                                                    # port 8788, any site may call it
PORT=8788 ALLOW_ORIGIN=https://openresearchinstitute.org node relay.mjs
```

| Variable | Default | Meaning |
|---|---|---|
| `PORT` | `8788` | port to listen on |
| `ALLOW_ORIGIN` | `*` | which site's pages may call it (CORS) |
| `CA_BASE` | `https://analytics.community-archive.org/v1` | the Community Archive API |

**What it forwards**
- Community Archive: `GET /ca/me`, `/ca/tweets`, `/ca/accounts/<name>/tweets`. Needs `Authorization: Bearer cak_...` (the user's own key), or it answers 401 without calling the API.
- Substack: `GET /substack/<host>/api/v1/archive` (only `sort`, `limit`, `cursor` pass through) and `GET /substack/<host>/api/v1/posts/<slug>`. `<host>` can be any publication's domain, so these are guarded:
  - HTTPS only.
  - A domain name, not an IP address.
  - The address is checked at connection time: no private, loopback or link-local addresses.
  - Redirects aren't followed.
  - Only JSON answers are passed back.
- Everything else gets a 404, so it can't be used as an open proxy.

**What it keeps:** nothing. Each request logs one line: the time, the method, the path (Substack: only up to the host; never the query string) and the status. It never logs keys or headers.

It speaks plain HTTP. For a public address, put it behind HTTPS (Caddy, nginx), on the same host as the storage backend for example. Then set the relay address under "Your keys" on the app page to that host.

Note: the Community Archive's docs say keys belong on servers and in scripts, not in browser code. The app page ships no key. Each user types their own, it stays in their browser, and it passes through this relay on the way to the API.
