import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import vm from 'node:vm';
import { collectShellFiles, renderServiceWorker } from '../service-worker/plugin';

const ORIGIN = 'https://app.test';
const template = await readFile(new URL('../service-worker/sw.js', import.meta.url), 'utf8');

type Files = Record<string, string>;
type FakeRequest = { url: string; method: string; mode: string; cache?: string; integrity?: string };

const release = (name: string): Files => ({
  '/index.html': `<script src="/assets/index-${name}.js">`,
  '/manifest.json': '{}',
  '/logo.png': 'logo',
  [`/assets/index-${name}.js`]: `bundle ${name}`,
});

const sha256 = (body: string) => `sha256-${createHash('sha256').update(body).digest('base64')}`;

const build = (files: Files) =>
  renderServiceWorker(
    template,
    Object.entries(files).map(([url, body]) => ({ url, integrity: sha256(body) }))
  );

/** One browser profile: a cache store that outlives workers, and a server that can change. */
function createBrowser() {
  const stores = new Map<string, Map<string, string>>();
  const browser = {
    stores,
    server: {} as Files,
    online: true,
    requests: [] as FakeRequest[],
    async start(script: string) {
      const listeners: Record<string, (event: object) => void> = {};
      const fetchFake = async (input: FakeRequest, init: Partial<FakeRequest> = {}) => {
        const request = { ...input, ...init };
        browser.requests.push(request);
        if (!browser.online) throw new TypeError('Failed to fetch');
        // Hosting rewrites unknown paths to index.html with status 200.
        const body = browser.server[new URL(request.url).pathname] ?? browser.server['/index.html'];
        if (request.integrity && request.integrity !== sha256(body)) {
          throw new TypeError('Integrity mismatch');
        }
        return body;
      };
      class RequestFake {
        url: string;
        method = 'GET';
        mode = 'cors';
        constructor(path: string, init: Partial<FakeRequest>) {
          this.url = new URL(path, ORIGIN).href;
          Object.assign(this, init);
        }
      }
      const caches = {
        async open(name: string) {
          const store = stores.get(name) ?? new Map<string, string>();
          stores.set(name, store);
          return {
            async addAll(requests: FakeRequest[]) {
              const bodies = await Promise.all(requests.map((request) => fetchFake(request)));
              requests.forEach((request, i) => store.set(new URL(request.url).pathname, bodies[i]));
            },
            match: async (path: string) => store.get(path),
          };
        },
        keys: async () => [...stores.keys()],
        delete: async (name: string) => stores.delete(name),
      };
      const self = {
        location: { origin: ORIGIN },
        addEventListener: (type: string, listener: (event: object) => void) => {
          listeners[type] = listener;
        },
        skipWaiting: async () => {},
        clients: {
          claim: async () => {},
          matchAll: async () => [] as Array<{ url: string; focus: () => Promise<void> }>,
          openWindow: (async () => undefined) as (url: string) => Promise<undefined>,
        },
      };
      vm.runInNewContext(script, { self, caches, fetch: fetchFake, Request: RequestFake, URL });

      for (const type of ['install', 'activate']) {
        let done: Promise<unknown> = Promise.resolve();
        listeners[type]({ waitUntil: (promise: Promise<unknown>) => (done = promise) });
        await done;
      }

      /** Resolves to undefined when the worker leaves the request to the browser. */
      const load = async (path: string, request: Partial<FakeRequest> = {}) => {
        let response: Promise<string> | undefined;
        listeners.fetch({
          request: { url: new URL(path, ORIGIN).href, method: 'GET', mode: 'cors', ...request },
          respondWith: (promise: Promise<string>) => (response = promise),
        });
        return response;
      };
      return Object.assign(load, { listeners, self });
    },
  };
  return browser;
}

const page = { mode: 'navigate' };

test('an installed app loads the new release online without clearing storage', async () => {
  const browser = createBrowser();
  const a = release('a');
  const b = release('b');
  browser.server = a;
  const load = await browser.start(build(a));
  assert.equal(await load('/', page), a['/index.html']);

  browser.server = b;
  assert.equal(await load('/', page), b['/index.html']);
  assert.equal(await load('/assets/index-b.js'), undefined);
  assert.equal(browser.requests[browser.requests.length - 1].cache, 'no-cache');
});

