// Noöscope's in-browser engine: link in → collect → embed → place (or count words), with no page
// code in it. A page drives it through runAnalysis() and receiveFromX(), and gets told what each step
// is doing through onStep(step, state, detail). src/app/app.js is the page that uses it.
//
//   Collect: the browser collectors (HN, Bluesky, YouTube); through the relay, Community Archive
//            (x.com profile links) and Substack (any other link is tried as a publication);
//            or posts handed over by the X bookmarklet.
//   Embed:   OpenAI embeddings, called straight from the browser with the user's own key.
//   Place:   src/pipeline/project.mjs in a Web Worker (PCA or UMAP).
//   Words:   src/pipeline/lexicon.mjs (word counts), for essays (Substack), as agreed on issue #5.
//
// Nothing is sent to or kept on an ORI server except the Community Archive and Substack requests,
// which pass through the relay. Every failure is a RunError: what broke, and what to do about it.
import * as hn from '../collectors/hackernews/api.js';
import { threadToMessages as hnToMessages } from '../collectors/hackernews/threadToMessages.js';
import * as bsky from '../collectors/bluesky/api.js';
import { threadToMessages as bskyToMessages } from '../collectors/bluesky/threadToMessages.js';
import { parseYoutubeVideoUrl, fetchAllCommentsForVideo } from '../collectors/youtube/api.js';
import { commentsToMessages } from '../collectors/youtube/commentsToMessages.js';
import { createClient as createCaClient } from '../collectors/communityarchive/api.js';
import { tweetsToMessages } from '../collectors/communityarchive/tweetsToMessages.js';
import { collect as collectSubstack } from '../collectors/substack/collect.js';
import { createContext } from '../shared/message-format.js';
import { OPENAI_EMBEDDINGS_URL, batchRanges, stageItems, fetchEmbeddingBatch } from '../pipeline/embedShared.js';
import { lexiconItems } from '../pipeline/lexicon.mjs';


const X_HANDOFF_TIMEOUT_MS = 20_000;
const CA_MAX_TWEETS = 2000;
const CA_WINDOW_DAYS = 30;
const X_RESERVED_PATHS = new Set(['home', 'search', 'explore', 'notifications', 'messages', 'settings', 'i', 'compose', 'login']);

// Stored keys and settings. localStorage is this frontend's choice to remember them for the user.
export const STORE = {
    openai: 'nooscope:openai-api-key',
    youtube: 'noscope:youtube-api-key', // same name the YouTube page already uses
    ca: 'nooscope:ca-api-key',
    relay: 'nooscope:relay-url',
    // Dev/test only: point embedding at a local stand-in, or accept the X hand-off from another origin.
    openaiEndpoint: 'nooscope:openai-endpoint',
    xOrigins: 'nooscope:x-origins',
    substackMax: 'nooscope:substack-max', // stop after n essays (default: all)
};
export const store = {
    get: (k) => { try { return localStorage.getItem(k) || ''; } catch { return ''; } },
    set: (k, v) => { try { v ? localStorage.setItem(k, v) : localStorage.removeItem(k); } catch { /* private mode */ } },
};

// A failure the user can act on: what broke, and what to do.
export class RunError extends Error {
    constructor(title, detail) { super(title); this.title = title; this.detail = detail; }
}

// ---------- Collect (link → Contract 1) ----------

export function classifyLink(raw) {
    let url;
    try { url = new URL(raw.trim()); } catch {
        throw new RunError('That isn’t a link', 'Paste a full link, starting with https://');
    }
    const host = url.hostname.replace(/^www\./, '');
    if (host.endsWith('ycombinator.com')) return { kind: 'hackernews', url: url.href };
    if (host === 'bsky.app') return { kind: 'bluesky', url: url.href };
    if (host === 'youtube.com' || host === 'youtu.be' || host === 'm.youtube.com') return { kind: 'youtube', url: url.href };
    if (host === 'x.com' || host === 'twitter.com') {
        const parts = url.pathname.split('/').filter(Boolean);
        if (parts.length >= 2 && parts[1] === 'status') {
            throw new RunError('Conversations on X come in through the bookmarklet',
                'Open this post on x.com and click the Noöscope bookmarklet there. X needs your logged-in tab to read replies.');
        }
        if (parts.length === 1 && !X_RESERVED_PATHS.has(parts[0])) return { kind: 'communityarchive', account: parts[0], url: url.href };
        throw new RunError('Not a link Noöscope can read', 'For X, paste a profile link (x.com/<name>), or use the bookmarklet on a post.');
    }
    if (host === 'substack.com') {
        throw new RunError('That’s a substack.com page, not a publication', 'Paste the publication’s own address, e.g. name.substack.com or its custom domain.');
    }
    // Any other site might be a Substack publication on its own domain: the collector checks.
    return { kind: 'substack', url: url.href, host };
}

