import { act, fireEvent, render, screen, within } from '@testing-library/react-native';
import { Text, useWindowDimensions } from 'react-native';

import { Columns, columnCount, foldPanes } from './Columns';
import { foldOf, setFoldForTests } from './posture';
import { windowClassOf, windowLayoutOf } from './windowClass';

jest.mock('react-native/Libraries/Utilities/useWindowDimensions', () => ({
  __esModule: true,
  default: jest.fn(() => ({ width: 390, height: 844, scale: 3, fontScale: 1 })),
}));

const setWindow = (width: number, height: number) =>
  jest.mocked(useWindowDimensions).mockReturnValue({ width, height, scale: 2, fontScale: 1 });

afterEach(() => {
  setFoldForTests(null);
  setWindow(390, 844);
});

describe('window classes', () => {
  it('follows Material 3’s breakpoints by width', () => {
    expect(windowClassOf(390)).toBe('compact');
    expect(windowClassOf(673)).toBe('medium'); // a foldable opened, upright
    expect(windowClassOf(840)).toBe('expanded');
  });

  it('gives a phone on its side the large-screen layout', () => {
    expect(windowLayoutOf(390, 844).cls).toBe('compact');
    expect(windowLayoutOf(844, 390).cls).toBe('expanded');
    expect(windowLayoutOf(640, 360).cls).toBe('medium'); // a small phone on its side
  });
});

describe('fold posture', () => {
  const hinge = { x: 0, y: 420, width: 841, height: 0 };

  it('reads tabletop, book and two-screen holds', () => {
    expect(foldOf({ state: 'halfOpened', orientation: 'horizontal', separating: true, hinge }).posture).toBe(
      'tabletop',
    );
    expect(
      foldOf({ state: 'halfOpened', orientation: 'vertical', separating: true, hinge: { ...hinge, x: 336 } }).posture,
    ).toBe('book');
    expect(foldOf({ state: 'flat', orientation: 'vertical', separating: true, hinge }).posture).toBe('dual');
  });

  it('treats a seamless foldable opened flat, or no fold, as a normal screen', () => {
    expect(foldOf({ state: 'flat', orientation: 'vertical', separating: false, hinge }).posture).toBe('normal');
    expect(foldOf({ state: 'none', orientation: null, separating: false, hinge: null }).posture).toBe('normal');
    expect(foldOf(null).posture).toBe('normal');
  });
});

describe('Columns', () => {
  const cards = ['a', 'b', 'c', 'd', 'e'].map((k) => <Text key={k}>{k}</Text>);
  const columnText = (i: number) =>
    within(screen.getByTestId(`cols-${i}`))
      .getAllByText(/^[a-e]$/)
      .map((n) => n.props.children);

  it('is a single column on a phone', async () => {
    await render(<Columns testID="cols">{cards}</Columns>);
    expect(screen.queryByTestId('cols-0')).toBeNull();
    expect(screen.getByText('e')).toBeTruthy();
  });

  it('deals cards left to right into as many columns as fit', async () => {
    setWindow(1194, 834);
    await render(<Columns testID="cols">{cards}</Columns>);
    expect(columnText(0)).toEqual(['a', 'd']);
    expect(columnText(1)).toEqual(['b', 'e']);
    expect(columnText(2)).toEqual(['c']);
  });

  it('gives a tablet upright and an opened foldable two columns beside the Android side rail', () => {
    // Page width = window − rail (88) − margins (2 × 24 on a page of 600 dp or more, else 2 × 16).
    expect(columnCount(800 - 88 - 48, 16, 340, 3, true)).toBe(2); // Pixel Tablet upright
    expect(columnCount(673 - 88 - 32, 16, 340, 3, true)).toBe(2); // 7.6" foldable opened
    expect(columnCount(1280 - 88 - 48, 16, 340, 3, true)).toBe(3); // Pixel Tablet lying down
    // Too narrow to split: a 600 dp window beside the rail, and phones (compact) whatever the width.
    expect(columnCount(600 - 88 - 32, 16, 340, 3, true)).toBe(1);
    expect(columnCount(560, 16, 340, 3, false)).toBe(1);
    expect(columnCount(553, 16, 340, 1, true)).toBe(1); // max wins
  });

  it('lays out two columns once it measures the page beside the rail', async () => {
    setWindow(673, 841);
    await render(<Columns testID="cols">{cards}</Columns>);
    await act(async () =>
      fireEvent(screen.getByTestId('cols'), 'layout', { nativeEvent: { layout: { width: 553, height: 900 } } }),
    );
    expect(columnText(0)).toEqual(['a', 'c', 'e']);
    expect(columnText(1)).toEqual(['b', 'd']);
  });

  it('flattens fragments and drops nulls', async () => {
    setWindow(900, 1200);
    await render(
      <Columns testID="cols" max={2}>
        {null}
        <>
          <Text>a</Text>
          <Text>b</Text>
        </>
        <Text>c</Text>
      </Columns>,
    );
    expect(columnText(0)).toEqual(['a', 'c']);
    expect(columnText(1)).toEqual(['b']);
  });

  it('splits in two at the fold of a foldable held like a book, the gap over the hinge', async () => {
    setWindow(841, 673);
    await render(<Columns testID="cols">{cards}</Columns>);
    await act(async () =>
      setFoldForTests({
        state: 'halfOpened',
        orientation: 'vertical',
        separating: true,
        hinge: { x: 416, y: 0, width: 10, height: 673 },
      }),
    );
    expect(columnText(0)).toEqual(['a', 'c', 'e']);
    expect(columnText(1)).toEqual(['b', 'd']);
    // 10 dp of hinge plus the usual padding either side.
    expect(screen.getByTestId('cols').props.style).toEqual(expect.arrayContaining([{ gap: 42 }]));
  });

  it('sizes the two columns so the gap sits on the hinge, wherever the view starts', () => {
    const hinge = { x: 442, width: 1 };
    // A view from x=108 (rail and padding) to x=868: 318 dp to the fold, 409 after it.
    expect(foldPanes(hinge, 108, 760)).toEqual({ widths: [318, 409], gap: 33 });
    // Not measured yet, or a side too narrow to use: equal halves.
    expect(foldPanes(hinge, null, 760)).toBeNull();
    expect(foldPanes(hinge, 300, 600)).toBeNull();
    expect(foldPanes(null, 0, 600)).toBeNull();
  });
});
