// Service worker for the Prescription Tracker web app.
//
// This is a template. service-worker/plugin.ts fills in the two placeholders
// after each build and writes the result to dist/sw.js, so every release that
// changes a shell file also changes this script, and browsers install it.
const CACHE_PREFIX = 'prescription-tracker-';
const CACHE_NAME = CACHE_PREFIX + 'shell-' + __SHELL_VERSION__;
// [{ url, integrity }] for index.html and everything it needs to start offline.
const SHELL_FILES = __SHELL_FILES__;
const SHELL_PAGE = '/index.html';
const SHELL_URLS = new Set(SHELL_FILES.map((file) => file.url));

// Store the whole shell or nothing. The integrity check fails the install if a
// file belongs to another release, or if Hosting answered a missing file with
// index.html. The browser then keeps the current worker and tries again later.
self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE_NAME)
      .then((cache) =>
        cache.addAll(
          SHELL_FILES.map(
            (file) => new Request(file.url, { cache: 'no-cache', integrity: file.integrity })
          )
        )
      )
      // Take over at once: older workers answered page loads from their cache.
      .then(() => self.skipWaiting())
  );
});

// Retire this app's earlier caches only. Other caches on the origin are not ours.
self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((names) =>
        Promise.all(
          names
            .filter((name) => name.startsWith(CACHE_PREFIX) && name !== CACHE_NAME)
            .map((name) => caches.delete(name))
        )
      )
      .then(() => self.clients.claim())
  );
});

// Nothing is added to the cache here, so it always holds exactly one release.
self.addEventListener('fetch', (event) => {
  const { request } = event;
  const url = new URL(request.url);

  // Firebase Hosting reserves /__/ for its own pages, such as the sign-in handler.
  if (
    request.method !== 'GET' ||
    url.origin !== self.location.origin ||
    url.pathname.startsWith('/__/')
  ) {
    return;
  }

  if (request.mode === 'navigate') {
    event.respondWith(loadPage(request));
  } else if (SHELL_URLS.has(url.pathname)) {
    event.respondWith(loadShellFile(request, url.pathname));
  }
});

async function fromShell(path) {
  const cache = await caches.open(CACHE_NAME);
  return cache.match(path, { ignoreVary: true });
}

async function loadPage(request) {
  try {
    // no-cache: check with the server even if the HTTP cache has a fresh copy.
    return await fetch(request, { cache: 'no-cache' });
  } catch (error) {
    const page = await fromShell(SHELL_PAGE);
    if (page) return page;
    throw error;
  }
}

async function loadShellFile(request, path) {
  return (await fromShell(path)) || fetch(request);
}

// An open page asks whether this release still has the files it started with.
self.addEventListener('message', (event) => {
  if (event.data?.type !== 'has-files') return;
  event.ports[0]?.postMessage(event.data.paths.every((path) => SHELL_URLS.has(path)));
});

// Focus an open app window (or open one) when the user clicks a medication reminder notification.
self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((windowClients) => {
      for (const client of windowClients) {
        if (client.url.startsWith(self.location.origin) && 'focus' in client) {
          return client.focus();
        }
      }
      if (self.clients.openWindow) {
        return self.clients.openWindow('/');
      }
      return undefined;
    })
  );
});
