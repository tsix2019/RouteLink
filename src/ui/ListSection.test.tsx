import { fireEvent, render, screen } from '@testing-library/react-native';
import * as Clipboard from 'expo-clipboard';

import { initI18n } from '@/i18n';

import { ListRow } from './ListSection';

jest.mock('expo-clipboard', () => ({ setStringAsync: jest.fn(() => Promise.resolve(true)) }));

beforeAll(() => {
  initI18n('en');
});

it('a row without onPress opens the full text on tap and copies a line', async () => {
  await render(
    <ListRow
      title="iosapps.itunes.apple.com"
      subtitle="198.18.12.207 · 2 connections"
      value="1.6 GB · 29%"
      testID="r"
    />,
  );
  expect(screen.queryByTestId('text-detail-close')).toBeNull();
  await fireEvent.press(screen.getByTestId('r'));
  expect(screen.getAllByText('iosapps.itunes.apple.com')).toHaveLength(2);
  await fireEvent.press(screen.getByTestId('text-detail-copy-2'));
  expect(Clipboard.setStringAsync).toHaveBeenCalledWith('1.6 GB · 29%');
  await fireEvent.press(screen.getByTestId('text-detail-close'));
  expect(screen.queryByTestId('text-detail-close')).toBeNull();
});

it('a row with onPress keeps it and shows the full text on long press', async () => {
  const onPress = jest.fn();
  await render(<ListRow title="Router" subtitle="192.168.1.97 · ELSKY Nano9F-2C" onPress={onPress} testID="r" />);
  await fireEvent.press(screen.getByTestId('r'));
  expect(onPress).toHaveBeenCalled();
  expect(screen.queryByTestId('text-detail-close')).toBeNull();
  await fireEvent(screen.getByTestId('r'), 'longPress');
  expect(screen.getByTestId('text-detail-close')).toBeTruthy();
});

it('short plain rows and switch rows stay static', async () => {
  await render(
    <>
      <ListRow title="Version" testID="plain" />
      <ListRow title="Notify" subtitle="When it comes online" switchValue={false} onSwitch={jest.fn()} testID="sw" />
    </>,
  );
  expect(screen.queryAllByRole('button')).toHaveLength(0);
});
