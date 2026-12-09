import {provision,serviceClient,ok} from './live_test_accounts.mjs';
import {appendFileSync} from 'node:fs';
const mode=process.argv[2];
if(mode==='setup'){
  const nonce=process.env.GITHUB_RUN_ID+':'+process.env.GITHUB_RUN_ATTEMPT;
  const fixture=await provision(['a','b'],nonce);
  appendFileSync(process.env.GITHUB_OUTPUT,['nonce='+nonce,'room='+fixture.room,'a='+fixture.ids.a,'b='+fixture.ids.b].join('\n')+'\n');
  console.log('Private cross-host fixture created');
}else if(mode==='cleanup'){
  const sb=serviceClient(),room=process.env.FIXTURE_ROOM,nonce=process.env.FIXTURE_NONCE,ids=[process.env.FIXTURE_A,process.env.FIXTURE_B];
  if(!room||!nonce||ids.some(x=>!x))throw Error('Missing cleanup fixture');
  // Validate the exact disposable user metadata before any delete.
  for(const id of ids){const {user}=ok(await sb.auth.admin.getUserById(id),'verify cleanup account');if(user.user_metadata?.tunnel_ci_fixture!==true||user.user_metadata?.nonce!==nonce)throw Error('Refusing cleanup outside fixture');}
  const row=ok(await sb.from('matches').select('participants').eq('id',room).single(),'verify fixture room');
  if(row.participants.length!==2||ids.some(id=>!row.participants.includes(id)))throw Error('Refusing cleanup outside fixture room');
  for(const table of ['chat_reports','tunnel_webrtc_signals','messages'])ok(await sb.from(table).delete().eq('match_id',room),'cleanup '+table);
  ok(await sb.from('matches').delete().eq('id',room),'cleanup room');
  for(const id of ids)ok(await sb.auth.admin.deleteUser(id),'cleanup account');
  console.log('CROSS_HOST_FIXTURE_CLEANUP_PASS');
}else throw Error('Unknown mode');
