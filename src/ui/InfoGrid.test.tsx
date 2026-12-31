import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { StyleSheet } from 'react-native';

import { InfoGrid, infoColumns } from './InfoGrid';

const items = [
  { label: 'IP', value: '192.168.1.23' },
  { label: 'MAC', value: '00:02:B3:2C:2B:7C' },
];

// The cell holding a label: the nearest view above it with a width.
function cellWidth(label: string) {
  let node = screen.getByText(label).parent;
  while (node && StyleSheet.flatten(node.props.style)?.width == null) node = node.parent;
  return StyleSheet.flatten(node?.props.style).width;
}

describe('InfoGrid', () => {
  it('keeps two columns while a MAC address fits a cell, one below that', () => {
    expect(infoColumns(296)).toBe(1); // a cell of 148 dp: a MAC would be cut off
    expect(infoColumns(348)).toBe(2); // a 412 dp phone's card
    expect(infoColumns(273)).toBe(1); // the device pane beside a foldable's fold
    expect(infoColumns(348, 1.3)).toBe(1); // larger text needs wider cells
  });

  it('stacks the values once it measures a narrow card', async () => {
    await render(<InfoGrid items={items} testID="grid" />);
    expect(cellWidth('MAC')).toBe('50%');
    await act(async () =>
      fireEvent(screen.getByTestId('grid'), 'layout', { nativeEvent: { layout: { width: 273, height: 80 } } }),
    );
    expect(cellWidth('MAC')).toBe('100%');
  });
});
