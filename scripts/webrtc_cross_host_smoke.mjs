import {login,readFixture,waitFixture} from './live_test_accounts.mjs';
import ts from 'typescript';
import { spawn, spawnSync } from 'node:child_process';
import { createServer } from 'node:http';
import { existsSync, mkdtempSync, readFileSync, rmSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const endpoint=process.env.NEXT_PUBLIC_SUPABASE_URL;
const key=process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
const runId=process.env.GITHUB_RUN_ID;
if(!endpoint||!key||!runId)throw Error('Missing Supabase public settings or GitHub run ID');
const localFixture=process.env.CHAT_FIXTURE_FILE?readFixture():null;
const role=process.env.FIXTURE_ROLE, nonce=localFixture?.nonce??process.env.FIXTURE_NONCE;
const fixtureRoom=localFixture?.room??process.env.FIXTURE_ROOM;
if(!['a','b'].includes(role)||!nonce||!fixtureRoom)throw Error('Missing isolated cross-host fixture');
const account=await login(role,nonce);
const {sb:supabase,user}=account;
if(localFixture)await waitFixture(account,fixtureRoom);
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
async function until(fn,limit,label,interval=700){
  const end=Date.now()+limit;let last;
  while(Date.now()<end){
    try{const v=await fn();if(v!==undefined&&v!==null&&v!==false)return v}catch(e){last=e}
    await sleep(interval);
  }
  throw Error(label+' timed out'+(last?': '+last.message:''));
}
function ok(result,label){if(result.error)throw Error(label+': '+result.error.message);return result.data}
const names=process.platform==='darwin'
? ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome','/Applications/Chromium.app/Contents/MacOS/Chromium']
: ['google-chrome','chromium','chromium-browser'];
const browser=names.find(n=>n.startsWith('/')?existsSync(n):spawnSync('which',[n],{stdio:'ignore'}).status===0);
if(!browser)throw Error('No Chrome found on '+process.platform);
const folder=mkdtempSync(join(tmpdir(),'tunnel-remote-p2p-'));
let server,chrome,socket,stderr='',me,roomId,evaluateBrowser,capture;
const out='test-evidence/cross-'+role;
mkdirSync(out,{recursive:true});
async function launch(){
  const source=ts.transpileModule(readFileSync(new URL('../src/lib/peerMedia.ts',import.meta.url),'utf8'),{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}}).outputText.replace(/from ['"]\.\/imageBackup['"]/g,"from '/backup-stub.js'");
  server=createServer((q,r)=>{if(q.url==='/peer-media.js'||q.url==='/backup-stub.js'){r.writeHead(200,{'content-type':'text/javascript'});r.end(q.url==='/peer-media.js'?source:'export async function queueImageBackup() {}');return;}r.writeHead(200,{'content-type':'text/html'});r.end('<!doctype html><title>Cross-host WebRTC smoke</title>')});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const flags=['--headless=new','--no-first-run','--use-fake-device-for-media-stream','--use-fake-ui-for-media-stream','--disable-background-networking','--disable-component-update','--no-default-browser-check','--remote-debugging-port=0','--user-data-dir='+folder];
  if(process.platform==='linux')flags.push('--no-sandbox','--disable-dev-shm-usage','--disable-gpu');
  flags.push('http://127.0.0.1:'+server.address().port);
  chrome=spawn(browser,flags,{stdio:['ignore','ignore','pipe']});
  chrome.stderr.on('data',v=>{stderr=(stderr+v.toString()).slice(-2000)});
  const portfile=join(folder,'DevToolsActivePort');
  await until(()=>{
    if(chrome.exitCode!==null)throw Error('Chrome exited '+chrome.exitCode+' '+stderr);
    return existsSync(portfile);
  },30000,'Chrome startup');
  const port=Number(readFileSync(portfile,'utf8').split('\n')[0]);
  const tab=await until(async()=>{
    const all=await (await fetch('http://127.0.0.1:'+port+'/json')).json();
    return all.find(v=>v.type==='page'&&v.url.startsWith('http://127.0.0.1:'));
  },15000,'Chrome page discovery');
  socket=new WebSocket(tab.webSocketDebuggerUrl);
  await Promise.race([
    new Promise((resolve,reject)=>{socket.addEventListener('open',resolve,{once:true});socket.addEventListener('error',reject,{once:true})}),
    new Promise((_,reject)=>setTimeout(()=>reject(Error('CDP connection timeout')),12000))
  ]);
  const pending=new Map();let counter=0;
  socket.addEventListener('message',event=>{
    const msg=JSON.parse(event.data),callback=pending.get(msg.id);
    if(callback){pending.delete(msg.id);msg.error?callback.reject(Error(JSON.stringify(msg.error))):callback.resolve(msg.result)}
  });
  const command=(method,params={})=>new Promise((resolve,reject)=>{const id=++counter;pending.set(id,{resolve,reject});socket.send(JSON.stringify({id,method,params}));});
  const evaluate=async expr=>{
    const result=await Promise.race([
      new Promise((resolve,reject)=>{
        const id=++counter;pending.set(id,{resolve,reject});
        socket.send(JSON.stringify({id,method:'Runtime.evaluate',params:{expression:expr,awaitPromise:true,returnByValue:true}}));
      }),
      new Promise((_,reject)=>setTimeout(()=>reject(Error('Browser script timeout')),120000).unref())
    ]);
    if(result.exceptionDetails)throw Error(result.exceptionDetails.exception?.description||result.exceptionDetails.text);
    return result.result?.value;
  };
  const origin='http://127.0.0.1:'+server.address().port;
  await command('Page.enable');
  await command('Emulation.setDeviceMetricsOverride',{width:390,height:844,deviceScaleFactor:1,mobile:true});
  await command('Emulation.setTouchEmulationEnabled',{enabled:true,maxTouchPoints:5});
  await command('Page.navigate',{url:origin});
  await until(()=>evaluate('location.origin==='+JSON.stringify(origin)+' && document.readyState==="complete" && isSecureContext && typeof RTCPeerConnection==="function"'),20000,'Secure browser document',150);
  capture=async name=>{const image=await command('Page.captureScreenshot',{format:'png',captureBeyondViewport:false});writeFileSync(out+'/'+name+'.png',Buffer.from(image.data,'base64'));};
  return evaluate;
}
const setup=[
"(async () => {",
"  const {PeerMedia}=await import('/peer-media.js');",
"  const pc=new RTCPeerConnection({iceServers:[{urls:'stun:stun.l.google.com:19302'}]});",
"  window.smoke={pc,channel:null,received:[]};",
"  function install(ch){",
"    if(ch.label==='media-v1'){smoke.media=new PeerMedia(ch,'cross-host:synthetic');return;}",
"    smoke.channel=ch;",
"    ch.onmessage=e=>{smoke.received.push(e.data);if(e.data.startsWith('ping:'))ch.send('pong:'+e.data.slice(5));};",
"  }",
"  pc.ondatachannel=e=>install(e.channel);",
"  smoke.makeOfferer=()=>{install(pc.createDataChannel('chat',{ordered:true}));install(pc.createDataChannel('media-v1',{ordered:true}));};",
"  smoke.local=async kind=>{",
"    await pc.setLocalDescription(kind==='offer'?await pc.createOffer():await pc.createAnswer());",
"    if(pc.iceGatheringState!=='complete')await Promise.race([",
"      new Promise(resolve=>{const check=()=>{if(pc.iceGatheringState==='complete'){pc.removeEventListener('icegatheringstatechange',check);resolve()}};pc.addEventListener('icegatheringstatechange',check);check()}),",
"      new Promise(resolve=>setTimeout(resolve,11000))",
"    ]);",
"    return pc.localDescription.toJSON();",
"  };",
"  smoke.stats=async()=>{const x=[...(await pc.getStats()).values()];",
"    const t=x.find(s=>s.type==='transport'&&s.selectedCandidatePairId);",
"    const pair=x.find(s=>s.id===t?.selectedCandidatePairId)||x.find(s=>s.type==='candidate-pair'&&s.nominated&&s.state==='succeeded');",
"    return {state:pc.connectionState,local:x.find(s=>s.id===pair?.localCandidateId)?.candidateType||'unknown',",
"      remote:x.find(s=>s.id===pair?.remoteCandidateId)?.candidateType||'unknown',",
"      rttMs:Number.isFinite(pair?.currentRoundTripTime)?Math.round(pair.currentRoundTripTime*1000):null};",
"  };",
"  return true;",
"})()"
].join('\n');
try {
  me=user.id;roomId=fixtureRoom;
  console.log('CROSS_HOST_PRIVATE_FIXTURE '+process.platform+' '+role);
  const match=ok(await supabase.from('matches').select('participants').eq('id',roomId).single(),'Read pair');
  const initiator=match.participants[0]===me;
  console.log('MATCH_ID='+roomId+' ROLE='+(initiator?'offer':'answer'));
  // Synchronize both independent runner jobs by exercising the real HTTP
  // fallback before trying to negotiate WebRTC. This tests the fallback
  // regardless of whether the STUN path happens to work on this run.
  const prefix='TUNNEL-CROSSHOST-HTTP-'+runId+'-';
  ok(await supabase.from('messages').insert({
    id:crypto.randomUUID(),match_id:roomId,sender_id:me,
    content:prefix+process.platform,type:'text'
  }),'Write HTTP fallback');
  const visible=await until(async()=>{
    const result=ok(await supabase.from('messages').select('sender_id,content')
      .eq('match_id',roomId).like('content',prefix+'%'),'Read peer HTTP fallback');
    return new Set((result||[]).map(row=>row.sender_id)).size===2?result:null;
  },70000,'Both sides received HTTP fallback',650);
  console.log('HTTP_FALLBACK_PASS '+JSON.stringify({senders:new Set(visible.map(row=>row.sender_id)).size}));
  const evaluate=await launch();
  evaluateBrowser=evaluate;
  await evaluate(setup);
  if(initiator)await evaluate('smoke.makeOfferer()');
  const json=value=>JSON.stringify(value);
  async function write(kind,sdp,nonce){
    ok(await supabase.from('tunnel_webrtc_signals').upsert({
      match_id:roomId,sender_id:me,kind,sdp,negotiation_id:nonce,created_at:new Date().toISOString()
    },{onConflict:'match_id,sender_id'}),'Send '+kind);
  }
  async function poll(kind,nonce){
    let query=supabase.from('tunnel_webrtc_signals').select('sdp,negotiation_id')
      .eq('match_id',roomId).neq('sender_id',me).eq('kind',kind);
    if(nonce)query=query.eq('negotiation_id',nonce);
    const data=ok(await query.maybeSingle(),'Receive '+kind);
    return data?.sdp&&data.negotiation_id?data:null;
  }
  if(initiator){
    const sdp=await evaluate("smoke.local('offer')");
    const nonce=crypto.randomUUID();
    await write('offer',sdp,nonce);
    const answer=await until(()=>poll('answer',nonce),85000,'Remote answer');
    await evaluate('smoke.pc.setRemoteDescription('+json(answer.sdp)+')');
  }else{
    const offer=await until(()=>poll('offer'),85000,'Remote offer');
    await evaluate('smoke.pc.setRemoteDescription('+json(offer.sdp)+')');
    await write('answer',await evaluate("smoke.local('answer')"),offer.negotiation_id);
  }
  await until(()=>evaluate("smoke.channel?.readyState==='open'"),40000,'Cross-host P2P connection',500);
  const marker='remote-'+runId;
  const begin=Date.now();
  if(initiator)await evaluate('smoke.channel.send('+json('ping:'+marker)+')');
  const expected=(initiator?'pong:':'ping:')+marker;
  await until(()=>evaluate('smoke.received.includes('+json(expected)+')'),18000,'Cross-host P2P message',350);
  const stats=await evaluate('smoke.stats()');
  console.log('CROSS_HOST_TEXT_PASS '+JSON.stringify({runner:process.env.RUNNER_OS||process.platform,
    initiator,elapsedMs:initiator?Date.now()-begin:null,stats}));
  const mediaTest=String.raw`(async(initiator)=>{
    const wait=async(fn,label,ms=35000)=>{const end=Date.now()+ms;while(Date.now()<end){if(fn())return;await new Promise(r=>setTimeout(r,100));}throw Error(label+' timeout');};
    await wait(()=>smoke.media?.snapshot().ready,'media channel');
    const m=smoke.media;
    if(initiator){
      const canvas=document.createElement('canvas');canvas.width=320;canvas.height=180;
      const ctx=canvas.getContext('2d');ctx.fillStyle='#347';ctx.fillRect(0,0,320,180);ctx.fillStyle='#fff';ctx.fillText('CROSS HOST CI',20,60);
      const jpeg=await new Promise(r=>canvas.toBlob(r,'image/jpeg'));
      await m.sendFile(new File([jpeg],'test.jpg',{type:'image/jpeg'}));
      await wait(()=>m.snapshot().items.length===1,'image acknowledged');
      const stream=canvas.captureStream(12),chunks=[];
      try{
        const recorder=new MediaRecorder(stream,{mimeType:'video/webm'});recorder.ondataavailable=e=>{if(e.data.size)chunks.push(e.data)};
        const stop=new Promise(r=>recorder.onstop=r);recorder.start(200);
        for(let i=0;i<10;i++){ctx.fillStyle=i%2?'#347':'#678';ctx.fillRect(0,0,320,180);await new Promise(r=>setTimeout(r,100));}
        recorder.stop();await stop;
        await m.sendFile(new File(chunks,'test.webm',{type:'video/webm'}));
      }finally{stream.getTracks().forEach(t=>t.stop());}
      await wait(()=>m.snapshot().items.length===2,'video acknowledged');
      m.invite('video');
    }else{
      await wait(()=>m.snapshot().items.length===2,'image and video delivered',65000);
      const file=m.snapshot().items[1];
      if(file.mime!=='video/webm')throw Error('bad video MIME');
      const v=document.createElement('video');v.muted=true;v.playsInline=true;v.src=URL.createObjectURL(file.blob);document.body.append(v);
      try{await v.play();await wait(()=>v.videoWidth>0&&v.currentTime>0.1,'video file decoded');}finally{v.pause();URL.revokeObjectURL(v.src);v.remove();}
      await wait(()=>m.snapshot().phase==='incoming','call invitation');
      await m.accept();
    }
    await wait(()=>m.snapshot().phase==='active'&&m.snapshot().remote?.getAudioTracks().length&&m.snapshot().remote?.getVideoTracks().length,'cross-host call',55000);
    const v=document.createElement('video');v.muted=true;v.autoplay=true;v.playsInline=true;v.srcObject=m.snapshot().remote;document.body.append(v);
    await v.play();await wait(()=>v.videoWidth>0&&v.readyState>=2,'remote camera decoded',35000);
    // Both sides prove decoded frames before either side hangs up.
    const audio=await m.pc.getStats();
    const audioBytes=[...audio.values()].filter(s=>s.type==='inbound-rtp'&&s.kind==='audio').reduce((n,s)=>n+(s.bytesReceived||0),0);
    if(audioBytes<=0)throw Error('No inbound audio RTP');
    document.body.style.cssText='margin:12px;font:16px system-ui;background:#fff;color:#171717';
    const title=document.createElement('h2');title.textContent='Cross-host P2P media';document.body.prepend(title);v.style.cssText='width:100%;max-width:366px';
    const status=document.createElement('p');status.textContent='Remote camera decoded; inbound audio: '+audioBytes+' bytes. Synthetic test devices; no TURN.';document.body.append(status);
    smoke.channel.send('media-pass:'+String(initiator));
    await wait(()=>smoke.received.includes('media-pass:'+String(!initiator)),'peer media success');
    const result={image:true,video:true,voice:true,videoCall:true,remoteSize:[v.videoWidth,v.videoHeight],audioBytes,synthetic:true};
    smoke.mediaResult=result;
    await wait(()=>smoke.captureDone===true,'capture',30000);
    if(initiator){await new Promise(r=>setTimeout(r,1000));m.finish();}
    await wait(()=>m.snapshot().phase==='idle','call hangup');
    v.remove();return result;
  })(`+JSON.stringify(initiator)+')';
  // Take the actual screenshot while both remote camera streams are active.
  const running=evaluate(mediaTest);
  const result=await Promise.race([running.then(()=>{throw Error('Media ended before screenshot');}),until(()=>evaluate('smoke.mediaResult||null'),105000,'Live remote camera result',200)]);
  await capture('mobile-cross-host-video');
  await evaluate('smoke.captureDone=true');
  const media=await running;
  writeFileSync(out+'/result.json',JSON.stringify({stats,...media},null,2));
  console.log('CROSS_HOST_MEDIA_PASS '+JSON.stringify(media));
}catch(error){
  console.error('CROSS_HOST_FAIL: '+(error.stack||error));
  writeFileSync(out+'/failure.json',JSON.stringify({phase:'cross-host',message:String(error.message).slice(0,300)},null,2));
  if(evaluateBrowser){
    try{
      const report=await evaluateBrowser([
        "(() => {",
        "  const count=(s,pattern)=>(s.match(new RegExp(pattern,'g'))||[]).length;",
        "  const summary=sdp=>({host:count(sdp,'typ host'),srflx:count(sdp,'typ srflx'),relay:count(sdp,'typ relay')});",
        "  return {connection:smoke.pc.connectionState,ice:smoke.pc.iceConnectionState,",
        "    iceGathering:smoke.pc.iceGatheringState,",
        "    local:summary(smoke.pc.localDescription?.sdp||''),",
        "    remote:summary(smoke.pc.remoteDescription?.sdp||'')};",
        "})()"
      ].join('\n'));
      console.log('ICE_DIAGNOSTIC '+JSON.stringify(report));
    }catch(failure){console.error('ICE diagnostics unavailable:',failure.message)}
  }
  if(stderr)console.error('Chrome diagnostic tail: '+stderr.slice(-450));
  process.exitCode=1;
}finally{
  if(me){
    try{if(roomId)await supabase.from('tunnel_webrtc_signals').delete().eq('match_id',roomId).eq('sender_id',me)}catch{}
    // The cleanup job deletes only the private fixture room and test accounts.
  }
  try{socket?.close()}catch{}
  try{chrome?.kill('SIGTERM')}catch{}
  if(chrome)await Promise.race([
    new Promise(resolve=>chrome.once('exit',resolve)),
    sleep(1800)
  ]);
  if(server)await new Promise(resolve=>server.close(resolve));
  try{rmSync(folder,{recursive:true,force:true,maxRetries:3,retryDelay:200})}
  catch(failure){console.warn('Temporary Chrome profile cleanup warning:',failure.message)}
  console.log('TEST_AUTH_CLEANUP_ID='+me+' TEST_RUN='+runId);
}
