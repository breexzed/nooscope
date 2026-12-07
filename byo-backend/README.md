# Bring your own backend

The viewer is static. To share datasets by link, run a backend you own and open the viewer with:

    https://openresearchinstitute.org/nooscope/?backend=<your backend URL>
    https://openresearchinstitute.org/nooscope/?backend=<your backend URL>&dataset=<name>

Any server that speaks the interface below works. Two reference implementations:

| Folder | Runs on | Storage |
|---|---|---|
| [`cloudflare-worker/`](cloudflare-worker/) | Cloudflare Workers (free plan) | Workers KV |
| [`node/`](node/) | anything with Node 18+, one file, no dependencies | files in a folder |

A third folder is a different kind of backend: [`relay/`](relay/) stores nothing. It lets the app page (`index.html`) collect from sources whose APIs a browser can't call (Community Archive, Substack), and passes their answers back. See its README.

## The interface

| Request | Does |
|---|---|
| `GET /datasets` | list saved datasets: `[{ name, title, pointCount, savedAt }]`, newest first |
| `GET /datasets/:name` | the visualization file, byte-for-byte as saved |
| `PUT /datasets/:name` | save or overwrite a visualization file; replies `201` with `{ name, title, pointCount, savedAt }` |

- Names are 1–64 chars of `a-z 0-9 - _`, starting with a letter or digit (else `400`).
- `PUT` reads the title from `X-Nooscope-Title` (URI-encoded) and the point count from `X-Nooscope-Points`. It needs `Content-Length`; files are capped at 25 MB (`413`).
- Errors are JSON: `{ "error": "..." }`. Every response carries `Access-Control-Allow-Origin: *`, and `OPTIONS` answers the CORS preflight.

## Who can do what

There are no accounts or keys yet. **The backend URL is the secret**, like an unlisted video: anyone who has it can read.
Uploads are **off by default**, so a backend is read-only until its owner turns them on (`ALLOW_UPLOADS=true`).
With uploads on, anyone who has the URL can save, so share it only with people you trust. Real auth comes in a later PR.

## Check a backend

`test.mjs` checks any backend against this interface:

```
node byo-backend/test.mjs http://localhost:8787              # uploads on
node byo-backend/test.mjs http://localhost:8787 --read-only  # uploads off
```

With uploads on, it saves and overwrites a dataset named `contract-test`.
