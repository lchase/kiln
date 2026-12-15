/**
 * Remember what `compute` returned for `key` for `ttlMs`, so a poll that repeats every few seconds
 * does the work once. `undefined` answers are remembered too. The caller owns the map and the clock.
 */
export function ttlCached<T>(
  cache: Map<string, { at: number; value: T }>,
  key: string,
  ttlMs: number,
  now: number,
  compute: () => T,
): T {
  const hit = cache.get(key);
  if (hit && now - hit.at < ttlMs) return hit.value;
  const value = compute();
  cache.set(key, { at: now, value });
  return value;
}
