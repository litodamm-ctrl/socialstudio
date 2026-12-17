import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { stripTypeScriptTypes } from 'node:module';
import { DatabaseSync } from 'node:sqlite';

const source = (await Promise.all(['autopilot.ts', 'autopilot-recovery.ts', 'supervisor-tools.ts', 'supervisor.ts'].map(file => readFile(new URL(file, import.meta.url), 'utf8')))).join('\n').replace(/^import .*;\n/gm, '');
const module = await import('data:text/javascript;base64,' + Buffer.from(stripTypeScriptTypes(source)).toString('base64'));

const NOW = Date.parse('2026-12-07T20:00:00Z'); // 3:00 p. m. en Bogotá
const DAY = 86_400_000;
const at = (date, time) => new Date(`${date}T${time}:00-05:00`).toISOString();
const dates = (from, to) => { const out = []; for (let d = Date.parse(`${from}T00:00:00Z`); d <= Date.parse(`${to}T00:00:00Z`); d += DAY) out.push(new Date(d).toISOString().slice(0, 10)); return out; };

function database({ withOptionalTables = true } = {}) {
  const sql = new DatabaseSync(':memory:');
  sql.exec(`CREATE TABLE brand_registry (id TEXT, owner_id TEXT, name TEXT, color TEXT DEFAULT '#557b66', initials TEXT DEFAULT '', active INTEGER DEFAULT 1,
      brand_essence TEXT DEFAULT '', auto_schedule INTEGER DEFAULT 0, auto_stories INTEGER DEFAULT 1, posting_days TEXT DEFAULT '[0,1,2,3,4,5,6]',
      preferred_time TEXT DEFAULT '18:00', story_time TEXT DEFAULT '09:00');
    CREATE TABLE instagram_accounts (brand TEXT, owner_id TEXT, username TEXT, token_expires_at INTEGER);
    CREATE TABLE autopilot_cycles (brand_id TEXT, owner_id TEXT, start_date TEXT, end_date TEXT);
    CREATE TABLE autopilot_slots (brand_id TEXT, owner_id TEXT, local_date TEXT, media_type TEXT, status TEXT, attempts INTEGER DEFAULT 0, last_error TEXT, updated_at INTEGER DEFAULT 0);
    CREATE TABLE autopilot_worker (id TEXT, lease_until INTEGER);
    CREATE TABLE posts (id TEXT, owner_id TEXT, brand TEXT, media_type TEXT, scheduled_at TEXT, status TEXT);
    CREATE TABLE instagram_publish_jobs (post_id TEXT, owner_id TEXT, status TEXT, facebook_status TEXT DEFAULT 'skipped', last_error TEXT, facebook_error TEXT, updated_at INTEGER);`);
  if (withOptionalTables) sql.exec(`CREATE TABLE facebook_accounts (brand TEXT, owner_id TEXT, page_name TEXT);
    CREATE TABLE tiktok_accounts (brand_id TEXT, owner_id TEXT, nickname TEXT, active INTEGER);
    CREATE TABLE tiktok_jobs (brand_id TEXT, owner_id TEXT, status TEXT, updated_at INTEGER);
    CREATE TABLE youtube_accounts (brand_id TEXT, owner_id TEXT, title TEXT, active INTEGER);
    CREATE TABLE youtube_jobs (brand_id TEXT, owner_id TEXT, status TEXT, updated_at INTEGER);
    CREATE TABLE calendar_refresh (brand_id TEXT, owner_id TEXT, status TEXT);`);
  const db = {
    prepare(query) {
      const statement = sql.prepare(query);
      let args = [];
      return { bind(...values) { args = values; return this; }, async all() { return { results: statement.all(...args) }; }, async first() { return statement.get(...args) ?? null; }, async run() { return statement.run(...args); } };
    },
  };
  return { sql, db };
}

