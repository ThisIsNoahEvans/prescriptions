import './support/dom';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import vm from 'node:vm';
import { JSDOM } from 'jsdom';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { UpdatePrompt } from '../src/components/UpdatePrompt';
import { renderServiceWorker } from '../service-worker/plugin';
import { watchForNewVersion } from '../src/utils/appUpdate';

const template = await readFile(new URL('../service-worker/sw.js', import.meta.url), 'utf8');

/** The real worker built for one release, reduced to the messages it answers. */
function worker(...urls: string[]) {
  const listeners: Record<string, (event: object) => void> = {};
  vm.runInNewContext(renderServiceWorker(template, urls.map((url) => ({ url, integrity: '' }))), {
    self: {
      addEventListener: (type: string, listener: (event: object) => void) => {
        listeners[type] = listener;
      },
    },
  });
  return {
    postMessage(data: unknown, ports: MessagePort[]) {
      listeners.message({ data, ports });
    },
  };
}

const oldRelease = () => worker('/index.html', '/assets/index-a.js', '/assets/index-a.css');
const newRelease = () => worker('/index.html', '/assets/index-b.js', '/assets/index-a.css');

/** A page running release A, with a stand-in for navigator.serviceWorker. */
function openPage() {
  const { window } = new JSDOM(
    `<link rel="stylesheet" href="/assets/index-a.css">
     <script type="module" src="/assets/index-a.js"></script>
     <script src="https://apis.example.test/assets/other.js"></script>`,
    { url: 'https://app.test/', pretendToBeVisual: true }
  );
  let updates = 0;
  const container = Object.assign(new EventTarget(), {
    controller: null as ReturnType<typeof worker> | null,
    offline: false,
    getRegistration: async () => ({
      update: async () => {
        updates++;
        if (container.offline) throw new TypeError('Failed to fetch');
      },
    }),
  });
  return {
    document: window.document,
    container,
    env: { container: container as unknown as ServiceWorkerContainer, document: window.document },
    takeOver(next: ReturnType<typeof worker>) {
      container.controller = next;
      container.dispatchEvent(new Event('controllerchange'));
    },
    setVisibility(state: 'visible' | 'hidden') {
      Object.defineProperty(window.document, 'visibilityState', { value: state, configurable: true });
      window.document.dispatchEvent(new window.Event('visibilitychange'));
    },
    updates: () => updates,
  };
}

// Long enough for a message to cross a MessageChannel and back.
const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

test('a new worker prompts only when its release replaced the page’s files', async () => {
  const page = openPage();
  let prompts = 0;
  const stop = watchForNewVersion(page.env, () => prompts++);

  // First install, or a page already loaded from the new release.
  page.takeOver(oldRelease());
  await settle();
  assert.equal(prompts, 0);

  page.takeOver(newRelease());
  await settle();
  assert.equal(prompts, 1);

  stop();
  page.takeOver(newRelease());
  await settle();
  assert.equal(prompts, 1);
});

test('returning to the foreground looks for an update, even after being offline', async () => {
  const page = openPage();
  const stop = watchForNewVersion(page.env, () => {});

  page.setVisibility('hidden');
  await settle();
  assert.equal(page.updates(), 0);

  page.container.offline = true;
  page.setVisibility('visible');
  await settle();
  page.container.offline = false;
  page.setVisibility('visible');
  await settle();
  assert.equal(page.updates(), 2);

  stop();
  page.setVisibility('visible');
  await settle();
  assert.equal(page.updates(), 2);
});

test('the prompt waits for the person to choose Refresh, and can be dismissed', async (t) => {
  const page = openPage();
  const script = document.createElement('script');
  script.setAttribute('src', '/assets/index-a.js');
  script.type = 'text/plain';
  document.head.append(script);
  // jsdom here has no URL of its own.
  const base = document.createElement('base');
  base.href = 'https://app.test/';
  document.head.append(base);
  Object.defineProperty(globalThis, 'navigator', {
    value: { serviceWorker: page.container },
    configurable: true,
  });

  let refreshes = 0;
  const root = createRoot(document.body.appendChild(document.createElement('div')));
  t.after(() => act(() => root.unmount()));
  await act(async () => root.render(createElement(UpdatePrompt, { onRefresh: () => refreshes++ })));

  const button = (name: string) =>
    Array.from(document.querySelectorAll('button')).find(
      (item) => (item.getAttribute('aria-label') ?? item.textContent) === name
    );
  const release = () =>
    act(async () => {
      page.takeOver(newRelease());
      await settle();
    });

  assert.equal(button('Refresh'), undefined);
  await release();
  assert.match(document.body.textContent!, /New version ready\./);
  assert.equal(refreshes, 0);

  await act(async () => button('Refresh')!.click());
  assert.equal(refreshes, 1);

  await act(async () => button('Dismiss')!.click());
  assert.equal(button('Refresh'), undefined);

  // A later release asks again.
  await release();
  assert.ok(button('Refresh'));
});
