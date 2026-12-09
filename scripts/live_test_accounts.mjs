// Private disposable acceptance rooms. Never use the public matchmaking queue.
import { createClient } from '@supabase/supabase-js';
import { createHmac,randomUUID } from 'node:crypto';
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
  const sb=client();const data=ok(await sb.auth.signInWithPassword(credentials(role,nonce)),'sign in disposable '+role);
  return {sb,session:data.session,user:data.user};
}
