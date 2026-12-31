import { ActivityIndicator, Pressable, StyleSheet, View } from 'react-native';

import { useActiveRouter } from '@/features/routers/ActiveRouterProvider';
import { useNetworkCheck } from '@/hooks/network-check';
import { useT } from '@/i18n';
import { useNetworkCheckSettings } from '@/state/network-check';
import { AppText, type TextTone } from '@/ui/AppText';
import { Sparkline } from '@/ui/charts/Sparkline';
import { Skeleton } from '@/ui/Feedback';
import { GlassButton } from '@/ui/GlassButton';
import { GlassCard } from '@/ui/GlassCard';
import { Icon } from '@/ui/Icon';
import { StatusDot, type Status } from '@/ui/Status';
import { useTheme } from '@/ui/theme/ThemeProvider';
import { spacing } from '@/ui/theme/tokens';

import {
  CONTACTED_HOSTS,
  IP_SOURCES,
  latencyLevel,
  SITES,
  splitVerdict,
  type IpResult,
  type LatencyLevel,
  type LatencyResult,
  type Verdict,
} from './checks';
import { flagEmoji } from './countries';

const LEVEL_TONE: Record<LatencyLevel, TextTone> = { good: 'success', warning: 'warning', bad: 'danger' };
const VERDICT_STATUS: Record<Verdict, Status> = {
  split: 'online',
  same: 'warning',
  'intl-blocked': 'offline',
  unknown: 'unknown',
};

/**
 * Overview card in the spirit of OpenClash's dashboard: public IP from domestic and international
 * services, a split-routing verdict and latency to well-known sites. Opt-in, because it contacts
 * third parties; the checks run from this phone.
 */
export function NetworkCheckCard() {
  const mode = useNetworkCheckSettings((s) => s.mode);
  if (mode === 'off') return null;
  if (mode === 'ask') return <OptIn />;
  return <Checks />;
}

function OptIn() {
  const t = useT();
  const setMode = useNetworkCheckSettings((s) => s.setMode);
  return (
    <GlassCard title={t('netcheck:title')} icon="speed" testID="card-network-check">
      <View style={styles.optIn}>
        <AppText variant="subhead">{t('netcheck:optIn.body')}</AppText>
        <AppText variant="footnote" tone="secondary" selectable>
          {CONTACTED_HOSTS.join(', ')}
        </AppText>
        <View style={styles.buttons}>
          <GlassButton
            label={t('netcheck:optIn.enable')}
            variant="primary"
            onPress={() => setMode('on')}
            style={styles.button}
            testID="network-check-enable"
          />
          <GlassButton
            label={t('netcheck:optIn.notNow')}
            onPress={() => setMode('off')}
            style={styles.button}
            testID="network-check-dismiss"
          />
        </View>
        <AppText variant="footnote" tone="tertiary">
          {t('netcheck:optIn.later')}
        </AppText>
      </View>
    </GlassCard>
  );
}

function Checks() {
  const t = useT();
  const { colors } = useTheme();
  const { router } = useActiveRouter();
  const check = useNetworkCheck({ enabled: true, demo: !!router?.isDemo });
  const busy = check.ips.isFetching || check.latency.isFetching;
  return (
    <GlassCard
      title={t('netcheck:title')}
      icon="speed"
      accessory={
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={t('netcheck:refresh')}
          disabled={busy}
          hitSlop={10}
          onPress={() => void check.refresh()}
          testID="network-check-refresh">
          {busy ? (
            <ActivityIndicator size="small" color={colors.accent} />
          ) : (
            <Icon name="refresh" size={18} color={colors.accent} />
          )}
        </Pressable>
      }
      contentStyle={styles.checks}
      testID="card-network-check">
      <IpSection results={check.ips.data} />
      <AccessSection results={check.latency.data} history={check.history} />
      <AppText variant="footnote" tone="tertiary">
        {t('netcheck:footnote')}
      </AppText>
    </GlassCard>
  );
}

