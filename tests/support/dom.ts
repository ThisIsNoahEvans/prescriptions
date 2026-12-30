// Import this before anything that loads react-dom. React checks for a DOM once,
// at import, and ignores typing into inputs if there was none.
import { after } from 'node:test';
import { JSDOM } from 'jsdom';

const dom = new JSDOM('', { pretendToBeVisual: true, url: 'https://example.test/' });
Object.assign(globalThis, {
  window: dom.window,
  document: dom.window.document,
  requestAnimationFrame: dom.window.requestAnimationFrame,
  IS_REACT_ACT_ENVIRONMENT: true,
});
after(() => dom.window.close());
