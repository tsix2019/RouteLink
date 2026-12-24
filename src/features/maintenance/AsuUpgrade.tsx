import { useEffect, useRef, useState } from 'react';
import { StyleSheet, View } from 'react-native';

import type { RouterConnection } from '@/api/connection/types';
import {
  AsuCancelled,
  AsuError,
  asuImageUrl,
  asuPrecheck,
  checkAsu,
  planAsuBuild,
  readInstalledPackages,
  runAsuBuild,
  selectAsuImage,
  stepProgress,
  type AsuCheck,
  type AsuPlan,
} from '@/api/services/asu';
import type { FirmwareInfo } from '@/api/services/firmware';
import { currentVersion } from '@/features/update/check';
import { useT } from '@/i18n';
import { AppText } from '@/ui/AppText';
import { describeError } from '@/ui/errorText';
import { GlassButton } from '@/ui/GlassButton';
import { GlassCard } from '@/ui/GlassCard';
import { ListRow, ListSection } from '@/ui/ListSection';
import { useTheme } from '@/ui/theme/ThemeProvider';
import { radius, spacing, type as typeTokens } from '@/ui/theme/tokens';

import { asuSource } from './asu-http';

/** A built image, ready for the normal flow: download + SHA-256 check happen in the firmware screen. */
export interface AsuImageSource {
  name: string;
  url: string;
  sha256: string;
  version: string;
  /** Packages the new image carries over (after renames). */
  packages: string[];
}

type Phase =
  | { kind: 'idle' }
  | { kind: 'busy'; label: string }
  | { kind: 'checked'; check: AsuCheck }
  | { kind: 'plan'; plan: AsuPlan; packagesRead: boolean }
  | { kind: 'building'; plan: AsuPlan; step: string; queue?: number; started: number }
  /** No plan: the check or the planning failed, so retrying starts over. */
  | { kind: 'failed'; plan?: AsuPlan; error: AsuError };

/** Last part of a build log: the server's ImageBuilder output can be thousands of lines. */
const tail = (s: string | undefined, max = 1500) => (!s ? '' : s.length > max ? `…${s.slice(-max)}` : s);

/**
 * Online upgrade through the Attended Sysupgrade server: the image is built with this router's packages,
 * so they survive the upgrade. Building happens on the server, downloading on the phone.
 */
