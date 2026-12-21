/**
 * In-memory stand-ins for the parts of `firebase/firestore` and
 * `firebase/storage` that the deletion code uses. Tests mock the real modules
 * with these, so no test ever reaches a real project, bucket or account.
 * Every ID, URL and token here is synthetic.
 */
import { vi } from 'vitest';

export const BUCKET = 'demo-prescriptions.appspot.com';
export const ALICE = 'synthetic-user-alice';
export const BOB = 'synthetic-user-bob';

type Data = Record<string, unknown>;

interface FakeState {
  /** Firestore documents by full path, e.g. `users/u/prescriptions/p`. */
  docs: Map<string, Data>;
  /** Storage object paths that exist. */
  objects: Set<string>;
  /** Object paths whose delete fails, with the Storage error code to throw. */
  failingObjects: Map<string, string>;
  /** Document paths whose delete fails with `unavailable`. */
  failingDocs: Set<string>;
  /** Runs inside each transaction before it reads, to simulate other clients. */
  beforeTransaction?: () => void;
  /** Every destructive call, in order. */
  log: string[];
}

export const fake: FakeState = {
  docs: new Map(),
  objects: new Set(),
  failingObjects: new Map(),
  failingDocs: new Set(),
  log: [],
};

export function resetFake(): void {
  fake.docs.clear();
  fake.objects.clear();
  fake.failingObjects.clear();
  fake.failingDocs.clear();
  fake.beforeTransaction = undefined;
  fake.log.length = 0;
}

let tokenCounter = 0;

/** A synthetic download URL in the real format, with a unique fake token. */
export function downloadUrl(objectPath: string, bucket = BUCKET): string {
  tokenCounter += 1;
  const token = `synthetic-token-${tokenCounter.toString().padStart(4, '0')}`;
  return `https://firebasestorage.googleapis.com/v0/b/${bucket}/o/${encodeURIComponent(objectPath)}?alt=media&token=${token}`;
}

/** Adds a stored photo for a prescription and returns its download URL. */
export function addPhoto(userId: string, prescriptionId: string, fileName: string): string {
  const path = `prescriptions/${userId}/${prescriptionId}/${fileName}`;
  fake.objects.add(path);
  return downloadUrl(path);
}

export function addPrescription(userId: string, id: string, photoUrls: unknown = []): string {
  const path = `users/${userId}/prescriptions/${id}`;
  fake.docs.set(path, { name: `Synthetic medicine ${id}`, photoUrls });
  return path;
}

export function addDoc(path: string, data: Data = {}): void {
  fake.docs.set(path, data);
}

/** Document paths under `users/{userId}`. */
export function docsFor(userId: string): string[] {
  return [...fake.docs.keys()].filter((path) => path.startsWith(`users/${userId}/`)).sort();
}

/** Object paths under `prescriptions/{userId}`. */
export function objectsFor(userId: string): string[] {
  return [...fake.objects].filter((path) => path.startsWith(`prescriptions/${userId}/`)).sort();
}

// ---- firebase/firestore ----------------------------------------------------

interface Ref {
  path: string;
  id: string;
}

interface Query {
  path: string;
  max?: number;
}

function snapshot(path: string) {
  const data = fake.docs.get(path);
  return {
    id: path.split('/').pop() as string,
    ref: { path, id: path.split('/').pop() as string },
    exists: () => data !== undefined,
    data: () => (data === undefined ? undefined : { ...data }),
  };
}

function removeDoc(path: string): void {
  if (fake.failingDocs.has(path)) {
    throw Object.assign(new Error(`Failed to delete ${path}`), { code: 'unavailable' });
  }
  fake.log.push(`firestore:delete:${path}`);
  fake.docs.delete(path);
}

export const firestore = {
  collection: (_db: unknown, ...segments: string[]): Query => ({ path: segments.join('/') }),
  doc: (_db: unknown, ...segments: string[]): Ref => ({
    path: segments.join('/'),
    id: segments[segments.length - 1],
  }),
  limit: (max: number) => ({ max }),
  query: (base: Query, constraint: { max: number }): Query => ({ ...base, max: constraint.max }),
  getDoc: vi.fn(async (ref: Ref) => snapshot(ref.path)),
  getDocs: vi.fn(async (q: Query) => {
    const depth = q.path.split('/').length + 1;
    let paths = [...fake.docs.keys()]
      .filter((path) => path.startsWith(`${q.path}/`) && path.split('/').length === depth)
      .sort();
    if (q.max !== undefined) paths = paths.slice(0, q.max);
    const docs = paths.map(snapshot);
    return { docs, size: docs.length, empty: docs.length === 0 };
  }),
  deleteDoc: vi.fn(async (ref: Ref) => removeDoc(ref.path)),
  runTransaction: vi.fn(async (_db: unknown, update: (tx: unknown) => Promise<unknown>) => {
    fake.beforeTransaction?.();
    const deletes: string[] = [];
    const result = await update({
      get: async (ref: Ref) => snapshot(ref.path),
      delete: (ref: Ref) => {
        deletes.push(ref.path);
      },
    });
    for (const path of deletes) removeDoc(path);
    return result;
  }),
};

// ---- firebase/storage ------------------------------------------------------

export const storage = {
  ref: (_storage: unknown, path: string) => ({ fullPath: path }),
  deleteObject: vi.fn(async (ref: { fullPath: string }) => {
    const failure = fake.failingObjects.get(ref.fullPath);
    if (failure) {
      // Real Storage errors echo the object and request URL. Include a token so
      // tests can prove callers never log or display it.
      throw Object.assign(
        new Error(`Firebase Storage: ${ref.fullPath} https://firebasestorage.googleapis.com/?token=synthetic-token-leak`),
        { code: failure }
      );
    }
    if (!fake.objects.has(ref.fullPath)) {
      throw Object.assign(new Error(`Object '${ref.fullPath}' does not exist.`), {
        code: 'storage/object-not-found',
      });
    }
    fake.log.push(`storage:delete:${ref.fullPath}`);
    fake.objects.delete(ref.fullPath);
  }),
  uploadBytes: vi.fn(),
  getDownloadURL: vi.fn(),
};

// ---- ../firebase/config ----------------------------------------------------

export const config = {
  getFirebaseDb: () => ({ fake: 'db' }),
  getFirebaseStorage: () => ({ app: { options: { storageBucket: BUCKET } } }),
  getFirebaseAuth: () => ({ fake: 'auth' }),
  initializeFirebase: () => undefined,
};

// ---- console capture -------------------------------------------------------

/**
 * Captures everything written to the console so tests can check that no
 * download URL or token ever appears in it.
 */
export function captureConsole() {
  const lines: string[] = [];
  const record = (...args: unknown[]) => {
    lines.push(
      args
        .map((arg) => {
          if (arg instanceof Error) return `${arg.name}: ${arg.message} ${JSON.stringify(arg)}`;
          if (typeof arg === 'string') return arg;
          try {
            return JSON.stringify(arg);
          } catch {
            return String(arg);
          }
        })
        .join(' ')
    );
  };
  for (const method of ['log', 'info', 'warn', 'error', 'debug'] as const) {
    vi.spyOn(console, method).mockImplementation(record);
  }
  return lines;
}

/** True if text contains anything from a download URL or its token. */
export function leaksUrl(text: string): boolean {
  return /synthetic-token|token=|firebasestorage\.googleapis\.com|alt=media/i.test(text);
}
