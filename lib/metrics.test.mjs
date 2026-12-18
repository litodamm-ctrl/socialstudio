import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {stripTypeScriptTypes} from 'node:module';
import {readFile} from 'node:fs/promises';

const source=(await readFile(new URL('metrics.ts',import.meta.url),'utf8')).replace(/^import .*;\n/gm,'');
const prefix=`const env={META_GRAPH_VERSION:'v26.0'};
const decryptInstagramToken=async v=>'tok-'+v;
const ensureFacebookTables=async db=>{await db.prepare("CREATE TABLE IF NOT EXISTS facebook_accounts(id TEXT,owner_id TEXT,brand TEXT,page_id TEXT,page_name TEXT,instagram_user_id TEXT,encrypted_page_token TEXT,token_expires_at INTEGER,created_at INTEGER,updated_at INTEGER)").run();};
const ensureYouTube=async db=>{await db.prepare("CREATE TABLE IF NOT EXISTS youtube_accounts(id TEXT,owner_id TEXT,brand_id TEXT,channel_id TEXT,title TEXT,encrypted_access TEXT,encrypted_refresh TEXT,access_expires INTEGER,refresh_expires INTEGER,active INTEGER,updated_at INTEGER)").run();await db.prepare("CREATE TABLE IF NOT EXISTS youtube_jobs(id TEXT,owner_id TEXT,brand_id TEXT,post_id TEXT,account_id TEXT,channel_id TEXT,scheduled_at TEXT,status TEXT,video_id TEXT)").run();};
const youtubeAccess=async()=> 'yt-token';
const ensureTikTok=async db=>{await db.prepare("CREATE TABLE IF NOT EXISTS tiktok_accounts(id TEXT,owner_id TEXT,brand_id TEXT,nickname TEXT,active INTEGER)").run();await db.prepare("CREATE TABLE IF NOT EXISTS tiktok_jobs(id TEXT,owner_id TEXT,brand_id TEXT,post_id TEXT,publish_id TEXT,scheduled_at TEXT,status TEXT)").run();};`;
const mod=await import('data:text/javascript;base64,'+Buffer.from(stripTypeScriptTypes(prefix+source)).toString('base64'));

const json=(body,status=200)=>new Response(JSON.stringify(body),{status,headers:{'content-type':'application/json'}});
/** Simula la API: cada ruta (sin dominio ni versión) responde con un objeto o una función. */
function fakeFetch(routes,calls=[]){
  return async(url)=>{
    const u=new URL(url);calls.push(u.pathname+u.search);
    const key=u.pathname.replace(/^\/v26\.0/,'').replace(/^\/youtube\/v3/,'');
    for(const [pattern,reply] of routes){
      if(pattern instanceof RegExp?pattern.test(key+u.search):key===pattern){const r=typeof reply==='function'?reply(u):reply;return r instanceof Response?r:json(r);}
    }
    return json({error:{message:'unexpected '+key,code:1}},400);
  };
}
function sqliteDb(){
  const sql=new DatabaseSync(':memory:');
  const db={prepare(q){let args=[];return{bind(...v){args=v;return this},async run(){const r=sql.prepare(q).run(...args);return{meta:{changes:Number(r.changes)}}},async first(){return sql.prepare(q).get(...args)??null},async all(){return{results:sql.prepare(q).all(...args)}}}},async batch(stmts){const out=[];for(const s of stmts)out.push(await s.run());return out}};
  return {sql,db};
}