export function AsuUpgrade({
  info,
  connection,
  onImage,
}: {
  info: FirmwareInfo;
  connection: RouterConnection | null;
  onImage(image: AsuImageSource): void;
}) {
  const t = useT();
  const [phase, setPhase] = useState<Phase>({ kind: 'idle' });
  const server = useRef(asuSource(connection));
  /** Bumped to stop the running build loop (Stop, a new build, leaving the screen). */
  const run = useRef(0);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    server.current = asuSource(connection);
  }, [connection]);
  useEffect(
    () => () => {
      run.current += 1;
    },
    [],
  );
  const building = phase.kind === 'building';
  useEffect(() => {
    if (!building) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [building]);

  const pre = asuPrecheck(info);
  const back = () => setPhase({ kind: 'idle' });
  const failed = (e: unknown, plan?: AsuPlan) =>
    setPhase({
      kind: 'failed',
      ...(plan ? { plan } : {}),
      error: e instanceof AsuError ? e : new AsuError(0, describeError(t, e).title),
    });

  const check = async () => {
    setPhase({ kind: 'busy', label: t('more:firmwareScreen.asu.checking') });
    try {
      setPhase({ kind: 'checked', check: await checkAsu(info, server.current.http) });
    } catch (e) {
      failed(e);
    }
  };

  const choose = async (version: string, check: Extract<AsuCheck, { status: 'ok' }>) => {
    if (!connection) return;
    setPhase({ kind: 'busy', label: t('more:firmwareScreen.asu.reading') });
    try {
      const installed = await readInstalledPackages(connection).catch(() => null);
      const plan = await planAsuBuild(
        server.current.http,
        info,
        check.overview,
        version,
        installed,
        `routelink/${currentVersion()}`,
      );
      setPhase({ kind: 'plan', plan, packagesRead: !!installed });
    } catch (e) {
      failed(e);
    }
  };

  const build = async (plan: AsuPlan) => {
    const mine = ++run.current;
    const stopped = () => run.current !== mine;
    setPhase({ kind: 'building', plan, step: 'init', started: Date.now() });
    try {
      const done = await runAsuBuild(server.current.http, plan.request, {
        intervalMs: server.current.intervalMs,
        isCancelled: stopped,
        onUpdate: (s) =>
          !stopped() && setPhase((p) => (p.kind === 'building' ? { ...p, step: s.step, queue: s.queuePosition } : p)),
      });
      if (stopped()) return;
      const image = selectAsuImage(done.images, info);
      if (!image) throw new AsuError(200, t('more:firmwareScreen.asu.noImage'));
      back();
      onImage({
        name: image.name,
        url: asuImageUrl(done.binDir, image.name),
        sha256: image.sha256,
        version: done.versionNumber || plan.version,
        packages: plan.request.packages,
      });
    } catch (e) {
      if (!stopped() && !(e instanceof AsuCancelled)) failed(e, plan);
    }
  };

  const header = t('more:firmwareScreen.asu.title');
  const footer = t('more:firmwareScreen.asu.hint');

  if (pre) {
    return (
      <ListSection title={header} footer={footer}>
        <ListRow title={t(`more:firmwareScreen.asu.unsupported.${pre}`)} disabled />
      </ListSection>
    );
  }

  switch (phase.kind) {
    case 'idle':
      return (
        <ListSection title={header} footer={footer}>
          <ListRow
            title={t('more:firmwareScreen.asu.check')}
            icon="refresh"
            onPress={() => void check()}
            testID="asu-check"
          />
        </ListSection>
      );
    case 'busy':
      return (
        <ListSection title={header} footer={footer}>
          <ListRow title={phase.label} disabled />
        </ListSection>
      );
    case 'checked': {
      const c = phase.check;
      return (
        <ListSection title={header} footer={footer}>
          {c.status === 'unsupported' ? (
            <ListRow title={t(`more:firmwareScreen.asu.unsupported.${c.reason}`)} disabled />
          ) : c.upgrades.length ? (
            c.upgrades.map((v) => (
              <ListRow
                key={v}
                title={t('more:firmwareScreen.asu.buildFor', { version: v })}
                subtitle={`${info.version} → ${v}`}
                icon="firmware"
                chevron
                onPress={() => void choose(v, c)}
                testID={`asu-version-${v}`}
              />
            ))
          ) : (
            <ListRow title={t('more:firmwareScreen.upToDate')} icon="check" disabled />
          )}
        </ListSection>
      );
    }
    case 'plan':
      return (
        <PlanCard info={info} plan={phase.plan} packagesRead={phase.packagesRead}>
          <GlassButton
            label={t('more:firmwareScreen.asu.build')}
            variant="primary"
            onPress={() => void build(phase.plan)}
            testID="asu-build"
          />
          <GlassButton label={t('cancel')} onPress={back} />
        </PlanCard>
      );
    case 'building': {
      const pct = stepProgress(phase.step);
      const secs = Math.max(0, Math.round((now - phase.started) / 1000));
      return (
        <PlanCard info={info} plan={phase.plan} packagesRead>
          <BuildProgress
            label={
              phase.queue
                ? t('more:firmwareScreen.asu.queue', { position: phase.queue })
                : t(`more:firmwareScreen.asu.steps.${isStep(phase.step) ? phase.step : 'other'}`)
            }
            fraction={(pct ?? 0) / 100}
            elapsed={`${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')}`}
          />
          <GlassButton
            label={t('more:firmwareScreen.asu.stop')}
            onPress={() => {
              run.current += 1;
              back();
            }}
            testID="asu-cancel"
          />
        </PlanCard>
      );
    }
    case 'failed':
      return (
        <ErrorCard
          error={phase.error}
          build={!!phase.plan}
          onRetry={() => void (phase.plan ? build(phase.plan) : check())}
          onBack={back}
        />
      );
  }
}

const STEP_KEYS = [
  'init',
  'queued',
  'started',
  'container_setup',
  'download_imagebuilder',
  'validate_revision',
  'validate_manifest',
  'unpack_imagebuilder',
  'calculate_packages_hash',
  'building_image',
  'signing_images',
] as const;
type StepKey = (typeof STEP_KEYS)[number];
const isStep = (s: string): s is StepKey => (STEP_KEYS as readonly string[]).includes(s);

