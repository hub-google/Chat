'use client';
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { Image as ImageIcon, Phone, Video, PhoneOff } from 'lucide-react';
import type { PeerMedia, MediaItem } from '../lib/peerMedia';
function Attachment({item}: {item:MediaItem}) {
  const [show,setShow]=useState(item.own);
  const ref=useRef<HTMLVideoElement | HTMLImageElement | null>(null);
  useEffect(()=>{
    if(!show || !ref.current)return;
    const element=ref.current;
    const url=URL.createObjectURL(item.blob);
    element.src=url;
    return ()=>{ element.removeAttribute('src');URL.revokeObjectURL(url); };
  },[item,show]);
  const video=item.mime.startsWith('video/');
  return <div style={{alignSelf:item.own?'flex-end':'flex-start',maxWidth:'min(80%, 360px)',background:'#f1f5f9',color:'#172033',padding:10,borderRadius:12}}>
    {!show ? <button type="button" onClick={()=>setShow(true)}>{video?'顯示影片':'顯示圖片'}（{Math.ceil(item.blob.size/1024)} KB）</button> :
      <>{video?<video ref={el=>{ref.current=el;}} controls playsInline preload="metadata" style={{maxWidth:'100%',maxHeight:240}}/>:
        // eslint-disable-next-line @next/next/no-img-element
        <img ref={el=>{ref.current=el;}} alt="聊天室圖片" style={{maxWidth:'100%',maxHeight:300,objectFit:'contain'}}/>}
        {!item.own && <button type="button" onClick={()=>setShow(false)}>隱藏</button>}</>}
    <div style={{fontSize:11,color:'#475569'}}>{item.own?'已送達':'收到'} · {video?'僅本機保存':'圖片另有 60 天雲端備份機制'}</div>
  </div>;
}
function StreamView({stream,muted,label}: {stream:MediaStream;muted:boolean;label:string}){
  const ref=useRef<HTMLVideoElement>(null);
  useEffect(()=>{const el=ref.current;if(!el)return;el.srcObject=stream;void el.play().catch(()=>{});return()=>{el.srcObject=null;};},[stream]);
  return <div style={{flex:1,minWidth:0}}><video ref={ref} autoPlay playsInline muted={muted} controls={!muted} aria-label={label} style={{width:'100%',maxHeight:160,background:'#111827',borderRadius:8}}/><small>{label}</small></div>;
}
export function PeerMediaControls({session,disabled}: {session:PeerMedia;disabled:boolean}) {
  const s=useSyncExternalStore(session.subscribe,session.snapshot,session.snapshot);
  const file=useRef<HTMLInputElement>(null);
  const off=disabled||!s.ready;
  return <section aria-label="圖片影片及通話" style={{padding:'8px 12px',background:'#fff',color:'#172033',borderBottom:'1px solid #e2e8f0'}}>
    <div style={{display:'flex',gap:8,flexWrap:'wrap',alignItems:'center'}}>
      <input ref={file} type="file" accept="image/jpeg,image/png,image/webp,video/mp4,video/webm" hidden onChange={e=>{const f=e.currentTarget.files?.[0];e.currentTarget.value='';if(f&&!off)void session.sendFile(f);}}/>
      <button disabled={off||s.busy} onClick={()=>file.current?.click()}><ImageIcon size={15}/> {s.busy?'傳送中…':'圖片／影片'}</button>
      <button disabled={off||s.phase!=='idle'} onClick={()=>session.invite('voice')}><Phone size={15}/> 語音</button>
      <button disabled={off||s.phase!=='idle'} onClick={()=>session.invite('video')}><Video size={15}/> 視訊</button>
      {s.phase==='incoming'&&<><span role="status">對方邀請{s.kind==='video'?'視訊':'語音'}通話</span><button onClick={()=>void session.accept()} disabled={off}>接聽</button><button onClick={()=>session.finish()}>拒絕</button></>}
      {s.phase!=='idle'&&s.phase!=='incoming'&&<><span role="status">{s.phase==='outgoing'?'等待對方接聽':s.phase==='connecting'?'建立通話中':'通話中'}</span><button onClick={()=>session.finish()}><PhoneOff size={15}/> 掛斷</button></>}
      {s.phase==='active'&&s.kind==='voice'&&s.upgrade==='none'&&<button onClick={()=>session.requestVideo()} disabled={off}>切換視訊</button>}
      {s.upgrade==='outgoing'&&<span role="status">等待對方同意視訊</span>}
      {s.upgrade==='incoming'&&<><span>對方希望切換視訊</span><button onClick={()=>session.respondVideo(true)}>同意</button><button onClick={()=>session.respondVideo(false)}>拒絕</button></>}
      {s.local&&<><button onClick={()=>session.toggleMute()}>{s.muted?'解除靜音':'靜音'}</button>{s.kind==='video'&&<><button onClick={()=>void session.toggleCamera()}>{s.cameraOff?'開啟相機':'關閉相機'}</button><button disabled={s.cameraOff} onClick={()=>void session.switchCamera()}>切換鏡頭</button></>}</>}
    </div>
    {s.phase!=='idle'&&(s.local||s.remote)&&<div style={{display:'flex',gap:8,marginTop:8}}>{s.local&&s.kind==='video'&&!s.cameraOff&&<StreamView stream={s.local} muted label="自己"/>}{s.remote&&<StreamView stream={s.remote} muted={false} label="對方"/>}</div>}
    <small style={{display:'block',marginTop:4,color:'#64748b'}}>{off?'P2P 未連線，媒體功能不可用。':'僅 JPG、PNG、WebP、MP4、WebM；影片 20 MB。不用 TURN；直連可能向對方透露 IP，請勿視為 IP 匿名。圖片送達後會背景備份至 ImgBB（60 天），管理員可審閱；持有圖片網址者亦可能查看。影片不備份。'}</small>
    {s.notice&&<div role="status" style={{color:'#9a3412',fontSize:13}}>{s.notice}</div>}
  </section>;
}
export function PeerMediaHistory({session,archivedIds=[]}: {session:PeerMedia;archivedIds?:string[]}) {
  const s=useSyncExternalStore(session.subscribe,session.snapshot,session.snapshot);
  return <>{s.items.filter(item=>!archivedIds.includes(item.id)).map(item=><Attachment key={item.id} item={item}/>)}</>;
}
