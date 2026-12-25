import { useSyncExternalStore } from 'react';
import { Platform } from 'react-native';
import RouteLinkNative, { type FoldPosture } from 'routelink-native';

/**
 * How a foldable is held, from its fold (Android; iOS has no fold API, so it is always 'normal'):
 * - tabletop: half open with the fold across, like a laptop: content above it, controls below
 * - book: half open with the fold upright, like a book: one pane each side
 * - dual: lying flat with a fold that splits the window (two screens, or a hinge that hides pixels)
 * - normal: no fold, or a flat seamless one (a foldable opened flat is just a tablet)
 */
export type Posture = 'normal' | 'tabletop' | 'book' | 'dual';

export interface Fold {
  posture: Posture;
  /** The fold's bounds in dp relative to the window, when it splits it. */
  hinge: FoldPosture['hinge'];
}

const NORMAL: Fold = { posture: 'normal', hinge: null };

export function foldOf(p: FoldPosture | null | undefined): Fold {
  if (!p || p.state === 'none' || !p.hinge) return NORMAL;
  if (p.state === 'halfOpened')
    return { posture: p.orientation === 'horizontal' ? 'tabletop' : 'book', hinge: p.hinge };
  return p.separating && p.orientation === 'vertical' ? { posture: 'dual', hinge: p.hinge } : NORMAL;
}

let current: Fold = NORMAL;
const listeners = new Set<() => void>();
let subscription: { remove(): void } | null = null;

function set(p: FoldPosture) {
  const next = foldOf(p);
  if (next.posture === current.posture && JSON.stringify(next.hinge) === JSON.stringify(current.hinge)) return;
  current = next;
  listeners.forEach((l) => l());
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  if (!subscription && Platform.OS === 'android') {
    // One native subscription for every screen that asks.
    subscription = RouteLinkNative.addListener('onFoldPosture', set);
    RouteLinkNative.getFoldPosture?.()
      .then(set)
      .catch(() => undefined);
  }
  return () => {
    listeners.delete(listener);
    if (!listeners.size && subscription) {
      subscription.remove();
      subscription = null;
    }
  };
}

/** The fold now, following it as the phone is opened, folded or turned. */
export function useFold(): Fold {
  return useSyncExternalStore(
    subscribe,
    () => current,
    () => NORMAL,
  );
}

/** For tests: report a fold as the native module would (null forgets the last one seen). */
export function setFoldForTests(p: FoldPosture | null) {
  if (p) set(p);
  else current = NORMAL;
}
