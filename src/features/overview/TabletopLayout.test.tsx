import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { StyleSheet, Text } from 'react-native';

import { initI18n } from '@/i18n';

import { TabletopLayout } from './TabletopLayout';

describe('TabletopLayout', () => {
  beforeAll(() => {
    initI18n('en');
  });

  const hinge = { x: 0, y: 420, width: 841, height: 10 };

  it('puts the chart above the fold, keeps the fold empty and the rest below', async () => {
    const top = jest.fn((height: number) => <Text>chart {height}</Text>);
    await render(<TabletopLayout hinge={hinge} top={top} bottom={<Text>cards</Text>} />);

    expect(screen.getByTestId('overview-tabletop')).toBeTruthy();
    // The upper half is exactly as tall as the space above the fold.
    const upper = screen.getByTestId('overview-tabletop').children[0] as unknown as { props: { style: unknown } };
    expect(StyleSheet.flatten(upper.props.style)).toMatchObject({ height: 420 });
    // The chart gets what is left of it after the hint, the card's header and padding (no insets in tests).
    const height = top.mock.calls[0][0];
    expect(height).toBeGreaterThanOrEqual(80);
    expect(height).toBeLessThan(420);
    expect(screen.getByText('cards')).toBeTruthy();
  });

  it('never gives the chart less than a usable height on a low fold', async () => {
    const top = jest.fn(() => <Text>chart</Text>);
    await render(<TabletopLayout hinge={{ ...hinge, y: 120 }} top={top} bottom={null} />);
    expect(top).toHaveBeenCalledWith(80);
  });

  it('sizes the chart from the card it measures, so the card ends just above the fold', async () => {
    const top = jest.fn((height: number) => <Text testID="chart">{height}</Text>);
    await render(<TabletopLayout hinge={hinge} top={top} bottom={null} />);
    const first = top.mock.calls.at(-1)![0];
    // The card turns out 60 dp taller around the chart than first guessed: the chart gives that back.
    const wrapper = screen.getByTestId('chart').parent!;
    await act(async () => fireEvent(wrapper, 'layout', { nativeEvent: { layout: { height: first + 210 } } }));
    expect(top.mock.calls.at(-1)![0]).toBe(first - 60);
  });
});
