import {registerAnonymous} from './live_test_accounts.mjs';
const cohort=process.argv[2];
const roles=process.argv.slice(3);
if(!process.env.CHAT_FIXTURE_FILE||!['live','cross'].includes(cohort)||!roles.length||roles.some(x=>!['a','b','outsider','admin'].includes(x)))throw Error('Invalid disposable fixture roles');
await registerAnonymous(roles,cohort);