function seed(sql) {
  const insert = (table, row) => sql.prepare(`INSERT INTO ${table} (${Object.keys(row).join(',')}) VALUES (${Object.keys(row).map(() => '?').join(',')})`).run(...Object.values(row));
  insert('brand_registry', { id: 'a', owner_id: 'owner', name: 'Alfa', brand_essence: 'Repostería artesanal del Centro Histórico', auto_schedule: 1 });
  insert('brand_registry', { id: 'b', owner_id: 'owner', name: 'Beta', brand_essence: 'Lotes campestres en el norte de Cartagena', auto_schedule: 1 });
  insert('brand_registry', { id: 'c', owner_id: 'owner', name: 'Gama', brand_essence: 'corta', auto_schedule: 0 });
  insert('brand_registry', { id: 'x', owner_id: 'other', name: 'Ajena', brand_essence: 'Marca de otro usuario que no debe aparecer', auto_schedule: 1 });
  insert('brand_registry', { id: 'z', owner_id: 'owner', name: 'Archivada', active: 0 });
  insert('instagram_accounts', { brand: 'Alfa', owner_id: 'owner', username: 'alfa.ctg', token_expires_at: NOW + 3 * DAY });
  try { insert('facebook_accounts', { brand: 'Alfa', owner_id: 'owner', page_name: 'Alfa Página' }); } catch { /* tabla opcional ausente */ }
  insert('autopilot_cycles', { brand_id: 'a', owner_id: 'owner', start_date: '2026-11-11', end_date: '2027-01-05' });
  // Alfa: feed generado hasta el 20, historias hasta el 15, una historia con error de créditos y una pieza pendiente.
  for (const date of dates('2026-12-08', '2026-12-20')) {
    insert('autopilot_slots', { brand_id: 'a', owner_id: 'owner', local_date: date, media_type: 'Imagen', status: 'completed', updated_at: NOW - DAY });
    insert('posts', { id: `f${date}`, owner_id: 'owner', brand: 'Alfa', media_type: 'Imagen', scheduled_at: at(date, '18:00'), status: 'scheduled' });
  }
  for (const date of dates('2026-12-08', '2026-12-15')) {
    insert('autopilot_slots', { brand_id: 'a', owner_id: 'owner', local_date: date, media_type: 'Historia', status: 'completed', updated_at: NOW - 2 * DAY });
    if (date !== '2026-12-10') insert('posts', { id: `s${date}`, owner_id: 'owner', brand: 'Alfa', media_type: 'Historia', scheduled_at: at(date, '09:00'), status: 'scheduled' });
  }
  insert('autopilot_slots', { brand_id: 'a', owner_id: 'owner', local_date: '2026-12-16', media_type: 'Historia', status: 'failed', attempts: 2, last_error: 'La cuenta de OpenAI API no tiene créditos disponibles.' });
  insert('autopilot_slots', { brand_id: 'a', owner_id: 'owner', local_date: '2026-12-21', media_type: 'Imagen', status: 'pending' });
  insert('autopilot_slots', { brand_id: 'a', owner_id: 'owner', local_date: '2026-12-01', media_type: 'Imagen', status: 'failed', last_error: 'viejo' });
  // Hoy a la 1 p. m. debió publicarse y no tiene trabajo terminado.
  insert('posts', { id: 'late', owner_id: 'owner', brand: 'Alfa', media_type: 'Imagen', scheduled_at: at('2026-12-07', '13:00'), status: 'scheduled' });
  insert('posts', { id: 'pub', owner_id: 'owner', brand: 'Alfa', media_type: 'Imagen', scheduled_at: at('2026-12-06', '18:00'), status: 'scheduled' });
  insert('posts', { id: 'bad', owner_id: 'owner', brand: 'Alfa', media_type: 'Historia', scheduled_at: at('2026-12-06', '09:00'), status: 'scheduled' });
  insert('posts', { id: 'draft', owner_id: 'owner', brand: 'Gama', media_type: 'Imagen', scheduled_at: null, status: 'draft' });
  insert('instagram_publish_jobs', { post_id: 'pub', owner_id: 'owner', status: 'published', updated_at: NOW - DAY });
  insert('instagram_publish_jobs', { post_id: 'bad', owner_id: 'owner', status: 'failed', last_error: 'Media upload failed', facebook_status: 'failed', facebook_error: 'Page token expired', updated_at: NOW - DAY });
  insert('autopilot_worker', { id: 'generation', lease_until: NOW + 60_000 });
  insert('autopilot_worker', { id: 'generation:old', lease_until: NOW - 60_000 });
}

