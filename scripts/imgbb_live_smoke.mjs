// Explicit opt-in only: upload a synthetic 16x16 test JPEG; never use chat content or SB.
import {randomUUID} from 'node:crypto';
const key=process.env.NEXT_PUBLIC_IMGBB_API_KEY?.trim();
if(!key)throw Error('ImgBB API key missing');
const url=new URL('https://api.imgbb.com/1/upload');
url.searchParams.set('key',key);url.searchParams.set('expiration','5184000');
const image=Buffer.from('/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAoHBwgHBgoICAgLCgoLDhgQDg0NDh0VFhEYIx8lJCIfIiEmKzcvJik0KSEiMEExNDk7Pj4+JS5ESUM8SDc9Pjv/2wBDAQoLCw4NDhwQEBw7KCIoOzs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozv/wAARCAAQABADASIAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAb/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/8QAFAEBAAAAAAAAAAAAAAAAAAAABv/EABQRAQAAAAAAAAAAAAAAAAAAAAD/2gAMAwEAAhEDEQA/AJ8A7Hn/2Q==','base64');
const form=new FormData();form.append('image',new Blob([image],{type:'image/jpeg'}),'chat-ci-'+randomUUID()+'.jpg');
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
