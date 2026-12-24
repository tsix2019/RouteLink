import { niceCount } from './ActivityChart';
import { donutArcs } from './DonutChart';

describe('donutArcs', () => {
  it('lays slices end to end with a gap between them', () => {
    const arcs = donutArcs([3, 1], 100);
    expect(arcs).toEqual([
      [0, 73],
      [75, 23],
    ]);
  });
  it('draws a single slice as the full ring and nothing for no data', () => {
    expect(donutArcs([5, 0], 100)).toEqual([
      [0, 100],
      [100, 0],
    ]);
    expect(donutArcs([0], 100)).toEqual([]);
  });
});

describe('niceCount', () => {
  it.each([
    [0, 1],
    [1, 1],
    [3, 5],
    [7, 10],
    [11, 20],
    [42, 50],
    [180, 200],
    [999, 1000],
  ])('%d → %d', (v, nice) => expect(niceCount(v)).toBe(nice));
});
