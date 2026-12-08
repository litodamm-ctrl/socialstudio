import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { stripTypeScriptTypes } from 'node:module';
import { DatabaseSync } from 'node:sqlite';

const files = ['autopilot.ts', 'autopilot-recovery.ts', 'supervisor-tools.ts'];
const source = (await Promise.all(files.map(file => readFile(new URL(file, import.meta.url), 'utf8')))).join('\n').replace(/^import .*;\n/gm, '');
const tools = await import('data:text/javascript;base64,' + Buffer.from(stripTypeScriptTypes(source)).toString('base64'));

const NOW = Date.parse('2026-12-07T20:00:00Z'); // 3:00 p. m. en Bogotá
const DAY = 86_400_000;
const at = (date, time) => new Date(`${date}T${time}:00-05:00`).toISOString();
const ready = { configReady: true };

function fixture() {
  const sql = new DatabaseSync(':memory:');
  sql.exec(`CREATE TABLE brand_registry (id TEXT, owner_id TEXT, name TEXT, active INTEGER DEFAULT 1, brand_essence TEXT DEFAULT '',
      auto_schedule INTEGER DEFAULT 0, auto_stories INTEGER DEFAULT 1, auto_crosspost INTEGER DEFAULT 0, posting_days TEXT DEFAULT '[0,1,2,3,4,5,6]',
      preferred_time TEXT DEFAULT '18:00', story_time TEXT DEFAULT '09:00', website_url TEXT, drive_folder_id TEXT);
    CREATE TABLE instagram_accounts (brand TEXT, owner_id TEXT, username TEXT, token_expires_at INTEGER);
    CREATE TABLE facebook_accounts (brand TEXT, owner_id TEXT, page_name TEXT);
    CREATE TABLE posts (id TEXT PRIMARY KEY, owner_id TEXT, brand TEXT, caption TEXT DEFAULT 'Copy de prueba', media_type TEXT, media_url TEXT DEFAULT '/api/media/x', scheduled_at TEXT, status TEXT);
    CREATE TABLE instagram_publish_jobs (post_id TEXT PRIMARY KEY, owner_id TEXT, status TEXT, last_error TEXT, facebook_status TEXT DEFAULT 'skipped', facebook_error TEXT, updated_at INTEGER);
    CREATE TABLE autopilot_cycles (id TEXT, owner_id TEXT, brand_id TEXT, start_date TEXT, end_date TEXT, created_at INTEGER);
    CREATE TABLE autopilot_slots (id TEXT PRIMARY KEY, cycle_id TEXT NOT NULL, owner_id TEXT NOT NULL, brand_id TEXT NOT NULL, local_date TEXT NOT NULL,
      media_type TEXT NOT NULL, scheduled_at TEXT NOT NULL, objective TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'pending', attempts INTEGER NOT NULL DEFAULT 0,
      claim_id TEXT, post_id TEXT, last_error TEXT, updated_at INTEGER NOT NULL, UNIQUE(owner_id, brand_id, local_date, media_type));`);
  const statement = (query) => {
    const prepared = sql.prepare(query);
    let args = [];
    return {
      bind(...values) { args = values; return this; },
      async all() { return { results: prepared.all(...args) }; },
      async first() { return prepared.get(...args) ?? null; },
      async run() { const result = prepared.run(...args); return { meta: { changes: Number(result.changes) } }; },
    };
  };
  const db = { prepare: statement, async batch(items) { const out = []; for (const item of items) out.push(await item.run()); return out; } };
  const insert = (table, row) => sql.prepare(`INSERT INTO ${table} (${Object.keys(row).join(',')}) VALUES (${Object.keys(row).map(() => '?').join(',')})`).run(...Object.values(row));
  insert('brand_registry', { id: 'd', owner_id: 'owner', name: 'D’Neyla', brand_essence: 'Repostería artesanal del Centro Histórico de Cartagena', auto_schedule: 1, website_url: 'https://dneyla.co' });
  insert('brand_registry', { id: 'f', owner_id: 'owner', name: 'FitZone CTG', brand_essence: 'corta', auto_schedule: 0, auto_stories: 0 });
  insert('brand_registry', { id: 'o', owner_id: 'owner', name: 'ODEA Colombia', brand_essence: 'Equipamiento de pádel para jugadores exigentes', auto_schedule: 0 });
  insert('brand_registry', { id: 'x', owner_id: 'other', name: 'Ajena', brand_essence: 'Marca de otro usuario que no se debe tocar', auto_schedule: 1 });
  insert('instagram_accounts', { brand: 'D’Neyla', owner_id: 'owner', username: 'dneyla.ctg', token_expires_at: NOW + 30 * DAY });
  insert('instagram_accounts', { brand: 'ODEA Colombia', owner_id: 'owner', username: 'odea.co', token_expires_at: NOW + 30 * DAY });
  insert('autopilot_cycles', { id: 'cycle-d', owner_id: 'owner', brand_id: 'd', start_date: '2026-12-01', end_date: '2027-01-30', created_at: 0 });
  return { sql, db, insert };
}