test('metricsDue: lo reciente se renueva seguido y lo viejo casi nunca',()=>{
  const now=Date.parse('2026-12-18T12:00:00Z');
  assert.equal(mod.metricsDue('2026-12-17T12:00:00Z',null,now),true);
  assert.equal(mod.metricsDue('2026-12-17T12:00:00Z',now-2*3600_000,now),false);
  assert.equal(mod.metricsDue('2026-12-17T12:00:00Z',now-2*3600_000,now,true),true);
  assert.equal(mod.metricsDue('2026-11-01T12:00:00Z',now-12*3600_000,now),false);
  assert.equal(mod.metricsDue('2026-11-01T12:00:00Z',now-25*3600_000,now),true);
  assert.equal(mod.metricsDue('2026-07-01T12:00:00Z',now-3*86400_000,now,true),false);
  assert.equal(mod.metricsDue('2026-07-01T12:00:00Z',now-3*86400_000,now,true,true),true);
  assert.equal(mod.metricsDue('2026-07-01T12:00:00Z',now-3*86400_000,now,false,true),false);
});

test('parseInsights lee values y total_value',()=>{
  assert.deepEqual(mod.parseInsights({data:[{name:'reach',values:[{value:120}]},{name:'views',total_value:{value:'340'}},{name:'bad',values:[{value:'x'}]}]}),{reach:120,views:340});
  assert.deepEqual(mod.parseInsights({}),{});
});

test('classifyGraphError distingue permiso, métrica inválida y acceso vencido',()=>{
  assert.equal(mod.classifyGraphError({code:10,message:'(#10) Application does not have permission for this action'}),'permission');
  assert.equal(mod.classifyGraphError({code:100,message:'(#100) metric[0] must be one of the following values'}),'invalid_metric');
  assert.equal(mod.classifyGraphError({code:100,message:'(#100) Tried accessing nonexisting field (post_id)'}),'invalid_metric');
  assert.equal(mod.classifyGraphError({code:190,message:'Error validating access token'}),'token');
  assert.equal(mod.classifyGraphError({code:100,error_subcode:33,message:"Unsupported get request. Object with ID '1' does not exist, cannot be loaded due to missing permissions"}),'missing');
});

test('Instagram con permiso de estadísticas trae alcance, vistas, guardados y compartidos',async()=>{
  const fetcher=fakeFetch([
    ['/m1',{like_count:12,comments_count:3,permalink:'https://instagram.com/p/x',media_product_type:'REELS'}],
    ['/m1/insights',{data:[{name:'reach',values:[{value:500}]},{name:'views',values:[{value:900}]},{name:'saved',values:[{value:7}]},{name:'shares',values:[{value:4}]}]}],
  ]);
  assert.deepEqual(await mod.instagramMetrics('m1','t',fetcher),{permalink:'https://instagram.com/p/x',likes:12,comments:3,views:900,reach:500,saves:7,shares:4,insights:'ok'});
});

test('Instagram sin el permiso conserva likes y pide reconectar',async()=>{
  const fetcher=fakeFetch([
    ['/m1',{like_count:5,comments_count:1,permalink:'p',media_product_type:'FEED'}],
    ['/m1/insights',json({error:{code:10,message:'(#10) Application does not have permission for this action'}},403)],
  ]);
  const r=await mod.instagramMetrics('m1','t',fetcher);
  assert.equal(r.insights,'needs_permission');
  assert.match(r.error,/permission/);
  assert.equal(r.likes,5);
  assert.equal(r.views,undefined);
});

test('si una métrica no existe para el tipo de pieza, se piden una por una',async()=>{
  const calls=[];
  const fetcher=fakeFetch([
    ['/s1',{like_count:null,comments_count:null,media_product_type:'STORY'}],
    [/^\/s1\/insights\?metric=reach,views,shares$/,json({error:{code:100,message:'(#100) metric[2] must be one of the following values'}},400)],
    [/^\/s1\/insights\?metric=reach$/,{data:[{name:'reach',values:[{value:40}]}]}],
    [/^\/s1\/insights\?metric=views$/,{data:[{name:'views',values:[{value:60}]}]}],
    [/^\/s1\/insights\?metric=shares$/,json({error:{code:100,message:'(#100) metric invalid'}},400)],
  ],calls);
  const r=await mod.instagramMetrics('s1','t',fetcher);
  assert.equal(r.insights,'ok');
  assert.equal(r.reach,40);
  assert.equal(r.views,60);
  assert.equal(r.shares,null);
});