export async function collect(link, log) {
    if (link.kind === 'hackernews') {
        const thread = await hn.fetchThreadForUrl(link.url, log);
        return { context: createContext({ collector: 'hackernews', source: link.url }), messages: hnToMessages(thread) };
    }
    if (link.kind === 'bluesky') {
        log('fetching the thread...');
        const thread = await bsky.fetchThreadForUrl(link.url);
        return { context: createContext({ collector: 'bluesky', source: link.url }), messages: bskyToMessages(thread) };
    }
    if (link.kind === 'youtube') {
        const apiKey = store.get(STORE.youtube);
        if (!apiKey) throw new RunError('YouTube key missing', 'YouTube links need your YouTube Data API key. Add it under "Your keys".');
        const videoId = parseYoutubeVideoUrl(link.url);
        const { video, threads } = await fetchAllCommentsForVideo(videoId, apiKey, log);
        return { context: createContext({ collector: 'youtube', source: link.url }), messages: commentsToMessages({ video, threads }) };
    }
    if (link.kind === 'communityarchive') {
        const apiKey = store.get(STORE.ca);
        const relay = relayBase();
        if (!apiKey) throw new RunError('Community Archive key missing', 'x.com profiles are read from the Community Archive. Add your cak_... key under "Your keys".');
        if (!relay) throw new RunError('No Community Archive relay set', 'The Community Archive API can’t be called from a browser directly. Set the relay address under "Your keys".');
        const until = new Date();
        const since = new Date(until.getTime() - CA_WINDOW_DAYS * 86400_000);
        const client = createCaClient({ apiKey, apiBase: `${relay}/ca`, onLog: log });
        let tweets;
        try {
            tweets = await client.accountTweets({ account: link.account, since: since.toISOString(), until: until.toISOString() }, { maxTweets: CA_MAX_TWEETS });
        } catch (err) {
            if (/Network error/.test(err.message)) throw new RunError('Couldn’t reach the Community Archive relay', `${relay} didn’t answer. Check the relay address, or try again later.`);
            if (err.status === 401 || err.status === 403) throw new RunError('Community Archive rejected your key', 'Check the cak_... key under "Your keys", or make a new one at community-archive.org/settings/api-keys.');
            if (err.status === 404) throw new RunError('Account not in the Community Archive', `@${link.account} hasn’t uploaded an archive, so there’s nothing to read.`);
            throw err;
        }
        const { messages } = tweetsToMessages(tweets);
        return {
            context: createContext({ collector: 'communityarchive', source: { api: 'community-archive v1', account: link.account, since: since.toISOString(), until: until.toISOString() } }),
            messages,
        };
    }
    if (link.kind === 'substack') {
        const relay = relayBase();
        if (!relay) throw new RunError('No relay set', 'Substack can’t be called from a browser directly. Set the relay address under "Your keys".');
        let result;
        try {
            result = await collectSubstack({ publication: link.url, via: relay, maxPosts: Number(store.get(STORE.substackMax)) || Infinity, onLog: log });
        } catch (err) {
            if (err.status === 404 || /answer like a Substack/.test(err.message)) {
                throw new RunError('Not a link Noöscope can read',
                    `${link.host} isn’t a Substack publication. Supported: Hacker News items, Bluesky posts, YouTube videos, x.com profiles, Substack publications.`);
            }
            if (/Network error/.test(err.message)) throw new RunError('Couldn’t reach the relay', `${relay} didn’t answer. Check the relay address, or try again later.`);
            throw err;
        }
        const { exportData, summary } = result;
        if (!summary.complete) {
            throw new RunError(`Substack stopped answering after ${summary.kept} essays`,
                `${summary.stoppedEarly}. Try again later; Substack limits how fast it can be read.`);
        }
        if (!exportData.messages.length) {
            throw new RunError('No free essays here', `${summary.listed} posts listed, ${summary.skipped} skipped (${JSON.stringify(summary.skippedByReason)}). Paid posts are left out.`);
        }
        log(`${summary.kept} free essays (${summary.skippedByReason.paid || 0} paid skipped)`);
        return { context: exportData.context, messages: exportData.messages };
    }
    throw new RunError('Unknown source', link.kind);
}

