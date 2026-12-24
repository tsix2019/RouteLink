import { useQuery } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { StyleSheet } from 'react-native';
import RouteLinkNative from 'routelink-native';

import { hasLanTransport } from '@/api/services/lan-speed';
import { useActiveRouter } from '@/features/routers/ActiveRouterProvider';
import { useCapabilities } from '@/hooks/router-queries';
import { useLang, useT } from '@/i18n';
import { useSpeedtests } from '@/state/speedtest';
import { AppText } from '@/ui/AppText';
import { Banner } from '@/ui/Feedback';
import { GlassButton } from '@/ui/GlassButton';
import { GlassCard } from '@/ui/GlassCard';
import { ListRow, ListSection } from '@/ui/ListSection';
import { useTheme } from '@/ui/theme/ThemeProvider';
import { spacing } from '@/ui/theme/tokens';
import { useToast } from '@/ui/Toast';
import { formatDayTime } from '@/utils/dates';

import { compareLanWan, LAN_DURATION_MS, runLanSpeedtest, type LanSpeedResult } from './lan-speed';
import { SAMPLE_MS } from './speed';
import {
  addPoint,
  EMPTY_CURVE,
  rate,
  SpeedCurves,
  SpeedFigures,
  SpeedMeter,
  speedRow,
  type LivePhase,
  type SpeedCurve,
} from './SpeedViews';

const PAGE = 5;
const NO_HISTORY: LanSpeedResult[] = [];
/** Points per direction in a full run, with a little room for late samples. */
const CAPACITY = Math.ceil(LAN_DURATION_MS / SAMPLE_MS) + 2;

/**
 * The phone ↔ router test of the speed screen: the Wi-Fi (or cable) alone, with live curves, and next to the
 * phone's latest internet test, whether the Wi-Fi or the broadband is the bottleneck.
 */
