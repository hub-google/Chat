import type { MediaItem } from './peerMedia';
import { uploadImageBlob } from './imageUpload';
export type ReportEvidence={sender:'peer';text:string;imageUrl?:string};
export function trustedEvidenceUrl(value:unknown):string|null {
  if(typeof value!=='string')return null;
  try{const u=new URL(value);return u.protocol==='https:'&&u.hostname==='i.ibb.co'&&!u.username&&!u.password&&!u.port?u.href:null;}catch{return null;}
}
export async function evidenceImage(item:MediaItem):Promise<ReportEvidence>{
  if(item.own)throw new Error('只可附加收到的媒體');
  if(item.mime.startsWith('video/'))throw new Error('影片暫不支援雲端證據；請在檢舉說明描述內容');
  const bitmap=await createImageBitmap(item.blob);
  try{
    const canvas=document.createElement('canvas');
    const scale=Math.min(1,1280/Math.max(bitmap.width,bitmap.height));
    canvas.width=Math.max(1,Math.round(bitmap.width*scale));canvas.height=Math.max(1,Math.round(bitmap.height*scale));
    const ctx=canvas.getContext('2d');if(!ctx)throw new Error('無法處理圖片證據');
    ctx.drawImage(bitmap,0,0,canvas.width,canvas.height);
    const blob=await new Promise<Blob>((resolve,reject)=>canvas.toBlob(b=>b?resolve(b):reject(new Error('圖片轉換失敗')),'image/jpeg',0.8));
    const imageUrl=trustedEvidenceUrl(await uploadImageBlob(blob,crypto.randomUUID()+'.jpg'));
    if(!imageUrl)throw new Error('證據網址不受信任');
    return {sender:'peer',text:'使用者主動提交圖片證據',imageUrl};
  }finally{bitmap.close();}
}