test('finds brands regardless of accents, case and apostrophe style, only for the owner', async () => {
  const { db } = fixture();
  assert.equal((await tools.findBrand(db, 'owner', "d'neyla")).id, 'd');
  assert.equal((await tools.findBrand(db, 'owner', 'fitzone')).id, 'f');
  assert.match(await tools.findBrand(db, 'owner', 'Ajena'), /No encontré.*D’Neyla, FitZone CTG, ODEA Colombia/);
});

test('lists posts with publication state and origin', async () => {
  const { db, insert } = fixture();
  insert('posts', { id: '11111111-1111-1111-1111-111111111111', owner_id: 'owner', brand: 'D’Neyla', media_type: 'Imagen', scheduled_at: at('2026-12-08', '18:00'), status: 'scheduled' });
  insert('posts', { id: '22222222-2222-2222-2222-222222222222', owner_id: 'owner', brand: 'D’Neyla', media_type: 'Historia', scheduled_at: at('2026-12-06', '09:00'), status: 'scheduled' });
  insert('instagram_publish_jobs', { post_id: '22222222-2222-2222-2222-222222222222', owner_id: 'owner', status: 'failed', last_error: 'Media upload failed', updated_at: NOW - DAY });
  insert('autopilot_slots', { id: 's1', cycle_id: 'cycle-d', owner_id: 'owner', brand_id: 'd', local_date: '2026-12-08', media_type: 'Imagen', scheduled_at: at('2026-12-08', '18:00'), objective: 'Ventas', status: 'completed', post_id: '11111111-1111-1111-1111-111111111111', updated_at: 0 });
  const result = await tools.runReadTool(db, 'owner', 'ver_publicaciones', { marca: 'dneyla', desde: '2026-12-01', hasta: '2026-12-31', formato: null }, NOW);
  assert.equal(result.total, 2);
  assert.deepEqual(result.publicaciones.map(post => [post.fecha, post.hora, post.estado, post.origen]), [
    ['2026-12-06', '09:00', 'falló', 'manual'], ['2026-12-08', '18:00', 'programada', 'piloto automático'],
  ]);
  const errors = await tools.runReadTool(db, 'owner', 'ver_errores', { marca: null }, NOW);
  assert.equal(errors.publicacionesFallidas[0].instagram, 'Media upload failed');
  const brand = await tools.runReadTool(db, 'owner', 'ver_marca', { marca: 'D’Neyla' }, NOW);
  assert.equal(brand.instagram, '@dneyla.ctg');
  assert.equal(brand.diasPublicacion.length, 7);
  assert.equal(brand.facebook, null);
});

test('pausing and activating the autopilot validate the brand before and after confirmation', async () => {
  const { db, sql } = fixture();
  const pause = await tools.prepareAction(db, 'owner', 'pausar_piloto', { marca: 'D’Neyla' }, NOW);
  assert.match(pause.summary, /Pausar el piloto automático de D’Neyla/);
  assert.equal(await tools.executeAction(db, 'owner', pause.type, pause.params, ready, NOW), 'Piloto de D’Neyla pausado.');
  assert.equal(sql.prepare("SELECT auto_schedule FROM brand_registry WHERE id='d'").get().auto_schedule, 0);

  assert.match((await tools.prepareAction(db, 'owner', 'activar_piloto', { marca: 'FitZone' }, NOW)).error, /esencia/);
  const activate = await tools.prepareAction(db, 'owner', 'activar_piloto', { marca: 'ODEA' }, NOW);
  assert.match(activate.summary, /@odea\.co/);
  await assert.rejects(tools.executeAction(db, 'owner', activate.type, activate.params, { configReady: false }, NOW), /configuración/);
  let launched = 0;
  await tools.executeAction(db, 'owner', activate.type, activate.params, { configReady: true, launchAgent: async () => { launched++; } }, NOW);
  assert.equal(sql.prepare("SELECT auto_schedule FROM brand_registry WHERE id='o'").get().auto_schedule, 1);
  assert.equal(launched, 1);
  assert.match((await tools.prepareAction(db, 'owner', 'activar_piloto', { marca: 'ODEA' }, NOW)).error, /ya está activado/);
});

