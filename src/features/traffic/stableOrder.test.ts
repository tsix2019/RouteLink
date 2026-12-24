import { stableOrder } from './stableOrder';

type Row = { id: string; v: number };
const rows = (...pairs: [string, number][]): Row[] => pairs.map(([id, v]) => ({ id, v }));
const ids = (list: Row[]) => list.map((r) => r.id);
const order = (prev: string[], items: Row[], minGap = 0) =>
  ids(stableOrder(prev, items, (r) => r.id, (r) => r.v, { ratio: 1.25, minGap }));

it('sorts a first sample by value, largest first', () => {
  expect(order([], rows(['a', 1], ['b', 5], ['c', 3]))).toEqual(['b', 'c', 'a']);
});

it('keeps the previous order while values stay close', () => {
  // c is ahead of b now, but by less than 25 %.
  expect(order(['a', 'b', 'c'], rows(['a', 100], ['b', 50], ['c', 55]))).toEqual(['a', 'b', 'c']);
});

it('moves a row up as far as it is clearly ahead', () => {
  expect(order(['a', 'b', 'c'], rows(['a', 100], ['b', 50], ['c', 90]))).toEqual(['a', 'c', 'b']);
  expect(order(['a', 'b', 'c'], rows(['a', 10], ['b', 50], ['c', 900]))).toEqual(['c', 'b', 'a']);
});

it('does not reshuffle idle rows, whatever order they come in', () => {
  const prev = ['busy', 'x', 'y', 'z'];
  expect(order(prev, rows(['z', 0], ['busy', 800], ['y', 0], ['x', 0]))).toEqual(prev);
  // Tiny rates are within the gap.
  expect(order(prev, rows(['busy', 800], ['x', 0], ['y', 0], ['z', 40]), 100)).toEqual(prev);
});

it('drops rows that are gone and puts new ones at their place', () => {
  expect(order(['a', 'b', 'c'], rows(['a', 100], ['c', 10], ['d', 50]))).toEqual(['a', 'd', 'c']);
  expect(order(['a'], rows(['a', 1], ['n', 0]))).toEqual(['a', 'n']);
});