test('Facebook: la foto usa su publicación de la Página para reacciones y vistas',async()=>{
  const fetcher=fakeFetch([
    ['/ph1',{page_story_id:'page_post1',link:'https://facebook.com/photo/1',reactions:{summary:{total_count:9}},comments:{summary:{total_count:4}}}],
    ['/page_post1',{permalink_url:'https://facebook.com/page/posts/1',shares:{count:2}}],
    ['/page_post1/insights',{data:[{name:'post_media_view',values:[{value:300}]},{name:'post_total_media_view_unique',values:[{value:210}]}]}],
  ]);
  assert.deepEqual(await mod.facebookMetrics({externalId:'ph1',pageId:'page',mediaType:'Imagen'},'t',fetcher),
    {permalink:'https://facebook.com/page/posts/1',likes:9,comments:4,shares:2,views:300,reach:210,insights:'ok'});
});

test('Facebook Reel: las reproducciones de Reels mandan sobre las vistas de la publicación',async()=>{
  const fetcher=fakeFetch([
    ['/v1',{permalink_url:'/reel/v1',post_id:'page_v1',reactions:{summary:{total_count:3}},comments:{summary:{total_count:1}}}],
    ['/page_v1',{}],
    ['/page_v1/insights',{data:[{name:'post_total_media_view_unique',values:[{value:80}]}]}],
    ['/v1/video_insights',{data:[{name:'blue_reels_play_count',values:[{value:150}]}]}],
  ]);
  const r=await mod.facebookMetrics({externalId:'v1',pageId:'page',mediaType:'Reel'},'t',fetcher);
  assert.equal(r.views,150);
  assert.equal(r.reach,80);
  assert.equal(r.permalink,'https://www.facebook.com/reel/v1');
  assert.equal(r.insights,'ok');
});

test('Facebook sin read_insights pide reconectar y las historias no se consultan',async()=>{
  const fetcher=fakeFetch([
    ['/ph1',{page_story_id:'page_post1'}],
    ['/page_post1',{reactions:{summary:{total_count:1}},comments:{summary:{total_count:0}}}],
    ['/page_post1/insights',json({error:{code:200,message:'(#200) Requires read_insights permission'}},403)],
  ]);
  assert.equal((await mod.facebookMetrics({externalId:'ph1',pageId:'page',mediaType:'Imagen'},'t',fetcher)).insights,'needs_permission');
  const none=[];
  assert.deepEqual(await mod.facebookMetrics({externalId:'st',pageId:'page',mediaType:'Historia'},'t',fakeFetch([],none)),{insights:'unavailable'});
  assert.equal(none.length,0);
});

test('YouTube agrupa hasta 50 videos y marca los que ya no existen',async()=>{
  const fetcher=fakeFetch([[ '/videos',{items:[{id:'a',statistics:{viewCount:'1000',likeCount:'20',commentCount:'2'}}]}]]);
  const map=await mod.youtubeMetrics(['a','b'],'t',fetcher);
  assert.deepEqual(map.get('a'),{permalink:'https://www.youtube.com/shorts/a',views:1000,likes:20,comments:2,insights:'ok'});
  assert.equal(map.get('b').insights,'unavailable');
});

