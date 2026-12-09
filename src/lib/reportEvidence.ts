import type { MediaItem } from './peerMedia';
import { uploadImageBlob } from './imageUpload';
export type ReportEvidence={sender:'peer';text:string;imageUrl?:string};
export function trustedEvidenceUrl(value:unknown):string|null {
  if(typeof value!=='string')return null;
  try{const u=new URL(value);return u.protocol==='https:'&&u.hostname==='i.ibb.co'&&!u.username&&!u.password&&!u.port?u.href:null;}catch{return null;}
}
async function encodeFrame(source:CanvasImageSource,width:number,height:number):Promise<Blob>{
  if(!width||!height)throw new Error('媒體畫面無法讀取');
  const canvas=document.createElement('canvas');
  const scale=Math.min(1,1280/Math.max(width,height));
  canvas.width=Math.max(1,Math.round(width*scale));canvas.height=Math.max(1,Math.round(height*scale));
  const ctx=canvas.getContext('2d');if(!ctx)throw new Error('無法處理圖片證據');
  ctx.drawImage(source,0,0,canvas.width,canvas.height);
  return new Promise<Blob>((resolve,reject)=>canvas.toBlob(b=>b?resolve(b):reject(new Error('圖片轉換失敗')),'image/jpeg',0.8));
}
async function videoFrames(blob:Blob):Promise<Blob[]>{
  const url=URL.createObjectURL(blob);
  const video=document.createElement('video');
  video.muted=true;video.preload='auto';video.playsInline=true;
  const wait=(event:string,action:()=>void)=>new Promise<void>((resolve,reject)=>{
    const finish=(err?:Error)=>{clearTimeout(timer);video.removeEventListener(event,onReady);video.removeEventListener('error',onError);if(err)reject(err);else resolve();};
    const onReady=()=>finish(),onError=()=>finish(new Error('影片無法解碼'));
    const timer=setTimeout(()=>finish(new Error('影片取樣逾時')),7000);
    video.addEventListener(event,onReady,{once:true});video.addEventListener('error',onError,{once:true});action();
  });
  try{
    await wait('loadeddata',()=>{video.src=url;video.load();});
    const frames=[await encodeFrame(video,video.videoWidth,video.videoHeight)];
    if(Number.isFinite(video.duration)&&video.duration>1){
      await wait('seeked',()=>{video.currentTime=video.duration/2;});
      frames.push(await encodeFrame(video,video.videoWidth,video.videoHeight));
    }
    return frames;
  }finally{video.pause();video.removeAttribute('src');video.load();URL.revokeObjectURL(url);}
}
export async function evidenceImage(item:MediaItem):Promise<ReportEvidence[]>{
  if(item.own)throw new Error('只可附加收到的媒體');
  let frames:Blob[];
  const isVideo=item.mime.startsWith('video/');
  if(isVideo)frames=await videoFrames(item.blob);
  else{
    const bitmap=await createImageBitmap(item.blob);
    try{frames=[await encodeFrame(bitmap,bitmap.width,bitmap.height)];}finally{bitmap.close();}
  }
  const evidence:ReportEvidence[]=[];
  for(const [index,blob] of frames.entries()){
    const imageUrl=trustedEvidenceUrl(await uploadImageBlob(blob,crypto.randomUUID()+'.jpg'));
    if(!imageUrl)throw new Error('證據網址不受信任');
    evidence.push({sender:'peer',text:isVideo?'使用者主動提交影片截圖（'+(index+1)+'/'+frames.length+'，非完整影片）':'使用者主動提交圖片證據',imageUrl});
  }
  return evidence;
}
