import test from 'node:test';
import assert from 'node:assert/strict';
import {handleApi} from '../worker/api.mjs';
import {localDb} from '../scripts/sqlite-adapter.mjs';

const origin='https://watch.example.test',start=1795737600000,day=86400000;
const childTables=['grants','members','titles','logs','events'];
const sha256=async value=>Buffer.from(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(value))).toString('hex');
function client(db,initialCookie=''){
 let cookie=initialCookie;
 const call=async(path,data,now=start,options={})=>{
  const headers={...(options.origin===null?{}:{Origin:options.origin??origin}),...(cookie?{Cookie:cookie}:{}),...(data===undefined?{}:{'Content-Type':'application/json'}),...options.headers};
  const response=await handleApi(new Request(origin+path,{method:options.method??(data===undefined?'GET':'POST'),headers,...(data===undefined?{}:{body:JSON.stringify(data)})}),{DB:db},{now});
  const set=response.headers.get('set-cookie');if(set)cookie=set.split(';')[0];
  const text=await response.text();return {status:response.status,body:text?JSON.parse(text):null,cookie};
 };
 call.cookie=()=>cookie;return call;
}
const join=(call,id,room='삭제검수',extra={},now=start)=>call('/api/join',{room,id,name:id,color:'#ffb86b',...extra},now);
const erase=(call,room,instance,extra={},now=start,options={})=>call('/api/rooms/delete',{room,instance,confirm:room,...extra},now,options);
const count=(db,table,room)=>db.sql.prepare('SELECT COUNT(*) AS n FROM '+table+' WHERE '+(table==='rooms'?'name':'room')+'=?').get(room).n;
const deleted=result=>assert.ok([200,204].includes(result.status),'deletion status '+result.status+': '+JSON.stringify(result.body));
const roomFrom=(response,name)=>response.body.rooms.find(room=>room.name===name);
function noOwnerSecret(value,key,storedHash){
 const text=JSON.stringify(value);assert.ok(!text.includes(key),'raw owner key leaked');assert.ok(!text.includes(storedHash),'stored owner hash leaked');
 assert.ok(value.ownerKey==null,'a response without a newly issued key must not return an owner secret');assert.ok(!text.includes('creator_key_hash'));assert.ok(!text.includes('creator_session'));
}

test('a creator outside the room deletes its five child tables atomically and preserves another room',async()=>{
 const db=localDb();try{
  const owner=client(db),guest=client(db),created=await join(owner,'owner-member'),other=await join(owner,'other-member','남겨둘방');
  assert.equal(created.status,200);assert.match(created.body.ownerKey,/^[\w-]{43}$/);assert.equal(created.body.canDelete,true);
  assert.equal(created.body.instance,await sha256(db.sql.prepare('SELECT key_hash FROM rooms WHERE name=?').get('삭제검수').key_hash));
  assert.equal((await join(guest,'guest-member','삭제검수',{key:created.body.inviteKey})).status,200);
  for(const room of ['삭제검수','남겨둘방']){
   const from=room==='삭제검수'?'owner-member':'other-member';
   assert.equal((await owner('/api/send',{room,from,type:'sync',id:'aqz-KE-bpKQ',playing:false,t:12})).status,204);
   assert.equal((await owner('/api/send',{room,from,type:'title',id:'aqz-KE-bpKQ',title:'보존할 영상'})).status,204);
   assert.equal((await owner('/api/send',{room,from,type:'chat',text:'기록 보존 범위 확인'})).status,204);
  }
  assert.equal((await owner('/api/send',{room:'삭제검수',from:'owner-member',type:'bye'})).status,204);
  const before=Object.fromEntries(childTables.map(table=>[table,count(db,table,'남겨둘방')]));
  for(const table of childTables)assert.ok(count(db,table,'삭제검수')>0,'fixture missing '+table);
  const result=await erase(owner,'삭제검수',created.body.instance);deleted(result);
  assert.equal(count(db,'rooms','삭제검수'),0);
  for(const table of childTables){assert.equal(count(db,table,'삭제검수'),0,table+' was not cascaded');assert.equal(count(db,table,'남겨둘방'),before[table]);}
  assert.equal(count(db,'rooms','남겨둘방'),1);assert.equal(db.sql.prepare('SELECT COUNT(*) AS n FROM deleted_rooms WHERE name=?').get('삭제검수').n,1);
  const listed=await owner('/api/rooms');assert.equal(roomFrom(listed,'삭제검수'),undefined);assert.equal(roomFrom(listed,'남겨둘방').canDelete,true);
  assert.equal(other.body.canDelete,true);
 }finally{db.close();}
});

