import { StyleSheet, View } from 'react-native';

import { AppText } from '@/ui/AppText';
import { spacing } from '@/ui/theme/tokens';

/** "Label ........ value" on one line inside a card. */
export function InfoLine({ label, value }: { label: string; value: string }) {
  return (
    <View style={styles.row}>
      <AppText variant="subhead" tone="secondary">
        {label}
      </AppText>
      <AppText variant="subhead" style={styles.value} numberOfLines={1} align="right">
        {value}
      </AppText>
    </View>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', gap: spacing.m },
  value: { flex: 1 },
});
