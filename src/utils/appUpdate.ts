// Tells an open page that a newer release has taken over from the one it runs.

export interface UpdateEnvironment {
  container: ServiceWorkerContainer;
  document: Document;
}

/** The built scripts and styles this page started with. */
function pageFiles(document: Document): string[] {
  const elements = document.querySelectorAll('script[src], link[rel="stylesheet"][href]');
  return Array.from(elements, (element) =>
    new URL(element.getAttribute('src') ?? element.getAttribute('href')!, document.baseURI)
  )
    .filter((url) => url.origin === new URL(document.baseURI).origin && url.pathname.startsWith('/assets/'))
    .map((url) => url.pathname);
}

/**
 * Calls `onNewVersion` when a new service worker takes over and its release no
 * longer has this page's files. Page loads go to the network first, so a new
 * worker often takes over a page that is already current. Also asks for updates
 * when the app returns to the foreground, because an app resumed from the
 * background loads no page and the browser may not look for a day.
 * Returns a function that stops watching.
 */
export function watchForNewVersion(
  { container, document }: UpdateEnvironment,
  onNewVersion: () => void
): () => void {
  let stopped = false;

  const askNewWorker = () => {
    const paths = pageFiles(document);
    const { controller } = container;
    if (!controller || paths.length === 0) return;
    const channel = new MessageChannel();
    channel.port1.onmessage = ({ data }) => {
      channel.port1.close();
      if (data === false && !stopped) onNewVersion();
    };
    controller.postMessage({ type: 'has-files', paths }, [channel.port2]);
  };

  const checkForUpdate = () => {
    if (document.visibilityState !== 'visible') return;
    container
      .getRegistration()
      .then((registration) => registration?.update())
      // Offline, or the server is unreachable: try again next time.
      .catch(() => {});
  };

  container.addEventListener('controllerchange', askNewWorker);
  document.addEventListener('visibilitychange', checkForUpdate);
  return () => {
    stopped = true;
    container.removeEventListener('controllerchange', askNewWorker);
    document.removeEventListener('visibilitychange', checkForUpdate);
  };
}