// The relay address, without a trailing slash. Older versions stored it with /ca on the end.
export function relayBase() {
    return store.get(STORE.relay).replace(/\/+$/, '').replace(/\/ca$/, '');
}

// ---------- Embed (Contract 1 → items with vectors) ----------

export async function embed(stagedFiles, log) {
    const apiKey = store.get(STORE.openai);
    if (!apiKey) throw new RunError('OpenAI key missing', 'Placing posts by meaning needs your OpenAI key. Add it under "Your keys". It stays in this browser.');
    const endpoint = store.get(STORE.openaiEndpoint) || OPENAI_EMBEDDINGS_URL;

    const { sources, items } = stageItems(stagedFiles);
    const texts = items.map(i => i.content);
    const vectors = [];
    for (const [start, end] of batchRanges(texts)) {
        log(`${end} / ${texts.length} posts`);
        try {
            vectors.push(...await fetchEmbeddingBatch(texts.slice(start, end), { apiKey, endpoint }));
        } catch (err) {
            if (err.status === 401) throw new RunError('OpenAI rejected your key', 'Check the key under "Your keys" (it starts with sk-).');
            if (err.status === 400 && /maximum (context|input) length|too many tokens|maximum.*tokens/i.test(err.message)) {
                throw new RunError('A post is too long to embed in one piece',
                    'The embedding model takes about 8,000 tokens per text, and at least one post here is longer. Long-form writing (Substack essays) goes to word counts instead of the map, as agreed on issue #5.');
            }
            if (err.status === 429) throw new RunError('OpenAI said slow down', `Rate limit or no credit left on this key: ${err.message}`);
            if (!err.status) throw new RunError('Couldn’t reach OpenAI', `The request didn’t go through (${err.message}). Check your connection and try again.`);
            throw err;
        }
    }
    return { version: '0.1', sources, items: items.map((item, i) => ({ ...item, embedding: vectors[i] })) };
}

// ---------- Place (items → Contract 2), in a worker ----------

export function project(embedded, method, log) {
    return new Promise((resolve, reject) => {
        const worker = new Worker(new URL('./project.worker.js', import.meta.url), { type: 'module' });
        worker.onmessage = ({ data }) => {
            if (data.type === 'log') return log(data.message);
            worker.terminate();
            if (data.type === 'done') resolve(data.result);
            else reject(new RunError('Placing the posts failed', data.message));
        };
        worker.onerror = (e) => { worker.terminate(); reject(new RunError('Placing the posts failed', e.message || 'the worker crashed')); };
        worker.postMessage({ embedded, method });
    });
}

// ---------- X hand-off ----------
// The bookmarklet on x.com opens this page with ?from=x, waits for 'nooscope:ready', then posts the
// export. This side announces itself until the posts arrive, and fails loudly if they never do.

export function allowedXOrigins() {
    const extra = store.get(STORE.xOrigins).split(',').map(s => s.trim()).filter(Boolean);
    return ['https://x.com', 'https://twitter.com', ...extra];
}

function isExport(p) {
    return !!p && typeof p === 'object' && p.context?.collector && Array.isArray(p.messages);
}

