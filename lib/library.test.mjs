import { test } from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { DatabaseSync } from 'node:sqlite';
import sharp from 'sharp';

// Resuelve "@/…" y los imports sin extensión como Next, y cambia el entorno por uno en memoria.
const runtime = { env: {}, createR2PresignedUrl: async (_method, key) => `https://r2.test/${key}` };
globalThis.__libraryRuntime = runtime;
registerHooks({
  resolve(specifier, context, next) {
    if (specifier === '@/lib/runtime') return { url: 'data:text/javascript,export const env=globalThis.__libraryRuntime.env;export const createR2PresignedUrl=globalThis.__libraryRuntime.createR2PresignedUrl;', shortCircuit: true };
    if (specifier.startsWith('@/')) return next(new URL(`../${specifier.slice(2)}.ts`, import.meta.url).href, context);
    if (/^\.\.?\//.test(specifier) && !/\.(?:ts|mjs|mts|js|json)$/.test(specifier)) return next(`${specifier}.ts`, context);
    return next(specifier, context);
  },
});

const library = await import('./library.ts');
const { assetForPost, assetThumbnail } = await import('./library-media.ts');
const { referenceKey } = await import('./reference-usage.ts');
const { ensureBrandRegistry } = await import('./brands.ts');
const list = await import('../app/api/library/route.ts');
const item = await import('../app/api/brands/[id]/assets/[assetId]/route.ts');
const use = await import('../app/api/brands/[id]/assets/[assetId]/use/route.ts');

const jpeg = (width, height, background = '#bc7050') => sharp({ create: { width, height, channels: 3, background } }).jpeg().toBuffer();
const size = async bytes => { const { width, height, format } = await sharp(bytes).metadata(); return { width, height, format }; };
const request = (method = 'GET', body, query = '', owner = 'owner') => new Request(`https://app.test/api${query}`, {
  method, headers: owner ? { 'oai-authenticated-user-id': owner } : {}, body: body === undefined ? undefined : JSON.stringify(body),
});
const at = (id, assetId) => ({ params: Promise.resolve({ id, assetId }) });

async function fixture() {
  const sql = new DatabaseSync(':memory:');
  const db = { prepare(query) {
    let args = [];
    return {
      bind(...values) { args = values; return this; },
      async all() { return { results: sql.prepare(query).all(...args) }; },
      async first() { return sql.prepare(query).get(...args) ?? null; },
      async run() { return { meta: { changes: Number(sql.prepare(query).run(...args).changes) } }; },
    };
  } };
  const objects = new Map();
  const bucket = {
    reads: [],
    async get(key) { bucket.reads.push(key); const value = objects.get(key); return value ? { arrayBuffer: async () => value.bytes, customMetadata: value.customMetadata } : null; },
    async put(key, bytes, options) { objects.set(key, { bytes, ...options }); },
    async delete(key) { objects.delete(key); },
  };
  runtime.env.DB = db;
  runtime.env.BUCKET = bucket;
  await ensureBrandRegistry(db);
  const brand = (id, name, owner = 'owner', active = 1, urls = []) => sql.prepare('INSERT INTO brand_registry (id, owner_id, name, active, website_urls, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 0, 0)').run(id, owner, name, active, JSON.stringify(urls));
  brand('padel', 'Pádel de prueba', 'owner', 1, ['https://padel.example.com/']);
  brand('old', 'Archivada', 'owner', 0);
  brand('other', 'Ajena', 'other');
  const asset = (id, brandId, name, contentType, bytes, owner = 'owner', createdAt = 1) => {
    const key = `brand-assets/${owner}/${brandId}/${id}`;
    sql.prepare('INSERT INTO brand_assets (id, owner_id, brand_id, name, content_type, object_key, file_size, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run(id, owner, brandId, name, contentType, key, bytes.length, createdAt);
    objects.set(key, { bytes });
    return key;
  };
  return { sql, objects, bucket, asset };
}

test('classifies files and explains which ones the agent ignores', () => {
  assert.equal(library.assetKind({ name: 'cancha.jpg', contentType: 'image/jpeg' }), 'photo');
  assert.equal(library.assetKind({ name: 'Logo blanco.png', contentType: 'image/png' }), 'logo');
  assert.equal(library.assetKind({ name: 'logo.pdf', contentType: 'application/pdf' }), 'document');
  const padel = { name: 'Bahía Pádel', websiteUrls: ['https://bahiapadel.com/'] };
  assert.equal(library.ignoredByAgent({ name: 'cancha.jpg', sourceUrl: '' }, padel), true);
  assert.equal(library.ignoredByAgent({ name: 'cancha.jpg', sourceUrl: 'https://otra.com/' }, padel), true);
  assert.equal(library.ignoredByAgent({ name: 'cancha.jpg', sourceUrl: 'https://bahiapadel.com/' }, padel), false);
  assert.equal(library.ignoredByAgent({ name: 'logo.png', sourceUrl: '' }, padel), false);
  assert.equal(library.ignoredByAgent({ name: 'cancha.jpg', sourceUrl: '' }, { ...padel, websiteUrls: [] }), false);
  for (const name of ['D’Neyla', 'Manglar']) assert.equal(library.ignoredByAgent({ name: 'foto.jpg', sourceUrl: '' }, { name, websiteUrls: ['https://x.com/'] }), false);
  assert.equal(library.matchesSearch('Cañón de atardecer.JPG', 'canon ATAR'), true);
  assert.equal(library.matchesSearch('Cancha 2.jpg', 'cancha 3'), false);
  assert.equal(library.projectLabel('https://www.bahiapadel.com/'), 'bahiapadel.com');
});

test('feed photos always fit the Instagram range and keep the subject', async () => {
  const cases = [
    [1000, 1000, 'none'], [1080, 1350, 'none'], [4000, 2200, 'none'],
    [3000, 4000, 'cropped'], [777, 1033, 'cropped'], [2000, 1000, 'cropped'],
    [1080, 1920, 'framed'], [4000, 1000, 'framed'],
  ];
  for (const [width, height, adjustment] of cases) {
    const result = await assetForPost(await jpeg(width, height), 'Imagen');
    const meta = await size(result.bytes);
    assert.equal(result.adjustment, adjustment, `${width}x${height}`);
    assert.equal(meta.format, 'jpeg');
    assert.ok(meta.width / meta.height >= 0.8 && meta.width / meta.height <= 1.91, `${width}x${height} -> ${meta.width}x${meta.height}`);
    assert.ok(meta.width <= 1440 && meta.width >= 320);
  }
});

test('stories are 9:16, transparency becomes white and camera rotation is applied', async () => {
  const story = await assetForPost(await jpeg(1200, 900), 'Historia');
  assert.deepEqual(await size(story.bytes), { width: 1080, height: 1920, format: 'jpeg' });
  assert.equal(story.adjustment, 'framed');
  assert.equal((await assetForPost(await jpeg(1080, 1920), 'Historia')).adjustment, 'none');
  const clear = await sharp({ create: { width: 400, height: 400, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } }).png().toBuffer();
  const [pixel] = await sharp((await assetForPost(clear, 'Imagen')).bytes).raw().toBuffer();
  assert.ok(pixel > 250);
  const turned = await sharp(await jpeg(1200, 900)).withMetadata({ orientation: 6 }).jpeg().toBuffer();
  const thumb = await size(await assetThumbnail(turned));
  assert.deepEqual(thumb, { width: 360, height: 480, format: 'webp' });
});

test('lists only the owner’s active brands and adds how often the agent used each photo', async () => {
  const { sql, asset } = await fixture();
  const key = asset('a1', 'padel', 'cancha.jpg', 'image/jpeg', await jpeg(10, 10), 'owner', 5);
  asset('a2', 'padel', 'bar.jpg', 'image/jpeg', await jpeg(10, 10), 'owner', 9);
  asset('a3', 'old', 'vieja.jpg', 'image/jpeg', await jpeg(10, 10));
  asset('a4', 'other', 'ajena.jpg', 'image/jpeg', await jpeg(10, 10), 'other');
  let { assets } = await (await list.GET(request())).json();
  assert.deepEqual(assets.map(row => [row.id, row.uses, row.lastUsed]), [['a2', 0, null], ['a1', 0, null]]);
  assert.ok(!('objectKey' in assets[0]));
  sql.exec('CREATE TABLE brand_reference_usage (owner_id TEXT, brand TEXT, source_key TEXT, uses INTEGER, last_used INTEGER)');
  for (const [format, uses, last] of [['feed', 2, 100], ['story', 1, 300]]) sql.prepare('INSERT INTO brand_reference_usage VALUES (?, ?, ?, ?, ?)').run('owner', 'Pádel de prueba', referenceKey(`${format}:asset:${key}`), uses, last);
  ({ assets } = await (await list.GET(request())).json());
  assert.deepEqual(assets.map(row => [row.id, row.uses, row.lastUsed]), [['a2', 0, null], ['a1', 3, 300]]);
  assert.equal((await list.GET(request('GET', undefined, '', null))).status, 401);
});

test('thumbnails are generated once, opened originals redirect and deletion clears both', async () => {
  const { objects, bucket, asset, sql } = await fixture();
  const key = asset('a1', 'padel', 'cancha.jpg', 'image/jpeg', await jpeg(2000, 1000));
  asset('d1', 'padel', 'brochure.pdf', 'application/pdf', Buffer.from('%PDF'));
  asset('x1', 'padel', 'rota.jpg', 'image/jpeg', Buffer.from('no es una imagen'));
  const first = await item.GET(request('GET', undefined, '?thumb=1'), at('padel', 'a1'));
  assert.equal(first.headers.get('content-type'), 'image/webp');
  assert.match(first.headers.get('cache-control'), /private.*immutable/);
  assert.deepEqual(await size(Buffer.from(await first.arrayBuffer())), { width: 480, height: 240, format: 'webp' });
  bucket.reads.length = 0;
  assert.equal((await item.GET(request('GET', undefined, '?thumb=1'), at('padel', 'a1'))).status, 200);
  assert.deepEqual(bucket.reads, ['brand-thumbs/owner/padel/a1.webp']);
  const open = await item.GET(request(), at('padel', 'a1'));
  assert.equal(open.status, 302);
  assert.equal(open.headers.get('location'), `https://r2.test/${key}`);
  assert.equal((await item.GET(request('GET', undefined, '?thumb=1'), at('padel', 'd1'))).status, 415);
  assert.equal((await item.GET(request('GET', undefined, '?thumb=1'), at('padel', 'x1'))).status, 422);
  assert.equal((await item.GET(request('GET', undefined, '?thumb=1', 'other'), at('padel', 'a1'))).status, 404);
  assert.equal((await item.DELETE(request('DELETE'), at('padel', 'a1'))).status, 200);
  assert.ok(!objects.has(key) && !objects.has('brand-thumbs/owner/padel/a1.webp'));
  assert.equal(sql.prepare("SELECT COUNT(*) AS n FROM brand_assets WHERE id = 'a1'").get().n, 0);
});

test('a photo becomes publication media of the same owner; other files and owners are refused', async () => {
  const { objects, asset } = await fixture();
  asset('a1', 'padel', 'cancha.webp', 'image/webp', await sharp(await jpeg(900, 1600)).webp().toBuffer());
  asset('d1', 'padel', 'brochure.pdf', 'application/pdf', Buffer.from('%PDF'));
  asset('x1', 'padel', 'rota.jpg', 'image/jpeg', Buffer.from('no es una imagen'));
  const response = await use.POST(request('POST', { format: 'Imagen' }), at('padel', 'a1'));
  assert.equal(response.status, 201);
  const result = await response.json();
  assert.match(result.mediaUrl, /^\/api\/media\/[0-9a-f-]{36}$/);
  assert.equal(result.adjustment, 'framed');
  const saved = objects.get(result.mediaUrl.slice('/api/'.length));
  assert.equal(saved.httpMetadata.contentType, 'image/jpeg');
  assert.equal(saved.customMetadata.ownerId, 'owner');
  assert.equal((await use.POST(request('POST', { format: 'Reel' }), at('padel', 'a1'))).status, 400);
  assert.equal((await use.POST(request('POST', { format: 'Imagen' }), at('padel', 'd1'))).status, 415);
  assert.equal((await use.POST(request('POST', { format: 'Imagen' }), at('padel', 'x1'))).status, 422);
  assert.equal((await use.POST(request('POST', { format: 'Imagen' }, '', 'other'), at('padel', 'a1'))).status, 404);
});

test('a file can only move to a project registered in its brand', async () => {
  const { sql, asset } = await fixture();
  asset('a1', 'padel', 'cancha.jpg', 'image/jpeg', await jpeg(10, 10));
  const source = () => sql.prepare("SELECT source_url FROM brand_assets WHERE id = 'a1'").get().source_url;
  assert.equal((await item.PATCH(request('PATCH', { sourceUrl: 'https://padel.example.com/' }), at('padel', 'a1'))).status, 200);
  assert.equal(source(), 'https://padel.example.com/');
  assert.equal((await item.PATCH(request('PATCH', { sourceUrl: 'https://ajena.com/' }), at('padel', 'a1'))).status, 400);
  assert.equal((await item.PATCH(request('PATCH', { sourceUrl: '' }, '', 'other'), at('padel', 'a1'))).status, 404);
  assert.equal(source(), 'https://padel.example.com/');
  assert.equal((await item.PATCH(request('PATCH', { sourceUrl: '' }), at('padel', 'a1'))).status, 200);
  assert.equal(source(), '');
  assert.equal((await item.PATCH(request('PATCH', { sourceUrl: '' }), at('padel', 'zz'))).status, 404);
});