function PlanCard({
  info,
  plan,
  packagesRead,
  children,
}: {
  info: FirmwareInfo;
  plan: AsuPlan;
  packagesRead: boolean;
  children: React.ReactNode;
}) {
  const t = useT();
  const packages = plan.request.packages;
  const renamed = packages.filter((p) => !plan.kept.includes(p));
  return (
    <>
      <GlassCard contentStyle={styles.card}>
        <AppText variant="footnote" tone="secondary">
          {t('more:firmwareScreen.asu.title')}
        </AppText>
        <AppText variant="title" testID="asu-versions">
          {`${info.version} → ${plan.version}`}
        </AppText>
        <AppText variant="footnote" tone="secondary">
          {`${info.revision} → ${plan.versionCode ?? '?'} · ${info.target} · ${info.board}`}
        </AppText>
      </GlassCard>
      <ListSection
        title={t('more:firmwareScreen.asu.packagesTitle', { count: packages.length })}
        footer={
          !packagesRead
            ? t('more:firmwareScreen.asu.packagesUnknown')
            : renamed.length
              ? t('more:firmwareScreen.asu.renamed', { names: renamed.join(', ') })
              : t('more:firmwareScreen.asu.packagesHint')
        }>
        {packages.length ? (
          <View style={styles.packages} testID="asu-packages">
            <AppText variant="footnote">{packages.join(' · ')}</AppText>
          </View>
        ) : (
          <ListRow title={t('more:firmwareScreen.asu.defaultsOnly')} disabled />
        )}
      </ListSection>
      <View style={styles.buttons}>{children}</View>
    </>
  );
}

function BuildProgress({ label, fraction, elapsed }: { label: string; fraction: number; elapsed: string }) {
  const { colors } = useTheme();
  return (
    <GlassCard contentStyle={styles.card}>
      <View style={styles.row}>
        <AppText variant="subhead" style={styles.flex} testID="asu-step">
          {label}
        </AppText>
        <AppText variant="footnote" tone="secondary">
          {elapsed}
        </AppText>
      </View>
      <View style={[styles.bar, { backgroundColor: colors.fill }]}>
        <View style={[styles.barFill, { width: `${Math.max(3, fraction * 100)}%`, backgroundColor: colors.accent }]} />
      </View>
    </GlassCard>
  );
}

function ErrorCard({
  error,
  build,
  onRetry,
  onBack,
}: {
  error: AsuError;
  /** The build failed (not the check): the server's answer usually names a package. */
  build: boolean;
  onRetry(): void;
  onBack(): void;
}) {
  const t = useT();
  const log = tail(error.stderr) || tail(error.stdout);
  return (
    <>
      <GlassCard contentStyle={styles.card}>
        <AppText variant="headline" tone="danger">
          {t('more:firmwareScreen.asu.failed')}
        </AppText>
        <AppText variant="subhead" selectable testID="asu-error">
          {error.message === 'timeout' ? t('more:firmwareScreen.asu.timeout') : error.message}
        </AppText>
        {build && error.status ? (
          <AppText variant="footnote" tone="secondary">
            {t('more:firmwareScreen.asu.serverSaid', { status: error.status })}
          </AppText>
        ) : null}
        {log ? (
          <AppText variant="footnote" tone="secondary" selectable style={styles.log}>
            {log}
          </AppText>
        ) : null}
      </GlassCard>
      <View style={styles.buttons}>
        <GlassButton label={t('more:firmwareScreen.asu.retry')} onPress={onRetry} testID="asu-retry" />
        <GlassButton label={t('cancel')} onPress={onBack} />
      </View>
    </>
  );
}

const styles = StyleSheet.create({
  card: { gap: spacing.xs },
  packages: { paddingHorizontal: spacing.l, paddingVertical: spacing.m },
  buttons: { gap: spacing.s },
  row: { flexDirection: 'row', alignItems: 'center', gap: spacing.s },
  flex: { flex: 1 },
  bar: { height: 6, borderRadius: radius.pill, overflow: 'hidden', marginTop: spacing.xs },
  barFill: { height: '100%', borderRadius: radius.pill },
  log: { fontFamily: typeTokens.mono.fontFamily, fontSize: 11 },
});
