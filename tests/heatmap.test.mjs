import assert from 'node:assert/strict';
import test from 'node:test';
import { HeatmapGenerator } from '../src/analytics/HeatmapGenerator.ts';

test('heatmap density queries include current points and evict overwritten points', () => {
  const heatmap = new HeatmapGenerator();
  heatmap.addPoint(1, 4, 2, 0.75);
  assert.equal(heatmap.querySpatialDensity(0, 1, 2, 3).length, 1);

  for (let index = 0; index < 10_000; index++) {
    heatmap.addPoint(10 + index, 7, 12, 0.5);
  }

  assert.equal(heatmap.getPointCount(), 10_000);
  assert.equal(heatmap.getHeatmapData().length, 10_000);
  assert.deepEqual(heatmap.querySpatialDensity(0, 1, 2, 3), []);
  const newest = heatmap.querySpatialDensity(10_008.5, 11.5, 10_009.5, 12.5);
  assert.equal(newest.length, 1);
  assert.equal(newest[0].y, 7);
  assert.equal(newest[0].severity, 0.5);
});