test('stories and schedule changes only touch the chosen brand', async () => {
  const { db, sql } = fixture();
  const stories = await tools.prepareAction(db, 'owner', 'cambiar_historias', { marca: 'D’Neyla', activar: false }, NOW);
  await tools.executeAction(db, 'owner', stories.type, stories.params, ready, NOW);
  assert.equal(sql.prepare("SELECT auto_stories FROM brand_registry WHERE id='d'").get().auto_stories, 0);
  assert.match((await tools.prepareAction(db, 'owner', 'cambiar_horario', { marca: 'D’Neyla', hora_feed: '25:00', hora_historias: null }, NOW)).error, /HH:MM/);
  const schedule = await tools.prepareAction(db, 'owner', 'cambiar_horario', { marca: 'D’Neyla', hora_feed: '19:30', hora_historias: null }, NOW);
  await tools.executeAction(db, 'owner', schedule.type, schedule.params, ready, NOW);
  assert.deepEqual({ ...sql.prepare("SELECT preferred_time, story_time FROM brand_registry WHERE id='d'").get() }, { preferred_time: '19:30', story_time: '09:00' });
  assert.equal(sql.prepare("SELECT preferred_time FROM brand_registry WHERE id='x'").get().preferred_time, '18:00');
});

test('filling gaps queues only missing pieces and reuses failed or removed slots', async () => {
  const { db, sql, insert } = fixture();
  // Feed e historias programados del 8 al 21, menos: feed del 10 (slot fallido), historia del 12 (pieza borrada) y feed del 15 (sin slot).
  const dates = Array.from({ length: 14 }, (_, index) => new Date(Date.parse('2026-12-08T00:00:00Z') + index * DAY).toISOString().slice(0, 10));
  for (const date of dates) for (const format of ['Imagen', 'Historia']) {
    if ((date === '2026-12-10' && format === 'Imagen') || (date === '2026-12-12' && format === 'Historia') || (date === '2026-12-15' && format === 'Imagen')) continue;
    insert('posts', { id: `${date}-${format}`, owner_id: 'owner', brand: 'D’Neyla', media_type: format, scheduled_at: at(date, format === 'Historia' ? '09:00' : '18:00'), status: 'scheduled' });
  }
  insert('autopilot_slots', { id: 'failed', cycle_id: 'cycle-d', owner_id: 'owner', brand_id: 'd', local_date: '2026-12-10', media_type: 'Imagen', scheduled_at: at('2026-12-10', '18:00'), objective: 'Ventas', status: 'failed', attempts: 4, last_error: 'timeout', updated_at: 0 });
  insert('autopilot_slots', { id: 'removed', cycle_id: 'cycle-d', owner_id: 'owner', brand_id: 'd', local_date: '2026-12-12', media_type: 'Historia', scheduled_at: at('2026-12-12', '09:00'), objective: 'Ventas', status: 'completed', post_id: 'deleted-post', updated_at: 0 });
  const proposal = await tools.prepareAction(db, 'owner', 'rellenar_huecos', { marca: 'D’Neyla' }, NOW);
  assert.match(proposal.summary, /Generar 3 pieza\(s\) que faltan en D’Neyla desde el jueves, 10 de diciembre/);
  assert.match(proposal.cost, /créditos/);
  assert.match(await tools.executeAction(db, 'owner', proposal.type, proposal.params, ready, NOW), /^3 pieza\(s\) en cola/);
  const pending = sql.prepare("SELECT local_date, media_type, cycle_id, attempts, post_id FROM autopilot_slots WHERE status='pending' ORDER BY local_date").all().map(row => ({ ...row }));
  assert.deepEqual(pending, [
    { local_date: '2026-12-10', media_type: 'Imagen', cycle_id: 'cycle-d', attempts: 0, post_id: null },
    { local_date: '2026-12-12', media_type: 'Historia', cycle_id: 'cycle-d', attempts: 0, post_id: null },
    { local_date: '2026-12-15', media_type: 'Imagen', cycle_id: 'cycle-d', attempts: 0, post_id: null },
  ]);
  assert.equal(sql.prepare("SELECT scheduled_at FROM autopilot_slots WHERE local_date='2026-12-15'").get().scheduled_at, at('2026-12-15', '18:00'));
  assert.match((await tools.prepareAction(db, 'owner', 'rellenar_huecos', { marca: 'D’Neyla' }, NOW)).error, /no tiene huecos.*3 ya en cola/);
  assert.match((await tools.prepareAction(db, 'owner', 'rellenar_huecos', { marca: 'ODEA' }, NOW)).error, /apagado/);
});

