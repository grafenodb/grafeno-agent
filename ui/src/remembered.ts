import { useCallback, useState } from "react";

/** What each page read last, kept while the page is open (not stored). */
const kept = new Map<string, unknown>();

type Update<T> = T | undefined | ((old: T | undefined) => T | undefined);

/**
 * State that starts from what was read the last time this part of the page
 * was shown: going back to a section shows its last listing at once, and
 * the fresh one replaces it when it comes, instead of an empty page that
 * fills in all at once.
 */
export function useRemembered<T>(key: string): [T | undefined, (update: Update<T>) => void] {
  const [value, setValue] = useState<T | undefined>(() => kept.get(key) as T | undefined);
  const set = useCallback(
    (update: Update<T>) => {
      setValue((old) => {
        const next =
          typeof update === "function"
            ? (update as (old: T | undefined) => T | undefined)(old)
            : update;
        if (next !== undefined) kept.set(key, next);
        return next;
      });
    },
    [key],
  );
  return [value, set];
}

/** Forgets what was kept (a test's fresh page). */
export function forgetRemembered(): void {
  kept.clear();
}
