/**
 * Settings live in localStorage only. Reading is defensive: a corrupt or
 * outdated value must never break the UI, so every tool passes a `repair`
 * function that clamps the stored value back into the allowed range.
 */
export function loadSettings<T extends object>(
  key: string,
  defaults: T,
  repair?: (merged: T) => T,
): T {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return defaults;
    const parsed = JSON.parse(raw) as Partial<T> | null;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return defaults;
    const merged = { ...defaults, ...parsed } as T;
    return repair ? repair(merged) : merged;
  } catch {
    return defaults;
  }
}

export function saveSettings<T>(key: string, value: T): void {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // storage can be full or blocked; settings are a convenience only
  }
}

export function clearSettings(key: string): void {
  try {
    localStorage.removeItem(key);
  } catch {
    // ignore
  }
}