export function receiveFromX(log) {
    const origins = allowedXOrigins();
    return new Promise((resolve, reject) => {
        if (!window.opener) {
            return reject(new RunError('No X tab to receive posts from',
                'This page was opened without the X tab that collected the posts (or that tab was closed). Go back to x.com and click the bookmarklet again.'));
        }
        log('waiting for posts from your X tab...');
        const announce = () => { for (const o of origins) { try { window.opener?.postMessage({ type: 'nooscope:ready' }, o); } catch { /* opener gone */ } } };
        const ping = setInterval(announce, 500);
        announce();
        const timer = setTimeout(() => {
            cleanup();
            reject(new RunError('The posts from X never arrived',
                `Nothing came from the X tab within ${X_HANDOFF_TIMEOUT_MS / 1000}s. Keep the X tab open until this page shows the posts, then click the bookmarklet again.`));
        }, X_HANDOFF_TIMEOUT_MS);
        const onMessage = (event) => {
            if (!origins.includes(event.origin) || event.data?.type !== 'nooscope:posts') return;
            cleanup();
            if (!isExport(event.data.data)) {
                event.source?.postMessage({ type: 'nooscope:rejected', reason: 'not a { context, messages } export' }, event.origin);
                return reject(new RunError('The X tab sent something that isn’t posts', 'Expected { context, messages }. The bookmarklet may be out of date: reinstall it from the Noöscope home page.'));
            }
            event.source?.postMessage({ type: 'nooscope:received' }, event.origin);
            resolve(event.data.data);
        };
        function cleanup() { clearInterval(ping); clearTimeout(timer); window.removeEventListener('message', onMessage); }
        window.addEventListener('message', onMessage);
    });
}

// ---------- The run ----------

// Which analysis a link gets: 'words' (word counts) for Substack essays, which are longer than the
// embedding model takes; 'map' (embed + place) for everything else. A link that can't be read
// gets 'map' here; the collect step reports what's wrong with it.
export function analysisFor(raw) {
    try { return classifyLink(raw).kind === 'substack' ? 'words' : 'map'; } catch { return 'map'; }
}

/**
 * One run, start to finish.
 *   collectStep: (log) => Promise<Contract 1 export>   (collect(link, log) or receiveFromX(log))
 *   analysis:    'map' | 'words'
 *   method:      'pca' | 'umap' (map only)
 *   onStep:      (step, state, detail) with step collect | embed | project | view and
 *                state active | done | failed | skipped
 * Resolves to { analysis, result, collected, fileName, summary }: result is a map (Contract 2:
 * { version, sources, points }) or word counts (Contract 3: src/pipeline/lexicon.mjs).
 * Rejects with the error after marking the step it failed on; err.step names that step.
 */
export async function runAnalysis({ collectStep, analysis = 'map', method = 'pca', onStep }) {
    let step = 'collect';
    try {
        // A map needs the OpenAI key: check it before collecting, so nobody waits for a
        // collection that can't go anywhere.
        if (analysis === 'map' && !store.get(STORE.openai)) {
            step = 'embed';
            throw new RunError('OpenAI key missing', 'Placing posts by meaning needs your OpenAI key. Add it under "Your keys" and run again. It stays in this browser.');
        }
        onStep('collect', 'active', 'collecting...');
        const exportData = await collectStep((m) => onStep('collect', 'active', m));
        if (!exportData?.messages?.length) throw new RunError('Nothing collected', 'The source returned no posts. Check the link, or try a busier conversation.');
        onStep('collect', 'done', `${exportData.messages.length} posts`);
        const staged = [{ fileName: exportData.context.collector, ...exportData }];

        if (analysis === 'words') {
            step = 'embed';
            onStep('embed', 'active', 'counting...');
            const lexicon = lexiconItems(staged);
            const src = lexicon.sources[0];
            onStep('embed', 'done', `${src.tokenCount.toLocaleString()} words, ${src.vocabSize.toLocaleString()} distinct`);
            onStep('project', 'skipped', 'skipped: word counts need no placing');
            return {
                analysis, result: lexicon, collected: exportData.messages.length,
                fileName: `nooscope-words-${exportData.messages.length}.json`,
                summary: `Word counts for ${exportData.messages.length} posts from ${src.label}`,
            };
        }

        step = 'embed';
        onStep('embed', 'active', 'starting...');
        const embedded = await embed(staged, (m) => onStep('embed', 'active', m));
        onStep('embed', 'done', `${embedded.items.length} posts`);

        step = 'project';
        onStep('project', 'active', `${method}...`);
        const t0 = performance.now();
        const result = await project(embedded, method, (m) => onStep('project', 'active', m));
        onStep('project', 'done', `${method}, ${((performance.now() - t0) / 1000).toFixed(1)}s`);
        return {
            analysis, result, collected: exportData.messages.length,
            fileName: `nooscope-map-${result.points.length}.json`,
            summary: `${result.points.length} posts from ${result.sources.map(s => s.label).join(', ')}`,
        };
    } catch (err) {
        onStep(step, 'failed', 'failed');
        err.step = step;
        throw err;
    }
}
