/** P2P attachments and calls; delivered JPEGs also enter a separate archive queue. */
import { queueImageBackup } from './imageBackup';
export const CHUNK = 16 * 1024;
export const IMAGE_MAX = 5 * 1024 * 1024;
export const VIDEO_MAX = 20 * 1024 * 1024;
const ROOM_MAX = 60 * 1024 * 1024;
const TYPES = ['image/jpeg', 'image/png', 'image/webp', 'video/mp4', 'video/webm'] as const;
export type MediaType = typeof TYPES[number];
export type MediaItem = { id: string; blob: Blob; mime: MediaType; own: boolean; timestamp: number };
type Kind = 'voice' | 'video';
type Phase = 'idle' | 'incoming' | 'outgoing' | 'connecting' | 'active';
type State = { ready: boolean; phase: Phase; kind: Kind; local: MediaStream | null; remote: MediaStream | null; muted: boolean; cameraOff: boolean; upgrade: 'none' | 'incoming' | 'outgoing'; busy: boolean; notice: string; items: MediaItem[] };
type Header = { id: string; mime: MediaType; size: number };
const uuid = (v: unknown): v is string => typeof v === 'string' && /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(v);
export function validHeader(v: unknown): v is Header {
  if (!v || typeof v !== 'object') return false;
  const h = v as Header;
  return uuid(h.id) && TYPES.includes(h.mime) && Number.isSafeInteger(h.size) && h.size > 0 && h.size <= (h.mime.startsWith('image/') ? IMAGE_MAX : VIDEO_MAX);
}
export async function validMedia(blob: Blob, mime: MediaType): Promise<boolean> {
  const b = new Uint8Array(await blob.slice(0, 16).arrayBuffer());
  const ascii = (start: number, end: number) => String.fromCharCode(...b.slice(start, end));
  switch (mime) {
    case 'image/jpeg': return b[0] === 255 && b[1] === 216 && b[2] === 255;
    case 'image/png': return b[0] === 137 && ascii(1,4) === 'PNG' && b[4] === 13 && b[5] === 10 && b[6] === 26 && b[7] === 10;
    case 'image/webp': return ascii(0,4) === 'RIFF' && ascii(8,12) === 'WEBP';
    case 'video/mp4': return ascii(4,8) === 'ftyp';
    case 'video/webm': return b[0] === 26 && b[1] === 69 && b[2] === 223 && b[3] === 163;
  }
}
export async function prepareMedia(file: File): Promise<{ blob: Blob; mime: MediaType }> {
  if (!TYPES.includes(file.type as MediaType)) throw new Error('僅支援 JPG、PNG、WebP、MP4、WebM');
  const mime = file.type as MediaType;
  if (mime.startsWith('video/')) {
    if (file.size > VIDEO_MAX || !await validMedia(file, mime)) throw new Error('影片格式錯誤或超過 20 MB');
    return { blob: file, mime };
  }
  if (file.size > 15 * 1024 * 1024 || !await validMedia(file, mime)) throw new Error('圖片格式錯誤或超過 15 MB');
  const bitmap = await createImageBitmap(file);
  try {
    const scale = Math.min(1, 1920 / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('無法壓縮圖片');
    ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise<Blob>((resolve, reject) => canvas.toBlob(b => b ? resolve(b) : reject(new Error('圖片壓縮失敗')), 'image/jpeg', 0.82));
    if (blob.size > IMAGE_MAX) throw new Error('壓縮後圖片超過 5 MB');
    return { blob, mime: 'image/jpeg' };
  } finally { bitmap.close(); }
}

type StoredMedia = MediaItem & { key: string; scope: string };
function openMediaDB(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open('TunnelPeerMedia', 1);
    req.onupgradeneeded = () => {
      const store = req.result.createObjectStore('media', { keyPath: 'key' });
      store.createIndex('scope', 'scope');
      store.createIndex('timestamp', 'timestamp');
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}
async function saveMedia(scope: string, item: MediaItem) {
  const db = await openMediaDB();
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction('media', 'readwrite');
      tx.objectStore('media').put({ ...item, scope, key: scope + ':' + item.id } satisfies StoredMedia);
      tx.oncomplete = () => resolve();
      tx.onabort = tx.onerror = () => reject(tx.error ?? new Error('本機儲存失敗'));
    });
  } finally { db.close(); }
}
async function loadMedia(scope: string): Promise<MediaItem[]> {
  const db = await openMediaDB();
  try {
    return await new Promise<MediaItem[]>((resolve, reject) => {
      const tx = db.transaction('media', 'readwrite');
      const store = tx.objectStore('media');
      const cutoff = Date.now() - 24 * 60 * 60 * 1000;
      const cursor = store.index('timestamp').openCursor(IDBKeyRange.upperBound(cutoff));
      cursor.onsuccess = () => { const c = cursor.result; if (c) { c.delete(); c.continue(); } };
      const req = store.index('scope').getAll(scope);
      tx.oncomplete = () => resolve((req.result as StoredMedia[]).filter(x => x.timestamp > cutoff).sort((a,b) => a.timestamp-b.timestamp));
      tx.onabort = tx.onerror = () => reject(tx.error);
    });
  } finally { db.close(); }
}
const delay = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));
export class PeerMedia {
  private state: State = { ready:false, phase:'idle', kind:'voice', local:null, remote:null, muted:false, cameraOff:false, upgrade:'none', busy:false, notice:'', items:[] };
  private listeners = new Set<() => void>();
  private closed = false;
  private inbound: { header: Header; chunks: ArrayBuffer[]; bytes: number; timeout: ReturnType<typeof setTimeout> } | null = null;
  private pending: { id: string; done: (ok: boolean) => void } | null = null;
  private incomingBytes = 0;
  private outgoingBytes = 0;
  private controlTimes: number[] = [];
  private callId: string | null = null;
  private pc: RTCPeerConnection | null = null;
  private callTimer: ReturnType<typeof setTimeout> | null = null;
  private lastInvite = 0;
  private upgradeTimer: ReturnType<typeof setTimeout> | null = null;
  private cameraBusy = false;
  private lastUpgrade = 0;
  constructor(private channel: RTCDataChannel, private scope: string) {
    channel.binaryType = 'arraybuffer';
    channel.onopen = () => this.patch({ready:true});
    channel.onclose = () => this.close();
    channel.onerror = () => this.close();
    channel.onmessage = e => { void this.receive(e.data).catch(() => this.close()); };
    if (channel.readyState === 'open') this.patch({ready:true});
    void loadMedia(scope).then(items => {
      if (!this.closed) this.patch({items:[...new Map([...items,...this.state.items].map(x => [x.id,x])).values()]});
    }).catch(() => this.patch({notice:'本機媒體紀錄無法讀取'}));
  }
  subscribe = (cb: () => void) => { this.listeners.add(cb); return () => { this.listeners.delete(cb); }; };
  snapshot = () => this.state;
  private patch(part: Partial<State>) {
    this.state = {...this.state,...part};
    this.listeners.forEach(cb => cb());
  }
  private send(v: object) {
    if (this.closed || this.channel.readyState !== 'open') return false;
    try { this.channel.send(JSON.stringify(v)); return true; } catch { return false; }
  }
  private async remember(item: MediaItem) {
    try { await saveMedia(this.scope,item); } catch { this.patch({notice:'本機儲存失敗，媒體只保留在本次聊天室'}); }
    if (!this.closed && !this.state.items.some(x => x.id === item.id)) this.patch({items:[...this.state.items,item]});
  }
  async sendFile(file: File) {
    if (!this.state.ready || this.state.busy) return;
    this.patch({busy:true,notice:''});
    let id = '';
    try {
      const {blob,mime} = await prepareMedia(file);
      if (this.closed || this.outgoingBytes + blob.size > ROOM_MAX) throw new Error('本次聊天室媒體傳送額度已滿或連線中斷');
      id = crypto.randomUUID();
      const ack = new Promise<boolean>(resolve => { this.pending = {id,done:resolve}; });
      if (!this.send({type:'file',id,mime,size:blob.size})) throw new Error('P2P 尚未連線');
      this.outgoingBytes += blob.size;
      const deadline = Date.now() + 120_000;
      for (let offset=0;offset<blob.size;offset+=CHUNK) {
        while (this.channel.bufferedAmount > 256 * 1024) {
          if (this.closed || Date.now() > deadline) throw new Error('圖片或影片傳輸逾時');
          await delay(25);
        }
        if (this.closed || Date.now() > deadline || this.channel.readyState !== 'open') throw new Error('媒體連線中斷');
        this.channel.send(await blob.slice(offset,offset+CHUNK).arrayBuffer());
      }
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        if (!await Promise.race([ack,new Promise<boolean>(resolve => { timer=setTimeout(()=>resolve(false),30_000); })])) throw new Error('對方未確認接收，請重試');
      } finally { clearTimeout(timer); }
      if (mime === 'image/jpeg') {
        const [match_id, sender_id] = this.scope.split(':');
        try { await queueImageBackup({id,blob,match_id,sender_id}); }
        catch { this.patch({notice:'圖片已送達，但備份暫存失敗'}); }
      }
      await this.remember({id,blob,mime,own:true,timestamp:Date.now()});
    } catch(e) {
      if (id) this.send({type:'file-cancel',id});
      this.patch({notice:e instanceof Error ? e.message : '傳送失敗'});
    } finally { this.pending=null; this.patch({busy:false}); }
  }
  private clearInbound() {
    if (this.inbound) clearTimeout(this.inbound.timeout);
    this.inbound=null;
  }
  private async receive(raw: unknown) {
    if (this.closed) return;
    if (raw instanceof ArrayBuffer) {
      const inb=this.inbound;
      if (!inb || raw.byteLength < 1 || raw.byteLength > CHUNK || inb.bytes+raw.byteLength > inb.header.size) { this.close(); return; }
      inb.chunks.push(raw); inb.bytes+=raw.byteLength;
      if (inb.bytes === inb.header.size) {
        this.clearInbound();
        const {id,mime}=inb.header;
        const blob=new Blob(inb.chunks,{type:mime});
        if (!await validMedia(blob,mime)) { this.send({type:'file-ack',id,ok:false}); return; }
        await this.remember({id,blob,mime,own:false,timestamp:Date.now()});
        this.send({type:'file-ack',id,ok:true});
      }
      return;
    }
    if (typeof raw !== 'string' || raw.length > 25000) { this.close(); return; }
    const now=Date.now();
    this.controlTimes=this.controlTimes.filter(t=>now-t<10_000);
    if (this.controlTimes.push(now)>60) { this.close(); return; }
    let msg: Record<string,unknown>;
    try { msg=JSON.parse(raw); } catch { return; }
    if (!msg || typeof msg !== 'object' || !uuid(msg.id)) return;
    const id=msg.id;
    if (msg.type==='file') {
      if (!validHeader(msg) || this.inbound || this.incomingBytes+msg.size>ROOM_MAX || this.state.items.some(x=>x.id===id)) { this.close(); return; }
      this.incomingBytes+=msg.size;
      this.inbound={header:msg,chunks:[],bytes:0,timeout:setTimeout(()=>this.close(),150_000)};
      return;
    }
    if (msg.type==='file-cancel') { if (this.inbound?.header.id===id) this.clearInbound(); return; }
    if (msg.type==='file-ack') { if (this.pending?.id===id) this.pending.done(msg.ok===true); return; }
    if (msg.type==='invite') {
      if (this.state.phase!=='idle' || now-this.lastInvite<15_000 || (msg.kind!=='voice' && msg.kind!=='video')) { this.send({type:'end',id}); return; }
      this.lastInvite=now; this.callId=id; this.patch({phase:'incoming',kind:msg.kind,notice:''}); this.arm(30_000); return;
    }
    if (id!==this.callId) return;
    if (msg.type==='end') { this.finish('通話已結束',false); return; }
    if (msg.type==='upgrade-request') {
      if (this.state.phase!=='active' || this.state.kind!=='voice' || this.state.upgrade!=='none' || now-this.lastUpgrade<15000) { this.send({type:'upgrade-no',id}); return; }
      this.lastUpgrade=now; this.patch({upgrade:'incoming'}); this.armUpgrade(); return;
    }
    if (msg.type==='upgrade-no' && this.state.upgrade==='outgoing') {
      this.clearUpgrade(); this.patch({notice:'對方未接受視訊切換'}); return;
    }
    if (msg.type==='upgrade-yes' && this.state.phase==='active' && this.state.upgrade==='outgoing' && this.state.kind==='voice') {
      this.clearUpgrade(); this.patch({kind:'video',cameraOff:true,notice:'已切換視訊，可自行開啟相機'}); return;
    }
    if (msg.type==='accept' && this.state.phase==='outgoing') {
      this.patch({phase:'connecting'}); this.arm(45_000);
      try {
        const pc=await this.setupCall(id,true);
        if (!pc) return;
        await pc.setLocalDescription(await pc.createOffer());
        await this.gather(pc);
        if (this.callId===id && !this.send({type:'offer',id,sdp:pc.localDescription?.sdp})) this.finish('無法傳送通話協商');
      } catch { if (this.callId===id) this.finish('無法取得麥克風／相機或建立通話'); }
      return;
    }
    if (this.state.phase!=='connecting' || !this.pc || typeof msg.sdp!=='string' || msg.sdp.length>24000) return;
    const pc=this.pc;
    try {
      if (msg.type==='offer' && pc.signalingState==='stable' && !pc.remoteDescription) {
        await pc.setRemoteDescription({type:'offer',sdp:msg.sdp});
        if(this.state.kind==='voice') {
          const video=pc.getTransceivers().find(t=>t.receiver.track.kind==='video');
          if(video)video.direction='sendrecv';
        }
        await pc.setLocalDescription(await pc.createAnswer());
        await this.gather(pc);
        if (this.callId===id && !this.send({type:'answer',id,sdp:pc.localDescription?.sdp})) this.finish('無法傳送通話協商');
      } else if (msg.type==='answer' && pc.signalingState==='have-local-offer') {
        await pc.setRemoteDescription({type:'answer',sdp:msg.sdp});
      }
    } catch { if (this.callId===id) this.finish('通話協商失敗'); }
  }
  invite(kind: Kind) {
    if (!this.state.ready || this.state.phase!=='idle') return;
    const id=crypto.randomUUID();
    if (!this.send({type:'invite',id,kind})) return;
    this.callId=id; this.patch({phase:'outgoing',kind,notice:''}); this.arm(30_000);
  }
  async accept() {
    const id=this.callId;
    if (!id || this.state.phase!=='incoming') return;
    this.patch({phase:'connecting'}); this.arm(45_000);
    try {
      if (await this.setupCall(id) && !this.send({type:'accept',id})) this.finish('連線中斷');
    } catch { if (this.callId===id) this.finish('無法取得麥克風或攝影機權限'); }
  }
  private arm(ms:number) {
    if(this.callTimer) clearTimeout(this.callTimer);
    this.callTimer=setTimeout(()=>this.finish('通話逾時'),ms);
  }
  private async setupCall(id:string, offerer=false) {
    const stream=await navigator.mediaDevices.getUserMedia({audio:{echoCancellation:true,noiseSuppression:true,autoGainControl:true},video:this.state.kind==='video'?{width:{ideal:640,max:1280},height:{ideal:480,max:720},frameRate:{ideal:24,max:30}}:false});
    if (this.callId!==id || this.closed) { stream.getTracks().forEach(t=>t.stop()); return null; }
    let pc: RTCPeerConnection;
    try { pc=new RTCPeerConnection({iceServers:[{urls:'stun:stun.l.google.com:19302'}]}); }
    catch(error) { stream.getTracks().forEach(t=>t.stop()); throw error; }
    this.pc=pc;
    this.patch({local:stream});
    const remote=new MediaStream();
    pc.ontrack=e=>{ if(this.callId===id && !remote.getTracks().some(t=>t.id===e.track.id)){ remote.addTrack(e.track); this.patch({remote}); } };
    pc.onconnectionstatechange=()=>{
      if(this.callId!==id)return;
      if(pc.connectionState==='connected'){ if(this.callTimer)clearTimeout(this.callTimer); this.patch({phase:'active'}); }
      if(['failed','closed','disconnected'].includes(pc.connectionState))this.finish('通話連線中斷');
    };
    stream.getTracks().forEach(track=>pc.addTrack(track,stream));
    // Reserve a video m-line during voice calls. No camera access until explicit consent.
    if (offerer && this.state.kind==='voice') pc.addTransceiver('video',{direction:'sendrecv'});
    return pc;
  }
  private async gather(pc:RTCPeerConnection) {
    const until=Date.now()+6500;
    while(pc.iceGatheringState!=='complete' && Date.now()<until && pc===this.pc)await delay(100);
  }
  toggleMute() {
    const muted=!this.state.muted;
    this.state.local?.getAudioTracks().forEach(t=>{t.enabled=!muted;});
    this.patch({muted});
  }
  private clearUpgrade() {
    if(this.upgradeTimer)clearTimeout(this.upgradeTimer);
    this.upgradeTimer=null;this.patch({upgrade:'none'});
  }
  private armUpgrade() {
    if(this.upgradeTimer)clearTimeout(this.upgradeTimer);
    this.upgradeTimer=setTimeout(()=>{if(this.state.upgrade==='incoming'&&this.callId)this.send({type:'upgrade-no',id:this.callId});this.clearUpgrade();},30000);
  }
  requestVideo() {
    if(!this.callId || this.state.phase!=='active'||this.state.kind!=='voice'||this.state.upgrade!=='none')return;
    if(this.send({type:'upgrade-request',id:this.callId})){this.patch({upgrade:'outgoing'});this.armUpgrade();}
  }
  respondVideo(yes:boolean) {
    if(!this.callId || this.state.upgrade!=='incoming'||this.state.phase!=='active')return;
    const ok=this.send({type:yes?'upgrade-yes':'upgrade-no',id:this.callId});
    this.clearUpgrade();
    if(yes&&ok)this.patch({kind:'video',cameraOff:true,notice:'已切換視訊，可自行開啟相機'});
  }
  async toggleCamera() {
    const id=this.callId, pc=this.pc, local=this.state.local;
    if(!id || !pc || !local || this.state.kind!=='video'||this.cameraBusy)return;
    const sender=pc.getTransceivers().find(t=>t.receiver.track.kind==='video')?.sender;
    if(!sender)return;
    this.cameraBusy=true;
    try {
      const old=local.getVideoTracks()[0];
      if(old){
        await sender.replaceTrack(null);old.stop();local.removeTrack(old);
        if(this.callId===id)this.patch({cameraOff:true,local:new MediaStream(local.getTracks())});
      }else{
        const stream=await navigator.mediaDevices.getUserMedia({audio:false,video:{width:{ideal:640,max:1280},height:{ideal:480,max:720},frameRate:{ideal:24,max:30}}});
        const track=stream.getVideoTracks()[0];
        if(!track||this.callId!==id||this.pc!==pc){stream.getTracks().forEach(t=>t.stop());return;}
        try{await sender.replaceTrack(track);}catch(e){track.stop();throw e;}
        if(this.callId!==id){track.stop();return;}
        local.addTrack(track);this.patch({cameraOff:false,local:new MediaStream(local.getTracks())});
      }
    }catch{if(this.callId===id)this.patch({notice:'無法切換相機，請檢查裝置權限'});}
    finally{this.cameraBusy=false;}
  }
  async switchCamera() {
    const id=this.callId, pc=this.pc, local=this.state.local;
    const old=local?.getVideoTracks()[0];
    if(!id || !pc || !local || !old || this.cameraBusy)return;
    this.cameraBusy=true;
    try {
      const facing=old.getSettings().facingMode==='environment'?'user':'environment';
      const stream=await navigator.mediaDevices.getUserMedia({audio:false,video:{facingMode:{ideal:facing},width:{ideal:640,max:1280},height:{ideal:480,max:720}}});
      const next=stream.getVideoTracks()[0];
      if(!next || this.callId!==id || this.pc!==pc){stream.getTracks().forEach(t=>t.stop());return;}
      const sender=pc.getSenders().find(s=>s.track===old);
      if(!sender){next.stop();return;}
      try { await sender.replaceTrack(next); } catch { next.stop();throw new Error('無法切換鏡頭'); }
      if(this.callId!==id){next.stop();return;}
      next.enabled=!this.state.cameraOff;old.stop();local.removeTrack(old);local.addTrack(next);
      this.patch({local:new MediaStream(local.getTracks())});
    }catch{if(this.callId===id)this.patch({notice:'此裝置無法切換鏡頭'});}finally{this.cameraBusy=false;}
  }
  finish(notice='通話已結束',notify=true) {
    const id=this.callId;this.callId=null;
    if(id && notify)this.send({type:'end',id});
    if(this.callTimer)clearTimeout(this.callTimer);
    this.clearUpgrade();
    this.state.local?.getTracks().forEach(t=>t.stop());
    this.pc?.close();this.pc=null;
    this.patch({phase:'idle',local:null,remote:null,muted:false,cameraOff:false,notice});
  }
  close() {
    if(this.closed)return;
    this.closed=true;this.clearInbound();this.pending?.done(false);
    this.finish('',false);this.channel.close();
    this.patch({ready:false,busy:false});
  }
}
