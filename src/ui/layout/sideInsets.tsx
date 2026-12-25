import { createContext, useContext, type ReactNode } from 'react';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

/** Room a page keeps free at its left and right edges. */
export interface SideInsets {
  left: number;
  right: number;
}

const NONE: SideInsets = { left: 0, right: 0 };
const Handled = createContext<SideInsets | null>(null);

/**
 * For a layout that already keeps its pages clear of the sides (Android's tabs pad for the rail and the
 * navigation buttons), so the pages inside don't add the insets a second time.
 */
export function SideInsetsHandled({ children }: { children: ReactNode }) {
  return <Handled.Provider value={NONE}>{children}</Handled.Provider>;
}

/**
 * The window's side insets, unless a layout above already leaves them: a phone on its side has the camera
 * cutout at one side and, on Android, maybe the navigation buttons at the other.
 */
export function useSideInsets(): SideInsets {
  const insets = useSafeAreaInsets();
  return useContext(Handled) ?? { left: insets.left, right: insets.right };
}
