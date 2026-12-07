// The app page (index.html): the run form, the four steps, and the result drawn on the page.
// All the work is in src/run/engine.js; this file only connects it to the page.
//
//   Map result (Contract 2)        → drawn here with EmbeddingVisualizer (dark theme), plus a
//                                    search box and a source legend; "Open in the full viewer"
//                                    opens viewer.html on the same file.
//   Word-count result (Contract 3) → the top words and word pairs, drawn here; the full
//                                    word-count page (lexicon.html) opens on the same file.
//
// URL parameters: ?link=<url> fills the box and runs it (the bookmarklet sends Bluesky, YouTube and
// Hacker News links this way); ?from=x waits for posts from the X bookmarklet; ?relay=<url> sets
// the relay address if none is saved yet.
import { STORE, store, RunError, classifyLink, collect, receiveFromX, analysisFor, runAnalysis } from '../run/engine.js';
import { AppState } from '../state/appState.js';
import { EmbeddingVisualizer } from '../ui/EmbeddingVisualizer.js';

const $ = (id) => document.getElementById(id);
const params = new URLSearchParams(location.search);
const esc = (v) => String(v).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

// ---------- Keys ----------

const KEY_FIELDS = [['key-openai', STORE.openai], ['key-youtube', STORE.youtube], ['key-ca', STORE.ca], ['relay-url', STORE.relay]];

function setupKeys() {
    for (const [id, key] of KEY_FIELDS) {
        $(id).value = store.get(key);
        $(id).addEventListener('change', () => { store.set(key, $(id).value.trim()); summarizeKeys(); });
    }
    const relayParam = params.get('relay');
    if (relayParam && !store.get(STORE.relay)) { store.set(STORE.relay, relayParam); $('relay-url').value = relayParam; }
    $('keys-open').addEventListener('click', () => $('keys-dialog').showModal());
    summarizeKeys();
}

function summarizeKeys() {
    const have = [['OpenAI', STORE.openai], ['YouTube', STORE.youtube], ['CA', STORE.ca], ['relay', STORE.relay]]
        .filter(([, k]) => store.get(k)).map(([n]) => n);
    $('keys-summary').textContent = have.length ? `· ${have.join(', ')}` : '· none yet';
}

// ---------- Steps ----------

const STEP_TITLES = {
    map: { collect: '1 · Collect', embed: '2 · Embed', project: '3 · Place', view: '4 · View' },
    words: { collect: '1 · Collect', embed: '2 · Count words', project: '3 · Place', view: '4 · View' },
};

function setStep(step, state, detail) {
    const el = document.querySelector(`[data-step="${step}"]`);
    el.dataset.state = state;
    if (detail !== undefined) el.querySelector('.step-detail').textContent = detail;
}

function resetSteps(analysis) {
    for (const s of ['collect', 'embed', 'project', 'view']) {
        document.querySelector(`[data-step="${s}"] b`).textContent = STEP_TITLES[analysis][s];
        setStep(s, 'idle', 'waiting');
    }
    $('error-box').classList.add('hidden');
}

function showError(err) {
    const title = err instanceof RunError ? err.title : `${(err.step || 'run')[0].toUpperCase()}${(err.step || 'run').slice(1)} failed`;
    $('error-title').textContent = title;
    $('error-detail').textContent = err instanceof RunError ? err.detail : err.message;
    $('error-box').classList.remove('hidden');
    if (/key missing|rejected your key|relay set/i.test(title)) $('keys-dialog').showModal();
    console.error('[app]', err);
}

// ---------- Result ----------

let blobUrl = null;
let visualizer = null;
let mapState = null;

function offerFile(result, fileName, page) {
    if (blobUrl) URL.revokeObjectURL(blobUrl);
    blobUrl = URL.createObjectURL(new Blob([JSON.stringify(result)], { type: 'application/json' }));
    $('download-result').href = blobUrl;
    $('download-result').download = fileName;
    $('open-full').href = `${page}?data=${encodeURIComponent(blobUrl)}`;
}

function drawMap(query = '', fit = false) {
    const { items, coords, labels } = mapState.getFilteredData();
    visualizer.render(items, coords, labels, mapState.getSourceCount(), false, fit, query, false, true, mapState.getSourceOrder());
}

