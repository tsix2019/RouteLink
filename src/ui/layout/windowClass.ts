import { useWindowDimensions } from 'react-native';

/**
 * Window size classes, Material 3's breakpoints (iPadOS's regular width starts in the same place):
 * compact < 600 dp (phones, a folded foldable's cover screen), medium 600–839 (a foldable opened, a tablet
 * upright, iPad in Split View, the iPhone Fold's inner screen), expanded ≥ 840 (tablets lying down).
 * Layouts follow the window, not the device: a tablet app in a narrow split is compact, and a phone on its
 * side (about 850 × 390) is expanded.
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
}

export function windowLayoutOf(width: number, height: number): WindowLayout {
  return { width, height, cls: windowClassOf(width) };
}

export function useWindowClass(): WindowLayout {
  const { width, height } = useWindowDimensions();
  return windowLayoutOf(width, height);
}
