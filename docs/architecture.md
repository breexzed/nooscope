# Current State (2026-11-21)

Today when you open https://openresearchinstitute.org/nooscope/:

- Your browser makes an https request to server: GitHub.com
- Receives a content-type: text/html
- With a content-length: 5692

Noöscope is a set of files served by GitHub's static hosting system. The files are the direct output of Noöscope's source code build. The build is carried out by GitHub's build & deployment workflow.

Noöscope's code runs in your browser.

When you get the HTML page, you can then interact with Noöscope's interface, using the data you have on your local machine or data on another person's server. More on this.


## Using Noöscope without a server

"Without a server" means nothing runs anywhere else on your behalf: every step happens in your browser or on your own computer, and every result is a file on your own disk.

That alone doesn't stop you from using Noöscope. All three steps below work without a server. What can stop you is a second, separate limit: whether you can run commands on your own computer (a terminal, Node, a copy of the code). Two of the three steps work in the browser with clicks. One, Embed & Project, only works from the terminal.

The Noöscope web page walks you through the three steps:

### 1. Scrape

**What you do:** collect the replies to a post into a file. How depends on the platform:

| Platform | Where you start | What you need |
|---|---|---|
| X/Twitter | Drag the "Noöscope Scraper" bookmarklet to your bookmarks bar, open a post on x.com, click it. The page scrolls and collects replies until you click "Stop". | A desktop browser with a bookmarks bar, and to be logged in to X (it reads what X shows you on the page) |
| Bluesky | The bookmarklet on bsky.app, or paste the post's link into `bluesky.html` | Nothing else; it uses Bluesky's public API |
| Hacker News | The bookmarklet on news.ycombinator.com, or paste the link into `hackernews.html` | Nothing else; it uses HN's public API |
| YouTube | The bookmarklet on youtube.com, or paste the link into `youtube.html` | Your own YouTube Data API key, pasted into the page (it is remembered in your browser) |
| Community Archive | Not on the web page; command line only (`npm run collect:ca`) | A copy of the code, Node, and a Community Archive API key. **Terminal only:** no way to do this by clicking. |

**What you get:** a JSON file downloaded to your computer (the collector export: `{context, messages}`). Nothing is stored online, so keeping it, and passing it on, is up to you.

**Where it lives in the code:** `src/collectors/<platform>/`, plus `src/bookmarklet.js` for the bookmarklet.

### 2. Embed & Project

**What you do:** turn one or more scraped files into a single map file, by typing two commands into a terminal:

```
export OPENAI_API_KEY=sk-...
node scripts/pipeline.mjs your-scrape-1.json your-scrape-2.json -o out.json
```

The first line hands your OpenAI key to the program. The second runs the program on your scraped files and writes the result to `out.json`. Inside, two things happen in order:

- **Embed:** the text of every reply is sent to OpenAI, which sends back an embedding for each one. Replies that mean similar things get similar embeddings. Results are kept in a local cache (`.cache/`), so text that was embedded before isn't sent, or paid for, again.
- **Project:** the embeddings are squashed down to two numbers per reply, an x and a y, so each reply can be drawn as a dot. The default method is PCA; `--method umap` or `--method tsne` picks another.

**What you need:**

- A copy of the code on your computer (`git clone`), with its dependencies installed (`npm install`)
- Node.js, which runs the program
- A terminal, and comfort typing commands into it
- An OpenAI API key, from a paid OpenAI account. Every reply embedded for the first time costs a little money.

**Terminal only.** This step works without a server, because your own computer does the work: it reads your scraped files from your disk, sends the text to OpenAI over the internet, and writes the map file back to your disk. But it has no button to click. If you can't run commands in a terminal, this is where you get stuck.

A server could change that: if someone else's server ran this step, you would need neither a terminal nor your own OpenAI key.

**What you get:** one map file on your computer (the visualization output: `{version, sources, points}`), with an x and y for every reply and the platform it came from. As with Scrape, it is only on your disk.

**Where it lives in the code:** `scripts/pipeline.mjs` runs the two steps; `src/pipeline/embed.mjs` does the embedding; `src/pipeline/project.mjs` does the projection.

### 3. Visualize

**What you do:** open the viewer (`viewer.html`) and give it a map file. There are three ways in, and all three end up in the same place:

- **Choose File:** the button on the viewer page, which opens your computer's file picker.
- **Drag and drop:** drag the map file from your computer onto the map area.
- **A link:** `viewer.html?data=<address of a map file>`. The viewer downloads the file from that address. The file has to be on a server that allows other websites to read it (see CORS in the glossary). Omar's example: `viewer.html?data=https://omarshehata.me/html/nooscope-data/youtube-4-videos.json`.

Once loaded, you can search the replies, hide or rename platforms, show the text on the dots, and drag the timeline to see how the conversation built up over time.

**What you need:** a browser and a map file, nothing else. No terminal, no key, no account. This step works with clicks alone.

**What you get:** the map on your screen, and nothing else. The viewer doesn't save or upload anything, except platform names you rename, which your browser remembers. To show your map to someone else, you either send them the file, or put it on a server that allows other websites to read it and send them a `?data=` link. Without a server, sending the file is the only option.

**Where it lives in the code:** `viewer.html` is the page; `src/main.js` handles the three ways in (they all call one function, `loadVisualization`); `src/state/appState.js` holds what's loaded; `src/ui/` draws it.

**Known gap:** the home page and the viewer both link to `data.html` ("browse everything already under data/"). That page isn't in the repository: it's listed in `.gitignore`, so it only exists on a developer's own machine. On the public site, both links lead nowhere.

## What a server adds

> **Status:** not built yet. This section describes what Omar asked for (PR #3 comment, and on Discord), not what exists today.

### What "server" means here

Today Noöscope already uses a server: GitHub Pages. But it only hands out files. It can't run code for you, keep a secret, or accept anything you send it.

The server this section is about is a different kind. It's a program running on a computer that is always on and reachable over the internet. Your browser can send it data, and ask it to do work. It can do the three things GitHub Pages can't:

- **Run code:** for example, the embedding.
- **Keep secrets:** for example, the OpenAI key, so users never need their own.
- **Store things:** for example, finished maps, so they can be shared by link.

This is also called a **backend**. Omar's plan is that the Noöscope web page stays exactly where it is, on GitHub Pages, and you point it at a backend by adding its address to the link:

```
https://openresearchinstitute.org/nooscope/?backend=<address of the backend>
```

**"Bring your own backend"** means you choose which backend to use. It does not mean everyone needs their own. One person runs a backend and gives others permission to use it.

### What changes, step by step

| Step | Without a server (today) | With a server |
|---|---|---|
| Scrape | Ends with a downloaded file | Same, but the result can also be sent to the backend |
| Embed & Project | Terminal only, with your own OpenAI key | The backend does it, with its own key. No terminal needed. |
| Visualize | Load a file, or a `?data=` link to a file someone hosts | Same viewer, but the backend stores your map and gives you a link to share |

So a server removes both walls from the previous section: the terminal (Embed & Project), and the lack of a way to share.

### What stays the same

- The web page stays on GitHub Pages, free, as plain files.
- The viewer still opens files and `?data=` links exactly as before.
- Everything in "Using Noöscope without a server" keeps working. A backend is an addition, not a requirement.

### New jobs that only exist because of the server

- **Permission.** The backend spends money (OpenAI) and stores data, so it has to know who is allowed to send it work. Reading a shared map should need no permission: anyone with the link can open it. Writing (saving, embedding) should need the owner's permission.
- **Save first, upload later.** Omar's rule: scraping must work with no backend. What you scrape is kept in your browser, and when you connect a backend later, it is uploaded. Nothing does this today; every collector only downloads a file.

### Open questions

- **The X/Twitter scraper runs on x.com's page.** A browser keeps each website's stored data separate, so anything saved from x.com's page belongs to x.com, and the Noöscope page can't read it. How the scraped data gets from x.com to Noöscope's page has to be designed.
- **How permission works in practice:** what the owner hands out, and how the browser shows it to the backend.
- **Where projection runs.** It's pure maths with no secrets, so it could run on the backend or in the browser.

## Glossary

static hosting: a server that only hands out pre-built files

embedding: a long list of numbers that stands for what a piece of text means. Texts with similar meanings get similar lists.

projection: squashing those long lists down to two numbers (x, y) so they can be drawn on a flat map.

API key: a secret password that lets a program use a paid online service on your account.

CORS (cross-origin resource sharing): a browser rule. A page from one website may only read a file from another website if that other website says it's allowed, with the header `access-control-allow-origin`. Omar's server sends `access-control-allow-origin: *`, meaning "any website may read this".

backend: a server that runs code, keeps secrets, and stores data on behalf of the web page. Not the same as static hosting, which only hands out files.