export function LanSpeedPanel({ onRunningChange }: { onRunningChange?: (running: boolean) => void }) {
  const t = useT();
  const lang = useLang();
  const toast = useToast();
  const { colors } = useTheme();
  const { router, connection } = useActiveRouter();
  const routerId = router?.id ?? 'none';
  const demo = connection?.kind === 'demo';
  const caps = useCapabilities();
  const download = caps.data?.['diagnostics.lanSpeed'];
  const upload = caps.data?.['diagnostics.lanSpeed.upload'];
  const transport = hasLanTransport(connection);
  const network = useQuery({
    queryKey: ['phone-network'],
    queryFn: () => RouteLinkNative.getNetworkInfo(),
    staleTime: 0,
    enabled: !demo,
  });
  const history = useSpeedtests((s) => s.lan[routerId] ?? NO_HISTORY);
  const wan = useSpeedtests((s) => s.history[routerId]?.find((r) => r.downBps));
  const addLan = useSpeedtests((s) => s.addLan);

  const [live, setLive] = useState<{ phase: LivePhase; progress: number; bps?: number } | null>(null);
  const [curve, setCurve] = useState<SpeedCurve>(EMPTY_CURVE);
  const [result, setResult] = useState<LanSpeedResult | null>(null);
  const [pages, setPages] = useState(1);
  const abort = useRef<AbortController | null>(null);
  useEffect(() => () => abort.current?.abort(), []);

  const running = live !== null;
  useEffect(() => onRunningChange?.(running), [running, onRunningChange]);
  // Downloads need LuCI's files; while the capabilities load, the button waits too.
  const blocked = !connection || !transport || download?.status !== 'ok';

  const start = async () => {
    if (!connection || running || blocked) return;
    const controller = new AbortController();
    abort.current = controller;
    setResult(null);
    setCurve(EMPTY_CURVE);
    setLive({ phase: 'starting', progress: 0 });
    try {
      const r = await runLanSpeedtest(connection, {
        signal: controller.signal,
        onProgress: (phase, progress, bps) => setLive({ phase, progress, bps }),
        onSample: (dir, point) => setCurve((c) => addPoint(c, dir, point.bps)),
      });
      setResult(r);
      if (controller.signal.aborted) {
        toast(t('diagnostics:speed.stopped'), 'info');
      } else {
        addLan(routerId, r);
        if (r.error) toast(t('diagnostics:speed.failed', { reason: r.error }), 'error');
      }
    } finally {
      if (abort.current === controller) abort.current = null;
      setLive(null);
    }
  };

  const verdict = result?.downBps && wan?.downBps && !running ? compareLanWan(result.downBps, wan.downBps) : null;
  const unavailable = !connection
    ? null
    : !transport
      ? t('diagnostics:speed.lan.noTransport')
      : download && download.status !== 'ok'
        ? download.status === 'missing-package'
          ? t('diagnostics:speed.lan.needsPackages', { packages: download.packages.join(', ') })
          : t('diagnostics:speed.lan.unsupported')
        : null;

  return (
    <>
      {demo ? <Banner tone="info" text={t('diagnostics:speed.lan.demoNote')} /> : null}
      {!demo && network.data && !network.data.isWifi ? (
        <Banner tone="warning" text={t('diagnostics:speed.lan.notWifi')} />
      ) : null}
      {unavailable ? <Banner tone="warning" text={unavailable} /> : null}
      {!unavailable && upload?.status === 'missing-package' ? (
        <Banner tone="info" text={t('diagnostics:speed.lan.uploadNeeds', { packages: upload.packages.join(', ') })} />
      ) : null}

      <GlassCard contentStyle={styles.card} testID="lan-card">
        {live ? <SpeedMeter stage="phone" phase={live.phase} progress={live.progress} bps={live.bps} showStage={false} /> : null}
        {live || result ? <SpeedCurves curve={curve} capacity={CAPACITY} testID="lan-curve" /> : null}
        {result && !live ? <SpeedFigures result={result} testID="lan-result" /> : null}
        {result?.uploadSkipped && !live ? (
          <AppText variant="footnote" tone="secondary">
            {t('diagnostics:speed.lan.uploadSkipped')}
          </AppText>
        ) : null}
        {result?.error && !live ? (
          <AppText variant="footnote" tone="danger">
            {t('diagnostics:speed.failed', { reason: result.error })}
          </AppText>
        ) : null}
        {running ? (
          <GlassButton
            label={t('diagnostics:speed.stop')}
            icon="stop"
            variant="glass"
            onPress={() => abort.current?.abort()}
            testID="lan-stop"
          />
        ) : (
          <GlassButton
            label={result ? t('diagnostics:speed.again') : t('diagnostics:speed.start')}
            icon="speed"
            disabled={blocked}
            onPress={() => void start()}
            testID="lan-start"
          />
        )}
      </GlassCard>

      {result?.downBps && !running ? (
        <GlassCard title={t('diagnostics:speed.lan.compare.title')} icon="speed" testID="lan-verdict">
          <AppText variant="body">
            {verdict
              ? t(`diagnostics:speed.lan.compare.${verdict}`, {
                  pct: Math.round((wan!.downBps! / result.downBps) * 100),
                })
              : t('diagnostics:speed.lan.compare.none')}
          </AppText>
          {verdict && wan ? (
            <AppText variant="footnote" tone="secondary">
              {t('diagnostics:speed.lan.compare.based', {
                time: formatDayTime(wan.ts, lang),
                down: rate(wan.downBps),
                lan: rate(result.downBps),
              })}
            </AppText>
          ) : null}
        </GlassCard>
      ) : null}

      <AppText variant="footnote" tone="tertiary" style={styles.note}>
        {t('diagnostics:speed.lan.cpuNote')}
      </AppText>

      <ListSection title={t('diagnostics:speed.lan.history')}>
        {history.length ? (
          [
            ...history.slice(0, PAGE * pages).map((r, i) => (
              <ListRow
                key={`${r.ts}-${i}`}
                title={
                  r.error && r.downBps === null
                    ? t('diagnostics:speed.history.error', { error: r.error })
                    : speedRow(t, r)
                }
                subtitle={formatDayTime(r.ts, lang)}
                value={r.latencyMs === null ? undefined : t('diagnostics:speed.ms', { value: Math.round(r.latencyMs) })}
              />
            )),
            ...(history.length > PAGE * pages
              ? [
                  <ListRow
                    key="more"
                    title={t('diagnostics:speed.history.more')}
                    icon="chevronDown"
                    onPress={() => setPages((p) => p + 1)}
                  />,
                ]
              : []),
          ]
        ) : (
          <ListRow title={t('diagnostics:speed.history.empty')} icon="info" iconColor={colors.textTertiary} />
        )}
      </ListSection>
    </>
  );
}

const styles = StyleSheet.create({
  note: { marginHorizontal: spacing.l },
  card: { gap: spacing.l },
});
