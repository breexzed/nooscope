// The parts of embedding that run the same in Node (scripts/pipeline.mjs, via embed.mjs) and in
// the browser (index.html, via src/run/engine.js): turning collector exports into items, and asking
// OpenAI for one batch of vectors. No file system, no cache: callers add those if they want them.
import { messagesToViewerItems } from '../shared/toViewerItem.js';

export const OPENAI_EMBEDDINGS_URL = 'https://api.openai.com/v1/embeddings';
export const MODEL_NAME = 'text-embedding-3-small';
export const BATCH_SIZE = 100;
// OpenAI caps the total tokens in one embeddings request (RECALLED from its docs: 300k). Essays
// are long, so a batch also closes when its estimated tokens reach this. Estimate: 1 token per
// 3 characters, which overcounts English (closer to 4), so batches stay under the cap.
export const BATCH_MAX_EST_TOKENS = 240_000;
const estimateTokens = (text) => Math.ceil(text.length / 3);

// Splits texts into request-sized batches: at most BATCH_SIZE texts and BATCH_MAX_EST_TOKENS
// estimated tokens each (a single text over the cap gets a batch of its own, and the API decides).
// Returns [start, end) index pairs into `texts`.
export function batchRanges(texts) {
    const ranges = [];
    let start = 0;
    let tokens = 0;
    for (let i = 0; i < texts.length; i++) {
        const t = estimateTokens(texts[i]);
        if (i > start && (i - start >= BATCH_SIZE || tokens + t > BATCH_MAX_EST_TOKENS)) {
            ranges.push([start, i]);
            start = i;
            tokens = 0;
        }
        tokens += t;
    }
    if (start < texts.length) ranges.push([start, texts.length]);
    return ranges;
}

function sourceLabelFor(context, fileName, usedLabels) {
    const base = (context.collector === 'twitter' && context.source?.author)
        ? `Twitter (@${context.source.author})`
        : context.collector.charAt(0).toUpperCase() + context.collector.slice(1);
    const label = usedLabels.has(base) ? `${base} (${fileName})` : base;
    usedLabels.add(label);
    return label;
}

/**
 * stagedFiles: [{ fileName, context, messages }, ...] (Contract 1, one entry per export).
 * Returns { sources, items }: the items that have text, and one source entry per export.
 */
export function stageItems(stagedFiles, { onLog } = {}) {
    if (!stagedFiles || stagedFiles.length === 0) throw new Error('No posts to embed: nothing was collected.');

    const usedLabels = new Set();
    const sources = [];
    const items = [];

    stagedFiles.forEach((file, i) => {
        const { context, messages, fileName } = file;
        const all = messagesToViewerItems(messages, i);
        const kept = all.filter(item => item.content && item.content.trim());
        const skipped = all.length - kept.length;
        onLog?.(`${fileName}: ${kept.length} messages${skipped ? ` (${skipped} skipped, empty text)` : ''}`);

        items.push(...kept);
        sources.push({
            id: i,
            collector: context.collector,
            source: context.source,
            fileName,
            label: sourceLabelFor(context, fileName, usedLabels),
        });
    });

    if (items.length === 0) throw new Error('No messages with text to embed.');
    return { sources, items };
}

// One request to the embeddings endpoint. Returns vectors in the same order as `texts`.
// Errors carry the HTTP status so callers can say what went wrong (bad key, rate limit, ...).
export async function fetchEmbeddingBatch(texts, { apiKey, endpoint = OPENAI_EMBEDDINGS_URL }) {
    const response = await fetch(endpoint, {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            'Authorization': `Bearer ${apiKey}`,
        },
        body: JSON.stringify({ model: MODEL_NAME, input: texts, encoding_format: 'float' }),
    });
    let data = null;
    try { data = await response.json(); } catch { /* non-JSON error page */ }
    if (!response.ok) {
        const err = new Error(data?.error?.message || `OpenAI embeddings request failed (${response.status})`);
        err.status = response.status;
        throw err;
    }
    const vectors = new Array(texts.length);
    for (const item of data.data) vectors[item.index] = item.embedding;
    return vectors;
}
