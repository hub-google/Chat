// Private disposable acceptance rooms. Never use the public matchmaking queue.
import { createClient } from '@supabase/supabase-js';
import { createHmac,randomUUID,createHash } from 'node:crypto';
import {readFileSync,writeFileSync,mkdirSync} from 'node:fs';
const endpoint=process.env.NEXT_PUBLIC_SUPABASE_URL;
const anon=process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
const service=process.env.SUPABASE_SERVICE_KEY;
export const client=()=>createClient(endpoint,anon,{auth:{persistSession:false,autoRefreshToken:false,detectSessionInUrl:false}});
export function serviceClient(){
  if(!endpoint||!anon||!service)throw Error('Live acceptance requires existing SUPABASE_SERVICE_KEY and public settings');
  return createClient(endpoint,service,{auth:{persistSession:false,autoRefreshToken:false}});
}
export const ok=(r,label)=>{if(r.error)throw Error(label+': '+r.error.message);return r.data;};
export function credentials(role,nonce){
  if(!service)throw Error('Missing service credential');
  const id=createHmac('sha256',service).update(nonce+':'+role).digest('hex');
  return {email:'chat-ci-'+id.slice(0,32)+'@example.com',password:'T!'+id};
}
export async function provision(roles,nonce=randomUUID()){
  if(process.env.CHAT_FIXTURE_FILE){
    const fixture=readFixture();
    await waitFixture(await login('a',fixture.nonce),fixture.room);
    return {...fixture,cleanup:async()=>{console.log('Operator cleanup required for exact synthetic IDs');}};
  }
  const admin=serviceClient();const ids={};let room;
  const cleanup=async()=>{
    const errors=[];
    async function attempt(fn){try{const r=await fn();if(r?.error)errors.push(r.error.message);}catch(e){errors.push(e.message);}}
    if(room){
      for(const table of ['chat_reports','tunnel_webrtc_signals','messages'])await attempt(()=>admin.from(table).delete().eq('match_id',room));
      await attempt(()=>admin.from('matches').delete().eq('id',room));
    }
    for(const id of Object.values(ids)){
      await attempt(()=>admin.from('profiles').update({role:'user',admin_until:new Date(0).toISOString()}).eq('id',id));
      await attempt(()=>admin.auth.admin.deleteUser(id));
    }
    if(errors.length)throw Error('Test cleanup failed: '+errors.join('; '));
  };
  try{
    for(const role of roles){
      const data=ok(await admin.auth.admin.createUser({...credentials(role,nonce),email_confirm:true,user_metadata:{tunnel_ci_fixture:true,nonce}}),'create disposable '+role);
      ids[role]=data.user.id;
      ok(await admin.from('profiles').upsert({id:data.user.id,role:role==='admin'?'admin':'user',admin_until:role==='admin'?new Date(Date.now()+10*60*1000).toISOString():null}),'fixture profile');
    }
    room=randomUUID();
    ok(await admin.from('matches').insert({id:room,participants:[ids.a,ids.b],intent:'chill',is_active:true}),'private fixture room');
    return {ids,room,nonce,cleanup};
  }catch(e){try{await cleanup();}catch(c){console.error(c.message);}throw e;}
}
export async function login(role,nonce){
  const sb=client();
  if(process.env.CHAT_FIXTURE_FILE){
    const f=readFixture();if(nonce!==f.nonce||!f.sessions[role])throw Error('Fixture session mismatch');
    const result=ok(await sb.auth.setSession(f.sessions[role]),'restore fixture '+role);return {sb,session:result.session,user:result.user};
  }const data=ok(await sb.auth.signInWithPassword(credentials(role,nonce)),'sign in disposable '+role);
  return {sb,session:data.session,user:data.user};
}

export function readFixture(){
  if(!process.env.CHAT_FIXTURE_FILE)throw Error('Missing local fixture file');
  return JSON.parse(readFileSync(process.env.CHAT_FIXTURE_FILE,'utf8'));
}
export async function waitFixture(account,room){
  const deadline=Date.now()+300000;
  while(Date.now()<deadline){
    const r=await account.sb.from('matches').select('id,participants').eq('id',room).maybeSingle();
    if(!r.error&&r.data?.participants?.includes(account.user.id))return r.data;
    await new Promise(r=>setTimeout(r,3000));
  }
  throw Error('Operator-provisioned private fixture not ready; no public matchmaking attempted');
}
export async function registerAnonymous(roles,cohort){
  const nonce='chat-ci:'+process.env.GITHUB_RUN_ID+':'+process.env.GITHUB_RUN_ATTEMPT+':'+cohort;
  const hash=createHash('sha256').update(nonce).digest('hex');
  const room=hash.slice(0,8)+'-'+hash.slice(8,12)+'-4'+hash.slice(13,16)+'-a'+hash.slice(17,20)+'-'+hash.slice(20,32);
  const ids={},sessions={};
  mkdirSync('test-fixture-registration',{recursive:true});
  for(const role of roles){
    const sb=client();
    const data=ok(await sb.auth.signInAnonymously({options:{data:{tunnel_ci_fixture:true,nonce,fixture_role:role}}}),'anonymous fixture '+role);
    ids[role]=data.user.id;
    sessions[role]={access_token:data.session.access_token,refresh_token:data.session.refresh_token};
    // IDs only, never session tokens, in a GitHub artifact.
    writeFileSync('test-fixture-registration/registration.json',JSON.stringify({nonce,room,ids},null,2));
    writeFileSync(process.env.CHAT_FIXTURE_FILE,JSON.stringify({nonce,room,ids,sessions}),{mode:0o600});
    ok(await sb.from('profiles').upsert({id:data.user.id},{onConflict:'id',ignoreDuplicates:true}),'fixture profile');
  }
  console.log('ANON_FIXTURE_REGISTERED '+JSON.stringify({nonce,room,ids}));
}
