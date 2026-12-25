import { render, screen } from '@testing-library/react-native';
import { StyleSheet, Text } from 'react-native';

import { GlassTabBar, railRow } from './GlassTabBar';

// expo-router's TabList (asChild) hands its row style down to the bar.
const tabListStyle = { flexDirection: 'row' as const, justifyContent: 'space-between' as const };

describe('GlassTabBar', () => {
  it('lays the rail out as a column even when TabList passes a row style', async () => {
    await render(
      <GlassTabBar rail testID="bar" style={tabListStyle}>
        <Text>a</Text>
        <Text>b</Text>
      </GlassTabBar>,
    );
    expect(StyleSheet.flatten(screen.getByTestId('bar').props.style)).toMatchObject({ flexDirection: 'column' });
  });

  it('keeps the bottom bar a row', async () => {
    await render(
      <GlassTabBar testID="bar" style={tabListStyle}>
        <Text>a</Text>
      </GlassTabBar>,
    );
    expect(StyleSheet.flatten(screen.getByTestId('bar').props.style)).toMatchObject({ flexDirection: 'row' });
  });

  it('shortens the rail’s tabs on a phone on its side so all five fit', () => {
    expect(railRow(800, 24, 24, 5)).toBe(64); // a tablet
    expect(railRow(412, 24, 0, 5)).toBe(64); // a large phone on its side
    expect(railRow(360, 24, 0, 5)).toBe(60); // a small one
    expect(railRow(280, 24, 0, 5)).toBe(44); // never smaller than a touch target
  });
});
