// Runs the projection step (src/pipeline/project.mjs, the same code the terminal pipeline uses)
// off the page's main thread, so the page stays responsive while UMAP or PCA works.
//
// In:  { embedded: { version, sources, items (each with .embedding) }, method }
// Out: { type: 'log', message } while working, then { type: 'done', result } (Contract 2)
//      or { type: 'error', message }.
import { projectItems } from '../pipeline/project.mjs';

self.onmessage = async (event) => {
    const { embedded, method } = event.data;
    try {
        const result = await projectItems(embedded, {
            method,
            onLog: (message) => self.postMessage({ type: 'log', message }),
        });
        self.postMessage({ type: 'done', result });
    } catch (err) {
        self.postMessage({ type: 'error', message: err.message });
    }
};
