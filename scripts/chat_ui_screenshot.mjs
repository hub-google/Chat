// Actual ChatWindow rendered in Chromium with isolated fixture data.
// No real visitor data, Supabase calls or ImgBB quota are used.
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createServer } from 'vite';
import react from '@vitejs/plugin-react';
import assert from 'node:assert/strict';

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const dir=fs.mkdtempSync(path.join(process.cwd(),'scripts','chat-ui-fixture-'));
const chromeDir=fs.mkdtempSync(path.join(os.tmpdir(),'chat-ui-chrome-'));
const out=path.resolve('test-artifacts/chat-ui');
fs.mkdirSync(out,{recursive:true});
const browserPath=[process.env.CHROME_BIN,'google-chrome','chromium','chromium-browser'].filter(Boolean).find(name=>spawnSync('which',[name]).status===0);
assert(browserPath,'Chromium is required');
fs.writeFileSync(path.join(dir,'index.html'),'<!doctype html><html lang="zh-Hant"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><div id="root"></div><script type="module" src="./fixture.tsx"></script></html>');
fs.writeFileSync(path.join(dir,'fixture.tsx'),`
import React from 'react';
import {createRoot} from 'react-dom/client';
import {ChatWindow} from '../../src/components/ChatWindow';
import {useMatchStore} from '../../src/store/matchStore';
import '../../src/app/globals.css';
localStorage.clear();
useMatchStore.getState().setOpeningMessage('');
useMatchStore.getState().setMatch('fixture-room');
createRoot(document.getElementById('root')!).render(<ChatWindow/>);
`);
const mockSupabase=`
const me='fixture-me', peer='fixture-peer';
const match={participants:[me,peer],distance_km:5.2,is_active:true,is_taken_over:false,takeover_target:null};
const history=[
{id:'b',sender_id:me,content:'你好！今天過得怎麼樣？',type:'text',created_at:'2026-12-09T04:01:00Z'},
{id:'a',sender_id:peer,content:'嗨，很高興認識你。',type:'text',created_at:'2026-12-09T04:00:00Z'}
];
export function assertSupabaseConfigured(){}
export const supabaseConfigError=null;
export const supabase={
 auth:{getUser:async()=>({data:{user:{id:me}},error:null})},
 from(table){
   const q={select:()=>q,eq:()=>q,lte:()=>q,gte:()=>q,order:()=>q,range:()=>q,limit:()=>q,single:async()=>({data:table==='matches'?match:null,error:null}),
   then:(resolve,reject)=>Promise.resolve({data:table==='messages'?history.slice():[],error:null}).then(resolve,reject)};
   return q;
 },
 rpc:async(name)=>({data:name==='get_peer_profile_with_location'?[{gender:'female',age:26,city:'高雄市',bio:'喜歡旅行、咖啡和電影。',ip_area:'台灣・台北市'}]:name==='tunnel_room_control'?{allowed:true,is_active:true,is_taken_over:false}:null,error:null})
};
`;
const stubs={
 supabase:mockSupabase,
 user:"export async function getUserId(){return 'fixture-me'}",
 webrtc:"export class WebRTCManager { constructor(message,state){this.state=state;} async initConnection(){this.state('open')} sendMessage(){} close(){} }",
 image:"import React from 'react'; export default function Image(p){return React.createElement('img',p)}"
};
let server,chrome,socket;
try {
 server=await createServer({configFile:false,root:process.cwd(),define:{'process.env':'{}'},optimizeDeps:{include:['react','react-dom/client','react/jsx-runtime','lucide-react','zustand','zustand/middleware']},plugins:[{name:'chat-ui-stubs',enforce:'pre',resolveId(source){
  const key=source==='next/image'?'image':/^(?:\.\.\/lib\/|\.\/)(supabase|user|webrtc)$/.exec(source)?.[1];
  if(key)return '\0chat-ui:'+key;
 },load(id){if(id.startsWith('\0chat-ui:'))return stubs[id.slice('\0chat-ui:'.length)]}},react()],server:{host:'127.0.0.1',port:0}});
 await server.listen();
 const port=server.httpServer.address().port;
 const url='http://127.0.0.1:'+port+'/'+path.relative(process.cwd(),dir).replaceAll(path.sep,'/')+'/index.html';
 chrome=spawn(browserPath,['--headless=new','--no-sandbox','--disable-dev-shm-usage','--disable-gpu','--remote-debugging-port=0','--user-data-dir='+chromeDir,'about:blank'],{stdio:'ignore'});
 const file=path.join(chromeDir,'DevToolsActivePort');
 for(let i=0;i<300&&!fs.existsSync(file);i++)await sleep(100);
 assert(fs.existsSync(file),'Chrome startup failed');
 const cport=Number(fs.readFileSync(file,'utf8').split('\n')[0]);
 const tabs=await fetch('http://127.0.0.1:'+cport+'/json').then(r=>r.json());
 socket=new WebSocket(tabs.find(t=>t.type==='page').webSocketDebuggerUrl);
 await new Promise((resolve,reject)=>{socket.addEventListener('open',resolve,{once:true});socket.addEventListener('error',reject,{once:true})});
 let seq=0;
 const pending=new Map();
 socket.addEventListener('message',event=>{const m=JSON.parse(event.data);if(m.method==='Runtime.exceptionThrown')console.error('Browser exception:',m.params?.exceptionDetails?.exception?.description||m.params?.exceptionDetails?.text);if(m.method==='Log.entryAdded'&&m.params?.entry?.level==='error')console.error('Browser log:',m.params.entry.text);const p=pending.get(m.id);if(p){pending.delete(m.id);m.error?p.reject(Error(JSON.stringify(m.error))):p.resolve(m.result)}});
 const cmd=(method,params={})=>new Promise((resolve,reject)=>{const id=++seq;pending.set(id,{resolve,reject});socket.send(JSON.stringify({id,method,params}))});
 await cmd('Runtime.enable');await cmd('Log.enable');await cmd('Page.enable');
 const evaluate=async expression=>{const r=await cmd('Runtime.evaluate',{expression,returnByValue:true});if(r.exceptionDetails)throw Error(r.exceptionDetails.exception?.description||r.exceptionDetails.text);return r.result?.value};
 const waitFor=async(expression,ms=15000)=>{const end=Date.now()+ms;while(Date.now()<end){if(await evaluate(expression).catch(()=>false))return;await sleep(100)}console.error('Browser state:',await evaluate('document.body?.innerText?.slice(0,1000)').catch(()=>''));throw Error('Timed out: '+expression)};
 const shot=async name=>{const data=await cmd('Page.captureScreenshot',{format:'png',captureBeyondViewport:false});fs.writeFileSync(path.join(out,name+'.png'),Buffer.from(data.data,'base64'))};
 const expanded="document.querySelector('.peer-profile-toggle')?.getAttribute('aria-expanded')==='true'";
 const collapsed="document.querySelector('.peer-profile-toggle')?.getAttribute('aria-expanded')==='false'";
 const openPage=async(width,height)=>{
   await cmd('Emulation.setDeviceMetricsOverride',{width,height,deviceScaleFactor:1,mobile:width<600});
   await cmd('Page.navigate',{url:url+'?viewport='+width});
   await waitFor("location.search==='?viewport="+width+"' && document.readyState==='complete'",25000);
   await waitFor(expanded,25000);
   await waitFor("document.querySelector('.peer-ip-trigger')?.textContent.includes('台灣・台北市')");
   assert(await evaluate("document.documentElement.scrollWidth <= innerWidth + 1"),'horizontal overflow');
   assert(await evaluate("(()=>{const a=document.querySelector('.peer-ip-trigger').getBoundingClientRect(),b=document.querySelector('.chat-topbar').getBoundingClientRect();return a.right<=b.right&&a.left>=b.left&&a.bottom<=b.bottom})()"),'area badge overflows header');
 };
 await openPage(1280,850);
 await shot('desktop-expanded');
 const height=await evaluate("document.querySelector('.peer-card').getBoundingClientRect().height");
 await waitFor(collapsed,12500);
 assert((await evaluate("document.querySelector('.peer-card').getBoundingClientRect().height"))<height,'card did not shrink');
 assert(await evaluate("document.querySelector('#peer-profile-details').hidden"),'details not hidden');
 await shot('desktop-collapsed');
 await evaluate("document.querySelector('.peer-profile-toggle').click()");
 await waitFor(expanded);
 await evaluate("document.querySelector('.peer-ip-trigger').click()");
 await waitFor("document.querySelector('.peer-ip-hint')?.textContent.includes('並非實際所在地')");
 await shot('desktop-reopened-hint');
 await openPage(390,844);
 await shot('mobile-expanded');
 await waitFor(collapsed,12500);
 await shot('mobile-collapsed');
 await evaluate("document.querySelector('.peer-profile-toggle').click()");
 await waitFor(expanded);
 await sleep(11000);
 assert(await evaluate(expanded),'manual reopen did not stay expanded');
 console.log('PASS: real ChatWindow: desktop/mobile, coarse area, 10s collapse, manual reopen, hint, overflow');
} catch(error) {
 console.error(error);
 throw error;
} finally {
 socket?.close();chrome?.kill();await server?.close();
 fs.rmSync(dir,{recursive:true,force:true});
 fs.rmSync(chromeDir,{recursive:true,force:true,maxRetries:5,retryDelay:200});
}