test('guests, wrong owner proofs and cross-site deletion requests cannot remove a room',async()=>{
 const db=localDb();try{
  const owner=client(db),guest=client(db),created=await join(owner,'owner-member');await join(guest,'guest-member','삭제검수',{key:created.body.inviteKey});
  assert.equal((await erase(guest,'삭제검수',created.body.instance)).status,403);
  assert.equal((await erase(guest,'삭제검수',created.body.instance,{ownerKey:'A'.repeat(43)})).status,403);
  assert.equal((await erase(guest,'삭제검수',created.body.instance,{ownerKey:created.body.inviteKey})).status,403);
  assert.equal((await erase(owner,'삭제검수',created.body.instance,{},start,{origin:null})).status,403);
  assert.equal((await erase(owner,'삭제검수',created.body.instance,{},start,{origin:'https://evil.example'})).status,403);
  assert.equal((await erase(owner,'삭제검수',created.body.instance,{},start,{headers:{'Sec-Fetch-Site':'cross-site'}})).status,403);
  assert.equal(count(db,'rooms','삭제검수'),1);assert.equal(count(db,'members','삭제검수'),2);
 }finally{db.close();}
});

test('deletion requires exact valid names, explicit confirmation and the current room instance',async()=>{
 const db=localDb();try{
  const owner=client(db),created=await join(owner,'owner-member');
  for(const room of ['',null,42,['삭제검수'],'삭제검수!',' 삭제검수','삭제검수/../','x'.repeat(31)]){
   assert.equal((await owner('/api/rooms/delete',{room,instance:created.body.instance,confirm:room})).status,400,'invalid room '+JSON.stringify(room));
  }
  assert.equal((await erase(owner,'삭제검수',created.body.instance,{confirm:'다른방'})).status,400);
  assert.equal((await owner('/api/rooms/delete',{room:'삭제검수',instance:created.body.instance})).status,400);
  assert.equal((await owner('/api/rooms/delete',{room:'삭제검수',confirm:'삭제검수'})).status,400);
  assert.equal((await erase(owner,'삭제검수','0'.repeat(64))).status,409);
  assert.equal((await erase(owner,'없는방',created.body.instance)).status,404);
  assert.equal(count(db,'rooms','삭제검수'),1);
  // Simulate a stale UI snapshot without mutating ownership or other data.
  db.sql.prepare('UPDATE rooms SET key_hash=? WHERE name=?').run('a'.repeat(64),'삭제검수');
  assert.equal((await erase(owner,'삭제검수',created.body.instance)).status,409);
  const current=await sha256('a'.repeat(64));deleted(await erase(owner,'삭제검수',current));
  assert.equal((await erase(owner,'삭제검수',current)).status,404);
 }finally{db.close();}
});

test('a saved owner key recovers listing and deletion after the creator session expires',async()=>{
 const db=localDb();try{
  const owner=client(db),created=await join(owner,'owner-member'),oldCookie=owner.cookie(),later=start+day+1000;
  const recovered=await owner('/api/rooms',{ownerKeys:{삭제검수:created.body.ownerKey}},later);
  assert.equal(recovered.status,200);assert.notEqual(owner.cookie(),oldCookie);assert.equal(roomFrom(recovered,'삭제검수').canDelete,true);assert.equal(roomFrom(recovered,'삭제검수').instance,created.body.instance);
  noOwnerSecret(recovered.body,created.body.ownerKey,db.sql.prepare('SELECT creator_key_hash FROM rooms WHERE name=?').get('삭제검수').creator_key_hash);
  assert.equal((await erase(owner,'삭제검수',created.body.instance,{},later)).status,403);
  deleted(await erase(owner,'삭제검수',created.body.instance,{ownerKey:created.body.ownerKey},later));
  assert.equal(count(db,'rooms','삭제검수'),0);
 }finally{db.close();}
});

