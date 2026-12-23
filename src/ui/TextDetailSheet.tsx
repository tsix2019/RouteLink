import * as Clipboard from 'expo-clipboard';
import { Fragment, useState } from 'react';
import { Modal, Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { useT } from '@/i18n';

import { AppText } from './AppText';
import { GlassButton } from './GlassButton';
import { NoBlurTarget } from './glass/BlurTarget';
import { GlassSurface } from './glass/GlassSurface';
import { Icon } from './Icon';
import { useTheme } from './theme/ThemeProvider';
import { spacing } from './theme/tokens';

/** Shows the full, copyable text of a row whose title / subtitle / value may be truncated. */
export function TextDetailSheet({ lines, onClose }: { lines: string[]; onClose(): void }) {
  const t = useT();
  const insets = useSafeAreaInsets();
  const { colors } = useTheme();
  const [copied, setCopied] = useState<number | null>(null);
  const copy = (i: number, text: string) => {
    void Clipboard.setStringAsync(text);
    setCopied(i);
  };
  return (
    <Modal transparent animationType="slide" onRequestClose={onClose} statusBarTranslucent>
      <NoBlurTarget>
        <Pressable style={styles.scrim} onPress={onClose} accessibilityLabel={t('close')} />
        <View style={[styles.wrap, { paddingBottom: insets.bottom + spacing.m }]}>
          <GlassSurface variant="floating" style={styles.group}>
            <ScrollView style={styles.scroll} contentContainerStyle={styles.content}>
              {lines.map((line, i) => (
                <Fragment key={i}>
                  {i > 0 ? <View style={[styles.divider, { backgroundColor: colors.separator }]} /> : null}
                  <View style={styles.line}>
                    <AppText
                      variant={i === 0 ? 'headline' : 'body'}
                      tone={i === 0 ? 'primary' : 'secondary'}
                      selectable
                      style={styles.text}>
                      {line}
                    </AppText>
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel={copied === i ? t('copied') : t('copy')}
                      hitSlop={8}
                      onPress={() => copy(i, line)}
                      testID={`text-detail-copy-${i}`}>
                      <Icon
                        name={copied === i ? 'check' : 'copy'}
                        size={18}
                        color={copied === i ? colors.success : colors.accent}
                      />
                    </Pressable>
                  </View>
                </Fragment>
              ))}
            </ScrollView>
          </GlassSurface>
          <GlassButton label={t('close')} onPress={onClose} testID="text-detail-close" />
        </View>
      </NoBlurTarget>
    </Modal>
  );
}

const styles = StyleSheet.create({
  scrim: { ...StyleSheet.absoluteFill, backgroundColor: 'rgba(0,0,0,0.35)' },
  wrap: { position: 'absolute', left: spacing.m, right: spacing.m, bottom: 0, gap: spacing.s },
  group: { overflow: 'hidden' },
  scroll: { maxHeight: 420 },
  content: { paddingVertical: spacing.xs },
  divider: { height: StyleSheet.hairlineWidth, marginLeft: spacing.l },
  line: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.m,
    paddingHorizontal: spacing.l,
    paddingVertical: spacing.m,
  },
  text: { flex: 1 },
});
