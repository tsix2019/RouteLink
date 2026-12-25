import { render, screen } from '@testing-library/react-native';
import type { ReactNode } from 'react';
import { StyleSheet, Text, useWindowDimensions } from 'react-native';
import { SafeAreaInsetsContext } from 'react-native-safe-area-context';

import { Screen } from '../Screen';
import { SideInsetsHandled, useSideInsets } from './sideInsets';

jest.mock('react-native/Libraries/Utilities/useWindowDimensions', () => ({
  __esModule: true,
  default: jest.fn(() => ({ width: 390, height: 844, scale: 3, fontScale: 1 })),
}));

// A phone on its side: the camera cutout at the left, the navigation buttons at the right.
const LANDSCAPE = { top: 24, bottom: 0, left: 48, right: 24 };
const Landscape = ({ children }: { children: ReactNode }) => (
  <SafeAreaInsetsContext.Provider value={LANDSCAPE}>{children}</SafeAreaInsetsContext.Provider>
);

function Probe() {
  const side = useSideInsets();
  return <Text>{`${side.left},${side.right}`}</Text>;
}

// The style of the scroll view the page's rows are in.
function contentStyle() {
  let node = screen.getByText('row').parent;
  while (node && !node.props.contentContainerStyle) node = node.parent;
  return StyleSheet.flatten(node?.props.contentContainerStyle);
}

describe('side insets', () => {
  beforeEach(() => jest.mocked(useWindowDimensions).mockReturnValue({ width: 844, height: 390, scale: 3, fontScale: 1 }));

  it('are the window’s, unless a layout above already keeps its pages clear of them', async () => {
    await render(
      <Landscape>
        <Probe />
        <SideInsetsHandled>
          <Probe />
        </SideInsetsHandled>
      </Landscape>,
    );
    expect(screen.getByText('48,24')).toBeTruthy();
    expect(screen.getByText('0,0')).toBeTruthy();
  });

  it('keep a page’s content clear of the cutout, with room for it in the readable width', async () => {
    await render(
      <Landscape>
        <Screen>
          <Text>row</Text>
        </Screen>
      </Landscape>,
    );
    expect(contentStyle()).toMatchObject({ paddingLeft: 16 + 48, paddingRight: 16 + 24, maxWidth: 720 + 48 + 24 });
  });

  it('are not added twice inside a layout that handles them', async () => {
    await render(
      <Landscape>
        <SideInsetsHandled>
          <Screen>
            <Text>row</Text>
          </Screen>
        </SideInsetsHandled>
      </Landscape>,
    );
    expect(contentStyle()).toMatchObject({ padding: 16, maxWidth: 720 });
    expect(contentStyle().paddingLeft).toBeUndefined();
  });
});
