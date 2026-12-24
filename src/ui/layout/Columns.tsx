import { Children, Fragment, isValidElement, useState, type ReactElement, type ReactNode } from 'react';
import { StyleSheet, useWindowDimensions, View } from 'react-native';

import { spacing } from '../theme/tokens';

import { useFold } from './posture';

/**
 * Cards or list sections side by side when the window has room: one column on phones, two on a foldable
 * opened or a tablet upright, three on a wide tablet. Children keep their order, dealt left to right. On a
 * foldable held like a book (or a two-screen phone) there are exactly two columns, with the gap over the
 * fold so nothing sits on the crease.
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
  const fold = useFold();
  // Until it has measured itself, assume the window minus the page padding.
  const [width, setWidth] = useState(windowWidth - spacing.l * 2);
  const split = fold.posture === 'book' || fold.posture === 'dual';
  const hingeGap = split && fold.hinge ? fold.hinge.width + spacing.l * 2 : 0;
  const gap = Math.max(spacing.l, hingeGap);
  const count = split ? 2 : Math.max(1, Math.min(max, Math.floor((width + gap) / (minWidth + gap))));
  const items = flatten(children);

  if (count === 1) {
    return (
      <View style={styles.stack} onLayout={(e) => setWidth(e.nativeEvent.layout.width)} testID={testID}>
        {items}
      </View>
    );
  }
  const columns: ReactNode[][] = Array.from({ length: count }, () => []);
  items.forEach((item, i) => columns[i % count].push(item));
  return (
    <View style={[styles.row, { gap }]} onLayout={(e) => setWidth(e.nativeEvent.layout.width)} testID={testID}>
      {columns.map((column, i) => (
        <View key={i} style={styles.column} testID={testID ? `${testID}-${i}` : undefined}>
          {column}
        </View>
      ))}
    </View>
  );
}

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