test('a continuously used tab can reclaim its member id after the old session expires',async()=>{
 const db=localDb();try{
  const owner=client(db),created=await join(owner,'owner-member'),oldCookie=owner.cookie();
  const oldMember=db.sql.prepare('SELECT * FROM members WHERE room=? AND id=?').get('삭제검수','owner-member');
  const expiry=start+day,later=expiry+1000;
  // The presence lease is still fresh, even though the guest credential has expired.
  db.sql.prepare('UPDATE members SET last_seen=? WHERE room=? AND id=?').run(expiry-1000,'삭제검수','owner-member');
  const listed=await owner('/api/rooms',{ownerKeys:{삭제검수:created.body.ownerKey}},later);
  assert.equal(listed.status,200);assert.notEqual(owner.cookie(),oldCookie);assert.equal(roomFrom(listed,'삭제검수').canDelete,true);
  assert.equal(count(db,'members','삭제검수'),1,'the fixture must retain the old fresh presence before rejoining');
  const joined=await join(owner,'owner-member','삭제검수',{ownerKey:created.body.ownerKey},later);
  assert.equal(joined.status,200);assert.equal(joined.body.you.id,'owner-member');assert.equal(joined.body.canDelete,true);
  const current=db.sql.prepare('SELECT * FROM members WHERE room=? AND id=?').get('삭제검수','owner-member');
  assert.notEqual(current.session_hash,oldMember.session_hash);assert.equal(count(db,'members','삭제검수'),1);
  deleted(await erase(owner,'삭제검수',joined.body.instance,{ownerKey:created.body.ownerKey},later));
  assert.equal(count(db,'rooms','삭제검수'),0);
 }finally{db.close();}
});

test('an active session cannot be displaced by another session reusing its member id',async()=>{
 const db=localDb();try{
  const owner=client(db),intruder=client(db),created=await join(owner,'owner-member');
  const before=db.sql.prepare('SELECT * FROM members WHERE room=? AND id=?').get('삭제검수','owner-member');
  for(const proof of [{key:created.body.inviteKey},{ownerKey:created.body.ownerKey}]){
   const attempted=await join(intruder,'owner-member','삭제검수',{...proof,name:'다른 세션'},start+1000);
   assert.equal(attempted.status,403);assert.equal(count(db,'members','삭제검수'),1);
   const current=db.sql.prepare('SELECT * FROM members WHERE room=? AND id=?').get('삭제검수','owner-member');
   assert.equal(current.session_hash,before.session_hash);assert.equal(current.name,before.name);
  }
  assert.equal((await owner('/api/send',{room:'삭제검수',from:'owner-member',type:'chat',text:'원래 세션 유지'},start+2000)).status,204);
  assert.equal((await intruder('/api/send',{room:'삭제검수',from:'owner-member',type:'chat',text:'가로채기'},start+2000)).status,410);
 }finally{db.close();}
});

test('owner proof can grant entry from a new session without exposing it to guests or records',async()=>{
 const db=localDb();try{
  const creator=client(db),guest=client(db),created=await join(creator,'owner-member'),proof=created.body.ownerKey;
  const stored=db.sql.prepare('SELECT creator_key_hash FROM rooms WHERE name=?').get('삭제검수').creator_key_hash;
  const invited=await join(guest,'guest-member','삭제검수',{key:created.body.inviteKey});assert.equal(invited.status,200);assert.equal(invited.body.canDelete,false);noOwnerSecret(invited.body,proof,stored);
  const guestList=await guest('/api/rooms',{ownerKeys:{삭제검수:created.body.inviteKey}});assert.equal(roomFrom(guestList,'삭제검수').canDelete,false);noOwnerSecret(guestList.body,proof,stored);
  const guestLog=await guest('/api/log?room='+encodeURIComponent('삭제검수'));assert.equal(guestLog.status,200);noOwnerSecret(guestLog.body,proof,stored);
  const stranger=client(db),wrongList=await stranger('/api/rooms',{ownerKeys:{삭제검수:'B'.repeat(43)}});assert.deepEqual(wrongList.body.rooms,[]);
  const recovered=await join(client(db),'recovered-owner','삭제검수',{ownerKey:proof});assert.equal(recovered.status,200);assert.equal(recovered.body.canDelete,true);assert.equal(recovered.body.instance,created.body.instance);noOwnerSecret(recovered.body,proof,stored);
 }finally{db.close();}
});

test('a legacy room can issue its missing owner key only to its current creator session',async()=>{
 const db=localDb();try{
  const owner=client(db),guest=client(db),created=await join(owner,'owner-member');
  db.sql.prepare('UPDATE rooms SET creator_key_hash=NULL WHERE name=?').run('삭제검수');
  const invited=await join(guest,'guest-member','삭제검수',{key:created.body.inviteKey});assert.equal(invited.body.canDelete,false);assert.ok(invited.body.ownerKey==null);
  assert.equal(db.sql.prepare('SELECT creator_key_hash FROM rooms WHERE name=?').get('삭제검수').creator_key_hash,null);
  const adopted=await join(owner,'owner-member');assert.equal(adopted.status,200);assert.equal(adopted.body.canDelete,true);assert.match(adopted.body.ownerKey,/^[\w-]{43}$/);
  assert.equal(db.sql.prepare('SELECT creator_key_hash FROM rooms WHERE name=?').get('삭제검수').creator_key_hash,await sha256(adopted.body.ownerKey));
  const repeated=await join(owner,'owner-member');assert.ok(repeated.body.ownerKey==null);
  deleted(await erase(owner,'삭제검수',adopted.body.instance));
 }finally{db.close();}
});

