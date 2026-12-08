import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

const html=readFileSync(new URL('../public/index.html',import.meta.url),'utf8');
const startMarker='/* ───────── 영상 컨트롤러 ───────── */';
const endMarker='/* ───────── 유튜브 플레이어 적용 ───────── */';
const start=html.indexOf(startMarker),end=html.indexOf(endMarker,start+startMarker.length);
assert.ok(start>=0&&end>start,'the production playback-controller markers must exist');
const controller=html.slice(start+startMarker.length,end);

function node(dataset={}){
 return {dataset,disabled:false,value:'',max:'',textContent:'',style:{},attributes:{},listeners:{},
  setAttribute(name,value){this.attributes[name]=String(value);},
  addEventListener(name,listener){this.listeners[name]=listener;}};
}

function harness(options={}){
 const nodes=new Map(['playbackToggle','playbackStatus','playbackSeek','playbackTime','playbackMute','playbackVolume','playbackVolumeValue','placeholder'].map(id=>[id,node()]));
 const actions=['back','toggle','forward','start'].map(action=>action==='toggle'?nodes.get('playbackToggle'):node({playbackAction:action}));
 actions[1].dataset.playbackAction='toggle';
 const state={now:10000,playerTime:50,duration:120,playerId:'aqz-KE-bpKQ',playerState:1,volume:100,muted:false,stopCount:0,
  applied:[],sent:[],apiCalls:[],toasts:[],intervals:[],stored:new Map(),
  serverState:{video:{id:'aqz-KE-bpKQ',playing:false,t:31}},...options};
 const player={getVideoData:()=>({video_id:state.playerId}),getDuration:()=>state.duration,getCurrentTime:()=>state.playerTime,getPlayerState:()=>state.playerState,
  setVolume:value=>{state.volume=value;},mute:()=>{state.muted=true;},unMute:()=>{state.muted=false;},stopVideo:()=>{state.stopCount++;}};
 const deps={state,player,video:{id:'aqz-KE-bpKQ',playing:true,t:20,at:10000},playerReady:true,es:{},applying:0,...options,
  $:selector=>{const result=nodes.get(selector.slice(1));assert.ok(result,'unknown controller node '+selector);return result;},
  $$:selector=>{assert.equal(selector,'[data-playback-action]');return actions;},
  store:{get:key=>state.stored.get(key)??null,set:(key,value)=>state.stored.set(key,value)},
  toast:message=>state.toasts.push(message),mmss:value=>String(Math.floor(value)),
  setInterval:(callback,ms)=>{state.intervals.push({callback,ms});return state.intervals.length;}};
 // Run the shipped controller, while stubbing browser/player and transport boundaries only.
 const factory=new Function('deps',`
  'use strict';
  const {$,$$,store,toast,mmss,setInterval}=deps;
  const performance={now:()=>deps.state.now},roomName='검수방',me={id:'member-test'};
  let player=deps.player,playerReady=deps.playerReady,video=deps.video,es=deps.es,applying=deps.applying;
  const expectedT=v=>v.playing?v.t+(performance.now()-v.at)/1000:v.t;
  async function applyVideo(value){
   deps.state.applied.push({...value});video={...value};applying=performance.now()+1200;
   deps.state.playerId=value.id;deps.state.playerTime=value.t;deps.state.playerState=value.playing?1:2;
  }
  async function send(message){deps.state.sent.push({...message});return deps.state.sendImpl?deps.state.sendImpl(message):{ok:true};}
  async function apiJson(url){deps.state.apiCalls.push(url);return deps.state.apiImpl?deps.state.apiImpl(url):deps.state.serverState;}
  ${controller}
  return {clampPlaybackTime,samplePlayback,renderPlaybackControls,requestPlaybackUpdate,changePlayback,toggleLocalMute,applyLocalVolume,
   configure(values){
    if('video' in values)video=values.video;if('playerReady' in values)playerReady=values.playerReady;
    if('es' in values)es=values.es;if('applying' in values)applying=values.applying;
    if('playbackBlocked' in values)playbackBlocked=values.playbackBlocked;
    renderPlaybackControls();
   },inspect:()=>({video,playerReady,playbackPending,playbackBlocked,localVolume,localMuted})};
 `);
 return {...factory(deps),state,nodes,actions};
}