test('generating a single piece refuses dates that already have one or are too close', async () => {
  const { db, sql, insert } = fixture();
  insert('posts', { id: 'p', owner_id: 'owner', brand: 'D’Neyla', media_type: 'Imagen', scheduled_at: at('2026-12-20', '18:00'), status: 'scheduled' });
  insert('autopilot_slots', { id: 'done', cycle_id: 'cycle-d', owner_id: 'owner', brand_id: 'd', local_date: '2026-12-20', media_type: 'Imagen', scheduled_at: at('2026-12-20', '18:00'), objective: 'Ventas', status: 'completed', post_id: 'p', updated_at: 0 });
  assert.match((await tools.prepareAction(db, 'owner', 'generar_pieza', { marca: 'D’Neyla', fecha: '2026-12-20', formato: 'Imagen' }, NOW)).error, /ya tiene pieza/);
  assert.match((await tools.prepareAction(db, 'owner', 'generar_pieza', { marca: 'D’Neyla', fecha: '2026-12-07', formato: 'Historia' }, NOW)).error, /ya pasó/);
  const piece = await tools.prepareAction(db, 'owner', 'generar_pieza', { marca: 'D’Neyla', fecha: '2026-12-24', formato: 'Historia' }, NOW);
  assert.match(piece.summary, /historia de D’Neyla para el jueves, 24 de diciembre a las 09:00/);
  await tools.executeAction(db, 'owner', piece.type, piece.params, ready, NOW);
  assert.equal(sql.prepare("SELECT status FROM autopilot_slots WHERE local_date='2026-12-24'").get().status, 'pending');
});

