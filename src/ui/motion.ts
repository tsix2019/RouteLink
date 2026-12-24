import { Easing, FadeIn, FadeOut, LinearTransition, ReduceMotion } from 'react-native-reanimated';

/**
 * Rows that change place in a list (a re-sorted ranking, live rates). A spring rather than a fixed-length
 * timing: when a new order arrives mid-move the row carries on from where it is instead of jumping and
 * restarting. Skipped when the system asks for reduced motion.
 */
export const listReorder = LinearTransition.springify().duration(420).dampingRatio(0.92).reduceMotion(ReduceMotion.System);

/** Rows joining or leaving such a list. */
export const listEnter = FadeIn.duration(200).reduceMotion(ReduceMotion.System);
export const listExit = FadeOut.duration(140).reduceMotion(ReduceMotion.System);

/** Bars and other values that grow or shrink in place. */
export const valueTiming = { duration: 320, easing: Easing.out(Easing.cubic), reduceMotion: ReduceMotion.System };