async function seed(){
  const {sql,db}=sqliteDb();
  sql.exec(`CREATE TABLE posts(id TEXT,owner_id TEXT,brand TEXT,caption TEXT,media_type TEXT,media_url TEXT,scheduled_at TEXT);
  CREATE TABLE brand_registry(id TEXT,owner_id TEXT,name TEXT,active INTEGER);
  CREATE TABLE instagram_accounts(owner_id TEXT,brand TEXT,instagram_user_id TEXT,username TEXT,encrypted_token TEXT);
  CREATE TABLE instagram_publish_jobs(post_id TEXT,owner_id TEXT,status TEXT,published_media_id TEXT,facebook_status TEXT,facebook_media_id TEXT);
  CREATE TABLE facebook_accounts(id TEXT,owner_id TEXT,brand TEXT,page_id TEXT,page_name TEXT,instagram_user_id TEXT,encrypted_page_token TEXT,token_expires_at INTEGER,created_at INTEGER,updated_at INTEGER);
  CREATE TABLE youtube_accounts(id TEXT,owner_id TEXT,brand_id TEXT,channel_id TEXT,title TEXT,encrypted_access TEXT,encrypted_refresh TEXT,access_expires INTEGER,refresh_expires INTEGER,active INTEGER,updated_at INTEGER);
  CREATE TABLE youtube_jobs(id TEXT,owner_id TEXT,brand_id TEXT,post_id TEXT,account_id TEXT,channel_id TEXT,scheduled_at TEXT,status TEXT,video_id TEXT);
  CREATE TABLE tiktok_accounts(id TEXT,owner_id TEXT,brand_id TEXT,nickname TEXT,active INTEGER);
  CREATE TABLE tiktok_jobs(id TEXT,owner_id TEXT,brand_id TEXT,post_id TEXT,publish_id TEXT,scheduled_at TEXT,status TEXT);
  INSERT INTO brand_registry VALUES('b1','o','Manglar',1);
  INSERT INTO posts VALUES('p1','o','Manglar','Hola','Reel','/api/media/x','2026-12-16T15:00:00.000Z');
  INSERT INTO posts VALUES('p2','o','Manglar','Viejo','Imagen','/api/media/y','2025-01-01T15:00:00.000Z');
  INSERT INTO instagram_accounts VALUES('o','Manglar','ig1','manglar_colombia','enc');
  INSERT INTO instagram_publish_jobs VALUES('p1','o','published','m1','published','v1');
  INSERT INTO instagram_publish_jobs VALUES('p2','o','published','m-old','skipped',NULL);`);
  await mod.ensureMetrics(db);
  await db.prepare("INSERT INTO facebook_accounts(id,owner_id,brand,page_id,page_name,encrypted_page_token) VALUES('f','o','Manglar','page','Manglar Colombia','encp')").run();
  await db.prepare("INSERT INTO youtube_accounts(id,owner_id,brand_id,channel_id,title,active) VALUES('ya','o','b1','UC1','Manglar Colombia',1)").run();
  await db.prepare("INSERT INTO youtube_jobs VALUES('yj','o','b1','p1','ya','UC1','2026-12-17T15:00:00.000Z','published','vid1')").run();
  await db.prepare("INSERT INTO tiktok_accounts VALUES('t','o','b1','Manglar col',1)").run();
  await db.prepare("INSERT INTO tiktok_jobs VALUES('tj','o','b1','p1','pub1','2026-12-17T21:54:00.000Z','published')").run();
  return {sql,db};
}

