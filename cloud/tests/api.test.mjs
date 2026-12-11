import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import {handleApi} from '../worker/api.mjs';
import {localDb} from '../scripts/sqlite-adapter.mjs';
const origin='https://watch.example.test',start=1795737600000;
function client(db){let cookie='';return async(path,data,now=start)=>{const r=await handleApi(new Request(origin+path,{method:data?'POST':'GET',headers:{Origin:origin,...(cookie?{Cookie:cookie}:{}),...(data?{'Content-Type':'application/json'}:{})},...(data?{body:JSON.stringify(data)}:{})}),{DB:db},{now});const set=r.headers.get('set-cookie');if(set)cookie=set.split(';')[0];return {status:r.status,body:r.status===204?null:await r.json(),cookie};};}
const join=(request,id,extra={},now=start)=>request('/api/join',{room:'친구들',id,name:id,color:'#ffb86b',...extra},now);

test('all nine characters reach their room roster; missing and unsupported choices use the default',async()=>{
 const db=localDb();try{
  // Split the nine choices across rooms so character coverage does not exceed eight seats.
  const groups=[['person','bear','bunny','cat','penguin'],['robot','tiger','chicken','dog']];
  for(const [index,choices] of groups.entries()){
   const room='캐릭터방'+index,id='member-default-'+index,owner=client(db),created=await join(owner,id,{room});
   assert.equal(created.status,200);assert.equal(created.body.you.character,'person');
   for(const character of choices){
    const result=await join(client(db),'character-'+character,{room,key:created.body.inviteKey,character});
    assert.equal(result.status,200);assert.equal(result.body.you.character,character);
    assert.equal(result.body.members.find(m=>m.id==='character-'+character).character,character);
   }
   const fallback=await join(client(db),'member-unknown-'+index,{room,key:created.body.inviteKey,character:'not-a-character'});
   assert.equal(fallback.status,200);assert.equal(fallback.body.you.character,'person');
   const roster=await owner('/api/poll?room='+encodeURIComponent(room)+'&id='+id+'&after=0');
   assert.equal(roster.status,200);assert.equal(roster.body.members.length,choices.length+2);
   for(const character of choices)assert.equal(roster.body.members.find(m=>m.id==='character-'+character).character,character);
   assert.equal(roster.body.members.find(m=>m.id==='member-unknown-'+index).character,'person');
  }
 }finally{db.close();}
});

test('an owner can change appearance on rejoin without changing seats or another room',async()=>{
 const db=localDb();try{
  const a=client(db),b=client(db),outsider=client(db),first=await join(a,'member-a',{character:'bear'});
  const second=await join(b,'member-b',{key:first.body.inviteKey,character:'bunny'});
  const other=await join(outsider,'member-other',{room:'다른방',character:'penguin'});
  assert.equal(other.status,200);
  let cursor=second.body.cursor;
  for(const [index,character] of ['tiger','chicken','dog'].entries()){
   const now=start+(index+1)*1000,name='새 이름 '+index;
   const changed=await join(a,'member-a',{character,name,color:'#7be0c3'},now);
   assert.equal(changed.status,200);assert.equal(changed.body.you.character,character);assert.equal(changed.body.you.name,name);assert.equal(changed.body.you.color,'#7be0c3');assert.equal(changed.body.you.seat,first.body.you.seat);
   const polled=await b('/api/poll?room=친구들&id=member-b&after='+cursor,null,now+500);
   assert.equal(polled.status,200);assert.equal(polled.body.members.length,2);
   assert.deepEqual(polled.body.members.find(m=>m.id==='member-a'),changed.body.you);
   assert.equal(polled.body.members.find(m=>m.id==='member-b').character,'bunny');
   cursor=polled.body.cursor;
  }
  assert.equal((await outsider('/api/poll?room=친구들&id=member-other&after=0')).status,403);
  assert.equal(db.sql.prepare('SELECT character FROM members WHERE room=? AND id=?').get('다른방','member-other').character,'penguin');
 }finally{db.close();}
});