test('reports production, calendar gaps and publishing for every active brand of the owner', async () => {
  const { sql, db } = database();
  seed(sql);
  const snapshot = await module.collectProductionSnapshot(db, 'owner', NOW);
  assert.equal(snapshot.today, '2026-12-07');
  assert.deepEqual(snapshot.brands.map(brand => brand.name), ['Alfa', 'Beta', 'Gama']);

  const alfa = snapshot.brands[0];
  assert.equal(alfa.autopilot.running, true);
  assert.equal(alfa.autopilot.cycleEnd, '2027-01-05');
  assert.deepEqual(alfa.accounts, { instagram: 'alfa.ctg', instagramExpiresAt: new Date(NOW + 3 * DAY).toISOString(), facebook: 'Alfa Página', tiktok: null, youtube: null });
  assert.equal(alfa.production.feedReadyThrough, '2026-12-20');
  assert.equal(alfa.production.storiesReadyThrough, '2026-12-15');
  assert.equal(alfa.production.failed, 1, 'past failures are not counted');
  assert.equal(alfa.production.pending, 1);
  assert.equal(alfa.production.nextPending, '2026-12-21');
  assert.deepEqual(alfa.production.failures.map(item => [item.date, item.format]), [['2026-12-16', 'Historia']]);
  assert.equal(alfa.calendar.feedNext7, 6, 'the 14th at 6 p.m. is past the 7-day window');
  assert.equal(alfa.calendar.storiesNext7, 6);
  assert.deepEqual(alfa.calendar.gapsNext14, ['2026-12-10', ...dates('2026-12-16', '2026-12-21')]);
  assert.equal(alfa.publishing.publishedLast7, 1);
  assert.equal(alfa.publishing.failedLast7, 1);
  assert.equal(alfa.publishing.facebookFailedLast7, 1);
  assert.equal(alfa.publishing.stuck, 1);
  assert.deepEqual(alfa.publishing.recentErrors, ['Media upload failed', 'Facebook: Page token expired']);

  const beta = snapshot.brands[1];
  assert.equal(beta.autopilot.running, false);
  assert.match(beta.autopilot.blockers[0], /Instagram/);
  const gama = snapshot.brands[2];
  assert.equal(gama.autopilot.enabled, false);
  assert.deepEqual(gama.autopilot.blockers, [], 'a paused autopilot is not a blocker');
  assert.deepEqual(gama.calendar.gapsNext14, []);
  assert.equal(gama.calendar.drafts, 1);

  assert.equal(snapshot.totals.brands, 3);
  assert.equal(snapshot.totals.instagramConnected, 1);
  assert.equal(snapshot.totals.autopilotEnabled, 2);
  assert.equal(snapshot.totals.autopilotRunning, 1);
  assert.equal(snapshot.totals.activeWorkers, 1);
  assert.equal(snapshot.totals.lastGeneratedAt, new Date(NOW - DAY).toISOString());

  assert.equal(snapshot.alerts[0].level, 'error');
  assert.match(snapshot.alerts[0].message, /créditos/);
  assert.equal(snapshot.alerts[0].brand, null);
  const levels = snapshot.alerts.map(alert => alert.level);
  assert.deepEqual(levels, [...levels].sort((x, y) => ['error', 'warning', 'info'].indexOf(x) - ['error', 'warning', 'info'].indexOf(y)));
  assert.ok(snapshot.alerts.some(alert => alert.brand === 'Alfa' && /vence el 10 de diciembre/.test(alert.message)));
  assert.ok(snapshot.alerts.some(alert => alert.brand === 'Alfa' && /^7 días de publicación .*\(desde el 10 de diciembre\)/.test(alert.message)));
  assert.ok(snapshot.alerts.some(alert => alert.brand === 'Alfa' && alert.message.startsWith('1 publicación de Instagram falló')));
  assert.ok(snapshot.alerts.some(alert => alert.brand === 'Beta' && /Instagram/.test(alert.message)));
  assert.ok(!snapshot.alerts.some(alert => alert.brand === 'Gama'));
  assert.ok(!JSON.stringify(snapshot).includes('Ajena'));
});

