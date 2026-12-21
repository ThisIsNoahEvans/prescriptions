// Synthetic in-memory stand-in for the parts of Firestore these tests need.
// It models the server-side guarantees the production code relies on:
//  - arrayUnion appends each element atomically unless an equal element exists;
//  - transactions are optimistic: a commit fails and the function re-runs when a
//    document it read was changed by someone else after the read;
//  - updates of a missing document fail with not-found.
// No network, no Firebase project, no real user data.

export const DELETE_FIELD = Symbol('deleteField');

type Data = Record<string, unknown>;

interface StoredDoc {
  data: Data;
  version: number;
}

interface TimestampLike {
  isEqual(other: unknown): boolean;
}

function isTimestampLike(value: unknown): value is TimestampLike {
  return typeof value === 'object' && value !== null && typeof (value as TimestampLike).isEqual === 'function';
}

/** Firestore value equality, as used by arrayUnion. Map key order does not matter. */
export function firestoreValueEquals(a: unknown, b: unknown): boolean {
  if (isTimestampLike(a) || isTimestampLike(b)) {
    return isTimestampLike(a) && isTimestampLike(b) && a.isEqual(b);
  }
  if (Array.isArray(a) || Array.isArray(b)) {
    return (
      Array.isArray(a) &&
      Array.isArray(b) &&
      a.length === b.length &&
      a.every((item, i) => firestoreValueEquals(item, b[i]))
    );
  }
  if (typeof a === 'object' && a !== null && typeof b === 'object' && b !== null) {
    const aKeys = Object.keys(a).sort();
    const bKeys = Object.keys(b).sort();
    return (
      firestoreValueEquals(aKeys, bKeys) &&
      aKeys.every((key) => firestoreValueEquals((a as Data)[key], (b as Data)[key]))
    );
  }
  return a === b;
}

export class NotFoundError extends Error {
  code = 'not-found';
}

export class AbortedError extends Error {
  code = 'aborted';
}

export interface MemoryTransaction {
  get(path: string): Promise<{ exists: boolean; data: Data | undefined }>;
  update(path: string, patch: Data): void;
}

export class MemoryFirestore {
  private docs = new Map<string, StoredDoc>();
  /** Number of transaction attempts that were rejected and retried. */
  transactionRetries = 0;
  /** Runs once, just before the next transaction commit is validated. */
  beforeNextCommit: (() => void | Promise<void>) | null = null;
  maxTransactionAttempts = 5;

  set(path: string, data: Data): void {
    const previous = this.docs.get(path);
    this.docs.set(path, { data: structuredCloneData(data), version: (previous?.version ?? 0) + 1 });
  }

  get(path: string): Data | undefined {
    const stored = this.docs.get(path);
    return stored ? structuredCloneData(stored.data) : undefined;
  }

  delete(path: string): void {
    this.docs.delete(path);
  }

  exists(path: string): boolean {
    return this.docs.has(path);
  }

  update(path: string, patch: Data): void {
    const stored = this.docs.get(path);
    if (!stored) {
      throw new NotFoundError(`No document to update: ${path}`);
    }
    const next = { ...stored.data };
    for (const [key, value] of Object.entries(patch)) {
      if (value === DELETE_FIELD) {
        delete next[key];
      } else {
        next[key] = value;
      }
    }
    this.docs.set(path, { data: next, version: stored.version + 1 });
  }

  /** Atomic server-side arrayUnion on one field. */
  arrayUnion(path: string, field: string, elements: unknown[]): void {
    const stored = this.docs.get(path);
    if (!stored) {
      throw new NotFoundError(`No document to update: ${path}`);
    }
    const current = Array.isArray(stored.data[field]) ? [...(stored.data[field] as unknown[])] : [];
    for (const element of elements) {
      if (!current.some((existing) => firestoreValueEquals(existing, element))) {
        current.push(element);
      }
    }
    this.docs.set(path, { data: { ...stored.data, [field]: current }, version: stored.version + 1 });
  }

  /** Paths of documents directly under `collectionPath` whose `field` equals `value`. */
  whereEquals(collectionPath: string, field: string, value: unknown): string[] {
    const prefix = `${collectionPath}/`;
    return [...this.docs.entries()]
      .filter(([path]) => path.startsWith(prefix) && !path.slice(prefix.length).includes('/'))
      .filter(([, stored]) => firestoreValueEquals(stored.data[field], value))
      .map(([path]) => path);
  }

  async runTransaction<T>(fn: (tx: MemoryTransaction) => Promise<T>): Promise<T> {
    for (let attempt = 1; attempt <= this.maxTransactionAttempts; attempt++) {
      const readVersions = new Map<string, number>();
      const writes: Array<{ path: string; patch: Data }> = [];
      const tx: MemoryTransaction = {
        get: async (path) => {
          if (writes.length > 0) {
            throw new Error('Firestore transactions require all reads before writes.');
          }
          const stored = this.docs.get(path);
          readVersions.set(path, stored?.version ?? 0);
          return { exists: !!stored, data: stored ? structuredCloneData(stored.data) : undefined };
        },
        update: (path, patch) => {
          if (!readVersions.has(path)) {
            throw new Error('Test transactions must read a document before updating it.');
          }
          writes.push({ path, patch });
        },
      };

      const result = await fn(tx);
      // Let other "clients" run between the reads and the commit.
      await Promise.resolve();
      const hook = this.beforeNextCommit;
      if (hook) {
        this.beforeNextCommit = null;
        await hook();
      }

      const stale = [...readVersions].some(([path, version]) => (this.docs.get(path)?.version ?? 0) !== version);
      if (stale) {
        this.transactionRetries++;
        continue;
      }
      for (const { path, patch } of writes) {
        this.update(path, patch);
      }
      return result;
    }
    throw new AbortedError('Transaction failed after too many attempts.');
  }
}

function structuredCloneData(data: Data): Data {
  // Shallow-copy maps and arrays; keep class instances such as Timestamp intact.
  const copy: Data = {};
  for (const [key, value] of Object.entries(data)) {
    copy[key] = Array.isArray(value) ? value.map((item) => (isPlainObject(item) ? { ...item } : item)) : value;
  }
  return copy;
}

function isPlainObject(value: unknown): value is Data {
  return typeof value === 'object' && value !== null && Object.getPrototypeOf(value) === Object.prototype;
}

/** Resolves after other queued microtasks and timers, to interleave fake clients. */
export function tick(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}
