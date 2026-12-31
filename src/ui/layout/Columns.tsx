import { Children, Fragment, isValidElement, useRef, useState, type ReactElement, type ReactNode } from 'react';
import { StyleSheet, useWindowDimensions, View, type LayoutChangeEvent } from 'react-native';

import { spacing } from '../theme/tokens';

import { useFold } from './posture';
import { useWindowClass } from './windowClass';

/**
 * Cards or list sections side by side when the window has room: one column on phones, two on a foldable
 * opened or a tablet upright, three on a wide tablet. Children keep their order, dealt left to right. On a
 * foldable held like a book (or a two-screen phone) there are exactly two columns, with the gap over the
 * fold so nothing sits on the crease.
 *
 * `minWidth` decides how many columns fit, but a large window (medium or wider) gets two as long as each
 * stays usable: Android's side rail and the page margins take 120–136 dp of such a window, which leaves a
 * tablet upright (800 dp) about 665 dp and an opened 7.6" foldable (673 dp) about 550 dp.
 */
export function Columns({
  children,
  minWidth = 340,
  max = 3,
  testID,
}: {
  children: ReactNode;
  /** The narrowest a column may get. */
  minWidth?: number;
  max?: number;
  testID?: string;
}) {
  const { width: windowWidth } = useWindowDimensions();
  const { cls } = useWindowClass();
  const fold = useFold();
  // Until it has measured itself, assume the window minus the page padding.
  const [width, setWidth] = useState(windowWidth - spacing.l * 2);
  // Where this view starts in the window, to line the gap up with the fold (the hinge is in window dp).
  const [left, setLeft] = useState<number | null>(null);
  const ref = useRef<View>(null);
  const split = fold.posture === 'book' || fold.posture === 'dual';
  const hingeGap = split && fold.hinge ? fold.hinge.width + spacing.l * 2 : 0;
  const gap = Math.max(spacing.l, hingeGap);
  const count = split ? 2 : columnCount(width, gap, minWidth, max, cls !== 'compact');
  const items = flatten(children);
  const onLayout = (e: LayoutChangeEvent) => {
    setWidth(e.nativeEvent.layout.width);
    if (split) ref.current?.measureInWindow((x) => setLeft(x));
  };
  const panes = split ? foldPanes(fold.hinge, left, width) : null;

  if (count === 1) {
    return (
      <View style={styles.stack} onLayout={onLayout} testID={testID}>
        {items}
      </View>
    );
  }
  const columns: ReactNode[][] = Array.from({ length: count }, () => []);
  items.forEach((item, i) => columns[i % count].push(item));
  return (
    <View ref={ref} style={[styles.row, { gap: panes ? panes.gap : gap }]} onLayout={onLayout} testID={testID}>
      {columns.map((column, i) => (
        <View
          key={i}
          style={[styles.column, panes && { flex: 0, width: panes.widths[i] }]}
          testID={testID ? `${testID}-${i}` : undefined}>
          {column}
        </View>
      ))}
    </View>
  );
}

/**
 * How many columns of at least `minWidth` fit in `width`, up to `max`. In a large window, two whenever both
 * would be at least MIN_LARGE_COLUMN wide, even if `minWidth` is more.
 */
export function columnCount(width: number, gap: number, minWidth: number, max: number, large: boolean): number {
  const fit = Math.floor((width + gap) / (minWidth + gap));
  const two = large && (width - gap) / 2 >= Math.min(minWidth, MIN_LARGE_COLUMN) ? 2 : 1;
  return Math.max(1, Math.min(max, Math.max(fit, two)));
}

/** The narrowest column a large window splits into (an overview card still reads well at this width). */
export const MIN_LARGE_COLUMN = 240;

/**
 * Column widths that put the gap exactly over the fold, given where the view starts in the window. The view
 * rarely starts at the window edge (page padding, the side rail), so equal halves would land a card on the
 * crease. Null (equal halves) until measured, or when one side would be too narrow to use.
 */
export function foldPanes(
  hinge: { x: number; width: number } | null,
  left: number | null,
  width: number,
): { widths: [number, number]; gap: number } | null {
  if (!hinge || left == null) return null;
  const first = hinge.x - spacing.l - left;
  const second = left + width - (hinge.x + hinge.width + spacing.l);
  if (first < MIN_PANE || second < MIN_PANE) return null;
  return { widths: [first, second], gap: width - first - second };
}

const MIN_PANE = 200;

/** The cards or sections to deal out: fragments (a conditional group of sections) count as their children. */
function flatten(children: ReactNode): ReactElement[] {
  return Children.toArray(children).flatMap((child) => {
    if (!isValidElement(child)) return [];
    if (child.type === Fragment) return flatten((child.props as { children?: ReactNode }).children);
    return [child];
  });
}

const styles = StyleSheet.create({
  stack: { gap: spacing.l },
  row: { flexDirection: 'row', alignItems: 'flex-start' },
  column: { flex: 1, minWidth: 0, gap: spacing.l },
});
