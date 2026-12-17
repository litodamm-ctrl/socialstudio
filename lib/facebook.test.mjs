import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {stripTypeScriptTypes} from 'node:module';
const source=(await readFile(new URL('./facebook.ts',import.meta.url),'utf8')).replace(/^import .*;\n/gm,'');
const mod=await import('data:text/javascript;base64,'+Buffer.from('const env={};'+stripTypeScriptTypes(source)).toString('base64'));
test('pages match Instagram accounts by id first and by username as a fallback',()=>{
 const pages=[{id:'p1',name:'Manglar',access_token:'t1',instagram_business_account:{id:'178',username:'Manglar_Colombia'}},{id:'p2',name:'Sin token',instagram_business_account:{id:'9',username:'otra'}},{id:'p3',name:'Yates',access_token:'t3',instagram_business_account:{id:'555',username:'theyachtclub.boats'}}];
 const accounts=[{brand:'Manglar',instagram_user_id:'app-scoped-1',username:'manglar_colombia'},{brand:'the yacht club',instagram_user_id:'555',username:'distinto'},{brand:'Otra',instagram_user_id:'9',username:'otra'},{brand:'Nada',instagram_user_id:'1',username:''}];
 const matches=mod.matchPagesToInstagram(pages,accounts).map(m=>m.account.brand+'>'+m.page.id);
 assert.deepEqual(matches,['Manglar>p1','the yacht club>p3']);
});
test('Facebook app credentials prefer the Meta app over the Instagram app',()=>{
 assert.equal(mod.facebookAppCredentials(),null);
});
test('pages also match the professional Instagram id when the stored id is app-scoped',()=>{
 const pages=[{id:'p1',name:'Bahia Padel',access_token:'t1',instagram_business_account:{id:'17841400000000001'}}];
 const accounts=[{brand:'Bahía Pádel',instagram_user_id:'app-scoped-77',professional_id:'17841400000000001',username:'bahiapadelsc'},{brand:'Sin id',instagram_user_id:'app-scoped-78',username:'x'}];
 assert.deepEqual(mod.matchPagesToInstagram(pages,accounts).map(m=>m.account.brand+'>'+m.page.id),['Bahía Pádel>p1']);
});