function IpSection({ results }: { results?: IpResult[] }) {
  const t = useT();
  const verdict = results ? splitVerdict(results) : null;
  return (
    <View style={styles.section}>
      <AppText variant="subhead" weight="600">
        {t('netcheck:ip.title')}
      </AppText>
      <View style={styles.grid}>
        {IP_SOURCES.map((source) => {
          const r = results?.find((x) => x.id === source.id);
          return (
            <View key={source.id} style={styles.tile} testID={`ip-${source.id}`}>
              <AppText variant="footnote" tone="secondary" numberOfLines={1}>
                {`${source.name} · ${t(`netcheck:ip.${source.region}`)}`}
              </AppText>
              {!results ? (
                <Skeleton width="80%" />
              ) : r?.ok ? (
                <>
                  <AppText variant="subhead" weight="600" selectable numberOfLines={2}>
                    {r.info.ip}
                  </AppText>
                  <Location location={r.info.location} countryCode={r.info.countryCode} />
                </>
              ) : (
                <>
                  <AppText variant="subhead" weight="600">
                    —
                  </AppText>
                  <AppText variant="footnote" tone="danger" numberOfLines={1}>
                    {t('netcheck:ip.failed')}
                  </AppText>
                </>
              )}
            </View>
          );
        })}
      </View>
      {verdict ? (
        <View style={styles.verdict} testID="network-check-verdict">
          <View style={styles.dot}>
            <StatusDot status={VERDICT_STATUS[verdict]} />
          </View>
          <AppText variant="footnote" style={styles.verdictText}>
            {t(`netcheck:verdict.${verdict}`)}
          </AppText>
        </View>
      ) : null}
    </View>
  );
}

/** "🇦🇺 Australia New South Wales Sydney": the flag in its own column, so wrapped lines stay aligned. */
function Location({ location, countryCode }: { location?: string; countryCode?: string }) {
  const flag = flagEmoji(countryCode);
  if (!location && !flag) return null;
  return (
    <View style={styles.location} testID="ip-location">
      {flag ? (
        <AppText variant="footnote" style={styles.flag} accessibilityLabel={countryCode} testID="ip-flag">
          {flag}
        </AppText>
      ) : null}
      {location ? (
        <AppText variant="footnote" tone="secondary" numberOfLines={2} style={styles.locationText}>
          {location}
        </AppText>
      ) : null}
    </View>
  );
}

function AccessSection({
  results,
  history,
}: {
  results?: LatencyResult[];
  history: Partial<Record<LatencyResult['id'], number[]>>;
}) {
  const t = useT();
  const { colors } = useTheme();
  const levelColor: Record<LatencyLevel, string> = {
    good: colors.success,
    warning: colors.warning,
    bad: colors.danger,
  };
  return (
    <View style={styles.section}>
      <AppText variant="subhead" weight="600">
        {t('netcheck:access.title')}
      </AppText>
      {SITES.map((site) => {
        const r = results?.find((x) => x.id === site.id);
        const level = latencyLevel(r?.ms);
        const samples = history[site.id] ?? [];
        return (
          <View key={site.id} style={styles.siteRow} testID={`site-${site.id}`}>
            <AppText variant="subhead" numberOfLines={1} style={styles.siteName}>
              {t(`netcheck:sites.${site.id}`)}
            </AppText>
            <View style={styles.spark}>
              {samples.length > 1 ? (
                <Sparkline values={samples} capacity={10} height={20} color={levelColor[level]} />
              ) : null}
            </View>
            {!results ? (
              <Skeleton width={56} />
            ) : (
              <AppText variant="subhead" weight="600" tone={LEVEL_TONE[level]} numberOfLines={1} style={styles.ms}>
                {r?.ms != null ? t('netcheck:access.ms', { ms: r.ms }) : t('netcheck:access.timeout')}
              </AppText>
            )}
          </View>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  optIn: { gap: spacing.s },
  buttons: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.s },
  button: { flexGrow: 1, minWidth: 120 },
  // GlassCard stacks its content without a gap: keep the IP results, the access list and the note apart.
  checks: { gap: spacing.l },
  section: { gap: spacing.s },
  // Two columns on a phone; one when the font is large or the screen narrow.
  grid: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.s },
  tile: { flexGrow: 1, flexBasis: '45%', minWidth: 140, gap: 2 },
  location: { flexDirection: 'row', alignItems: 'flex-start', gap: 4 },
  flag: { flexShrink: 0 },
  locationText: { flex: 1 },
  verdict: { flexDirection: 'row', alignItems: 'flex-start', gap: spacing.s },
  dot: { paddingTop: 4 },
  verdictText: { flex: 1 },
  siteRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.s, minHeight: 28 },
  siteName: { flexShrink: 1, minWidth: 72 },
  spark: { flex: 1, minWidth: 40, height: 20 },
  ms: { flexShrink: 0, textAlign: 'right' },
});
