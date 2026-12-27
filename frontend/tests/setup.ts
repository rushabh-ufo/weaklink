import '@testing-library/jest-dom/vitest';

// jsdom has no ResizeObserver — @xyflow/react (the dependency graph view) requires one.
class ResizeObserverStub {
  observe() {}
  unobserve() {}
  disconnect() {}
}
if (typeof globalThis.ResizeObserver === 'undefined') {
  globalThis.ResizeObserver = ResizeObserverStub as unknown as typeof ResizeObserver;
}

// Node >= 25 ships its own global `localStorage` (undefined unless started with
// --localstorage-file), which shadows jsdom's. Fall back to an in-memory Storage
// so tests behave the same on every Node version; a no-op where jsdom's works.
function hasWorkingLocalStorage(): boolean {
  try {
    return typeof globalThis.localStorage?.clear === 'function';
  } catch {
    return false;
  }
}
if (!hasWorkingLocalStorage()) {
  const store = new Map<string, string>();
  const memoryStorage: Storage = {
    get length() {
      return store.size;
    },
    clear: () => store.clear(),
    getItem: (key) => store.get(key) ?? null,
    key: (index) => Array.from(store.keys())[index] ?? null,
    removeItem: (key) => {
      store.delete(key);
    },
    setItem: (key, value) => {
      store.set(key, String(value));
    },
  };
  Object.defineProperty(globalThis, 'localStorage', { value: memoryStorage, configurable: true, writable: true });
}