test('refreshMetrics guarda cada red, cuenta TikTok y respeta la ventana de 180 días',async()=>{
  const {sql,db}=await seed();
  const fetcher=fakeFetch([
    ['/m1',{like_count:10,comments_count:2,permalink:'ig',media_product_type:'REELS'}],
    ['/m1/insights',{data:[{name:'reach',values:[{value:100}]},{name:'views',values:[{value:250}]}]}],
    ['/me',{followers_count:1500,username:'manglar_colombia'}],
    ['/v1',{permalink_url:'/reel/v1',post_id:'page_v1',reactions:{summary:{total_count:3}},comments:{summary:{total_count:0}}}],
    ['/page_v1',{}],
    ['/page_v1/insights',{data:[]}],
    ['/v1/video_insights',{data:[{name:'blue_reels_play_count',values:[{value:40}]}]}],
    ['/page',{followers_count:800,name:'Manglar Colombia'}],
    ['/videos',{items:[{id:'vid1',statistics:{viewCount:'90',likeCount:'4',commentCount:'0'}}]}],
    ['/channels',{items:[{statistics:{subscriberCount:'12'}}]}],
  ]);
  const summary=await mod.refreshMetrics(db,'o',{fetcher,now:Date.parse('2026-12-18T12:00:00Z')});
  assert.equal(summary.instagram,1);
  assert.equal(summary.facebook,1);
  assert.equal(summary.youtube,1);
  assert.equal(summary.tiktok,1);
  const rows=sql.prepare('SELECT channel,external_id,views,reach,likes,insights FROM metric_items ORDER BY channel').all().map(r=>({...r}));
  assert.deepEqual(rows,[
    {channel:'facebook',external_id:'v1',views:40,reach:null,likes:3,insights:'ok'},
    {channel:'instagram',external_id:'m1',views:250,reach:100,likes:10,insights:'ok'},
    {channel:'tiktok',external_id:'pub1',views:null,reach:null,likes:null,insights:'pending_approval'},
    {channel:'youtube',external_id:'vid1',views:90,reach:null,likes:4,insights:'ok'},
  ]);
  const accounts=sql.prepare('SELECT channel,label,followers,insights FROM metric_accounts ORDER BY channel').all().map(r=>({...r}));
  assert.deepEqual(accounts,[
    {channel:'facebook',label:'Manglar Colombia',followers:800,insights:'ok'},
    {channel:'instagram',label:'@manglar_colombia',followers:1500,insights:'ok'},
    {channel:'tiktok',label:'Manglar col',followers:null,insights:'pending_approval'},
    {channel:'youtube',label:'Manglar Colombia',followers:12,insights:'ok'},
  ]);
});

test('un error al actualizar no borra las cifras ya guardadas',async()=>{
  const {sql,db}=await seed();
  const now=Date.parse('2026-12-18T12:00:00Z');
  const ok=fakeFetch([
    ['/m1',{like_count:10,comments_count:2,permalink:'ig',media_product_type:'REELS'}],
    ['/m1/insights',{data:[{name:'reach',values:[{value:100}]},{name:'views',values:[{value:250}]}]}],
    [/.*/,{}],
  ]);
  await mod.refreshMetrics(db,'o',{fetcher:ok,now});
  const broken=fakeFetch([[/.*/,json({error:{code:2,message:'Service temporarily unavailable'}},500)]]);
  await mod.refreshMetrics(db,'o',{fetcher:broken,now:now+86400_000,manual:true});
  const row=sql.prepare("SELECT views,reach,likes,insights,error FROM metric_items WHERE channel='instagram'").get();
  assert.equal(row.views,250);
  assert.equal(row.likes,10);
  assert.equal(row.insights,'ok');
  assert.match(row.error,/temporarily/);
});

test('una cuenta sin piezas nuevas se revisa con una consulta mínima de permisos',async()=>{
  const {sql,db}=await seed();
  const now=Date.parse('2026-12-18T12:00:00Z');
  sql.exec("DELETE FROM instagram_publish_jobs; DELETE FROM youtube_jobs; DELETE FROM tiktok_jobs;");
  const fetcher=fakeFetch([
    ['/me',{followers_count:10,username:'manglar_colombia'}],
    ['/me/insights',json({error:{code:10,message:'(#10) Application does not have permission for this action'}},403)],
    [/.*/,{}],
  ]);
  await mod.refreshMetrics(db,'o',{fetcher,now});
  assert.equal(sql.prepare("SELECT insights FROM metric_accounts WHERE channel='instagram'").get().insights,'needs_permission');
});

