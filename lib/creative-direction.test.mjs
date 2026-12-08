import { test } from 'node:test';
import assert from 'node:assert/strict';
import { creativeDirection } from './creative-direction.ts';
import { addDays } from './autopilot.ts';

const month = Array.from({ length: 30 }, (_, index) => addDays('2026-12-01', index));
const objectives = ['Reconocimiento', 'Educación', 'Comunidad', 'Ventas'];

test('consecutive days never share shot, light or layout', () => {
  for (const mediaType of ['Imagen', 'Historia']) {
    for (let index = 1; index < month.length; index++) {
      const previous = creativeDirection(month[index - 1], mediaType, 'Ventas');
      const current = creativeDirection(month[index], mediaType, 'Ventas');
      assert.notEqual(current.shot, previous.shot);
      assert.notEqual(current.light, previous.light);
      assert.notEqual(current.layout, previous.layout);
    }
  }
});
test('a month of feed posts uses many distinct looks and every layout', () => {
  const directions = month.map((date, index) => creativeDirection(date, 'Imagen', objectives[index % 4]));
  assert.ok(new Set(directions.map(d => `${d.shot}|${d.light}|${d.layout}`)).size >= 25);
  assert.deepEqual([...new Set(directions.map(d => d.layout))].sort(), ['franja', 'inferior', 'limpio', 'superior']);
  assert.ok(new Set(directions.map(d => d.angle)).size >= 8);
});
test('stories only use full-bleed text layouts and differ from the same-day feed post', () => {
  for (const date of month) {
    const story = creativeDirection(date, 'Historia', 'Comunidad');
    const feed = creativeDirection(date, 'Imagen', 'Comunidad');
    assert.ok(['inferior', 'superior'].includes(story.layout));
    assert.ok(story.layoutPrompt.length > 20);
    assert.notEqual(story.shot, feed.shot);
  }
});
test('is deterministic and tolerates an unknown objective', () => {
  assert.deepEqual(creativeDirection('2026-12-05', 'Imagen', 'Ventas'), creativeDirection('2026-12-05', 'Imagen', 'Ventas'));
  assert.ok(creativeDirection('2026-12-05', 'Imagen', 'Otro').angle.length > 10);
});
