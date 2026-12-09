export type LiveConfig = {room:string;a:string;b:string;session:{access_token:string;refresh_token:string}};
/** CI Vite replaces this module only on its loopback test server. */
export function getLiveConfig():LiveConfig|null{return null;}
