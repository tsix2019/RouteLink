import { render, screen } from '@testing-library/react-native';
import { StyleSheet, Text } from 'react-native';

import { GlassTabBar } from './GlassTabBar';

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
});
