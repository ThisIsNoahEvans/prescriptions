// Test-only module hook for JSX transforms and the
// extensionless relative imports that Vite and tsc accept (`./dateUtils`).
// Requires Node 23.6 or later. Production code is still bundled by Vite or
// compiled by tsc, so this hook never ships.
import { registerHooks } from 'node:module';
import { readFileSync } from 'node:fs';
import ts from 'typescript';

const RELATIVE = /^\.{1,2}\//;
const HAS_EXTENSION = /\.[cm]?[jt]sx?$/;

registerHooks({
  load(url, context, nextLoad) {
    if (!url.startsWith('file:') || !/\.tsx?$/.test(new URL(url).pathname)) {
      return nextLoad(url, context);
    }

    const source = readFileSync(new URL(url), 'utf8');
    return {
      format: 'module',
      shortCircuit: true,
      source: ts.transpileModule(source, {
        compilerOptions: {
          jsx: ts.JsxEmit.ReactJSX,
          module: ts.ModuleKind.ESNext,
          target: ts.ScriptTarget.ES2020,
        },
      }).outputText,
    };
  },
  resolve(specifier, context, nextResolve) {
    try {
      return nextResolve(specifier, context);
    } catch (error) {
      if (RELATIVE.test(specifier) && !HAS_EXTENSION.test(specifier)) {
        for (const extension of ['.ts', '.tsx']) {
          try {
            return nextResolve(specifier + extension, context);
          } catch {
            // Try the next extension.
          }
        }
      }
      throw error;
    }
  },
});
