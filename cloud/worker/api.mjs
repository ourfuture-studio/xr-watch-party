const DAY=86400000,LEASE=75000,RETENTION=30*DAY;
const clean=(value,n)=>String(value??'').replace(/\s+/g,' ').trim().slice(0,n);
const roomName=value=>String(value??'').replace(/[^0-9A-Za-z가-힣_-]/g,'').slice(0,30)||'lounge';
const memberId=value=>typeof value==='string'&&/^[0-9A-Za-z_-]{8,64}$/.test(value)?value:null;
const characterOf=value=>['person','bear','bunny','cat','penguin','robot','tiger','chicken','dog'].includes(value)?value:'person';
const privateKey=value=>typeof value==='string'&&/^[\w-]{43}$/.test(value)?value:null;
const exactRoom=value=>typeof value==='string'&&/^[0-9A-Za-z가-힣_-]{1,30}$/.test(value)?value:null;
const fail=(status,message)=>{throw Object.assign(new Error(message),{status});};
const hash=async text=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(text))),x=>x.toString(16).padStart(2,'0')).join('');
const secret=()=>{const a=new Uint8Array(32);crypto.getRandomValues(a);return btoa(String.fromCharCode(...a)).replaceAll('+','-').replaceAll('/','_').replaceAll('=','');};
const equal=(a,b)=>{if(typeof a!=='string'||typeof b!=='string'||a.length!==b.length)return false;let n=0;for(let i=0;i<a.length;i++)n|=a.charCodeAt(i)^b.charCodeAt(i);return n===0;};
const parse=value=>{try{return JSON.parse(value);}catch{return null;}};
export const responseHeaders={
 'Cache-Control':'no-store, private','X-Content-Type-Options':'nosniff','Referrer-Policy':'strict-origin-when-cross-origin','X-Frame-Options':'DENY',
 'Permissions-Policy':'microphone=(self), camera=(), geolocation=()',
 'Content-Security-Policy':"default-src 'self'; script-src 'self' 'unsafe-inline' https://cdn.jsdelivr.net https://cdnjs.cloudflare.com https://www.youtube.com https://s.ytimg.com; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com; img-src 'self' data: blob: https://i.ytimg.com https://*.ytimg.com; connect-src 'self' https://cdn.jsdelivr.net https://i.ytimg.com https://www.youtube.com; frame-src https://www.youtube.com https://www.youtube-nocookie.com; media-src 'self' blob:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'"
};
const memberView=m=>({id:m.id,name:m.name,color:m.color,character:characterOf(m.character),seat:m.seat,mic:!!m.mic});
function videoNow(room,titles={},now=Date.now()){
 if(!room?.video_id)return null;
 return {id:room.video_id,playing:!!room.video_playing,t:Math.round((room.video_t+(room.video_playing?Math.max(0,now/1000-room.video_at):0))*100)/100,title:titles[room.video_id]||''};
}
function eventStatement(db,room,message,now,{target=null,exclude=null}={}){return db.prepare('INSERT INTO events(room,target,exclude_id,message,created_at) VALUES(?,?,?,?,?)').bind(room,target,exclude,JSON.stringify(message),now);}
function logStatement(db,room,message,now){return db.prepare('INSERT INTO logs(room,message,ts) VALUES(?,?,?)').bind(room,JSON.stringify(message),now);}
async function rate(db,key,max,windowMs,now){
 const bucket=key+':'+Math.floor(now/windowMs);
 const row=await db.prepare('INSERT INTO rate_limits(bucket,count,expires_at) VALUES(?,1,?) ON CONFLICT(bucket) DO UPDATE SET count=count+1 WHERE count<? RETURNING count').bind(bucket,now+windowMs*2,max).first();
 if(!row)fail(429,'요청이 많아요. 잠시 후 다시 시도해 주세요.');
}
async function guest(request,db,now,create=false){
 const token=(request.headers.get('cookie')||'').split(';').map(x=>x.trim()).find(x=>x.startsWith('watch_guest='))?.slice(12);
 if(token&&/^[\w-]{43}$/.test(token)){const digest=await hash(token),row=await db.prepare('SELECT hash FROM sessions WHERE hash=? AND expires_at>?').bind(digest,now).first();if(row)return {hash:digest};}
 if(!create)fail(401,'입장 화면에서 다시 접속해 주세요.');
 const ip=await hash(request.headers.get('CF-Connecting-IP')||'local');await rate(db,'guest:'+ip,60,3600000,now);
 const next=secret(),digest=await hash(next);await db.batch([db.prepare('INSERT INTO sessions(hash,expires_at) VALUES(?,?)').bind(digest,now+DAY),db.prepare('DELETE FROM sessions WHERE expires_at<?').bind(now),db.prepare('DELETE FROM grants WHERE expires_at<?').bind(now),db.prepare('DELETE FROM rate_limits WHERE expires_at<?').bind(now)]);
 return {hash:digest,cookie:`watch_guest=${next}; Path=/; HttpOnly; SameSite=Strict; Max-Age=86400${new URL(request.url).protocol==='https:'?'; Secure':''}`};
}
async function authorized(db,room,session,now){if(!await db.prepare('SELECT room FROM grants WHERE room=? AND session_hash=? AND expires_at>?').bind(room,session.hash,now).first()){if(!await db.prepare('SELECT name FROM rooms WHERE name=?').bind(room).first())fail(410,'방이 삭제되었거나 더 이상 사용할 수 없어요.');fail(403,'이 방의 초대 링크로 입장해 주세요.');}}
async function canManage(room,session,key){return room.creator_session===session.hash||!!(room.creator_key_hash&&privateKey(key)&&equal(await hash(key),room.creator_key_hash));}
async function expire(db,room,now){
 const stale=await db.prepare('SELECT id,name FROM members WHERE room=? AND last_seen<?').bind(room,now-LEASE).all();
 for(const old of stale.results){const result=await db.prepare('DELETE FROM members WHERE room=? AND id=? AND last_seen<?').bind(room,old.id,now-LEASE).run();if(result.meta.changes){const e={type:'sys',text:`${old.name}님이 나갔어요`,ts:now/1000};await db.batch([logStatement(db,room,e,now),eventStatement(db,room,{type:'leave',id:old.id,entry:e},now)]);}}
}
async function snapshot(db,room,now){
 const rows=await db.batch([db.prepare('SELECT * FROM rooms WHERE name=?').bind(room),db.prepare('SELECT * FROM members WHERE room=? AND last_seen>=? ORDER BY seat').bind(room,now-LEASE),db.prepare('SELECT video_id,title FROM titles WHERE room=?').bind(room),db.prepare('SELECT message FROM (SELECT seq,message FROM logs WHERE room=? AND ts>=? ORDER BY seq DESC LIMIT 300) ORDER BY seq').bind(room,now-RETENTION),db.prepare('SELECT COALESCE(MAX(seq),0) AS cursor FROM events WHERE room=?').bind(room)]);
 const titles=Object.fromEntries(rows[2].results.map(x=>[x.video_id,x.title]));return {members:rows[1].results.map(memberView),video:videoNow(rows[0].results[0],titles,now),titles,log:rows[3].results.map(x=>parse(x.message)).filter(Boolean),cursor:rows[4].results[0].cursor};
}
async function join(request,db,session,data,now){
 const room=roomName(data.room),id=memberId(data.id);if(!id)fail(400,'입장 정보를 확인해 주세요.');
 await rate(db,'join:'+session.hash,30,60000,now);
 await db.batch([db.prepare('DELETE FROM events WHERE created_at<?').bind(now-120000),db.prepare('DELETE FROM logs WHERE ts<?').bind(now-RETENTION)]);
 let found=await db.prepare('SELECT * FROM rooms WHERE name=?').bind(room).first(),inviteKey=null,ownerKey=null;
 if(await db.prepare('SELECT name FROM deleted_rooms WHERE name=?').bind(room).first())fail(410,'삭제된 방이에요. 새 방은 다른 이름으로 만들어 주세요.');
 const supplied=typeof data.key==='string'&&/^[\w-]{43}$/.test(data.key)?data.key:null;
 if(!found){
  if(data.key)fail(404,'초대받은 방을 찾지 못했어요. 초대 링크를 확인해 주세요.');
  const ip=await hash(request.headers.get('CF-Connecting-IP')||'local');await rate(db,'create:'+ip,10,DAY,now);
  inviteKey=secret();ownerKey=secret();const result=await db.prepare('INSERT OR IGNORE INTO rooms(name,key_hash,creator_session,creator_key_hash,created_at) SELECT ?,?,?,?,? WHERE (SELECT COUNT(*) FROM rooms)<64 AND NOT EXISTS(SELECT 1 FROM deleted_rooms WHERE name=?)').bind(room,await hash(inviteKey),session.hash,await hash(ownerKey),now,room).run();
  found=await db.prepare('SELECT * FROM rooms WHERE name=?').bind(room).first();if(!found){if(await db.prepare('SELECT name FROM deleted_rooms WHERE name=?').bind(room).first())fail(410,'삭제된 방이에요. 새 방은 다른 이름으로 만들어 주세요.');fail(429,'만들 수 있는 방 수에 도달했어요. 기존 초대 링크를 사용해 주세요.');}
  if(!result.meta.changes){inviteKey=null;ownerKey=null;}
 }
 const canDelete=await canManage(found,session,data.ownerKey);
 if(!inviteKey){const grant=await db.prepare('SELECT room FROM grants WHERE room=? AND session_hash=? AND expires_at>?').bind(room,session.hash,now).first();if(supplied&&equal(await hash(supplied),found.key_hash))inviteKey=supplied;else if(!grant&&!canDelete)fail(403,'이미 있는 방이에요. 초대 링크로 입장하거나 다른 방 이름을 정해 주세요.');}
 if(found.creator_session===session.hash&&!found.creator_key_hash){const next=secret(),issued=await db.prepare('UPDATE rooms SET creator_key_hash=? WHERE name=? AND key_hash=? AND creator_session=? AND creator_key_hash IS NULL').bind(await hash(next),room,found.key_hash,session.hash).run();if(issued.meta.changes)ownerKey=next;}
 await db.prepare('INSERT INTO grants(room,session_hash,expires_at) VALUES(?,?,?) ON CONFLICT(room,session_hash) DO UPDATE SET expires_at=excluded.expires_at').bind(room,session.hash,now+RETENTION).run();
 await expire(db,room,now);
 let old=await db.prepare('SELECT * FROM members WHERE room=? AND id=?').bind(room,id).first();
 if(old&&old.session_hash!==session.hash){const released=await db.prepare('DELETE FROM members WHERE room=? AND id=? AND session_hash=? AND NOT EXISTS(SELECT 1 FROM sessions WHERE hash=? AND expires_at>?)').bind(room,id,old.session_hash,old.session_hash,now).run();if(!released.meta.changes)fail(403,'사용 중인 참가자 정보예요. 새 창에서 다시 입장해 주세요.');old=null;}
 const name=clean(data.name,16)||'손님',color=/^#[0-9a-fA-F]{6}$/.test(data.color||'')?data.color:'#6ea8ff',character=characterOf(data.character);
 if(old)await db.prepare('UPDATE members SET last_seen=?,name=?,color=?,character=?,mic=0 WHERE room=? AND id=? AND session_hash=?').bind(now,name,color,character,room,id,session.hash).run();
 else{
  const claim=await db.prepare('INSERT OR IGNORE INTO members(room,id,session_hash,name,color,character,seat,last_seen) SELECT ?,?,?,?,?,?,column1,? FROM (VALUES (0),(1),(2),(3),(4),(5),(6),(7)) WHERE column1 NOT IN(SELECT seat FROM members WHERE room=?) ORDER BY column1 LIMIT 1').bind(room,id,session.hash,name,color,character,now,room).run();
  if(!claim.meta.changes)fail(409,'이 방은 8명이 모두 입장해 있어요.');
  const you=await db.prepare('SELECT * FROM members WHERE room=? AND id=?').bind(room,id).first(),e={type:'sys',text:`${name}님이 들어왔어요`,ts:now/1000};
  await db.batch([logStatement(db,room,e,now),eventStatement(db,room,{type:'join',member:memberView(you),entry:e},now,{exclude:id})]);
 }
 const all=await snapshot(db,room,now);return {...all,you:all.members.find(m=>m.id===id),inviteKey,ownerKey,canDelete,instance:await hash(found.key_hash)};
}
async function ownMember(db,room,id,session,now){
 await authorized(db,room,session,now);const me=await db.prepare('SELECT * FROM members WHERE room=? AND id=? AND session_hash=?').bind(room,id,session.hash).first();
 if(!me||me.last_seen<now-LEASE)fail(410,'연결이 오래 끊겼어요. 다시 입장해 주세요.');return me;
}
async function poll(db,session,q,now){
 const room=roomName(q.get('room')),id=memberId(q.get('id'));if(!id)fail(400,'참가자 정보를 확인해 주세요.');await ownMember(db,room,id,session,now);
 await db.prepare('UPDATE members SET last_seen=? WHERE room=? AND id=? AND session_hash=?').bind(now,room,id,session.hash).run();await expire(db,room,now);
 const cursor=Number(q.get('after')||0);if(!Number.isSafeInteger(cursor)||cursor<0)fail(400,'연결 순서를 확인해 주세요.');
 const rows=await db.batch([db.prepare('SELECT seq,message FROM events WHERE room=? AND seq>? AND created_at>=? AND (target IS NULL OR target=?) AND (exclude_id IS NULL OR exclude_id!=?) ORDER BY seq LIMIT 500').bind(room,cursor,now-120000,id,id),db.prepare('SELECT COALESCE(MAX(seq),0) AS cursor FROM events WHERE room=?').bind(room),db.prepare('SELECT * FROM members WHERE room=? AND last_seen>=? ORDER BY seat').bind(room,now-LEASE)]);
 if(rows[0].results.length>=500)fail(409,'새 소식이 많이 쌓였어요. 다시 입장해 주세요.');
 return {events:rows[0].results.map(e=>({seq:e.seq,message:parse(e.message)})),cursor:rows[1].results[0].cursor,members:rows[2].results.map(memberView)};
}
async function send(db,session,data,now){
 const room=roomName(data.room),id=memberId(data.from);if(!id)fail(400,'참가자 정보를 확인해 주세요.');const me=await ownMember(db,room,id,session,now);await rate(db,'send:'+session.hash,600,60000,now);
 const base={from:id,name:me.name,color:me.color,ts:now/1000},type=data.type;
 if(type==='bye'){
  const result=await db.prepare('DELETE FROM members WHERE room=? AND id=? AND session_hash=?').bind(room,id,session.hash).run();if(result.meta.changes){const e={type:'sys',text:`${me.name}님이 나갔어요`,ts:now/1000};await db.batch([logStatement(db,room,e,now),eventStatement(db,room,{type:'leave',id,entry:e},now)]);}return;
 }
 let message,log=null,options={},extra=[];
 if(['chat','note','link'].includes(type)){
  const text=clean(data.text,500);if(!text)fail(400,'내용을 입력해 주세요.');message={...base,type,text};if(data.voice)message.voice=true;
  if(type==='link'){let url;try{url=new URL(clean(data.url,500));}catch{fail(400,'웹 주소를 확인해 주세요.');}if(!['http:','https:'].includes(url.protocol)||url.username||url.password)fail(400,'http 또는 https 링크만 보낼 수 있어요.');message.url=url.href;}
  const state=await db.prepare('SELECT * FROM rooms WHERE name=?').bind(room).first(),v=videoNow(state,{},now);if(v){message.vid=v.id;message.vt=Math.round(v.t*10)/10;}log=message;
 }else if(type==='sync'){
  const vid=String(data.id||''),t=Number(data.t??0);if(!/^[\w-]{11}$/.test(vid)||!Number.isFinite(t)||t<0||t>86400*365)fail(400,'영상 재생 정보를 확인해 주세요.');
  const title=await db.prepare('SELECT title FROM titles WHERE room=? AND video_id=?').bind(room,vid).first();message={type:'sync',from:id,name:me.name,id:vid,playing:!!data.playing,t,title:title?.title||''};options.exclude=id;
  const entry={...base,type:'video',vid};extra.push(db.prepare('INSERT INTO logs(room,message,ts) SELECT ?,?,? WHERE EXISTS(SELECT 1 FROM rooms WHERE name=? AND (video_id IS NULL OR video_id!=?))').bind(room,JSON.stringify(entry),now,room,vid));
  extra.push(db.prepare('INSERT INTO events(room,message,created_at) SELECT ?,?,? WHERE EXISTS(SELECT 1 FROM rooms WHERE name=? AND (video_id IS NULL OR video_id!=?))').bind(room,JSON.stringify(entry),now,room,vid));
  extra.push(db.prepare('UPDATE rooms SET video_id=?,video_playing=?,video_t=?,video_at=? WHERE name=?').bind(vid,data.playing?1:0,t,now/1000,room));
 }else if(type==='title'){
  const vid=String(data.id||''),title=clean(data.title,120);if(!/^[\w-]{11}$/.test(vid)||!title)fail(400,'영상 제목을 확인해 주세요.');await db.prepare('INSERT OR IGNORE INTO titles(room,video_id,title) VALUES(?,?,?)').bind(room,vid,title).run();message={type:'title',id:vid,title};
 }else if(type==='react'){
  if(!['👏','😂','❤️','😮','🔥','🙏'].includes(data.emoji))fail(400,'지원하지 않는 리액션이에요.');message={type:'react',from:id,emoji:data.emoji};
 }else if(type==='mic'){
  extra.push(db.prepare('UPDATE members SET mic=? WHERE room=? AND id=? AND session_hash=?').bind(data.on?1:0,room,id,session.hash));message={type:'mic',from:id,on:!!data.on};
 }else if(type==='rtc'){
  const to=memberId(data.to),kind=data.kind,key=String(data.key||'');if(!to||to===id||!['offer','answer','ice'].includes(kind)||![id+'>'+to,to+'>'+id].includes(key))fail(400,'음성 연결 정보를 확인해 주세요.');
  if(!await db.prepare('SELECT id FROM members WHERE room=? AND id=? AND last_seen>=?').bind(room,to,now-LEASE).first())fail(409,'상대방이 방을 나갔어요.');
  message={type:'rtc',from:id,key,kind};if(kind==='ice'){if(!data.candidate||typeof data.candidate!=='object'||JSON.stringify(data.candidate).length>4000)fail(400,'음성 후보 정보를 확인해 주세요.');message.candidate=data.candidate;}else{if(!data.sdp||data.sdp.type!==kind||typeof data.sdp.sdp!=='string'||data.sdp.sdp.length>30000)fail(400,'음성 연결 제안을 확인해 주세요.');message.sdp={type:kind,sdp:data.sdp.sdp};}options.target=to;
 }else fail(400,'지원하지 않는 요청이에요.');
 if(log)extra.push(logStatement(db,room,log,now));extra.push(eventStatement(db,room,message,now,options));
 extra.push(db.prepare('DELETE FROM events WHERE room=? AND created_at<?').bind(room,now-120000));
 if(log||type==='sync')extra.push(db.prepare('DELETE FROM logs WHERE room=? AND (ts<? OR seq NOT IN(SELECT seq FROM logs WHERE room=? ORDER BY seq DESC LIMIT 1000))').bind(room,now-RETENTION,room));
 await db.batch(extra);
}
async function roomList(db,session,now,ownerKeys={}){
 if(!ownerKeys||typeof ownerKeys!=='object'||Array.isArray(ownerKeys)||Object.keys(ownerKeys).length>64||Object.entries(ownerKeys).some(([room,key])=>!exactRoom(room)||!privateKey(key)))fail(400,'방 관리 정보를 확인해 주세요.');
 const rows=await db.prepare('SELECT r.*,g.room AS accessible FROM rooms r LEFT JOIN grants g ON g.room=r.name AND g.session_hash=? AND g.expires_at>? ORDER BY r.created_at DESC LIMIT 64').bind(session.hash,now).all(),rooms=[];
 for(const room of rows.results){const canDelete=await canManage(room,session,Object.hasOwn(ownerKeys,room.name)?ownerKeys[room.name]:null);if(!room.accessible&&!canDelete)continue;const members=await db.prepare('SELECT name FROM members WHERE room=? AND last_seen>=? ORDER BY seat').bind(room.name,now-LEASE).all(),title=room.video_id?await db.prepare('SELECT title FROM titles WHERE room=? AND video_id=?').bind(room.name,room.video_id).first():null,last=await db.prepare('SELECT MAX(ts) AS ts FROM logs WHERE room=? AND ts>=?').bind(room.name,now-RETENTION).first();rooms.push({name:room.name,count:members.results.length,seats:8,people:members.results.map(m=>m.name),playing:room.video_playing?(title?.title||room.video_id):'',last:(last?.ts||0)/1000,canDelete,instance:await hash(room.key_hash)});}return {rooms};
}
async function deleteRoom(db,session,data,now){
 const room=exactRoom(data.room);if(!room||data.confirm!==room||typeof data.instance!=='string'||! /^[a-f0-9]{64}$/.test(data.instance))fail(400,'삭제할 방과 확인 정보를 확인해 주세요.');
 await rate(db,'delete:'+session.hash,20,60000,now);
 const found=await db.prepare('SELECT * FROM rooms WHERE name=?').bind(room).first();if(!found)fail(404,'이미 삭제되었거나 없는 방이에요.');
 if(!await canManage(found,session,data.ownerKey))fail(403,'이 방을 만든 사람만 삭제할 수 있어요.');
 if(!equal(data.instance,await hash(found.key_hash)))fail(409,'방 정보가 바뀌었어요. 목록을 새로 불러온 뒤 확인해 주세요.');
 const proof=privateKey(data.ownerKey)?await hash(data.ownerKey):null;
 const result=await db.batch([
  db.prepare('INSERT OR IGNORE INTO deleted_rooms(name,deleted_at) SELECT name,? FROM rooms WHERE name=? AND key_hash=? AND (creator_session=? OR creator_key_hash=?)').bind(now,room,found.key_hash,session.hash,proof),
  db.prepare('DELETE FROM rooms WHERE name=? AND key_hash=? AND (creator_session=? OR creator_key_hash=?)').bind(room,found.key_hash,session.hash,proof)
 ]);
 if(!result[1].meta.changes)fail(409,'방 상태가 바뀌었어요. 목록을 새로 불러와 주세요.');
 return {deleted:true,room};
}
async function rtcConfig(env,session,now){
 const iceServers=[{urls:'stun:stun.l.google.com:19302'}];
 const urls=String(env.TURN_URLS||'').split(',').map(x=>x.trim()).filter(x=>/^turns?:[^\s]+$/.test(x));
 if(!urls.length||!env.TURN_SHARED_SECRET)return {iceServers,relayConfigured:false};
 const username=Math.floor(now/1000+600)+':'+session.hash.slice(0,16),key=await crypto.subtle.importKey('raw',new TextEncoder().encode(env.TURN_SHARED_SECRET),{name:'HMAC',hash:'SHA-1'},false,['sign']);
 const signature=new Uint8Array(await crypto.subtle.sign('HMAC',key,new TextEncoder().encode(username)));iceServers.push({urls,username,credential:btoa(String.fromCharCode(...signature))});return {iceServers,relayConfigured:true};
}
async function readBody(request){
 const limit=64000,length=Number(request.headers.get('Content-Length')||0);if(length>limit)fail(413,'요청이 너무 커요.');
 const reader=request.body?.getReader();if(!reader)return '';
 const chunks=[];let size=0;try{while(true){const {value,done}=await reader.read();if(done)break;size+=value.byteLength;if(size>limit){await reader.cancel();fail(413,'요청이 너무 커요.');}chunks.push(value);}}finally{reader.releaseLock();}
 const bytes=new Uint8Array(size);let at=0;for(const part of chunks){bytes.set(part,at);at+=part.byteLength;}return new TextDecoder().decode(bytes);
}
export async function handleApi(request,env,{now=Date.now()}={}){
 const db=env.DB,url=new URL(request.url);let session,requestedRoom=null;
 const json=(value,status=200)=>Response.json(value,{status,headers:{...responseHeaders,...(session?.cookie?{'Set-Cookie':session.cookie}:{})}});
 try{
  if(!db)fail(503,'방 저장소 연결을 준비 중이에요.');
  if(request.headers.get('Sec-Fetch-Site')==='cross-site')fail(403,'이 사이트 화면에서 요청해 주세요.');
  if(request.method==='POST'&&request.headers.get('Origin')!==url.origin)fail(403,'요청한 사이트 주소를 확인해 주세요.');
  const creates=url.pathname==='/api/rooms'||url.pathname==='/api/join'||url.pathname==='/api/rooms/delete';session=await guest(request,db,now,creates);
  if(request.method==='GET'){
   if(url.pathname==='/api/rooms')return json(await roomList(db,session,now));
   if(url.pathname==='/api/poll')return json(await poll(db,session,url.searchParams,now));
   if(url.pathname==='/api/rtc-config'){
    if(!await db.prepare('SELECT m.id FROM members m JOIN grants g ON g.room=m.room AND g.session_hash=m.session_hash WHERE m.session_hash=? AND m.last_seen>=? AND g.expires_at>? LIMIT 1').bind(session.hash,now-LEASE,now).first())fail(403,'방에 입장한 뒤 음성을 켜 주세요.');
    await rate(db,'relay:'+session.hash,30,60000,now);return json(await rtcConfig(env,session,now));
   }
   if(url.pathname==='/api/state'||url.pathname==='/api/log'){const room=roomName(url.searchParams.get('room'));await authorized(db,room,session,now);const data=await snapshot(db,room,now);return json(url.pathname==='/api/state'?{video:data.video,titles:data.titles}:{log:data.log,titles:data.titles});}
  }
  if(request.method==='POST'){
   const text=await readBody(request),data=parse(text);if(!data||typeof data!=='object'||Array.isArray(data))fail(400,'요청 내용을 확인해 주세요.');
   requestedRoom=exactRoom(data.room);
   if(url.pathname==='/api/rooms')return json(await roomList(db,session,now,data.ownerKeys));
   if(url.pathname==='/api/rooms/delete')return json(await deleteRoom(db,session,data,now));
   if(url.pathname==='/api/join')return json(await join(request,db,session,data,now));
   if(url.pathname==='/api/send'){await send(db,session,data,now);return new Response(null,{status:204,headers:responseHeaders});}
  }
  fail(404,'요청한 기능을 찾지 못했어요.');
 }catch(error){if(!error.status&&requestedRoom&&/FOREIGN KEY constraint/i.test(error.message||'')&&await db.prepare('SELECT name FROM deleted_rooms WHERE name=?').bind(requestedRoom).first())return json({error:'방이 삭제되었거나 더 이상 사용할 수 없어요.'},410);if(!error.status)console.error('watch_api_failure',url.pathname,error.message);return json({error:error.status?error.message:'처리하지 못했어요. 잠시 후 다시 시도해 주세요.'},error.status||500);}
}
