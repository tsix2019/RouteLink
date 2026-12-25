import { render, screen } from '@testing-library/react-native';
import { Stack, router } from 'expo-router';
import { act, renderRouter } from 'expo-router/testing-library';
import { Text } from 'react-native';

import { AfterTransition, TRANSITION_FALLBACK_MS, useTransitionDone } from './transition';

function Probe({ name }: { name: string }) {
  return <Text>{`${name}:${useTransitionDone() ? 'done' : 'moving'}`}</Text>;
}

describe('useTransitionDone', () => {
  it('is done at once without navigation (a component rendered on its own)', async () => {
    await render(<Probe name="alone" />);
    expect(screen.getByText('alone:done')).toBeTruthy();
  });

  it('is done at once on the first screen of a stack, and waits on a pushed one', async () => {
    jest.useFakeTimers();
    try {
      await renderRouter(
        {
          _layout: () => <Stack />,
          index: () => <Probe name="first" />,
          page: () => (
            <>
              <Probe name="pushed" />
              <AfterTransition fallback={<Text>skeleton</Text>}>
                <Text>chart</Text>
              </AfterTransition>
            </>
          ),
        },
        { initialUrl: '/' },
      );
      expect(screen.getByText('first:done')).toBeTruthy();

      await act(async () => router.push('/page'));
      expect(screen.getByText('pushed:moving')).toBeTruthy();
      expect(screen.getByText('skeleton')).toBeTruthy();
      expect(screen.queryByText('chart')).toBeNull();

      // Without a transitionEnd event (no animation), the content still shows after the longest slide.
      await act(async () => jest.advanceTimersByTime(TRANSITION_FALLBACK_MS));
      expect(screen.getByText('pushed:done')).toBeTruthy();
      expect(screen.getByText('chart')).toBeTruthy();
    } finally {
      jest.useRealTimers();
    }
  });
});
