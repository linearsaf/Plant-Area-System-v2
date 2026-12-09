import { test } from 'node:test';
import assert from 'node:assert/strict';
import { countScale } from '../../packages/ui/src/chart-scale';
test('count axes include zero and all values with equal integer steps, including sparse quarters', () => {
  for (const maximum of [0, 1, 2, 8, 17, 1179, 999999]) {
    const axis = countScale(maximum);
    assert.ok(axis.maximum >= maximum);
    assert.equal(axis.ticks.at(-1), 0);
    assert.equal(axis.ticks[0], axis.maximum);
    const step = axis.ticks[0] - axis.ticks[1];
    for (let i = 0; i < axis.ticks.length - 1; i++) {
      assert.ok(Number.isInteger(axis.ticks[i]));
      assert.equal(axis.ticks[i] - axis.ticks[i + 1], step);
    }
  }
});

test('value axes cover negative and fractional ranges with equal round steps', async () => {
  const { valueScale } = await import('../../packages/ui/src/chart-scale');
  for (const [min, max] of [
    [-10, 4],
    [6.4, 7.2],
    [80, 90],
    [5, 5],
    [0, 0],
    [-3.5, -3.5],
    [0.12, 0.31],
    [1000, 1120],
  ]) {
    const axis = valueScale(min, max);
    assert.ok(axis.minimum <= min && axis.maximum >= max, `${min}..${max}`);
    assert.equal(axis.ticks[0], axis.maximum);
    assert.equal(axis.ticks.at(-1), axis.minimum);
    assert.ok(axis.ticks.length >= 3 && axis.ticks.length <= 9, `${min}..${max}: ${axis.ticks}`);
    const step = axis.ticks[0] - axis.ticks[1];
    for (let i = 0; i < axis.ticks.length - 1; i++)
      assert.ok(Math.abs(axis.ticks[i] - axis.ticks[i + 1] - step) < 1e-9, `${axis.ticks}`);
  }
  assert.deepEqual(valueScale(-10, 4).ticks, [5, 0, -5, -10]);
});