test('the character and deletion migrations preserve existing rooms, members and chat history',()=>{
 const sql=new DatabaseSync(':memory:');try{
  sql.exec('PRAGMA foreign_keys=ON');sql.exec(readFileSync(new URL('../drizzle/0000_watch_party.sql',import.meta.url),'utf8'));
  sql.prepare('INSERT INTO rooms(name,key_hash,creator_session,created_at) VALUES(?,?,?,?)').run('legacy-room','test-key-hash','legacy-session',start);
  sql.prepare('INSERT INTO members(room,id,session_hash,name,color,seat,mic,last_seen) VALUES(?,?,?,?,?,?,?,?)').run('legacy-room','legacy-member','legacy-session','기존 참가자','#ffb86b',3,1,start);
  const entry=JSON.stringify({type:'chat',text:'기존 대화 기록'});sql.prepare('INSERT INTO logs(room,message,ts) VALUES(?,?,?)').run('legacy-room',entry,start);
  sql.exec(readFileSync(new URL('../drizzle/0001_member_character.sql',import.meta.url),'utf8'));
  sql.exec(readFileSync(new URL('../drizzle/0002_room_deletion.sql',import.meta.url),'utf8'));
  const member=sql.prepare('SELECT * FROM members WHERE room=? AND id=?').get('legacy-room','legacy-member');
  assert.equal(member.character,'person');assert.equal(member.name,'기존 참가자');assert.equal(member.seat,3);assert.equal(member.mic,1);assert.equal(member.last_seen,start);
  assert.equal(sql.prepare('SELECT key_hash FROM rooms WHERE name=?').get('legacy-room').key_hash,'test-key-hash');
  assert.equal(sql.prepare('SELECT creator_key_hash FROM rooms WHERE name=?').get('legacy-room').creator_key_hash,null);
  assert.equal(sql.prepare('SELECT COUNT(*) AS n FROM deleted_rooms').get().n,0);
  assert.equal(sql.prepare('SELECT message FROM logs WHERE room=?').get('legacy-room').message,entry);
 }finally{sql.close();}
});

