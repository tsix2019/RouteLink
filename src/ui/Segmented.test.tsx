import { render, screen } from '@testing-library/react-native';
import { Platform } from 'react-native';

import { Segmented } from './Segmented';

describe('Segmented', () => {
  it('on Android, flattens the selection of a disabled control (its shadow breaks at reduced opacity)', async () => {
    jest.replaceProperty(Platform, 'OS', 'android');
    await render(<Segmented values={['Phone', 'Router']} selectedIndex={0} enabled={false} testID="seg" />);
    const control = screen.getByTestId('seg');
    expect(control.props.enabled).toBe(false);
    expect(control.props.sliderStyle).toEqual({ elevation: 0 });
  });

  it('leaves an enabled control, and other platforms, alone', async () => {
    jest.replaceProperty(Platform, 'OS', 'android');
    await render(<Segmented values={['Phone', 'Router']} selectedIndex={0} testID="seg" />);
    expect(screen.getByTestId('seg').props.sliderStyle).toBeUndefined();
    jest.replaceProperty(Platform, 'OS', 'ios');
    await render(<Segmented values={['Phone', 'Router']} selectedIndex={0} enabled={false} testID="seg" />);
    expect(screen.getByTestId('seg').props.sliderStyle).toBeUndefined();
  });
});
