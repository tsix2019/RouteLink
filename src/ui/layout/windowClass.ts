import { useWindowDimensions } from 'react-native';

/**
 * Window size classes, Material 3's breakpoints (iPadOS's regular width starts in the same place):
 * compact < 600 dp (phones, a folded foldable's cover screen), medium 600–839 (a foldable opened, a tablet
 * upright, iPad in Split View, the iPhone Fold's inner screen), expanded ≥ 840 (tablets lying down).
 * Layouts follow the window, not the device: a tablet app in a narrow split is compact.
 */
export type WindowClass = 'compact' | 'medium' | 'expanded';

export const MEDIUM_WIDTH = 600;
export const EXPANDED_WIDTH = 840;

export function windowClassOf(width: number): WindowClass {
  return width >= EXPANDED_WIDTH ? 'expanded' : width >= MEDIUM_WIDTH ? 'medium' : 'compact';
}

export interface WindowLayout {
  width: number;
  height: number;
  cls: WindowClass;
  /** A tablet-sized screen whichever way it is held: it may turn, and gets the side rail. */
  large: boolean;
}

export function windowLayoutOf(width: number, height: number): WindowLayout {
  return { width, height, cls: windowClassOf(width), large: Math.min(width, height) >= MEDIUM_WIDTH };
}

export function useWindowClass(): WindowLayout {
  const { width, height } = useWindowDimensions();
  return windowLayoutOf(width, height);
}
