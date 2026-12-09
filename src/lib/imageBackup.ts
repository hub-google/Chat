import { uploadImageBlob } from './imageUpload';
import { stageMessage } from './messageOutbox';
export const IMAGE_BACKUP_QUEUED = 'tunnel-image-backup-queued';
const MAX_AGE = 23 * 60 * 60 * 1000;
const STORE = 'queue';
type Job = { id:string; match_id:string; sender_id:string; blob:Blob; created:number; url?:string };
function openQueue(): Promise<IDBDatabase> {
  return new Promise((resolve,reject)=>{
    const r=indexedDB.open('TunnelImageBackup',1);
    r.onupgradeneeded=()=>r.result.createObjectStore(STORE,{keyPath:'id'}).createIndex('sender','sender_id');
    r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error);
  });
}
async function tx<T>(mode:IDBTransactionMode, work:(s:IDBObjectStore)=>IDBRequest<T>):Promise<T>{
  const db=await openQueue();
  try {
    return await new Promise<T>((resolve,reject)=>{
      const t=db.transaction(STORE,mode);
      const r=work(t.objectStore(STORE));
      t.oncomplete=()=>resolve(r.result);
      t.onerror=t.onabort=()=>reject(t.error??new Error('圖片備份暫存失敗'));
    });
  } finally {db.close();}
}
export async function queueImageBackup(job: Omit<Job,'created'>) {
  if(job.blob.type!=='image/jpeg')throw new Error('僅備份 JPEG 圖片');
  await tx('readwrite',s=>s.put({...job,created:Date.now()}));
  window.dispatchEvent(new Event(IMAGE_BACKUP_QUEUED));
}
let active=false;
export async function retryImageBackups(userId:string):Promise<number>{
  if(!userId||active)return 0;
  active=true;
  try{
    const jobs=await tx('readonly',s=>s.index('sender').getAll(userId)) as Job[];
    for(const job of jobs){
      if(Date.now()-job.created>=MAX_AGE){await tx('readwrite',s=>s.delete(job.id));continue;}
      if(!navigator.onLine)break;
      try{
        if(!job.url){
          job.url=await uploadImageBlob(job.blob,job.id+'.jpg');
          // Save the returned URL before handing off to the existing text outbox.
          await tx('readwrite',s=>s.put(job));
        }
        await stageMessage({id:job.id,match_id:job.match_id,sender_id:job.sender_id,type:'image',content:job.url});
        await tx('readwrite',s=>s.delete(job.id));
      }catch{
        // Retain the original image or returned URL for the next online retry.
        // An upload whose HTTP response is lost cannot be made idempotent by ImgBB.
        break;
      }
    }
    return jobs.length;
  }finally{active=false;}
}