test('an expired legacy creator with only an invite cannot adopt deletion ownership',async()=>{
 const db=localDb();try{
  const owner=client(db),created=await join(owner,'owner-member');db.sql.prepare('UPDATE rooms SET creator_key_hash=NULL WHERE name=?').run('삭제검수');
  const later=start+day+1000,joined=await join(owner,'returned-member','삭제검수',{key:created.body.inviteKey},later);
  assert.equal(joined.status,200);assert.equal(joined.body.canDelete,false);assert.ok(joined.body.ownerKey==null);
  assert.equal(db.sql.prepare('SELECT creator_key_hash FROM rooms WHERE name=?').get('삭제검수').creator_key_hash,null);
  assert.equal((await erase(owner,'삭제검수',joined.body.instance,{},later)).status,403);
 }finally{db.close();}
});

test('deleted rooms disconnect old clients and cannot be recreated by old links or names',async()=>{
 const db=localDb();try{
  const owner=client(db),guest=client(db),created=await join(owner,'owner-member');await join(guest,'guest-member','삭제검수',{key:created.body.inviteKey});
  deleted(await erase(owner,'삭제검수',created.body.instance));
  assert.equal((await guest('/api/poll?room='+encodeURIComponent('삭제검수')+'&id=guest-member&after=0')).status,410);
  assert.equal((await guest('/api/send',{room:'삭제검수',from:'guest-member',type:'chat',text:'삭제 뒤 전송'})).status,410);
  assert.equal((await join(guest,'returned-guest','삭제검수',{key:created.body.inviteKey})).status,410);
  assert.equal((await join(client(db),'new-creator','삭제검수')).status,410);
  assert.equal(count(db,'rooms','삭제검수'),0);for(const table of childTables)assert.equal(count(db,table,'삭제검수'),0);
 }finally{db.close();}
});

test('deleting a room frees a capacity slot while its deleted name remains retired',async()=>{
 const db=localDb();try{
  const owner=client(db),created=await join(owner,'owner-member');
  const insert=db.sql.prepare('INSERT INTO rooms(name,key_hash,creator_session,created_at) VALUES(?,?,?,?)');
  for(let i=0;i<63;i++)insert.run('seed-room-'+i,'seed-hash-'+i,'seed-session',start+i);
  assert.equal(db.sql.prepare('SELECT COUNT(*) AS n FROM rooms').get().n,64);
  assert.equal((await join(owner,'capacity-member','추가방')).status,429);
  deleted(await erase(owner,'삭제검수',created.body.instance));
  const added=await join(owner,'capacity-member','추가방');assert.equal(added.status,200);
  assert.equal(db.sql.prepare('SELECT COUNT(*) AS n FROM rooms').get().n,64);
  assert.equal((await join(owner,'oldroom-member','삭제검수')).status,410);
 }finally{db.close();}
});

test('a send paused after membership authorization cannot resurrect a concurrently deleted room',async()=>{
 const db=localDb();try{
  const owner=client(db),guest=client(db),created=await join(owner,'owner-member');await join(guest,'guest-member','삭제검수',{key:created.body.inviteKey});
  let injected=false,recreationStatus;
  const wrap=(statement,query)=>({...statement,
   bind(...values){return wrap(statement.bind(...values),query);},
   async first(){
    const row=await statement.first();
    if(!injected&&row?.id==='guest-member'&&/FROM\s+members\b/i.test(query)&&/session_hash/i.test(query)){
     injected=true;deleted(await erase(owner,'삭제검수',created.body.instance));
     recreationStatus=(await join(client(db),'race-new-member','삭제검수')).status;
    }
    return row;
   }});
  const intercepted={...db,prepare:query=>wrap(db.prepare(query),query)};
  const stale=client(intercepted,guest.cookie()),result=await stale('/api/send',{room:'삭제검수',from:'guest-member',type:'chat',text:'경합 중 늦게 전송'});
  assert.equal(injected,true,'the fixture must interleave deletion after a valid member read');assert.equal(recreationStatus,410);
  assert.equal(result.status,410,'the disconnected sender must receive the deleted-room status');
  assert.equal(count(db,'rooms','삭제검수'),0);for(const table of childTables)assert.equal(count(db,table,'삭제검수'),0);
 }finally{db.close();}
});
