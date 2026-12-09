// Real Chromium/Chrome WebRTC smoke test using the built-in CDP WebSocket.
// This does not require Puppeteer, Supabase credentials, TURN, or remote services.
import { spawn, spawnSync } from 'node:child_process';
import { createServer } from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import ts from 'typescript';
import { createServer as createViteServer } from 'vite';
import react from '@vitejs/plugin-react';
import {provision,login,ok} from './live_test_accounts.mjs';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const timeout = (ms, label) => new Promise((_, reject) =>
  setTimeout(() => reject(new Error(label + ' timed out after ' + ms + 'ms')), ms).unref());

const browserPath = [process.env.CHROME_BIN, 'google-chrome', 'chromium', 'chromium-browser']
  .filter(Boolean)
  .find((candidate) => spawnSync('which', [candidate], { encoding: 'utf8' }).status === 0);
if (!browserPath) {
  console.error('Chrome or Chromium is not installed on this runner.');
  process.exit(1);
}

const script = String.raw`(async () => {
  const deadline = (promise, ms, label) => Promise.race([
    promise,
    new Promise((_, reject) => setTimeout(() => reject(new Error(label + ' exceeded ' + ms + 'ms')), ms)),
  ]);
  if (!window.isSecureContext || typeof RTCPeerConnection !== 'function') {
    throw new Error('WebRTC not exposed in secure localhost Chromium context');
  }

  const a = new RTCPeerConnection({ iceServers: [] });
  const b = new RTCPeerConnection({ iceServers: [] });
  const stream = await navigator.mediaDevices.getUserMedia({audio:true,video:true});
  try {
    const tracks = new Set();
    b.ontrack=e=>tracks.add(e.track.kind);
    stream.getTracks().forEach(t=>a.addTrack(t,stream));
    let incoming;
    const received = new Promise((resolve) => {
      b.ondatachannel = (event) => {
        incoming=event.channel;
        incoming.binaryType='arraybuffer';
        event.channel.onmessage = (message) => resolve(message.data);
      };
    });
    const dataChannel = a.createDataChannel('tunnel-local-browser-smoke');
    const opened = new Promise((resolve) => {
      if (dataChannel.readyState === 'open') resolve();
      else dataChannel.onopen = resolve;
    });

    const gatheringComplete = (pc) => {
      if (pc.iceGatheringState === 'complete') return Promise.resolve();
      return deadline(new Promise(resolve => {
        const check = () => {
          if (pc.iceGatheringState === 'complete') {
            pc.removeEventListener('icegatheringstatechange', check);
            resolve();
          }
        };
        pc.addEventListener('icegatheringstatechange', check);
        check();
      }), 8000, 'ICE gathering');
    };

    await a.setLocalDescription(await a.createOffer());
    await gatheringComplete(a);
    await b.setRemoteDescription(a.localDescription);
    await b.setLocalDescription(await b.createAnswer());
    await gatheringComplete(b);
    await a.setRemoteDescription(b.localDescription);

    await deadline(opened, 12000, 'datachannel open');
    const start = performance.now();
    dataChannel.send('TUNNEL-P2P-BROWSER-OK');
    const delivered = await deadline(received, 3000, 'datachannel delivery');
    const latencyMs = Math.round(performance.now() - start);
    if (delivered !== 'TUNNEL-P2P-BROWSER-OK') throw new Error('Message corrupted in P2P channel');
    if (latencyMs > 1000) throw new Error('Local P2P delivery exceeded one second');
    const payload = new Uint8Array(16 * 1024).map((_,i)=>i%251);
    const chunks = [];
    const binary = new Promise(resolve=>{incoming.onmessage=e=>{chunks.push(new Uint8Array(e.data));if(chunks.length===8)resolve(chunks);};});
    for(let i=0;i<8;i++)dataChannel.send(payload);
    await deadline(binary,5000,'binary media chunks');
    if(chunks.some(c=>c.length!==payload.length||c.some((v,i)=>v!==payload[i])))throw Error('binary data corrupted');
    await deadline(new Promise(resolve=>{const t=setInterval(()=>{if(tracks.has('audio')&&tracks.has('video')){clearInterval(t);resolve();}},50);}),5000,'audio/video tracks');
    const stats=await b.getStats();
    const kinds=[...tracks];
    if(kinds.length!==2)throw Error('missing audio/video');
    // Exercise the application header validation directly from the source module.
    const {validHeader,PeerMedia}=await import('/peer-media.js');
    const id='d5b0a6ed-b631-45a3-b990-000000000001';
    if(!validHeader({id,mime:'video/mp4',size:128})||validHeader({id,mime:'application/pdf',size:128}))throw Error('media header validation failed');
    // Real application protocol, isolated from the production database and ImgBB.
    const pcA=new RTCPeerConnection({iceServers:[]}),pcB=new RTCPeerConnection({iceServers:[]});
    let ma,mb;
    const waitFor=async(fn,label,ms=15000)=>{const stop=Date.now()+ms;while(Date.now()<stop){if(fn())return;await new Promise(r=>setTimeout(r,50));}throw Error(label+' timeout');};
    const NativeRTC=window.RTCPeerConnection;
    // Only the CI call peer connections omit STUN so this test needs no external network.
    window.RTCPeerConnection=class extends NativeRTC{constructor(){super({iceServers:[]});}};
    try{
      const ch=pcA.createDataChannel('media-v1',{ordered:true});
      ma=new PeerMedia(ch,'ci-a:'+id);
      pcB.ondatachannel=e=>{mb=new PeerMedia(e.channel,'ci-b:'+id);};
      await pcA.setLocalDescription(await pcA.createOffer());await gatheringComplete(pcA);
      await pcB.setRemoteDescription(pcA.localDescription);
      await pcB.setLocalDescription(await pcB.createAnswer());await gatheringComplete(pcB);
      await pcA.setRemoteDescription(pcB.localDescription);
      await waitFor(()=>ma.snapshot().ready&&mb?.snapshot().ready,'application media channel');
      const canvas=document.createElement('canvas');canvas.width=320;canvas.height=240;
      const ctx=canvas.getContext('2d');ctx.fillStyle='#259';ctx.fillRect(0,0,320,240);
      const jpeg=await new Promise(resolve=>canvas.toBlob(resolve,'image/jpeg',0.8));
      await ma.sendFile(new File([jpeg],'ci.jpg',{type:'image/jpeg'}));
      await waitFor(()=>ma.snapshot().items.length===1&&mb.snapshot().items.length===1,'application image delivery');
      if(mb.snapshot().items[0].mime!=='image/jpeg')throw Error('wrong image type');
      ma.invite('voice');await waitFor(()=>mb.snapshot().phase==='incoming','call invite');
      await mb.accept();await waitFor(()=>ma.snapshot().phase==='active'&&mb.snapshot().phase==='active','voice call',25000);
      ma.requestVideo();await waitFor(()=>mb.snapshot().upgrade==='incoming','upgrade invite');
      mb.respondVideo(true);await waitFor(()=>ma.snapshot().kind==='video'&&mb.snapshot().kind==='video','video consent');
      await ma.toggleCamera();await mb.toggleCamera();
      await waitFor(()=>!ma.snapshot().cameraOff&&!mb.snapshot().cameraOff,'camera enabled');
      await ma.toggleCamera();if(!ma.snapshot().cameraOff||ma.snapshot().local.getVideoTracks().length)throw Error('camera track not stopped');
      ma.finish();await waitFor(()=>mb.snapshot().phase==='idle','hangup');
      return {passed:true,latencyMs,chunks:chunks.length,kinds,stats:stats.size,stateA:a.connectionState,stateB:b.connectionState,applicationImage:true,applicationVoice:true,applicationUpgrade:true,applicationHangup:true};
    } finally{ma?.close();mb?.close();pcA.close();pcB.close();window.RTCPeerConnection=NativeRTC;}
  } finally {
    stream.getTracks().forEach(t=>t.stop());
    a.close();
    b.close();
  }
})()`;

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tunnel-chrome-'));
const mediaCode=ts.transpileModule(fs.readFileSync(new URL('../src/lib/peerMedia.ts',import.meta.url),'utf8'),{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}}).outputText.replace(/from ['"]\.\/imageBackup['"]/g,"from '/backup-stub.js'");
const server = createServer((request, response) => {
  if(request.url==='/peer-media.js'||request.url==='/backup-stub.js'){
    response.writeHead(200,{'Content-Type':'text/javascript'});response.end(request.url==='/peer-media.js'?mediaCode:'export async function queueImageBackup() {}');return;
  }
  response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
  response.end('<!doctype html><html lang="en"><title>Tunnel P2P Browser Smoke</title></html>');
});
let chrome;
let chromeStopped = false;
let chromeFailure = '';
let chromeStderr = '';
let socket;
let uiServer;
let liveFixture;
const live=process.env.CHAT_LIVE_ACCEPTANCE==='1';
try {
  if(live) liveFixture=await provision(['a','b','outsider','admin']);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const localPort = server.address().port;
  chrome = spawn(browserPath, [
    '--headless=new', '--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage',
    '--use-fake-device-for-media-stream','--use-fake-ui-for-media-stream',
    '--disable-background-networking', '--disable-extensions', '--disable-component-update',
    '--no-first-run', '--no-default-browser-check', '--remote-debugging-port=0',
    '--user-data-dir=' + dir, 'http://127.0.0.1:' + localPort,
  ], { stdio: ['ignore', 'ignore', 'pipe'] });
  chrome.stderr?.on('data', (chunk) => {
    chromeStderr = (chromeStderr + String(chunk)).slice(-5000);
  });
  chrome.once('exit', (code, signal) => {
    chromeStopped = true;
    chromeFailure = 'Chrome exited (' + code + ', ' + signal + ')';
  });

  const portFile = path.join(dir, 'DevToolsActivePort');
  const started = Date.now();
  while (!fs.existsSync(portFile)) {
    if (chromeStopped) throw new Error(chromeFailure + ': ' + chromeStderr);
    if (Date.now() - started > 60000) {
      throw new Error('Chrome DevTools startup timeout: ' + chromeStderr);
    }
    await sleep(100);
  }

  const chromePort = Number(fs.readFileSync(portFile, 'utf8').split('\n')[0]);
  const pages = await Promise.race([
    fetch('http://127.0.0.1:' + chromePort + '/json').then((res) => res.json()),
    timeout(6000, 'DevTools page enumeration'),
  ]);
  const tab = pages.find((page) => page.type === 'page' && page.url.startsWith('http://127.0.0.1:')) || pages.find(page=>page.type==='page');
  if (!tab?.webSocketDebuggerUrl) throw new Error('No Chrome page target available');

  socket = new WebSocket(tab.webSocketDebuggerUrl);
  await Promise.race([
    new Promise((resolve, reject) => {
      socket.addEventListener('open', resolve, { once: true });
      socket.addEventListener('error', reject, { once: true });
    }),
    timeout(6000, 'DevTools websocket connection'),
  ]);

  let id = 0;
  const callbacks = new Map();
  socket.addEventListener('message', (event) => {
    const message = JSON.parse(event.data);
    const callback = callbacks.get(message.id);
    if (callback) {
      callbacks.delete(message.id);
      if (message.error) callback.reject(new Error(JSON.stringify(message.error)));
      else callback.resolve(message.result);
    }
  });
  const command = (method, params) => new Promise((resolve, reject) => {
    const next = ++id;
    callbacks.set(next, { resolve, reject });
    socket.send(JSON.stringify({ id: next, method, params }));
  });

  await command('Page.navigate',{url:'http://127.0.0.1:'+localPort});
  const readyUntil=Date.now()+12000;
  let ready=false;
  while(Date.now()<readyUntil){
    const check=await command('Runtime.evaluate',{expression:"location.origin === 'http://127.0.0.1:"+localPort+"' && document.readyState === 'complete' && isSecureContext && typeof RTCPeerConnection === 'function'",returnByValue:true}).catch(()=>null);
    if(check?.result?.value===true){ready=true;break;}await sleep(150);
  }
  if(!ready)throw Error('Secure localhost browser page did not initialize');
  const report = await Promise.race([
    command('Runtime.evaluate', { expression: script, awaitPromise: true, returnByValue: true }),
    timeout(110000, 'WebRTC browser test'),
  ]);
  if (report.exceptionDetails) throw new Error(report.exceptionDetails.text +
    ': ' + (report.exceptionDetails.exception?.description || 'unknown browser error'));
  if (report.result?.value?.passed !== true) throw new Error('Browser test returned no successful result');
  console.log('PASS: real Chromium P2P text, binary chunks, audio/video tracks and media validation, ' +
    JSON.stringify(report.result.value));
  fs.mkdirSync('test-evidence',{recursive:true});
  fs.writeFileSync('test-evidence/protocol-results.json',JSON.stringify(report.result.value,null,2));
  if(process.env.CHAT_STRESS==='1'){
    const stress="(async(count)=>{\n  const {PeerMedia}=await import('/peer-media.js');\n  const native=window.RTCPeerConnection, devices=navigator.mediaDevices, getMedia=devices.getUserMedia.bind(devices);\n  const input=await getMedia({audio:true,video:false});\n  const pairs=[];\n  const start=performance.now();\n  const sleep=ms=>new Promise(r=>setTimeout(r,ms));\n  async function until(fn,label,ms=60000){const end=Date.now()+ms;while(Date.now()<end){if(await fn())return;await sleep(100);}throw Error(label+' timeout');}\n  const gather=pc=>until(()=>pc.iceGatheringState==='complete','ICE',20000);\n  window.RTCPeerConnection=class extends native{constructor(){super({iceServers:[]});}};\n  devices.getUserMedia=async()=>new MediaStream(input.getAudioTracks().map(t=>t.clone()));\n  try{\n    const make=async index=>{\n      const a=new RTCPeerConnection(),b=new RTCPeerConnection(),entry={a,b,index};pairs.push(entry);\n      const ch=a.createDataChannel('media-v1',{ordered:true});\n      entry.ma=new PeerMedia(ch,'stress-a:'+index);\n      b.ondatachannel=e=>{entry.mb=new PeerMedia(e.channel,'stress-b:'+index);};\n      await a.setLocalDescription(await a.createOffer());await gather(a);\n      await b.setRemoteDescription(a.localDescription);await b.setLocalDescription(await b.createAnswer());await gather(b);\n      await a.setRemoteDescription(b.localDescription);\n      await until(()=>entry.ma.snapshot().ready&&entry.mb?.snapshot().ready,'pair '+index);\n      return entry;\n    };\n    const outcomes=await Promise.allSettled(Array.from({length:count/2},(_,i)=>make(i)));\n    if(outcomes.some(x=>x.status==='rejected'))throw Error('Pairing failures: '+outcomes.filter(x=>x.status==='rejected').length);\n    const connected=Math.round(performance.now()-start);\n    // All rooms remain connected while all voice calls start together.\n    for(const e of pairs)e.ma.invite('voice');\n    await until(()=>pairs.every(e=>e.mb.snapshot().phase==='incoming'),'all invites');\n    await Promise.all(pairs.map(e=>e.mb.accept()));\n    await until(()=>pairs.every(e=>e.ma.snapshot().phase==='active'&&e.mb.snapshot().phase==='active'),'all calls active',70000);\n    await sleep(2500);\n    let audioBytes=0,receivers=0;\n    for(const e of pairs)for(const m of [e.ma,e.mb]){\n      const stats=await m.pc.getStats();\n      const bytes=[...stats.values()].filter(x=>x.type==='inbound-rtp'&&x.kind==='audio').reduce((sum,x)=>sum+(x.bytesReceived||0),0);\n      if(bytes>0)receivers++;\n      audioBytes+=bytes;\n    }\n    if(receivers!==count)throw Error('Audio received by '+receivers+'/'+count);\n    const result={users:count,pairs:pairs.length,activeCalls:pairs.length,audioReceivers:receivers,audioBytes,connectedMs:connected,elapsedMs:Math.round(performance.now()-start),SBRequests:0,synthetic:true,passed:true};\n    pairs.forEach(e=>e.ma.finish());\n    await until(()=>pairs.every(e=>e.mb.snapshot().phase==='idle'),'hangup');\n    return result;\n  }finally{\n    for(const e of pairs){e.ma?.close();e.mb?.close();e.a.close();e.b.close();}\n    input.getTracks().forEach(t=>t.stop());\n    devices.getUserMedia=getMedia;window.RTCPeerConnection=native;\n  }\n})";
    const results=[];
    for(const users of [10,50,100]){
      const value=await Promise.race([command('Runtime.evaluate',{expression:stress+'('+users+')',awaitPromise:true,returnByValue:true}),timeout(180000,'stress '+users)]);
      if(value.exceptionDetails)throw Error(value.exceptionDetails.exception?.description||value.exceptionDetails.text);
      if(!value.result?.value?.passed)throw Error('Stress test returned no result');
      results.push(value.result.value);fs.writeFileSync('test-evidence/stress-results.json',JSON.stringify(results,null,2));console.log('STRESS_PASS '+JSON.stringify(value.result.value));
    }
  }

  const liveUser=live?await login('a',liveFixture.nonce):null;
  const liveConfig=live?{room:liveFixture.room,a:liveFixture.ids.a,b:liveFixture.ids.b,session:{access_token:liveUser.session.access_token,refresh_token:liveUser.session.refresh_token}}:null;
  uiServer=await createViteServer({configFile:false,define:{'process.env':'{}'},server:{host:'127.0.0.1',port:0,strictPort:true,hmr:false},plugins:[react(),{name:'isolated-media-test-boundaries',enforce:'pre',resolveId(source,importer){if(source==='./ci-live-config'&&importer?.endsWith('/scripts/media-ui-fixture.tsx'))return '\0ci-live-config';if(!live&&source==='./messageOutbox'&&importer?.endsWith('/src/lib/imageBackup.ts'))return '\0ci-outbox';if(source==='./env'&&(importer?.endsWith('/src/lib/imageUpload.ts')||importer?.endsWith('/src/lib/supabase.ts')))return '\0ci-env';},load(id){if(id==='\0ci-live-config')return 'export function getLiveConfig(){return '+JSON.stringify(liveConfig)+';}';if(id==='\0ci-outbox')return 'export async function stageMessage(message){globalThis.ciOutbox.push(message);}';if(id==='\0ci-env')return 'export const env='+JSON.stringify({IMGBB_API_KEY:live?process.env.NEXT_PUBLIC_IMGBB_API_KEY:'fake-ci-key',IMGBB_UPLOAD_URL:'https://api.imgbb.com/1/upload',SUPABASE_URL:live?process.env.NEXT_PUBLIC_SUPABASE_URL:'https://configuration.invalid',SUPABASE_ANON_KEY:live?process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY:'mock'})+';export function getPublicEnvError(){return null;}';}}]});
  await uiServer.listen();
  const uiPort=uiServer.httpServer.address().port;
  await command('Emulation.setDeviceMetricsOverride',{width:390,height:844,deviceScaleFactor:1,mobile:true,screenWidth:390,screenHeight:844});
  await command('Emulation.setTouchEmulationEnabled',{enabled:true,maxTouchPoints:5});
  await command('Page.navigate',{url:'http://127.0.0.1:'+uiPort+'/scripts/media-ui-fixture.html'});
  const evaluate=async expression=>{const r=await command('Runtime.evaluate',{expression,awaitPromise:true,returnByValue:true});if(r.exceptionDetails)throw Error(r.exceptionDetails.exception?.description||r.exceptionDetails.text);return r.result?.value;};
  const until=async (fn,label,ms=30000)=>{const end=Date.now()+ms;while(Date.now()<end){try{if(await fn())return;}catch{}await sleep(150);}throw Error(label+' timeout');};
  await until(()=>evaluate('Boolean(window.ciMedia?.ready)'), 'UI harness ready',45000);
  const results=[];
  if(live){
    const actual=await Promise.race([evaluate('window.ciMedia.liveAcceptance()'),timeout(90000,'live backup')]);
    if(!actual?.passed)throw Error('Real backup did not complete');
    const [peer,outsider,administrator]=await Promise.all(['b','outsider','admin'].map(role=>login(role,liveFixture.nonce)));
    const read=sb=>sb.from('messages').select('id,sender_id,type,content').eq('match_id',liveFixture.room).eq('id',actual.imageId);
    const peerRows=ok(await read(peer.sb),'peer image read');
    if(peerRows.length!==1||peerRows[0].type!=='image'||!peerRows[0].content.startsWith('https://i.ibb.co/'))throw Error('Peer image URL missing');
    if(ok(await read(outsider.sb),'outsider read').length!==0)throw Error('Outsider read private image');
    if(ok(await administrator.sb.rpc('is_admin'),'admin role')!==true)throw Error('Fixture admin RLS not active');
    const adminRows=ok(await read(administrator.sb),'admin image read');
    if(adminRows.length!==1)throw Error('Administrator image missing');
    const image=await fetch(peerRows[0].content,{signal:AbortSignal.timeout(15000)});
    if(!image.ok||!image.headers.get('content-type')?.startsWith('image/'))throw Error('Archived image unavailable');
    const reportId=crypto.randomUUID();
    ok(await peer.sb.from('chat_reports').insert({id:reportId,reporter_id:liveFixture.ids.b,target_id:liveFixture.ids.a,match_id:liveFixture.room,reason:'harassment',details:'Automated synthetic CI evidence; not a real report',context_snapshot:[{sender:'peer',imageUrl:peerRows[0].content}]}),'submit report');
    const reports=sb=>sb.from('chat_reports').select('id,context_snapshot').eq('id',reportId);
    if(ok(await reports(outsider.sb),'outsider report access').length!==0)throw Error('Report visible to outsider');
    const reviewed=ok(await reports(administrator.sb),'admin report read');
    if(reviewed.length!==1||reviewed[0].context_snapshot[0].imageUrl!==peerRows[0].content)throw Error('Admin evidence missing');
    ok(await administrator.sb.from('chat_reports').update({status:'dismissed'}).eq('id',reportId),'admin dismiss test report');
    await evaluate("document.getElementById('status').textContent='PASS：真實 P2P → ImgBB → SB 網址 → 管理員及檢舉 RLS 驗收';true");
    const shot=await command('Page.captureScreenshot',{format:'png',captureBeyondViewport:false});fs.writeFileSync('test-evidence/live-mobile-backup.png',Buffer.from(shot.data,'base64'));
    const result={passed:true,actualP2P:true,actualImgBB:true,actualSB:true,peerRead:true,adminRead:true,outsiderDenied:true,reportReview:true,actualSBImageRows:1};
    fs.writeFileSync('test-evidence/live-result.json',JSON.stringify(result,null,2));console.log('LIVE_MEDIA_PASS '+JSON.stringify(result));
  } else for(const [name,method] of [['01-image-hidden','imageHidden'],['02-image-revealed-backup','imageRevealed'],['03-video-playback','videoPlayback'],['04-voice-invitation','voiceInvite'],['05-voice-connected','voiceConnected'],['06-video-upgrade-consent','upgradeInvite'],['07-video-connected','videoConnected'],['08-camera-off','cameraOff'],['09-hangup-and-reject-file','hangup'],['10-disconnect','disconnect']]){
    const result=await Promise.race([evaluate('window.ciMedia.'+method+'()'),timeout(45000,method)]);
    if(result?.passed!==true)throw Error(method+' returned no successful result');
    await sleep(350);
    if(!await evaluate('document.documentElement.scrollWidth<=innerWidth+1'))throw Error('mobile horizontal overflow: '+name);
    for(const side of ['a','b']){
      await evaluate("document.getElementById('"+side+"').scrollIntoView({block:'start',behavior:'instant'});true");
      await sleep(150);
      const shot=await command('Page.captureScreenshot',{format:'png',captureBeyondViewport:false});
      fs.writeFileSync('test-evidence/mobile-'+name+'-'+side+'.png',Buffer.from(shot.data,'base64'));
    }
    if(method==='videoConnected'){
      await command('Emulation.setDeviceMetricsOverride',{width:1440,height:1200,deviceScaleFactor:1,mobile:false});
      await evaluate('scrollTo(0,0);true');await sleep(200);
      const shot=await command('Page.captureScreenshot',{format:'png',captureBeyondViewport:false});
      fs.writeFileSync('test-evidence/desktop-video-connected.png',Buffer.from(shot.data,'base64'));
      await command('Emulation.setDeviceMetricsOverride',{width:390,height:844,deviceScaleFactor:1,mobile:true,screenWidth:390,screenHeight:844});
    }
    results.push({name,...result});
    fs.writeFileSync('test-evidence/ui-results.json',JSON.stringify(results,null,2));
    console.log('MEDIA_UI_PASS '+name+' '+JSON.stringify(result));
  }
  if(!live){
    const offline=await evaluate('window.ciMedia.prepareReloadRecovery()');
    if(!offline?.passed)throw Error('Offline staging failed');
    await command('Page.navigate',{url:'http://127.0.0.1:'+uiPort+'/scripts/media-ui-fixture.html?reload-recovery=1'});
    await until(()=>evaluate("location.search==='?reload-recovery=1' && Boolean(window.ciMedia?.ready)"),'Reloaded media fixture',45000);
    const recovered=await Promise.race([evaluate('window.ciMedia.resumeReloadRecovery()'),timeout(45000,'reload recovery')]);
    if(!recovered?.passed)throw Error('Reload recovery failed');
    await evaluate('scrollTo(0,0);true');
    await sleep(150);
    const shot=await command('Page.captureScreenshot',{format:'png',captureBeyondViewport:false});
    fs.writeFileSync('test-evidence/mobile-11-reload-recovery.png',Buffer.from(shot.data,'base64'));
    results.push({name:'11-reload-recovery',...recovered,offlineRequests:offline.offlineRequests});
    fs.writeFileSync('test-evidence/ui-results.json',JSON.stringify(results,null,2));
    console.log('MEDIA_UI_PASS 11-reload-recovery '+JSON.stringify(recovered));
  }
  for(const width of [320,375,430]){
    await command('Emulation.setDeviceMetricsOverride',{width,height:844,deviceScaleFactor:1,mobile:true});
    await sleep(100);
    if(!await evaluate('document.documentElement.scrollWidth<=innerWidth+1'))throw Error('mobile overflow at '+width);
  }
  console.log('MOBILE_WIDTHS_PASS 320,375,390,430');
} catch (error) {
  console.error('FAIL: Chrome/WebRTC browser smoke:', error);
  if (chromeStderr) console.error('Chrome stderr tail:', chromeStderr);
  process.exitCode = 1;
} finally {
  if(liveFixture){try{await liveFixture.cleanup();console.log(process.env.CHAT_FIXTURE_FILE?'OPERATOR_FIXTURE_CLEANUP_PENDING':'LIVE_FIXTURE_CLEANUP_PASS');}catch(e){console.error(e.message);process.exitCode=1;}}
  await uiServer?.close();
  socket?.close();
  chrome?.kill('SIGTERM');
  await new Promise((resolve) => server.close(resolve));
  // Chrome may still be releasing profile files after SIGTERM; retry ENOTEMPTY.
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