test('pause sends the current player position and preserves the shared playback intent',async()=>{
 const h=harness({playerTime:73.25,duration:180,playerState:2});
 // A locally paused native player may be blocked by autoplay; the shared state is still playing.
 assert.equal(h.samplePlayback().playing,true);
 await h.changePlayback('toggle');
 assert.deepEqual(h.state.sent,[{type:'sync',id:'aqz-KE-bpKQ',playing:false,t:73.25}]);
 assert.equal(h.inspect().video.t,73.25);assert.equal(h.inspect().video.playing,false);
});

test('skip and seek retain a paused state and clamp to zero or the video duration',async()=>{
 const h=harness({playerTime:5,duration:60,video:{id:'aqz-KE-bpKQ',playing:false,t:5,at:10000}});
 await h.changePlayback('back');await h.changePlayback('forward');
 h.state.playerTime=57;h.configure({video:{id:'aqz-KE-bpKQ',playing:false,t:57,at:10000},applying:0});
 await h.changePlayback('forward');await h.changePlayback('start');
 await h.changePlayback('seek',999);await h.changePlayback('seek',-5);
 assert.deepEqual(h.state.sent.map(message=>message.t),[0,10,60,0,60,0]);
 assert.ok(h.state.sent.every(message=>message.playing===false));
 assert.equal(h.clampPlaybackTime(Infinity,60),0);assert.equal(h.clampPlaybackTime('42',60),42);
 assert.equal(h.clampPlaybackTime(99999999),31536000);
});

test('sampling falls back to the room timeline while loading, switching or autoplay-blocked',()=>{
 const h=harness({now:15000,playerTime:12,video:{id:'aqz-KE-bpKQ',playing:true,t:20,at:10000}});
 assert.equal(h.samplePlayback().t,12);
 h.configure({playerReady:false});assert.equal(h.samplePlayback().t,25);assert.equal(h.samplePlayback().duration,0);
 h.state.playerId='M7lc1UVf-VE';h.configure({playerReady:true});assert.equal(h.samplePlayback().t,25);
 h.state.playerId='aqz-KE-bpKQ';h.configure({playbackBlocked:true});assert.equal(h.samplePlayback().t,25);
 h.configure({playbackBlocked:false,applying:16000});assert.equal(h.samplePlayback().t,25);
});

test('controls stay disabled without a video, a ready player or a room connection',async()=>{
 const h=harness({video:null});
 const disabled=()=>{assert.ok(h.actions.every(button=>button.disabled));assert.equal(h.nodes.get('playbackSeek').disabled,true);assert.equal(h.nodes.get('playbackMute').disabled,true);assert.equal(h.nodes.get('playbackVolume').disabled,true);};
 disabled();await h.changePlayback('toggle');assert.equal(h.state.sent.length,0);
 h.configure({video:{id:'aqz-KE-bpKQ',playing:false,t:0,at:10000},playerReady:false});disabled();
 h.configure({playerReady:true,es:null});disabled();
 h.configure({es:{}});assert.ok(h.actions.every(button=>!button.disabled));assert.equal(h.nodes.get('playbackSeek').disabled,false);
 h.state.duration=0;h.renderPlaybackControls();assert.equal(h.nodes.get('playbackSeek').disabled,true);assert.ok(h.actions.every(button=>!button.disabled));
});

test('an in-flight update disables shared controls and prevents duplicate sends',async()=>{
 let finish;const h=harness({sendImpl:()=>new Promise(resolve=>{finish=resolve;})});
 const pending=h.changePlayback('toggle');
 await Promise.resolve();await Promise.resolve();
 assert.equal(h.inspect().playbackPending,true);assert.ok(h.actions.every(button=>button.disabled));assert.equal(h.nodes.get('playbackSeek').disabled,true);
 await h.changePlayback('forward');assert.equal(h.state.sent.length,1);
 finish({ok:true});await pending;
 assert.equal(h.inspect().playbackPending,false);assert.ok(h.actions.every(button=>!button.disabled));
});

