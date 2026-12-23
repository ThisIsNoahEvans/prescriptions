/**
 * Captures everything written through console.* while `run` executes, so a
 * test can assert that no synthetic identifier reaches the logs.
 */
export async function captureConsole(run: () => unknown | Promise<unknown>): Promise<string> {
  const methods = ['log', 'info', 'warn', 'error', 'debug'] as const;
  const original = methods.map((method) => console[method]);
  const lines: string[] = [];
  for (const method of methods) {
    console[method] = (...args: unknown[]) => {
      lines.push(args.map((arg) => (typeof arg === 'string' ? arg : safeStringify(arg))).join(' '));
    };
  }
  try {
    await run();
  } finally {
    methods.forEach((method, index) => {
      console[method] = original[index];
    });
  }
  return lines.join('\n');
}

function safeStringify(value: unknown): string {
  if (value instanceof Error) {
    return `${value.name}: ${value.message} ${JSON.stringify(value)}`;
  }
  try {
    return JSON.stringify(value) ?? String(value);
  } catch {
    return String(value);
  }
}