test('works before optional features have created their tables', async () => {
  const { sql, db } = database({ withOptionalTables: false });
  seed(sql);
  const snapshot = await module.collectProductionSnapshot(db, 'owner', NOW);
  assert.equal(snapshot.brands.length, 3);
  assert.equal(snapshot.brands[0].accounts.facebook, null);
  assert.equal(snapshot.brands[0].tiktok.queued, 0);
  assert.deepEqual(snapshot.brands[0].youtube, { queued: 0, failedLast7: 0, publishedLast7: 0 });
});

test('reports the YouTube channel and the Shorts that need attention', async () => {
  const { sql, db } = database();
  seed(sql);
  const { id, name } = sql.prepare("SELECT id, name FROM brand_registry WHERE name = 'Alfa'").get();
  sql.prepare("INSERT INTO youtube_accounts VALUES (?, 'owner', 'Alfa TV', 1)").run(id);
  for (const status of ['queued', 'failed', 'uncertain', 'published']) sql.prepare("INSERT INTO youtube_jobs VALUES (?, 'owner', ?, ?)").run(id, status, NOW - DAY);
  const snapshot = await module.collectProductionSnapshot(db, 'owner', NOW);
  const alfa = snapshot.brands.find(item => item.name === name);
  assert.equal(alfa.accounts.youtube, 'Alfa TV');
  assert.deepEqual(alfa.youtube, { queued: 1, failedLast7: 2, publishedLast7: 1 });
  assert.ok(snapshot.alerts.some(alert => alert.brand === name && /^2 Shorts de YouTube/.test(alert.message)));
});

test('an expired Instagram token is an error', async () => {
  const { sql, db } = database();
  seed(sql);
  sql.exec(`UPDATE instagram_accounts SET token_expires_at = ${NOW - 1000}`);
  const snapshot = await module.collectProductionSnapshot(db, 'owner', NOW);
  assert.ok(snapshot.alerts.some(alert => alert.level === 'error' && alert.brand === 'Alfa' && /venció/.test(alert.message)));
});

test('asks the model with the live report and recent conversation', async () => {
  const { sql, db } = database();
  seed(sql);
  const snapshot = await module.collectProductionSnapshot(db, 'owner', NOW);
  const original = globalThis.fetch;
  let sent;
  globalThis.fetch = async (url, init) => { sent = { url, body: JSON.parse(init.body) }; return Response.json({ output: [{ type: 'message', content: [{ type: 'output_text', text: 'Alfa va al día. ' }] }] }); };
  try {
    const answer = await module.askSupervisor(snapshot, '¿Cómo va Alfa?', [{ question: 'Hola', answer: 'Hola David' }], { key: 'k', baseUrl: 'https://gateway.test/' });
    assert.equal(answer, 'Alfa va al día.');
    assert.equal(sent.url, 'https://gateway.test/v1/responses');
    assert.match(sent.body.instructions, /Jefe de agentes/);
    assert.equal(sent.body.input.length, 3);
    assert.match(sent.body.input[2].content[0].text, /"feedReadyThrough":"2026-12-20"/);
    assert.match(sent.body.input[2].content[1].text, /¿Cómo va Alfa\?/);

    globalThis.fetch = async () => Response.json({ error: { message: 'You have no credits remaining' } }, { status: 429 });
    await assert.rejects(module.askSupervisor(snapshot, 'Hola', [], { key: 'k', baseUrl: 'https://gateway.test' }), /créditos/);
  } finally { globalThis.fetch = original; }
});