function showMap(result) {
    $('words-panel').classList.add('hidden');
    $('map-panel').classList.remove('hidden');
    $('result-kind').textContent = 'Map';
    $('open-full').textContent = 'Open in the full viewer';
    // MapLibre measures its container when it's created, so the panel has to be visible first.
    if (!visualizer) visualizer = new EmbeddingVisualizer({ containerId: 'map', theme: 'dark' });
    mapState = new AppState();
    mapState.loadFromPipelineOutput(result);
    $('map-search').value = '';
    drawMap('', true);

    const counts = new Map();
    for (const p of result.points) counts.set(p.sourceId, (counts.get(p.sourceId) || 0) + 1);
    $('map-legend').innerHTML = result.sources.map((s, i) => `
        <div class="flex items-center gap-2 min-w-0">
            <span class="w-2.5 h-2.5 rounded-full shrink-0" style="background:${visualizer.colorFor(s.id ?? i, result.sources.length)}"></span>
            <span class="truncate">${esc(s.label)}</span>
            <span class="font-mono text-zinc-500">${counts.get(s.id ?? i) || 0}</span>
        </div>`).join('');
}

function wordTable(title, rows) {
    const body = rows.slice(0, 25).map((r) => `
        <tr class="border-t border-zinc-800/70">
            <td class="py-1.5 pr-3 text-zinc-200">${esc(r.ngram)}</td>
            <td class="py-1.5 text-right font-mono text-zinc-400">${esc(r.count)}</td>
            <td class="py-1.5 pl-3 text-right font-mono text-zinc-600">${esc(r.per1k)}</td>
        </tr>`).join('');
    return `
        <div>
            <p class="app-label mb-2">${esc(title)}</p>
            <table class="w-full text-sm">
                <thead><tr class="text-left text-[11px] text-zinc-500">
                    <th class="font-normal pb-1">${title === 'Words' ? 'word' : 'pair'}</th>
                    <th class="font-normal pb-1 text-right">count</th>
                    <th class="font-normal pb-1 pl-3 text-right">per 1k words</th></tr></thead>
                <tbody>${body || '<tr><td class="py-2 text-zinc-500" colspan="3">none</td></tr>'}</tbody>
            </table>
        </div>`;
}

function showWords(lexicon, collected) {
    $('map-panel').classList.add('hidden');
    $('words-panel').classList.remove('hidden');
    $('result-kind').textContent = 'Word counts';
    $('open-full').textContent = 'Open the full word-count page';
    const src = lexicon.sources[0];
    const top = (n) => lexicon.ngrams.find((g) => g.sourceId === src.id && g.n === n)?.top ?? [];
    $('words-panel').innerHTML = `
        <div class="flex flex-wrap gap-x-10 gap-y-4 mb-8">
            ${[['posts', collected], ['words', src.tokenCount], ['distinct words', src.vocabSize]].map(([k, v]) => `
                <div><p class="app-label">${k}</p><p class="mt-1 text-2xl font-mono text-zinc-100">${Number(v).toLocaleString()}</p></div>`).join('')}
        </div>
        <div class="grid md:grid-cols-2 gap-8">${wordTable('Words', top(1))}${wordTable('Word pairs', top(2))}</div>
        <p class="mt-6 text-xs text-zinc-500">Common words (the, and, of…) are left out; contractions typed with a curly apostrophe (it’s) still slip through. Essays get word counts rather than a map: most are longer than the embedding model takes (issue #5).</p>`;
}

// ---------- Run ----------

let running = false;

async function start(collectStep, analysis) {
    if (running) return;
    running = true;
    $('run-btn').disabled = true;
    resetSteps(analysis);
    try {
        const out = await runAnalysis({ collectStep, analysis, method: $('method-select').value, onStep: setStep });
        setStep('view', 'active', 'drawing...');
        $('result').classList.remove('hidden');
        $('result-summary').textContent = out.summary;
        if (out.analysis === 'words') {
            offerFile(out.result, out.fileName, 'lexicon.html');
            showWords(out.result, out.collected);
        } else {
            offerFile(out.result, out.fileName, 'viewer.html');
            showMap(out.result);
        }
        setStep('view', 'done', 'below');
        $('result').scrollIntoView({ behavior: 'smooth', block: 'start' });
    } catch (err) {
        if (!err.step) setStep('view', 'failed', 'failed');
        showError(err);
    } finally {
        running = false;
        $('run-btn').disabled = false;
    }
}

function runLink(raw) {
    start((log) => collect(classifyLink(raw), log), analysisFor(raw));
}

window.addEventListener('load', () => {
    setupKeys();
    $('run-form').addEventListener('submit', (e) => {
        e.preventDefault();
        const raw = $('link-input').value.trim();
        if (raw) runLink(raw);
    });
    $('map-search').addEventListener('input', (e) => { if (mapState) drawMap(e.target.value); });

    const link = params.get('link');
    if (params.get('from') === 'x') start(receiveFromX, 'map');
    else if (link) { $('link-input').value = link; runLink(link); }
});
