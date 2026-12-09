// @ts-expect-error The project omits @types/react-dom; this isolated CI fixture uses the installed runtime.
import { createRoot } from 'react-dom/client';
import { PeerMedia } from '../src/lib/peerMedia';
import { PeerMediaControls, PeerMediaHistory } from '../src/components/PeerMediaPanel';
import { queueImageBackup, retryImageBackups } from '../src/lib/imageBackup';
import { evidenceImage } from '../src/lib/reportEvidence';
import { supabase } from '../src/lib/supabase';
import { retryOutbox } from '../src/lib/messageOutbox';
import { getLiveConfig } from './ci-live-config';
const live=getLiveConfig();
if(live){const r=await supabase.auth.setSession(live.session);if(r.error)throw r.error;}

const ci=globalThis as typeof globalThis & {ciOutbox: Array<{id:string;content:string;type:string}>;ciMedia?:Record<string,unknown>};
ci.ciOutbox=[];
const requests: Array<{expiration:string|null;name:string;size:number}>=[];
const realFetch=window.fetch.bind(window);
let failOnce=true;
if(!live)window.fetch=async(input,init)=>{
  const url=new URL(typeof input==='string'?input:input instanceof URL?input.href:input.url,location.href);
  if(url.hostname==='api.imgbb.com'){
    const form=init?.body as FormData;
    const image=form.get('image'),name=form.get('name');
    if(typeof image!=='string'||typeof name!=='string'||!image.startsWith('/9j/'))throw Error('Expected raw base64 JPEG multipart body');
    requests.push({expiration:url.searchParams.get('expiration'),name,size:atob(image).length});
    if(failOnce){failOnce=false;return new Response(JSON.stringify({success:false,error:{message:'CI simulated failure'}}),{status:503});}
    return new Response(JSON.stringify({success:true,data:{url:'https://i.ibb.co/ci-only/test.jpg'}}),{status:200});
  }
  return realFetch(input,init);
};
const sleep=(ms:number)=>new Promise<void>(r=>setTimeout(r,ms));
async function until(fn:()=>boolean,label:string,ms=20000){const end=Date.now()+ms;while(Date.now()<end){if(fn())return;await sleep(50);}throw Error(label+' timeout');}
function assert(ok:unknown,label:string):asserts ok{if(!ok)throw Error(label);}
const status=(value:string)=>{document.getElementById('status')!.textContent=value;};
const click=async(side:string,text:string)=>{
  const find=()=>[...document.querySelectorAll<HTMLButtonElement>('#'+side+' button')].find(b=>!b.disabled&&b.textContent?.trim().startsWith(text));
  await until(()=>!!find(),'enabled button '+side+' '+text);find()!.click();
};
function file(side:string,f:File){
  const input=document.querySelector<HTMLInputElement>('#'+side+' input[type=file]')!;
  assert(input,'file input missing');const data=new DataTransfer();data.items.add(f);input.files=data.files;input.dispatchEvent(new Event('change',{bubbles:true}));
}
const NativeRTC=window.RTCPeerConnection;
window.RTCPeerConnection=class extends NativeRTC{constructor(){super({iceServers:[]});}};
const a=new RTCPeerConnection(),b=new RTCPeerConnection();
const ma=new PeerMedia(a.createDataChannel('media-v1',{ordered:true}),live?live.room+':'+live.a:'ci-room:ci-sender');
const mb=await new Promise<PeerMedia>((resolve,reject)=>{
  b.ondatachannel=e=>resolve(new PeerMedia(e.channel,live?live.room+':'+live.b:'ci-room:ci-receiver'));
  void (async()=>{await a.setLocalDescription(await a.createOffer());await until(()=>a.iceGatheringState==='complete','offer ICE');await b.setRemoteDescription(a.localDescription!);await b.setLocalDescription(await b.createAnswer());await until(()=>b.iceGatheringState==='complete','answer ICE');await a.setRemoteDescription(b.localDescription!);})().catch(reject);
});
createRoot(document.getElementById('root')!).render(<div className="peers">
  <section className="peer" id="a"><h2>使用者 A · 傳送端</h2><PeerMediaControls session={ma} disabled={false}/><div className="history"><PeerMediaHistory session={ma}/></div></section>
  <section className="peer" id="b"><h2>使用者 B · 接收端</h2><PeerMediaControls session={mb} disabled={false}/><div className="history"><PeerMediaHistory session={mb}/></div></section>
</div>);
await until(()=>ma.snapshot().ready&&mb.snapshot().ready&&!!document.querySelector('#a button'),'media and UI');
const canvas=document.createElement('canvas');canvas.width=320;canvas.height=180;const ctx=canvas.getContext('2d')!;
function draw(label:string){ctx.fillStyle='#2563eb';ctx.fillRect(0,0,320,180);ctx.fillStyle='#fff';ctx.font='bold 22px sans-serif';ctx.fillText(label,20,90);ctx.font='14px sans-serif';ctx.fillText('Synthetic CI test media',20,120);}
draw('CHAT IMAGE TEST');
let clip:File;
ci.ciMedia={
  ready:true,
  async prepareReloadRecovery(){
    assert(!live,'synthetic recovery fixture only');
    const blob=await new Promise<Blob>((resolve,reject)=>canvas.toBlob(v=>v?resolve(v):reject(Error('JPEG encode failed')),'image/jpeg'));
    const id=crypto.randomUUID();
    await queueImageBackup({id,match_id:'ci-reload-room',sender_id:'ci-reload-sender',blob});
    sessionStorage.setItem('ci-reload-image',id);
    const before=requests.length;
    Object.defineProperty(navigator,'onLine',{configurable:true,value:false});
    try{
      assert(await retryImageBackups('ci-reload-sender')===1,'offline job missing');
      assert(requests.length===before,'offline backup attempted network');
    }finally{Reflect.deleteProperty(navigator,'onLine');}
    status('PASS：離線圖片已寫入 IndexedDB，未上傳');
    return {passed:true,offlineRequests:requests.length-before};
  },
  async resumeReloadRecovery(){
    assert(!live,'synthetic recovery fixture only');
    const id=sessionStorage.getItem('ci-reload-image');
    assert(id,'reload test marker missing');
    assert(await retryImageBackups('other-account')===0,'other user can access queued image');
    assert(Number(requests.length)===0,'other user triggered upload');
    assert(await retryImageBackups('ci-reload-sender')===1,'persisted job missing after reload');
    assert(Number(requests.length)===1&&Number(ci.ciOutbox.length)===0,'503 must preserve job without staging');
    assert(await retryImageBackups('ci-reload-sender')===1,'persisted retry job missing');
    assert(Number(requests.length)===2&&Number(ci.ciOutbox.length)===1,'recovery handoff failed');
    assert(ci.ciOutbox[0].id===id&&ci.ciOutbox[0].type==='image','original message identity lost');
    assert(await retryImageBackups('ci-reload-sender')===0&&Number(requests.length)===2,'completed job uploaded twice');
    sessionStorage.removeItem('ci-reload-image');
    status('PASS 11：離線、重新整理、帳號隔離、503 重試，僅交付一次');
    return {passed:true,reload:true,accountIsolation:true,requests:requests.length,outboxWrites:ci.ciOutbox.length,duplicateUpload:false};
  },
  async liveAcceptance(){
    assert(live,'live mode not configured');
    const blob=await new Promise<Blob>((resolve,reject)=>canvas.toBlob(v=>v?resolve(v):reject(Error('JPEG encode failed')),'image/jpeg'));
    file('a',new File([blob],'synthetic.jpg',{type:'image/jpeg'}));
    await until(()=>ma.snapshot().items.length===1&&mb.snapshot().items.length===1,'live image delivered');
    await retryImageBackups(live.a);await retryOutbox(live.a);
    const imageId=ma.snapshot().items[0].id;
    const r=await supabase.from('messages').select('id,content').eq('match_id',live.room).eq('id',imageId).single();
    assert(!r.error&&r.data?.content?.startsWith('https://i.ibb.co/'),'actual image archive missing');
    status('PASS：圖片 P2P 送達並寫入真實 ImgBB、SB');return {passed:true,imageId};
  },
  async imageHidden(){
    const blob=await new Promise<Blob>((resolve,reject)=>canvas.toBlob(v=>v?resolve(v):reject(Error('JPEG encode failed')),'image/jpeg'));
    file('a',new File([blob],'test.jpg',{type:'image/jpeg'}));
    await until(()=>ma.snapshot().items.length===1&&mb.snapshot().items.length===1,'image delivered');
    await until(()=>!![...document.querySelectorAll('#b button')].find(x=>x.textContent?.includes('顯示圖片')),'image hidden');
    assert(!document.querySelector('#b .history img'),'incoming image displayed without consent');
    status('PASS 01：圖片送達，接收端預設遮蔽');return {passed:true,bytes:mb.snapshot().items[0].blob.size};
  },
  async imageRevealed(){
    await click('b','顯示圖片');await until(()=>!!document.querySelector<HTMLImageElement>('#b .history img')?.naturalWidth,'image rendered');
    await retryImageBackups('ci-sender');assert(Number(ci.ciOutbox.length)===0,'failed upload wrote database');
    await retryImageBackups('ci-sender');assert(requests.length===2&&Number(ci.ciOutbox.length)===1,'retry failed');
    assert(requests.every(r=>r.expiration==='5184000'),'wrong expiration');
    assert(ci.ciOutbox[0].type==='image'&&ci.ciOutbox[0].content.startsWith('https://i.ibb.co/'),'only URL may enter SB outbox');
    status('PASS 02：圖片顯示；ImgBB 503 後重試成功（模擬），60 天期限，SB 僅網址');return {passed:true,requests:requests.length,expiration:requests[1].expiration,outboxWrites:ci.ciOutbox.length};
  },
  async videoPlayback(){
    const stream=canvas.captureStream(15);
    try{
      const recorder=new MediaRecorder(stream,{mimeType:'video/webm'});const chunks:Blob[]=[];
      recorder.ondataavailable=e=>{if(e.data.size)chunks.push(e.data);};
      const stopped=new Promise<void>(resolve=>{recorder.onstop=()=>resolve();});recorder.start(200);
      for(let i=0;i<12;i++){draw('VIDEO FRAME '+i);await sleep(100);}
      recorder.stop();await stopped;clip=new File(chunks,'test.webm',{type:'video/webm'});
    }finally{stream.getTracks().forEach(t=>t.stop());}
    file('a',clip);await until(()=>ma.snapshot().items.length===2&&mb.snapshot().items.length===2,'video delivered');
    assert(!document.querySelector('#b .history video'),'video displayed without consent');
    await click('b','顯示影片');const get=()=>document.querySelector<HTMLVideoElement>('#b .history video');
    await until(()=>!!get()&&get()!.readyState>=2,'video decoded');const v=get()!;v.muted=true;await v.play();
    await until(()=>v.currentTime>0.1,'video playing');v.pause();
    assert(requests.length===2,'video unexpectedly uploaded');
    const evidence=await evidenceImage(mb.snapshot().items[1]);
    assert(evidence.length>=1&&evidence.length<=2&&evidence.every(x=>x.imageUrl),'video frame evidence failed');
    assert(requests.every(r=>r.expiration==='5184000'),'evidence expiry failed');
    status('PASS 03：影片直傳與播放；檢舉擷取畫面（ImgBB 模擬），不備份完整影片');return {passed:true,bytes:clip.size,decodedWidth:v.videoWidth,playbackSeconds:v.currentTime,evidenceFrames:evidence.length};
  },
  async voiceInvite(){
    await click('a','語音');await until(()=>mb.snapshot().phase==='incoming'&&!![...document.querySelectorAll('#b button')].find(x=>x.textContent==='接聽'),'incoming call');
    assert(!ma.snapshot().local&&!mb.snapshot().local,'media captured before consent');status('PASS 04：來電邀請，接聽前不開啟麥克風');return {passed:true};
  },
  async voiceConnected(){
    await click('b','接聽');await until(()=>ma.snapshot().phase==='active'&&mb.snapshot().phase==='active','voice active',25000);
    assert(ma.snapshot().local?.getAudioTracks().length===1&&mb.snapshot().local?.getAudioTracks().length===1,'audio missing');
    await click('a','靜音');await until(()=>ma.snapshot().muted,'mute');assert(!ma.snapshot().local!.getAudioTracks()[0].enabled,'mute track failed');await click('a','解除靜音');
    status('PASS 05：雙向語音已接通；靜音與解除靜音通過');return {passed:true};
  },
  async upgradeInvite(){
    await click('a','切換視訊');await until(()=>mb.snapshot().upgrade==='incoming','video consent request');
    assert(!ma.snapshot().local?.getVideoTracks().length&&!mb.snapshot().local?.getVideoTracks().length,'camera started early');
    status('PASS 06：語音中邀請切換視訊；等待對方同意');return {passed:true};
  },
  async videoConnected(){
    await click('b','同意');await until(()=>ma.snapshot().kind==='video'&&mb.snapshot().kind==='video','video mode');
    await click('a','開啟相機');await click('b','開啟相機');await until(()=>!ma.snapshot().cameraOff&&!mb.snapshot().cameraOff,'camera on');
    const remote=()=>Array.from(document.querySelectorAll<HTMLVideoElement>('video[aria-label="對方"]'));
    await until(()=>remote().length===2&&remote().every(v=>v.videoWidth>0&&v.readyState>=2),'remote video decoded');
    status('PASS 07：雙方同意後開啟攝影機，雙向畫面成功解碼（模擬攝影機）');return {passed:true,remoteVideoSizes:remote().map(v=>[v.videoWidth,v.videoHeight])};
  },
  async cameraOff(){
    const track=ma.snapshot().local!.getVideoTracks()[0];await click('a','關閉相機');await until(()=>ma.snapshot().cameraOff,'camera off');
    assert(track.readyState==='ended'&&!ma.snapshot().local!.getVideoTracks().length,'camera not released');
    status('PASS 08：關閉相機，實際停止本機攝影機 track');return {passed:true,trackState:track.readyState};
  },
  async hangup(){
    await click('a','掛斷');await until(()=>ma.snapshot().phase==='idle'&&mb.snapshot().phase==='idle','hangup');
    file('a',new File(['not a supported file'],'test.pdf',{type:'application/pdf'}));
    await until(()=>ma.snapshot().notice.includes('僅支援')&&!ma.snapshot().busy,'reject other files');
    assert(mb.snapshot().items.length===2&&!ma.snapshot().local&&!mb.snapshot().local,'hangup or rejection failed');
    status('PASS 09：雙方掛斷，PDF 被拒絕，無額外媒體送達');return {passed:true};
  },
  async disconnect(){
    // A different call direction avoids the receiver's earlier invite cooldown.
    await click('b','語音');await until(()=>ma.snapshot().phase==='incoming','new incoming call');
    await click('a','接聽');await until(()=>ma.snapshot().phase==='active'&&mb.snapshot().phase==='active','second call active',25000);
    const tracks=[...ma.snapshot().local!.getTracks(),...mb.snapshot().local!.getTracks()];
    a.close();
    await until(()=>!ma.snapshot().ready&&!mb.snapshot().ready&&ma.snapshot().phase==='idle'&&mb.snapshot().phase==='idle','disconnect closes both calls',25000);
    assert(tracks.every(t=>t.readyState==='ended'),'microphone still capturing after disconnect');
    status('PASS 10：連線突然中斷，雙方通話停止，麥克風釋放');return {passed:true,endedTracks:tracks.length};
  }
};
