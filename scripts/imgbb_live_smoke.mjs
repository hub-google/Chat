// Explicit opt-in only: upload a synthetic 128x128 test JPEG; never use chat content or SB.
import {randomUUID} from 'node:crypto';
const key=process.env.NEXT_PUBLIC_IMGBB_API_KEY?.trim();
if(!key)throw Error('ImgBB API key missing');
const url=new URL('https://api.imgbb.com/1/upload');
url.searchParams.set('key',key);url.searchParams.set('expiration','5184000');
const image='/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAYEBQYFBAYGBQYHBwYIChAKCgkJChQODwwQFxQYGBcUFhYaHSUfGhsjHBYWICwgIyYnKSopGR8tMC0oMCUoKSj/2wBDAQcHBwoIChMKChMoGhYaKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCj/wAARCACAAIADASIAAhEBAxEB/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/8QAHwEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoL/8QAtREAAgECBAQDBAcFBAQAAQJ3AAECAxEEBSExBhJBUQdhcRMiMoEIFEKRobHBCSMzUvAVYnLRChYkNOEl8RcYGRomJygpKjU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6goOEhYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPExcbHyMnK0tPU1dbX2Nna4uPk5ebn6Onq8vP09fb3+Pn6/9oADAMBAAIRAxEAPwDiqKKK/VT5AKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooA//Z';
const form=new FormData();form.append('image',image);form.append('name','chat-ci-'+randomUUID()+'.jpg');
const response=await fetch(url,{method:'POST',body:form,signal:AbortSignal.timeout(20000)}).catch(()=>{throw Error('ImgBB network request failed');});
const data=await response.json().catch(()=>null);
if(!response.ok||!data?.success||!data?.data?.url){
  const message=String(data?.error?.message??data?.message??'no JSON error message').replaceAll(key,'[redacted]').replace(/https?:\/\/\S+/g,'[redacted URL]').slice(0,300);
  console.error('IMGBB_LIVE_REJECT '+JSON.stringify({httpStatus:response.status,errorCode:data?.error?.code??null,message}));
  throw Error('ImgBB upload rejected (HTTP '+response.status+')');
}
const direct=new URL(data.data.url);
if(direct.protocol!=='https:'||direct.hostname!=='i.ibb.co')throw Error('Unexpected ImgBB image URL');
const download=await fetch(direct,{signal:AbortSignal.timeout(20000)}).catch(()=>{throw Error('ImgBB download network error');});
const bytes=new Uint8Array(await download.arrayBuffer());
if(!download.ok||bytes[0]!==255||bytes[1]!==216)throw Error('ImgBB JPEG download failed');
console.log('IMGBB_LIVE_PASS '+JSON.stringify({uploadStatus:response.status,downloadStatus:download.status,requestedExpirationSeconds:5184000,reportedExpiration:data.data.expiration??null,imageBytes:bytes.length,synthetic:true,SBWrites:0}));