test('la reserva evita dos actualizaciones a la vez y se libera al terminar',async()=>{
  const {db}=sqliteDb();
  const first=await mod.claimMetricsRun(db,'o',1000);
  assert.ok(first);
  assert.equal(await mod.claimMetricsRun(db,'o',2000),null);
  await mod.finishMetricsRun(db,'o',first,{summary:{instagram:1}});
  assert.ok(await mod.claimMetricsRun(db,'o',3000));
});

test('una historia vencida o una publicación borrada queda como no disponible, no como error',async()=>{
  const gone=json({error:{code:100,error_subcode:33,message:"Unsupported get request. Object with ID 'x' does not exist, cannot be loaded due to missing permissions, or does not support this operation"}},400);
  assert.deepEqual(await mod.instagramMetrics('x','t',fakeFetch([['/x',()=>gone.clone()]])),{insights:'unavailable',error:'La publicación ya no está disponible en Instagram.'});
  assert.equal((await mod.facebookMetrics({externalId:'x',pageId:'p',mediaType:'Imagen'},'t',fakeFetch([[/.*/,()=>gone.clone()]]))).insights,'unavailable');
});

test('Facebook conserva el aviso de permiso aunque en esta vuelta no se revise ninguna pieza',async()=>{
  const {sql,db}=await seed();
  const now=Date.parse('2026-12-18T12:00:00Z');
  const first=fakeFetch([
    ['/v1',{permalink_url:'/reel/v1',post_id:'page_v1'}],
    ['/page_v1',{reactions:{summary:{total_count:1}},comments:{summary:{total_count:0}}}],
    ['/page_v1/insights',json({error:{code:10,message:'(#10) Requires read_insights permission'}},403)],
    ['/v1/video_insights',json({error:{code:10,message:'(#10) Requires read_insights permission'}},403)],
    ['/page/insights',{data:[]}],
    [/.*/,{}],
  ]);
  await mod.refreshMetrics(db,'o',{fetcher:first,now});
  assert.equal(sql.prepare("SELECT insights FROM metric_accounts WHERE channel='facebook'").get().insights,'needs_permission');
  // Cinco minutos después nada vence; la consulta general pasaría, pero el aviso sigue.
  await mod.refreshMetrics(db,'o',{fetcher:first,now:now+5*60_000,manual:true});
  assert.equal(sql.prepare("SELECT insights FROM metric_accounts WHERE channel='facebook'").get().insights,'needs_permission');
  assert.match(sql.prepare("SELECT error FROM metric_items WHERE channel='facebook'").get().error,/read_insights/);
});

test('tras reconectar, una actualización manual vuelve a pedir lo que esperaba el permiso',()=>{
  const now=Date.parse('2026-12-18T12:00:00Z');
  assert.equal(mod.metricsDue('2026-11-01T12:00:00Z',now-15*60_000,now,true,true),true);
  assert.equal(mod.metricsDue('2026-11-01T12:00:00Z',now-5*60_000,now,true,true),false);
});

test('Facebook: si la publicación de la Página exige otro permiso, las cifras salen de la foto',async()=>{
  const fetcher=fakeFetch([
    [/^\/ph1\?fields=page_story_id/,{page_story_id:'page_post1'}],
    [/^\/ph1\?fields=reactions/,json({error:{code:10,message:"(#10) This endpoint requires the 'pages_read_user_content' permission"}},403)],
    [/^\/ph1\?fields=likes/,{likes:{summary:{total_count:6}},comments:{summary:{total_count:2}}}],
    ['/page_post1',json({error:{code:10,message:"(#10) This endpoint requires the 'pages_read_user_content' permission"}},403)],
    ['/page_post1/insights',{data:[{name:'post_media_view',values:[{value:44}]}]}],
  ]);
  const r=await mod.facebookMetrics({externalId:'ph1',pageId:'page',mediaType:'Imagen'},'t',fetcher);
  assert.equal(r.likes,6);
  assert.equal(r.comments,2);
  assert.equal(r.views,44);
  assert.equal(r.insights,'ok');
});
