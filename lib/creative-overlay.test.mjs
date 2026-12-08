import { test } from 'node:test';
import assert from 'node:assert/strict';
import sharp from 'sharp';
import { composeCreative, cleanOverlayText } from './creative-overlay.ts';

const photo = (width, height) => sharp({ create: { width, height, channels: 3, background: '#d9b8a8' } }).jpeg().toBuffer();
const pixel = async (bytes, x, y) => {
  const { data, info } = await sharp(bytes).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const offset = (y * info.width + x) * 3;
  return [data[offset], data[offset + 1], data[offset + 2]];
};
const text = { headline: 'El antojo que se comparte', message: 'Capas suaves y el punto justo de dulce.', cta: 'Escríbenos para conocer más' };

test('without text or brand the photo is returned untouched', async () => {
  const output = await composeCreative({ image: await photo(1152, 2048), mediaType: 'Historia', layout: 'inferior', brand: '' });
  for (const y of [100, 960, 1800]) { const [r] = await pixel(output, 540, y); assert.ok(Math.abs(r - 217) < 6); }
});
test('exports exact Instagram sizes for every layout', async () => {
  for (const layout of ['inferior', 'superior', 'franja', 'limpio']) {
    const feed = await sharp(await composeCreative({ image: await photo(1536, 1536), mediaType: 'Imagen', layout, brand: 'Marca', brandColor: '#217d75', ...text })).metadata();
    assert.deepEqual([feed.width, feed.height, feed.format], [1080, 1080, 'jpeg']);
    const story = await sharp(await composeCreative({ image: await photo(1152, 2048), mediaType: 'Historia', layout, brand: 'Marca', typeface: 'serif', ...text })).metadata();
    assert.deepEqual([story.width, story.height], [1080, 1920]);
  }
});
test('draws real text in the reserved zone and leaves the subject area untouched', async () => {
  const output = await composeCreative({ image: await photo(1536, 1536), mediaType: 'Imagen', layout: 'inferior', brand: 'Marca', brandColor: '#217d75', ...text });
  const { data, info } = await sharp(output).extract({ left: 76, top: 760, width: 928, height: 244 }).greyscale().raw().toBuffer({ resolveWithObject: true });
  assert.ok(data.some(value => value > 235), 'white headline pixels expected');
  assert.equal(info.width, 928);
  const [r, g, b] = await pixel(output, 540, 120);
  assert.ok(Math.abs(r - 217) < 6 && Math.abs(g - 184) < 6 && Math.abs(b - 168) < 6);
});
test('story text stays inside the Instagram safe area', async () => {
  for (const layout of ['inferior', 'superior']) {
    const full = await composeCreative({ image: await photo(1152, 2048), mediaType: 'Historia', layout, brand: 'Marca', ...text, headline: 'Un titular bastante largo para probar el ajuste en tres líneas' });
    const pixels = await sharp(full).greyscale().raw().toBuffer();
    let first = Infinity, last = -1;
    // El fondo de prueba es más oscuro que el texto blanco.
    for (let y = 0; y < 1920; y++) for (let x = 0; x < 1080; x++) if (pixels[y * 1080 + x] > 235) { first = Math.min(first, y); last = Math.max(last, y); }
    assert.ok(last > first);
    assert.ok(first >= 288, `${layout}: text starts at ${first}`);
    assert.ok(last <= 1536, `${layout}: text ends at ${last}`);
  }
});
test('the band layout uses the brand colour with readable text', async () => {
  const output = await composeCreative({ image: await photo(1536, 1536), mediaType: 'Imagen', layout: 'franja', brand: 'Marca', brandColor: '#f2d7cf', ...text });
  const [r, g, b] = await pixel(output, 1060, 1060);
  assert.ok(Math.abs(r - 242) < 6 && Math.abs(g - 215) < 6 && Math.abs(b - 207) < 6);
  const band = await sharp(output).extract({ left: 0, top: 820, width: 1080, height: 260 }).greyscale().raw().toBuffer();
  assert.ok(band.some(value => value < 70), 'dark text expected on a light band');
});
test('an opaque logo is never pasted; a transparent one is', async () => {
  const opaque = await sharp({ create: { width: 300, height: 120, channels: 3, background: '#00ff00' } }).png().toBuffer();
  const transparent = await sharp(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="300" height="120"><circle cx="60" cy="60" r="50" fill="#00ff00"/></svg>')).png().toBuffer();
  const green = async logo => {
    const { data } = await sharp(await composeCreative({ image: await photo(1536, 1536), mediaType: 'Imagen', layout: 'inferior', brand: 'Marca', logo, ...text })).removeAlpha().raw().toBuffer({ resolveWithObject: true });
    let count = 0;
    for (let offset = 0; offset < data.length; offset += 3) if (data[offset + 1] > 200 && data[offset] < 90 && data[offset + 2] < 90) count++;
    return count;
  };
  assert.equal(await green(opaque), 0);
  assert.ok(await green(transparent) > 200);
});
test('overlay text drops emojis and hashtags and is cut at a word', () => {
  assert.equal(cleanOverlayText('  Sabor 🍰 real #postres  ', 40), 'Sabor real');
  const cut = cleanOverlayText('Una frase demasiado larga para caber en el espacio reservado', 30);
  assert.ok(cut.length <= 30 && !cut.endsWith(' ') && 'Una frase demasiado larga para caber en el espacio reservado'.startsWith(cut));
  assert.equal(cleanOverlayText(undefined, 10), '');
});
