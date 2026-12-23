// Test-only module hook: lets Node's built-in TypeScript support resolve the
// extensionless relative imports that Vite and tsc accept (`./dateUtils`).
// Requires Node 23.6 or later. Production code is still bundled by Vite or
// compiled by tsc, so this hook never ships.
import { registerHooks } from 'node:module';

const RELATIVE = /^\.{1,2}\//;
const HAS_EXTENSION = /\.[cm]?[jt]sx?$/;

registerHooks({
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
