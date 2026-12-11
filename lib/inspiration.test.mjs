import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isInspirationSource } from './inspiration.ts';

test('folders or files named for inspiration are concept references', () => {
  assert.equal(isInspirationSource('foto1.jpg', ['Inspiración']), true);
  assert.equal(isInspirationSource('foto1.jpg', ['Marca', 'inspiracion']), true);
  assert.equal(isInspirationSource('pinterest-cafe.jpg'), true);
  assert.equal(isInspirationSource('foto.jpg', ['Moodboard']), true);
  assert.equal(isInspirationSource('concepto playa.png'), true);
});

test('real brand photos and logos are not inspiration', () => {
  assert.equal(isInspirationSource('PHOTO-2026-08-31-16-28-40.jpg', ['Veranorte']), false);
  assert.equal(isInspirationSource('logo.png'), false);
  assert.equal(isInspirationSource('brochure altorena.pdf', ['Altorena']), false);
});