test('a failed sync restores the authoritative server state and unlocks controls',async()=>{
 const h=harness({sendImpl:()=>undefined});
 await h.changePlayback('forward');
 assert.deepEqual(h.state.sent,[{type:'sync',id:'aqz-KE-bpKQ',playing:true,t:60}]);
 assert.deepEqual(h.state.applied.map(value=>({t:value.t,playing:value.playing})),[{t:60,playing:true},{t:31,playing:false}]);
 assert.deepEqual(h.state.apiCalls,['/api/state?room='+encodeURIComponent('검수방')+'&id=member-test']);
 assert.equal(h.inspect().video.t,31);assert.equal(h.inspect().video.playing,false);assert.equal(h.inspect().playbackPending,false);
 assert.ok(h.state.toasts.some(message=>message.includes('서버의 재생 상태')));
});

test('a failed sync clears the local video when the server has no active video',async()=>{
 const h=harness({sendImpl:()=>undefined,serverState:{video:null}});
 await h.changePlayback('forward');
 assert.equal(h.inspect().video,null);assert.equal(h.state.stopCount,1);assert.equal(h.nodes.get('placeholder').style.display,'');
 assert.ok(h.actions.every(button=>button.disabled));
});

test('playing again after the end restarts the shared video from zero',async()=>{
 const h=harness({playerTime:120,duration:120,playerState:0,video:{id:'aqz-KE-bpKQ',playing:false,t:120,at:10000}});
 await h.changePlayback('toggle');
 assert.deepEqual(h.state.sent,[{type:'sync',id:'aqz-KE-bpKQ',playing:true,t:0}]);
 assert.equal(h.inspect().video.playing,true);assert.equal(h.inspect().video.t,0);
});

test('when sync and server recovery both fail, the prior position returns with a visible error',async()=>{
 const h=harness({sendImpl:()=>undefined,apiImpl:()=>{throw new Error('network unavailable');}});
 await h.changePlayback('forward');
 assert.deepEqual(h.state.applied.map(value=>({t:value.t,playing:value.playing})),[{t:60,playing:true},{t:50,playing:true}]);
 assert.equal(h.state.sent.length,1);assert.equal(h.state.apiCalls.length,1);
 assert.equal(h.inspect().video.t,50);assert.equal(h.inspect().playbackPending,false);
 assert.match(h.nodes.get('playbackStatus').textContent,/공유 재생 상태를 확인하지 못했어요/);
 assert.ok(h.actions.every(button=>!button.disabled));
});

test('volume and mute apply only to this player without sending shared sync messages',()=>{
 const h=harness(),before={...h.inspect().video};
 h.applyLocalVolume(35);assert.equal(h.state.volume,35);assert.equal(h.state.muted,false);
 h.toggleLocalMute();assert.equal(h.state.muted,true);assert.equal(h.inspect().localMuted,true);
 h.applyLocalVolume(0);assert.equal(h.state.volume,0);assert.equal(h.state.muted,true);
 h.toggleLocalMute();assert.equal(h.state.volume,60);assert.equal(h.state.muted,false);
 assert.equal(h.state.stored.get('wp-volume'),'60');assert.equal(h.state.stored.get('wp-muted'),'false');
 h.applyLocalVolume(150);assert.equal(h.state.volume,100);h.applyLocalVolume(-10);assert.equal(h.state.volume,0);
 assert.deepEqual(h.inspect().video,before);assert.deepEqual(h.state.sent,[]);assert.deepEqual(h.state.apiCalls,[]);
});

test('resuming a locally autoplay-blocked player leaves the shared timeline unchanged',async()=>{
 const h=harness();h.configure({playbackBlocked:true});
 assert.equal(h.nodes.get('playbackToggle').textContent,'이 기기에서 재생');
 await h.changePlayback('toggle');
 assert.equal(h.inspect().playbackBlocked,false);assert.equal(h.inspect().video.playing,true);
 assert.equal(h.state.applied.length,1);assert.deepEqual(h.state.sent,[]);assert.deepEqual(h.state.apiCalls,[]);
});
