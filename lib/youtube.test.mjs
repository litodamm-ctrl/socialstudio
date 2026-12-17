import { test } from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { DatabaseSync } from 'node:sqlite';

// Resuelve "@/…" y los imports sin extensión como Next, y cambia el entorno por uno en memoria.
const runtime = { env: { INSTAGRAM_TOKEN_ENCRYPTION_KEY: Buffer.alloc(32, 7).toString('base64') } };
const realFetch = globalThis.fetch;
globalThis.__youtubeRuntime = runtime;
registerHooks({
  resolve(specifier, context, next) {
    if (specifier === '@/lib/runtime') return { url: 'data:text/javascript,export const env=globalThis.__youtubeRuntime.env;', shortCircuit: true };
    if (specifier.startsWith('@/')) return next(new URL(`../${specifier.slice(2)}.ts`, import.meta.url).href, context);
    if (/^\.\.?\//.test(specifier) && !/\.(?:ts|mjs|mts|js|json)$/.test(specifier)) return next(`${specifier}.ts`, context);
    return next(specifier, context);
  },
});
Object.assign(process.env, {
  GOOGLE_CLIENT_ID: 'client', GOOGLE_CLIENT_SECRET: 'secret', SITE_ORIGIN: 'https://app.test',
  INSTAGRAM_TOKEN_ENCRYPTION_KEY: runtime.env.INSTAGRAM_TOKEN_ENCRYPTION_KEY,
});

const policy = await import('./youtube-policy.ts');
const { ensureYouTube, YOUTUBE_SCOPES } = await import('./youtube.ts');
const { processDueYouTubePublications } = await import('./youtube-publisher.ts');
const { encryptInstagramToken } = await import('./meta.ts');
const jobs = await import('../app/api/youtube/jobs/route.ts');
const accounts = await import('../app/api/youtube/accounts/route.ts');
const connect = await import('../app/api/youtube/connect/route.ts');
const callback = await import('../app/api/youtube/callback/route.ts');

const MEDIA = '11111111-1111-1111-1111-111111111111';
const VIDEO = new Uint8Array(1000).map((_, index) => index % 251);
const SESSION = 'https://www.googleapis.com/upload/youtube/v3/videos?upload_id=abc';
const request = (method = 'GET', body, query = '', owner = 'owner') => new Request(`https://app.test/api/youtube${query}`, {
  method, headers: owner ? { 'oai-authenticated-user-id': owner } : {}, body: body === undefined ? undefined : JSON.stringify(body),
});
const soon = (minutes = 60) => new Date(Date.now() + minutes * 60_000).toISOString();
const common = { brandId: 'm', privacy: 'public', madeForKids: false, synthetic: false, consent: true };
const item = (extra = {}) => ({ postId: 'reel', title: 'Abanico pintado a mano', description: 'Texto del reel #manglar', scheduledAt: soon(), ...extra });

async function fixture(t, { connected = true } = {}) {
  const sql = new DatabaseSync(':memory:');
  const db = {
    prepare(query) {
      let args = [];
      return {
        bind(...values) { args = values; return this; },
        async all() { return { results: sql.prepare(query).all(...args) }; },
        async first() { return sql.prepare(query).get(...args) ?? null; },
        async run() { return { meta: { changes: Number(sql.prepare(query).run(...args).changes) } }; },
      };
    },
    async batch(items) { const out = []; for (const statement of items) out.push(await statement.run()); return out; },
  };
  const object = { customMetadata: { ownerId: 'owner' }, httpMetadata: { contentType: 'video/mp4' }, arrayBuffer: async () => VIDEO.slice().buffer };
  runtime.env.DB = db;
  runtime.env.BUCKET = { head: async key => key === `media/${MEDIA}` ? object : null, get: async key => key === `media/${MEDIA}` ? object : null };
  await ensureYouTube(db);
  sql.exec(`CREATE TABLE brand_registry (id TEXT, owner_id TEXT, name TEXT, active INTEGER);
    CREATE TABLE posts (id TEXT, owner_id TEXT, brand TEXT, media_url TEXT, media_type TEXT);
    INSERT INTO brand_registry VALUES ('m', 'owner', 'Manglar', 1), ('b', 'owner', 'Bahía Pádel', 1);
    INSERT INTO posts VALUES ('reel', 'owner', 'Manglar', '/api/media/${MEDIA}', 'Reel'), ('foto', 'owner', 'Manglar', '/api/media/${MEDIA}', 'Imagen'), ('ajeno', 'owner', 'Bahía Pádel', '/api/media/${MEDIA}', 'Reel');`);
  if (connected) sql.prepare('INSERT INTO youtube_accounts (id, owner_id, brand_id, channel_id, title, encrypted_access, encrypted_refresh, access_expires, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .run('a', 'owner', 'm', 'UC1', 'Manglar', await encryptInstagramToken('access'), await encryptInstagramToken('refresh'), Date.now() + 3_600_000, 0);
  const calls = [];
  const state = { start: () => new Response(null, { status: 200, headers: { location: SESSION } }), put: () => Response.json({ id: 'vid1' }, { status: 201 }), check: () => new Response(null, { status: 308 }),
    video: () => ({ uploadStatus: 'processed', privacyStatus: 'public' }), token: () => Response.json({ access_token: 'new', expires_in: 3600 }), channels: () => [{ id: 'UC9', snippet: { title: 'Canal nuevo' } }], revoke: () => new Response(null, { status: 200 }) };
  globalThis.fetch = async (url, options = {}) => {
    const target = String(url);
    const headers = new Headers(options.headers);
    if (target === SESSION) {
      const range = headers.get('content-range') ?? '';
      if (range.startsWith('bytes */')) { calls.push('check'); return state.check(); }
      const body = new Uint8Array(await options.body.arrayBuffer());
      calls.push(`put ${range || 'todo'} ${body.length}`);
      return state.put(body);
    }
    if (target.includes('/upload/youtube/v3/videos')) { calls.push('start'); state.resource = JSON.parse(options.body); state.bearer = headers.get('authorization'); return state.start(); }
    if (target.includes('youtube/v3/videos')) { calls.push('status'); const status = state.video(); return Response.json({ items: status ? [{ status }] : [] }); }
    if (target.includes('youtube/v3/channels')) return Response.json({ items: state.channels() });
    if (target.includes('/token')) { calls.push('token'); return state.token(); }
    if (target.includes('/revoke')) { calls.push('revoke'); return state.revoke(); }
    throw new Error(`Petición inesperada: ${target}`);
  };
  t.after(() => { globalThis.fetch = realFetch; sql.close(); });
  const job = () => sql.prepare('SELECT * FROM youtube_jobs').get();
  return { sql, db, calls, state, job, tick: () => processDueYouTubePublications(db),
    due: () => sql.exec("UPDATE youtube_jobs SET scheduled_at = '" + soon(-5) + "', lease_until = 0"), free: () => sql.exec('UPDATE youtube_jobs SET lease_until = 0') };
}
async function scheduled(t) {
  const f = await fixture(t);
  assert.equal((await jobs.POST(request('POST', { ...common, items: [item()] }))).status, 201);
  return f;
}

test('suggests clean titles, descriptions and dates', () => {
  assert.equal(policy.suggestTitle('Un abanico que cuenta historias. Hecho en Cartagena 🌿\n#manglar #cartagena', 'Manglar'), 'Un abanico que cuenta historias');
  assert.equal(policy.suggestTitle('#solo #etiquetas\n\nAhora sí <el> texto', 'Manglar'), 'Ahora sí el texto');
  assert.equal(policy.suggestTitle('🌿🌿', 'Manglar'), 'Manglar');
  const long = policy.suggestTitle('palabra '.repeat(40), 'Manglar');
  assert.ok(long.length <= 100 && long.endsWith('palabra…'));
  const now = Date.parse('2026-12-17T06:00:00Z'); // 1:00 a. m. en Bogotá
  assert.equal(policy.suggestDate('2026-12-18T23:00:00Z', [], now), '2026-12-18T18:00');
  assert.equal(policy.suggestDate(null, [], now), '2026-12-17T18:00');
  assert.equal(policy.suggestDate('2026-12-01T23:00:00Z', ['2026-12-17T18:00', '2026-12-18T09:00'], now), '2026-12-19T18:00');
  assert.equal(policy.fromBogotaInput('2026-12-18T18:00'), '2026-12-18T23:00:00.000Z');
  assert.equal(policy.notShortReason({ width: 1080, height: 1920, duration: 30 }), '');
  assert.match(policy.notShortReason({ width: 1920, height: 1080, duration: 30 }), /horizontal/);
  assert.match(policy.notShortReason({ width: 1080, height: 1080, duration: 181 }), /3 minutos/);
});

test('validates what YouTube would reject', () => {
  const base = { ...item(), privacy: 'public', madeForKids: false };
  assert.equal(policy.validateYouTubePost(base).synthetic, false);
  for (const [change, message] of [[{ title: '' }, /título/], [{ title: 'a'.repeat(101) }, /100/], [{ title: 'a <b>' }, /signos/], [{ description: 'ñ'.repeat(2600) }, /larga/],
    [{ privacy: 'todos' }, /quién/], [{ madeForKids: undefined }, /niños/], [{ scheduledAt: soon(-10) }, /futura/], [{ scheduledAt: soon(60 * 24 * 91) }, /90 días/]]) {
    assert.throws(() => policy.validateYouTubePost({ ...base, ...change }), message);
  }
});

test('schedules several reels, reports each error and never duplicates one', async t => {
  const f = await fixture(t);
  const response = await jobs.POST(request('POST', { ...common, items: [item(), item({ postId: 'foto' }), item({ postId: 'ajeno' }), item({ title: '' })] }));
  assert.equal(response.status, 201);
  const { results } = await response.json();
  assert.equal(results[0].error, undefined);
  assert.match(results[1].error, /video disponible/);
  assert.match(results[2].error, /video disponible/);
  assert.match(results[3].error, /título/);
  assert.match((await (await jobs.POST(request('POST', { ...common, items: [item()] }))).json()).results[0].error, /ya está programado/);
  assert.equal((await jobs.POST(request('POST', { ...common, consent: false, items: [item()] }))).status, 400);
  assert.equal((await jobs.POST(request('POST', { ...common, brandId: 'b', items: [item({ postId: 'ajeno' })] }))).status, 409);
  const { jobs: list } = await (await jobs.GET(request())).json();
  assert.equal(list.length, 1);
  assert.equal((await jobs.DELETE(request('DELETE', { id: list[0].id }, '', 'other'))).status, 409);
  assert.equal((await jobs.DELETE(request('DELETE', { id: list[0].id }))).status, 200);
  f.due();
  await f.tick();
  assert.deepEqual(f.calls, []);
  assert.equal((await jobs.POST(request('POST', { ...common, items: [item()] }))).status, 201);
});

test('publishes at the scheduled time with the chosen settings and confirms it', async t => {
  const f = await scheduled(t);
  await f.tick();
  assert.deepEqual(f.calls, []);
  f.due();
  await f.tick();
  assert.deepEqual(f.calls, ['start', 'put todo 1000']);
  assert.equal(f.state.bearer, 'Bearer access');
  assert.deepEqual(f.state.resource.status, { privacyStatus: 'public', selfDeclaredMadeForKids: false, containsSyntheticMedia: false, embeddable: true });
  assert.equal(f.job().status, 'processing');
  f.free();
  await f.tick();
  assert.equal(f.job().status, 'published');
  assert.equal(f.job().video_id, 'vid1');
  assert.equal(f.job().error, null);
  await f.tick();
  assert.equal(f.calls.filter(call => call === 'start').length, 1);
});

test('simultaneous runs upload only once', async t => {
  const f = await scheduled(t);
  f.due();
  await Promise.all([f.tick(), f.tick(), f.tick()]);
  assert.deepEqual(f.calls, ['start', 'put todo 1000']);
});

test('a lost connection resumes the same upload instead of starting another', async t => {
  const f = await scheduled(t);
  f.due();
  f.state.put = () => { throw new Error('corte de red'); };
  await f.tick();
  assert.equal(f.job().status, 'uploading');
  assert.ok(!f.job().upload_url.includes('googleapis'), 'la sesión se guarda cifrada');
  f.free();
  f.state.check = () => new Response(null, { status: 308, headers: { range: 'bytes=0-399' } });
  let rest;
  f.state.put = body => { rest = body; return Response.json({ id: 'vid2' }, { status: 201 }); };
  await f.tick();
  assert.deepEqual(f.calls, ['start', 'put todo 1000', 'check', 'put bytes 400-999/1000 600']);
  assert.deepEqual(rest, VIDEO.slice(400));
  assert.equal(f.job().status, 'processing');
});

test('if the video had arrived but the answer was lost, it is not uploaded again', async t => {
  const f = await scheduled(t);
  f.due();
  f.state.put = () => { throw new Error('corte de red'); };
  await f.tick();
  f.free();
  f.state.check = () => Response.json({ id: 'vid3' });
  await f.tick();
  assert.deepEqual(f.calls, ['start', 'put todo 1000', 'check']);
  assert.equal(f.job().video_id, 'vid3');
});

test('permanent rejections stop, temporary failures stop after six attempts', async t => {
  const f = await scheduled(t);
  f.due();
  f.state.start = () => Response.json({ error: { errors: [{ reason: 'quotaExceeded' }] } }, { status: 403 });
  await f.tick();
  assert.equal(f.job().status, 'failed');
  assert.match(f.job().error, /cupo diario/);
  await jobs.POST(request('POST', { ...common, items: [item()] }));
  f.due();
  f.state.start = () => new Response('caído', { status: 503 });
  for (let attempt = 0; attempt < 8; attempt++) { await f.tick(); f.free(); }
  assert.equal(f.job().status, 'failed');
  assert.equal(f.calls.filter(call => call === 'start').length, 7);
  await jobs.POST(request('POST', { ...common, items: [item()] }));
  f.due();
  f.state.start = () => new Response(null, { status: 200, headers: { location: SESSION } });
  f.state.put = () => new Response('caído', { status: 503 });
  for (let attempt = 0; attempt < 8; attempt++) { await f.tick(); f.free(); }
  assert.equal(f.job().status, 'uncertain');
});

test('reports videos YouTube rejects or leaves private', async t => {
  const f = await scheduled(t);
  f.due();
  f.state.video = () => ({ uploadStatus: 'uploaded', privacyStatus: 'public' });
  await f.tick(); f.free(); await f.tick();
  assert.equal(f.job().status, 'processing');
  f.state.video = () => ({ uploadStatus: 'rejected', rejectionReason: 'copyright' });
  f.free(); await f.tick();
  assert.equal(f.job().status, 'failed');
  assert.match(f.job().error, /derechos de autor/);
  await jobs.POST(request('POST', { ...common, items: [item()] }));
  f.due();
  f.state.video = () => ({ uploadStatus: 'processed', privacyStatus: 'private' });
  await f.tick(); f.free(); await f.tick();
  assert.equal(f.job().status, 'published');
  assert.match(f.job().error, /privado/);
});

test('cancelled, changed, stale or disconnected pieces are never sent', async t => {
  for (const change of ["UPDATE youtube_jobs SET status = 'cancelled'", "UPDATE posts SET media_url = '/api/media/otro'", "DELETE FROM posts", "UPDATE brand_registry SET active = 0", "DELETE FROM youtube_accounts",
    "UPDATE youtube_jobs SET scheduled_at = '2020-01-01T00:00:00.000Z'"]) {
    const f = await scheduled(t);
    f.due();
    f.sql.exec(change);
    await f.tick();
    assert.deepEqual(f.calls, [], change);
    assert.ok(['cancelled', 'failed'].includes(f.job().status), change);
  }
});

test('renews expired access and asks to reconnect when Google revoked it', async t => {
  const f = await scheduled(t);
  f.sql.exec('UPDATE youtube_accounts SET access_expires = 0');
  f.due();
  await f.tick();
  assert.equal(f.calls[0], 'token');
  assert.equal(f.state.bearer, 'Bearer new');
  const g = await scheduled(t);
  g.sql.exec('UPDATE youtube_accounts SET access_expires = 0');
  g.state.token = () => Response.json({ error: 'invalid_grant' }, { status: 400 });
  g.due();
  await g.tick();
  assert.equal(g.job().status, 'failed');
  assert.match(g.job().error, /Reconecta/);
});

test('connects one channel per brand and cleans up on disconnect', async t => {
  const f = await fixture(t);
  const start = async brandId => { const response = await connect.GET(request('GET', undefined, `/connect?brandId=${brandId}`)); return new URL(response.headers.get('location')); };
  const finish = async (query, owner) => new URL((await callback.GET(request('GET', undefined, `/callback?${query}`, owner))).headers.get('location')).searchParams.get('youtube');
  const url = await start('b');
  assert.equal(url.host, 'accounts.google.com');
  assert.equal(url.searchParams.get('redirect_uri'), 'https://app.test/api/youtube/callback');
  assert.equal(url.searchParams.get('access_type'), 'offline');
  f.state.token = () => Response.json({ access_token: 'x', refresh_token: 'r', expires_in: 3600, scope: YOUTUBE_SCOPES[0] });
  assert.equal(await finish(`state=${url.searchParams.get('state')}&code=1`), 'missing_scope');
  assert.equal(await finish(`state=${url.searchParams.get('state')}&code=1`), 'invalid_state', 'cada enlace sirve una vez');
  f.state.token = () => Response.json({ access_token: 'x', refresh_token: 'r', expires_in: 3600, scope: YOUTUBE_SCOPES.join(' ') });
  f.state.channels = () => [{ id: 'UC1', snippet: { title: 'Manglar' } }];
  assert.equal(await finish(`state=${(await start('b')).searchParams.get('state')}&code=1`), 'channel_taken');
  f.state.channels = () => [];
  assert.equal(await finish(`state=${(await start('b')).searchParams.get('state')}&code=1`), 'no_channel');
  f.state.channels = () => [{ id: 'UC9', snippet: { title: 'Bahía Pádel' } }];
  assert.equal(await finish(`state=${(await start('b')).searchParams.get('state')}&code=1`, 'other'), 'invalid_state');
  assert.equal(await finish(`state=${(await start('b')).searchParams.get('state')}&code=1`), 'connected');
  const { accounts: list } = await (await accounts.GET(request())).json();
  assert.deepEqual(list.map(row => row.title).sort(), ['Bahía Pádel', 'Manglar']);
  assert.ok(!JSON.stringify(list).includes('encrypted'));
  await jobs.POST(request('POST', { ...common, items: [item()] }));
  f.state.revoke = () => new Response(null, { status: 500 });
  assert.equal((await accounts.DELETE(request('DELETE', { brandId: 'm' }))).status, 502);
  f.state.revoke = () => new Response(null, { status: 200 });
  assert.equal((await accounts.DELETE(request('DELETE', { brandId: 'm' }))).status, 200);
  assert.equal(f.sql.prepare("SELECT COUNT(*) AS n FROM youtube_accounts WHERE brand_id = 'm'").get().n, 0);
  assert.equal(f.job().status, 'cancelled');
});