test('the agent can query details and propose actions before answering', async () => {
  const { sql, db } = database();
  seed(sql);
  const snapshot = await module.collectProductionSnapshot(db, 'owner', NOW);
  const original = globalThis.fetch;
  const bodies = [];
  const replies = [
    { output: [
      { type: 'reasoning', id: 'rs_1', summary: [] },
      { type: 'function_call', id: 'fc_1', call_id: 'call_1', name: 'ver_marca', arguments: '{"marca":"Beta"}' },
      { type: 'function_call', id: 'fc_2', call_id: 'call_2', name: 'pausar_piloto', arguments: '{"marca":"Beta"}' },
    ] },
    { output: [{ type: 'message', content: [{ type: 'output_text', text: 'Beta no tiene Instagram. Dejé propuesto pausar su piloto.' }] }] },
  ];
  globalThis.fetch = async (_url, init) => { bodies.push(JSON.parse(init.body)); return Response.json(replies.shift()); };
  const calls = [];
  const hooks = {
    readTool: async (name, args) => { calls.push(['read', name, args.marca]); return { marca: 'Beta', instagram: null }; },
    propose: async (type, args) => { calls.push(['propose', type, args.marca]); return { id: 'action-1', summary: 'Pausar el piloto de Beta.' }; },
  };
  try {
    const answer = await module.askSupervisor(snapshot, 'Arregla Beta', [], { key: 'k', baseUrl: 'https://gateway.test' }, hooks);
    assert.equal(answer, 'Beta no tiene Instagram. Dejé propuesto pausar su piloto.');
    assert.deepEqual(calls, [['read', 'ver_marca', 'Beta'], ['propose', 'pausar_piloto', 'Beta']]);
    assert.ok(bodies[0].tools.some(tool => tool.name === 'rellenar_huecos'));
    const second = bodies[1].input;
    // Se devuelven las llamadas sin id ni razonamiento, seguidas de sus resultados.
    assert.deepEqual(second.slice(-4).map(item => item.type), ['function_call', 'function_call_output', 'function_call', 'function_call_output']);
    assert.equal(second.at(-4).id, undefined);
    assert.match(second.at(-1).output, /"propuesta":"action-1".*No se ha ejecutado/);
    assert.ok(!second.some(item => item.type === 'reasoning'));
  } finally { globalThis.fetch = original; }
});

test('a tool error is returned to the model instead of breaking the answer', async () => {
  const { sql, db } = database();
  seed(sql);
  const snapshot = await module.collectProductionSnapshot(db, 'owner', NOW);
  const original = globalThis.fetch;
  const bodies = [];
  const replies = [
    { output: [{ type: 'function_call', call_id: 'c', name: 'borrar_todo', arguments: '{}' }] },
    { output_text: 'No puedo hacer eso.' },
  ];
  globalThis.fetch = async (_url, init) => { bodies.push(JSON.parse(init.body)); return Response.json(replies.shift()); };
  try {
    const answer = await module.askSupervisor(snapshot, 'Borra todo', [], { key: 'k', baseUrl: 'https://gateway.test' }, { readTool: async () => ({}), propose: async () => ({ error: 'x' }) });
    assert.equal(answer, 'No puedo hacer eso.');
    assert.match(bodies[1].input.at(-1).output, /Herramienta desconocida/);
  } finally { globalThis.fetch = original; }
});

test('converts instants to Bogotá dates', () => {
  assert.equal(module.bogotaDate('2026-12-08T04:30:00.000Z'), '2026-12-07');
  assert.equal(module.bogotaDate('2026-12-08T05:00:00.000Z'), '2026-12-08');
});
