import { useState } from 'react';

export interface StableOrderOptions {
  /** A row only passes the one above it when its value is this many times larger... */
  ratio?: number;
  /** ...and larger by at least this much (so idle rows near zero don't trade places). */
  minGap?: number;
}

/**
 * Order for a list that is re-ranked on every poll, such as live rates. It starts from the previous order
 * and moves a row up past its neighbour only when it is clearly ahead, so rows with similar values don't
 * swap back and forth on every sample (the router's own sort is also unstable for equal values). New rows
 * join at their sorted place; rows that are gone drop out.
 */
export function stableOrder<T>(
  previous: readonly string[],
  items: readonly T[],
  key: (item: T) => string,
  value: (item: T) => number,
  { ratio = 1.25, minGap = 0 }: StableOrderOptions = {},
): T[] {
  const byKey = new Map(items.map((item) => [key(item), item]));
  const list: T[] = [];
  for (const k of previous) {
    const item = byKey.get(k);
    if (item !== undefined) {
      list.push(item);
      byKey.delete(k);
    }
  }
  // Newcomers, largest first, go in front of the first row with a smaller value.
  const fresh = [...byKey.values()].sort((a, b) => value(b) - value(a));
  for (const item of fresh) {
    const at = list.findIndex((other) => value(other) < value(item));
    if (at < 0) list.push(item);
    else list.splice(at, 0, item);
  }
  const ahead = (a: T, b: T) => {
    const va = value(a);
    const vb = value(b);
    return va > vb * ratio && va - vb > minGap;
  };
  for (let i = 1; i < list.length; i++) {
    for (let j = i; j > 0 && ahead(list[j], list[j - 1]); j--) {
      [list[j - 1], list[j]] = [list[j], list[j - 1]];
    }
  }
  return list;
}

/** `stableOrder` across renders: each new `items` array is ordered starting from the last result. */
export function useStableOrder<T>(
  items: readonly T[],
  key: (item: T) => string,
  value: (item: T) => number,
  options?: StableOrderOptions,
): T[] {
  const [state, setState] = useState(() => ({ source: items, ordered: stableOrder([], items, key, value, options) }));
  if (state.source !== items) {
    const ordered = stableOrder(state.ordered.map(key), items, key, value, options);
    setState({ source: items, ordered });
    return ordered;
  }
  return state.ordered;
}
