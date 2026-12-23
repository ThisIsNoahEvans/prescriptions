import { createHash } from 'node:crypto';
import { readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Plugin } from 'vite';

const TEMPLATE = fileURLToPath(new URL('./sw.js', import.meta.url));

export interface ShellFile {
  url: string;
  integrity: string;
}

/** Fills in the worker template. The version changes whenever any shell file does. */
export function renderServiceWorker(template: string, files: ShellFile[]): string {
  const list = JSON.stringify(files);
  const version = createHash('sha256').update(list).digest('hex').slice(0, 16);
  return template
    .replace('__SHELL_VERSION__', () => JSON.stringify(version))
    .replace('__SHELL_FILES__', () => list);
}

/** Lists the files the built app needs to start offline, with their hashes. */
export async function collectShellFiles(outDir: string): Promise<ShellFile[]> {
  const assets = await readdir(join(outDir, 'assets'));
  const paths = ['index.html', 'manifest.json', 'logo.png', ...assets.sort().map((name) => `assets/${name}`)];
  return Promise.all(
    paths.map(async (path) => ({
      url: `/${path}`,
      integrity: `sha256-${createHash('sha256').update(await readFile(join(outDir, path))).digest('base64')}`,
    }))
  );
}

/** Writes sw.js next to the finished build. */
export function serviceWorker(): Plugin {
  return {
    name: 'prescriptions-service-worker',
    apply: 'build',
    writeBundle: {
      order: 'post',
      sequential: true,
      async handler({ dir }) {
        if (!dir) throw new Error('The service worker needs an output directory.');
        const template = await readFile(TEMPLATE, 'utf8');
        await writeFile(join(dir, 'sw.js'), renderServiceWorker(template, await collectShellFiles(dir)));
      },
    },
  };
}