test('cloud rooms keep invite capability private and require the session owning the member id',async()=>{
 const db=localDb();try{const a=client(db),b=client(db),stranger=client(db),owner=await join(a,'member-a');assert.equal(owner.status,200);assert.match(owner.body.inviteKey,/^[\w-]{43}$/);assert.match(owner.cookie,/watch_guest=/);
 assert.deepEqual((await stranger('/api/rooms')).body.rooms,[]);
 assert.equal((await stranger('/api/log?room=친구들')).status,403);
 assert.equal((await join(b,'member-b')).status,403);
 const guest=await join(b,'member-b',{key:owner.body.inviteKey});assert.equal(guest.status,200);assert.equal(guest.body.members.length,2);
 assert.equal((await b('/api/send',{room:'친구들',from:'member-a',type:'chat',text:'impersonated'})).status,410);
 assert.equal((await b('/api/poll?room=친구들&id=member-a&after=0')).status,410);
 assert.equal((await a('/api/rooms')).body.rooms[0].count,2);
 const wrongOrigin=await handleApi(new Request(origin+'/api/send',{method:'POST',headers:{Origin:'https://evil.example',Cookie:guest.cookie},body:'{}'}),{DB:db},{now:start});assert.equal(wrongOrigin.status,403);
 }finally{db.close();}
});
test('chat, note, playback and title persist across handlers; RTC reaches only its recipient',async()=>{
 const db=localDb();try{const a=client(db),b=client(db),c=client(db),ra=await join(a,'member-a');await join(b,'member-b',{key:ra.body.inviteKey});await join(c,'member-c',{key:ra.body.inviteKey});
 const msg=(type,values={})=>({type,room:'친구들',from:'member-a',...values});
 assert.equal((await a('/api/send',msg('sync',{id:'aqz-KE-bpKQ',playing:true,t:12}))).status,204);
 assert.equal((await a('/api/send',msg('title',{id:'aqz-KE-bpKQ',title:'함께 보는 영상'}))).status,204);
 assert.equal((await a('/api/send',msg('chat',{text:'따뜻한 인사'}),start+2000)).status,204);
 assert.equal((await a('/api/send',msg('note',{text:'이 장면을 기억해요'}),start+3000)).status,204);
 assert.equal((await a('/api/send',msg('rtc',{to:'member-b',key:'member-a>member-b',kind:'offer',sdp:{type:'offer',sdp:'test-offer'}}),start+4000)).status,204);
 const bp=await b('/api/poll?room=친구들&id=member-b&after=0',null,start+5000),cp=await c('/api/poll?room=친구들&id=member-c&after=0',null,start+5000);
 assert.ok(bp.body.events.some(e=>e.message.type==='rtc'));assert.ok(!cp.body.events.some(e=>e.message.type==='rtc'));
 const ap=await a('/api/poll?room=친구들&id=member-a&after=0',null,start+5000);assert.ok(!ap.body.events.some(e=>e.message.type==='sync'));
 const state=(await b('/api/state?room=친구들',null,start+5000)).body;assert.equal(state.video.t,17);assert.equal(state.video.title,'함께 보는 영상');
 const log=(await b('/api/log?room=친구들',null,start+5000)).body.log;assert.equal(log.find(e=>e.type==='chat').vt,14);assert.ok(log.some(e=>e.type==='note'));assert.ok(!log.some(e=>e.type==='rtc'));
 assert.deepEqual((await b('/api/poll?room=친구들&id=member-b&after='+bp.body.cursor,null,start+6000)).body.events,[]);
 }finally{db.close();}
});
test('eight seats are assigned once, excess join is refused, and abandoned seats are reclaimed',async()=>{
 const db=localDb();try{const a=client(db),r=await join(a,'member-0');const others=Array.from({length:7},(_,i)=>({call:client(db),id:'member-'+(i+1)}));
 for(const p of others)assert.equal((await join(p.call,p.id,{key:r.body.inviteKey})).status,200);
 const rows=db.sql.prepare('SELECT seat FROM members').all();assert.equal(new Set(rows.map(x=>x.seat)).size,8);
 assert.equal((await join(client(db),'member-8',{key:r.body.inviteKey})).status,409);
 await a('/api/poll?room=친구들&id=member-0&after=0',null,start+60000);
 const late=await join(client(db),'member-9',{key:r.body.inviteKey},start+80000);assert.equal(late.status,200);assert.equal(late.body.members.length,2);
 assert.equal((await others[0].call('/api/send',{room:'친구들',from:others[0].id,type:'chat',text:'expired'},start+80000)).status,410);
 }finally{db.close();}
});
test('leaving one room cannot change another room; invalid video or RTC is rejected',async()=>{
 const db=localDb();try{const a=client(db),b=client(db);await join(a,'member-a');await join(b,'member-b',{room:'다른방'});
 assert.equal((await a('/api/log?room=다른방')).status,403);
 assert.equal((await a('/api/send',{room:'친구들',from:'member-a',type:'sync',id:'bad',t:1})).status,400);
 assert.equal((await a('/api/send',{room:'친구들',from:'member-a',type:'rtc',to:'member-b',key:'member-a>member-b',kind:'offer',sdp:{type:'offer',sdp:'private'}})).status,409);
 assert.equal((await a('/api/send',{room:'친구들',from:'member-a',type:'bye'})).status,204);
 assert.equal(db.sql.prepare('SELECT COUNT(*) AS n FROM members WHERE room=?').get('다른방').n,1);
 }finally{db.close();}
});
test('TURN is optional; configured relay gets expiring credentials without exposing its shared secret',async()=>{
 const db=localDb();try{const a=client(db),r=await join(a,'member-a');const request=new Request(origin+'/api/rtc-config',{headers:{Cookie:r.cookie}});
 assert.equal((await (await handleApi(request,{DB:db},{now:start})).json()).relayConfigured,false);
 const configured=await (await handleApi(request,{DB:db,TURN_URLS:'turns:turn.example.test:443',TURN_SHARED_SECRET:'local-test-secret-only'},{now:start})).json();
 assert.equal(configured.relayConfigured,true);assert.equal(configured.iceServers.length,2);assert.ok(!JSON.stringify(configured).includes('local-test-secret-only'));assert.match(configured.iceServers[1].username,new RegExp('^'+Math.floor(start/1000+600)+':'));
 }finally{db.close();}
});