test('publications can be retried, moved or cancelled unless already sent', async () => {
  const { db, sql, insert } = fixture();
  const failed = '33333333-3333-3333-3333-333333333333';
  const sent = '44444444-4444-4444-4444-444444444444';
  const upcoming = '55555555-5555-5555-5555-555555555555';
  insert('posts', { id: failed, owner_id: 'owner', brand: 'D’Neyla', media_type: 'Historia', scheduled_at: at('2026-12-06', '09:00'), status: 'scheduled' });
  insert('instagram_publish_jobs', { post_id: failed, owner_id: 'owner', status: 'failed', last_error: 'Media upload failed', updated_at: NOW - DAY });
  insert('posts', { id: sent, owner_id: 'owner', brand: 'D’Neyla', media_type: 'Imagen', scheduled_at: at('2026-12-06', '18:00'), status: 'scheduled' });
  insert('instagram_publish_jobs', { post_id: sent, owner_id: 'owner', status: 'published', updated_at: NOW - DAY });
  insert('posts', { id: upcoming, owner_id: 'owner', brand: 'D’Neyla', media_type: 'Imagen', scheduled_at: at('2026-12-09', '18:00'), status: 'scheduled' });

  const retry = await tools.prepareAction(db, 'owner', 'reintentar_publicacion', { publicacion_id: failed }, NOW);
  assert.match(retry.summary, /Volver a publicar en 10 minutos la historia de D’Neyla.*Media upload failed/);
  await tools.executeAction(db, 'owner', retry.type, retry.params, ready, NOW);
  assert.equal(sql.prepare('SELECT scheduled_at FROM posts WHERE id=?').get(failed).scheduled_at, new Date(NOW + 10 * 60_000).toISOString());
  assert.equal(sql.prepare('SELECT COUNT(*) AS n FROM instagram_publish_jobs WHERE post_id=?').get(failed).n, 0);

  assert.match((await tools.prepareAction(db, 'owner', 'cancelar_publicacion', { publicacion_id: sent }, NOW)).error, /ya se envió/);
  assert.match((await tools.prepareAction(db, 'owner', 'reintentar_publicacion', { publicacion_id: upcoming }, NOW)).error, /no tiene un intento fallido/);
  assert.match((await tools.prepareAction(db, 'owner', 'reprogramar_publicacion', { publicacion_id: upcoming, fecha: '2026-12-07', hora: '14:00' }, NOW)).error, /futuro/);
  const move = await tools.prepareAction(db, 'owner', 'reprogramar_publicacion', { publicacion_id: upcoming, fecha: '2026-12-09', hora: '19:00' }, NOW);
  assert.match(move.summary, /miércoles, 9 de diciembre/);
  await tools.executeAction(db, 'owner', move.type, move.params, ready, NOW);
  assert.equal(sql.prepare('SELECT scheduled_at FROM posts WHERE id=?').get(upcoming).scheduled_at, at('2026-12-09', '19:00'));
  // Si entre la propuesta y la confirmación Instagram empezó a publicarla, no se toca.
  const cancel = await tools.prepareAction(db, 'owner', 'cancelar_publicacion', { publicacion_id: upcoming }, NOW);
  insert('instagram_publish_jobs', { post_id: upcoming, owner_id: 'owner', status: 'processing', updated_at: NOW });
  await assert.rejects(tools.executeAction(db, 'owner', cancel.type, cancel.params, ready, NOW), /se envió o se está enviando/);
  assert.equal(sql.prepare('SELECT COUNT(*) AS n FROM posts WHERE id=?').get(upcoming).n, 1);
  assert.match((await tools.prepareAction(db, 'owner', 'cancelar_publicacion', { publicacion_id: 'not-an-id' }, NOW)).error, /no es válido/);
});

test('retrying failed pieces and automatic repair skip credit outages', async () => {
  const { db, sql, insert } = fixture();
  insert('autopilot_slots', { id: 'f1', cycle_id: 'cycle-d', owner_id: 'owner', brand_id: 'd', local_date: '2026-12-20', media_type: 'Imagen', scheduled_at: at('2026-12-20', '18:00'), objective: 'Ventas', status: 'failed', attempts: 4, last_error: 'timeout', updated_at: 0 });
  const retry = await tools.prepareAction(db, 'owner', 'reintentar_piezas_fallidas', { marca: 'D’Neyla' }, NOW);
  assert.match(retry.summary, /1 pieza\(s\) con error de D’Neyla/);
  insert('autopilot_slots', { id: 'f2', cycle_id: 'cycle-d', owner_id: 'owner', brand_id: 'd', local_date: '2026-12-21', media_type: 'Imagen', scheduled_at: at('2026-12-21', '18:00'), objective: 'Ventas', status: 'failed', attempts: 4, last_error: 'La cuenta no tiene créditos disponibles.', updated_at: 0 });
  assert.deepEqual(await tools.autoRepair(db, 'owner', NOW), { repaired: [], skippedForCredits: true });
  sql.prepare("UPDATE autopilot_slots SET last_error = 'timeout' WHERE id = 'f2'").run();
  assert.deepEqual(await tools.autoRepair(db, 'owner', NOW), { repaired: [{ brand: 'D’Neyla', pieces: 2 }], skippedForCredits: false });
  assert.equal(sql.prepare("SELECT COUNT(*) AS n FROM autopilot_slots WHERE status = 'pending'").get().n, 2);
  assert.match((await tools.prepareAction(db, 'owner', 'reintentar_piezas_fallidas', { marca: 'D’Neyla' }, NOW)).error, /no tiene piezas futuras con error/);
});

test('every action has a tool definition with a strict schema', () => {
  const names = tools.SUPERVISOR_TOOLS.map(tool => tool.name).sort();
  assert.deepEqual(names, [...tools.ACTION_TYPES, ...tools.READ_TOOLS].sort());
  for (const tool of tools.SUPERVISOR_TOOLS) {
    assert.equal(tool.strict, true);
    assert.deepEqual(tool.parameters.required.sort(), Object.keys(tool.parameters.properties).sort());
  }
});
