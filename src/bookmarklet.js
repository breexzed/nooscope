// --- BOOKMARKLET LINK SETUP ---
// The actual scraper lives at src/collectors/twitter/scraper.js as a normal ES module
// (real imports, shares src/shared/message-format.js). `npm run build:bookmarklets`
// (also runs automatically before `dev`/`build`) bundles it into one flat, self-executing
// script (its own try/catch included) — that's the only shape a `javascript:` bookmarklet
// href can run, since there's no module loader available once it's injected into x.com's page.
import scraperCode from './generated/twitter-scraper.js?raw';

// One bookmarklet, dispatched by host: x.com/twitter.com are scraped from the page (X shows
// replies only to a logged-in tab); any other page is handed to the app as a link.
//
// Everything goes to the app page (index.html). Any other page (Bluesky, YouTube, Hacker News, a
// Substack) is sent as ?link=<its url>, and the app collects it through its API. On x.com, the scraper
// runs in the X tab and hands its posts to the app page (postMessage, ?from=x).
//
// Resolved here, while this script runs on our own page, rather than from `location` inside the
// injected code below, where `location` would be whatever page the bookmarklet was clicked on.
// Relative to our own URL, so it works at a sub-path (`base: './'` in vite.config.js) as well
// as at a domain root: localhost:PORT in dev, the real domain and path once deployed.
const appUrl = new URL('./', window.location.href).href;
const dispatchCode = `if (!/(^|\\.)(x|twitter)\\.com$/.test(location.hostname)) {
    window.open('${appUrl}?link=' + encodeURIComponent(location.href), '_blank');
} else {
    window.__nooscopeRunUrl = '${appUrl}';
    ${scraperCode}
}`;

document.getElementById('bookmarklet').href = `javascript:${encodeURIComponent(dispatchCode)}`;
