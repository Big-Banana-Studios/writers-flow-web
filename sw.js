/* Service worker — makes the app itself work with no signal.

   Scope note: this caches the *app* (a few small files plus the Transformers.js
   library). It does NOT cache the model. Transformers.js keeps the model
   weights and the ONNX Runtime binaries in its own cache under
   'transformers-cache', so the two don't overlap and we must never delete
   caches we didn't create — that would throw away an 811MB download. */

// Bump on every deploy, and keep identical to APP_VERSION in app.js. The
// sidebar shows both: if they disagree, this worker is stale and the device is
// still being served old files.
const VERSION = 'v6';
const SHELL = `writers-flow-shell-${VERSION}`;

// Keep this identical to the import in worker.js.
const LIBRARY = 'https://cdn.jsdelivr.net/npm/@huggingface/transformers@4.2.0';

const SHELL_FILES = [
  './',
  './index.html',
  './app.js',
  './worker.js',
  './prompts.js',
  './style.css',
  './check.html',
  './manifest.webmanifest',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/icon-maskable-512.png',
];

self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(SHELL);
    // cache.addAll() would read through the browser's HTTP cache, and GitHub
    // Pages sends max-age=600 — so a fresh install could enshrine files up to
    // ten minutes old. 'reload' forces a real network fetch.
    await Promise.all(SHELL_FILES.map(async (file) => {
      const response = await fetch(new Request(file, { cache: 'reload' }));
      if (!response.ok) throw new Error(`${file} returned ${response.status}`);
      await cache.put(file, response);
    }));
    try {
      await cache.add(new Request(LIBRARY, { mode: 'cors' }));
    } catch (err) {
      console.warn('Library not pre-cached:', err);
    }
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(
      keys
        // Only ever clear our own older shells. Anything else on this origin,
        // including the model cache, is left strictly alone.
        .filter((k) => k.startsWith('writers-flow-shell-') && k !== SHELL)
        .map((k) => caches.delete(k)),
    );
    await self.clients.claim();
  })());
});

// Lets the page ask which worker version is actually in control.
self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'version' && event.ports[0]) {
    event.ports[0].postMessage({ version: VERSION });
  }
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);

  // Let Transformers.js manage its own model traffic — it has a smarter cache
  // for these than we do, and they're far too big to duplicate.
  if (url.hostname.endsWith('huggingface.co') || url.hostname.endsWith('hf.co')) return;

  // The library: cache-first, since it never changes at a pinned version.
  if (request.url === LIBRARY || url.hostname === 'cdn.jsdelivr.net') {
    event.respondWith((async () => {
      const cached = await caches.match(request);
      if (cached) return cached;
      const response = await fetch(request);
      if (response.ok) (await caches.open(SHELL)).put(request, response.clone());
      return response;
    })());
    return;
  }

  if (url.origin !== self.location.origin) return;

  /* App files: try the network so edits show up, fall back to cache offline.

     `cache: 'no-cache'` is load-bearing, not a tweak. A plain fetch() reads the
     browser's HTTP cache first, and GitHub Pages sends max-age=600 — so for ten
     minutes after a deploy this "network-first" handler would serve the OLD
     file and never touch the network. That is exactly how a stale app.js got
     paired with a fresh index.html. 'no-cache' still uses the cache, but always
     revalidates with the server first, so an unchanged file costs a cheap 304
     and a changed one always arrives. */
  event.respondWith((async () => {
    try {
      const response = await fetch(request, { cache: 'no-cache' });
      if (response.ok) (await caches.open(SHELL)).put(request, response.clone());
      return response;
    } catch {
      const cached = await caches.match(request);
      if (cached) return cached;
      if (request.mode === 'navigate') {
        const shell = await caches.match('./index.html');
        if (shell) return shell;
      }
      throw new Error('offline and not cached');
    }
  })());
});