test('offline page loads get one consistent release', async () => {
  const browser = createBrowser();
  const a = release('a');
  const b = release('b');
  browser.server = a;
  const loadA = await browser.start(build(a));

  // B is published, but its worker has not installed yet.
  browser.server = b;
  await loadA('/', page);
  browser.online = false;
  assert.equal(await loadA('/any/path', page), a['/index.html']);
  assert.equal(await loadA('/assets/index-a.js'), 'bundle a');

  browser.online = true;
  const loadB = await browser.start(build(b));
  browser.online = false;
  assert.equal(await loadB('/', page), b['/index.html']);
  assert.equal(await loadB('/assets/index-b.js'), 'bundle b');
});

test('activation retires only this app’s stale caches', async () => {
  const browser = createBrowser();
  browser.stores.set('prescription-tracker-v1', new Map([['/', 'old page']]));
  browser.stores.set('another-app-v1', new Map([['/x', 'kept']]));
  browser.server = release('a');
  await browser.start(build(release('a')));
  browser.server = release('b');
  await browser.start(build(release('b')));

  const names = [...browser.stores.keys()];
  assert.equal(names.length, 2);
  assert.equal(browser.stores.get('another-app-v1')?.get('/x'), 'kept');
  assert.ok(!names.includes('prescription-tracker-v1'));
});

test('a worker does not install when the server has another release', async () => {
  const browser = createBrowser();
  browser.server = release('b');
  await assert.rejects(browser.start(build(release('a'))), /Integrity mismatch/);
});

test('writes, other origins and Hosting’s reserved paths bypass the worker', async () => {
  const browser = createBrowser();
  browser.server = release('a');
  const load = await browser.start(build(release('a')));
  assert.equal(await load('/', { ...page, method: 'POST' }), undefined);
  assert.equal(await load('https://firestore.googleapis.com/index.html'), undefined);
  assert.equal(await load('/__/auth/handler', page), undefined);
});

test('the build lists every asset, and any changed file changes the worker', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'prescriptions-sw-'));
  try {
    await mkdir(join(dir, 'assets'));
    for (const [url, body] of Object.entries(release('a'))) await writeFile(join(dir, url), body);
    const before = await collectShellFiles(dir);
    assert.deepEqual(before.map((file) => file.url).sort(), Object.keys(release('a')).sort());
    assert.equal(before[0].integrity, sha256(release('a')['/index.html']));

    await writeFile(join(dir, 'logo.png'), 'new logo');
    const cacheVersion = (script: string) => /'shell-' \+ "(\w+)"/.exec(script)?.[1];
    const first = cacheVersion(renderServiceWorker(template, before));
    const second = cacheVersion(renderServiceWorker(template, await collectShellFiles(dir)));
    assert.ok(first && second);
    assert.notEqual(first, second);
  } finally {
    await rm(dir, { recursive: true });
  }
});

test('clicking a medication reminder notification focuses an open window or opens the app', async () => {
  const browser = createBrowser();
  browser.server = release('a');
  const worker = await browser.start(build(release('a')));

  let closed = 0;
  let focused = 0;
  const opened: string[] = [];

  worker.self.clients.matchAll = async () => [
    {
      url: `${ORIGIN}/`,
      focus: async () => {
        focused++;
      },
    },
  ];
  worker.self.clients.openWindow = async (url: string) => {
    opened.push(url);
    return undefined;
  };

  let done: Promise<unknown> = Promise.resolve();
  worker.listeners.notificationclick({
    notification: { close: () => { closed++; } },
    waitUntil: (promise: Promise<unknown>) => { done = promise; },
  });
  await done;
  assert.equal(closed, 1);
  assert.equal(focused, 1);
  assert.deepEqual(opened, []);

  // When no app window is open, open '/'.
  worker.self.clients.matchAll = async () => [];
  worker.listeners.notificationclick({
    notification: { close: () => { closed++; } },
    waitUntil: (promise: Promise<unknown>) => { done = promise; },
  });
  await done;
  assert.equal(closed, 2);
  assert.deepEqual(opened, ['/']);
});
