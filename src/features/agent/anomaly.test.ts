import { formatBytes } from '@/utils/format';

import { ANOMALY_TYPES, anomalyLine, isAnomalyType } from './anomaly';

describe('anomaly events', () => {
  it('knows the plugin types', () => {
    expect(ANOMALY_TYPES).toEqual(['traffic_spike', 'upload_high', 'conns_high']);
    expect(isAnomalyType('upload_high')).toBe(true);
    expect(isAnomalyType('wan_up')).toBe(false);
  });

  it('describes spikes and uploads in bytes, connections as a count', () => {
    expect(
      anomalyLine({ ts: 1, type: 'traffic_spike', mac: 'AA:BB:CC:00:11:22', value: 1_288_490_189, severe: true }),
    ).toEqual({
      type: 'traffic_spike',
      title: 'traffic:anomaly.kind.traffic_spike',
      detail: 'traffic:anomaly.detail.traffic_spike',
      vars: { amount: formatBytes(1_288_490_189) },
      severe: true,
    });
    expect(anomalyLine({ ts: 1, type: 'upload_high', value: 367_001_600 })).toMatchObject({
      vars: { amount: formatBytes(367_001_600) },
      severe: false,
    });
    expect(anomalyLine({ ts: 1, type: 'conns_high', value: 180, severe: false })?.vars).toEqual({ amount: '180' });
  });

  it('ignores other events', () => {
    expect(anomalyLine({ ts: 1, type: 'device_online' })).toBeUndefined();
  });
});
