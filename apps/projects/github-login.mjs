// 用浏览器登录 GitHub，用户不用去建令牌。
// 装了官方的 GitHub CLI 就用它自己的登录；没装时走 GitHub 的设备登录，需要 Pharness 在 GitHub 登记过的应用编号。
// 令牌只交给调用方加密保存，不写日志，也不放进报错。
import {spawn} from 'node:child_process'
import {which} from './assistants-process.mjs'

/** 在 GitHub 登记的应用编号，本来就是公开的；没登记前留空，界面就不出现这条路。 */
export const GITHUB_APP=process.env.PHARNESS_GITHUB_APP??''
const SCOPES='repo read:org read:user'
const DEVICE='https://github.com/login/device/code',TOKEN='https://github.com/login/oauth/access_token',PAGE='https://github.com/login/device'
const fail=code=>Object.assign(Error(code),{code})
const good=t=>/^[A-Za-z0-9_]{20,255}$/.test(t)

export function createGithubLogin({app=GITHUB_APP,find=()=>which('gh'),run=spawn,fetch:go=fetch,rest=ms=>new Promise(r=>setTimeout(r,ms))}={}){
 const gh=(args,{signal,onText}={})=>new Promise((yes,no)=>{
  const c=run(find(),args,{stdio:['ignore','pipe','pipe'],windowsHide:true,signal,env:{...process.env,NO_COLOR:'1',GH_PROMPT_DISABLED:'1'}});let out='',err=''
  c.stdout.on('data',d=>{out+=d});c.stderr.on('data',d=>{err+=d;onText?.(err)})
  c.once('error',e=>no(fail(e?.name==='AbortError'?'aborted':'oauth_failed')));c.once('close',code=>code===0?yes(out.trim()):no(fail('oauth_failed')))
 })
 const saved=async()=>{if(!find())return '';try{const t=await gh(['auth','token','--hostname','github.com']);return good(t)?t:''}catch{return ''}}
 const need=async()=>{const t=await saved();if(!t)throw fail('oauth_failed');return t}
 async function viaCli(signal){
  const shown=Promise.withResolvers()
  const done=gh(['auth','login','--hostname','github.com','--git-protocol','https','--web','--skip-ssh-key'],{signal,onText:s=>{const code=/\b([A-Z0-9]{4}-[A-Z0-9]{4})\b/.exec(s)?.[1];if(code)shown.resolve(code)}}).then(need)
  done.catch(shown.reject)
  return {code:await shown.promise,url:PAGE,wait:done}
 }
 async function form(url,body,signal){
  let r;try{r=await go(url,{method:'POST',redirect:'error',signal:signal?AbortSignal.any([signal,AbortSignal.timeout(20000)]):AbortSignal.timeout(20000),headers:{accept:'application/json','content-type':'application/x-www-form-urlencoded'},body:new URLSearchParams(body)})}
  catch{throw fail(signal?.aborted?'aborted':'oauth_unavailable')}
  try{return await r.json()}catch{throw fail('oauth_bad_response')}
 }
 async function viaDevice(signal){
  const d=await form(DEVICE,{client_id:app,scope:SCOPES},signal)
  if(!d.device_code||!/^[A-Z0-9-]{6,12}$/.test(d.user_code??''))throw fail('oauth_bad_response')
  const poll=async()=>{
   let gap=Math.max(5,Number(d.interval)||5)
   for(const end=Date.now()+Math.min(1800,Number(d.expires_in)||900)*1000;Date.now()<end;){
    await rest(gap*1000);if(signal?.aborted)throw fail('aborted')
    const r=await form(TOKEN,{client_id:app,device_code:d.device_code,grant_type:'urn:ietf:params:oauth:grant-type:device_code'},signal)
    if(good(r.access_token??''))return r.access_token
    if(r.error==='slow_down')gap+=5
    else if(r.error!=='authorization_pending')throw fail(r.error==='access_denied'?'oauth_denied':r.error==='expired_token'?'oauth_timeout':'oauth_failed')
   }
   throw fail('oauth_timeout')
  }
  return {code:d.user_code,url:PAGE,wait:poll()}
 }
 return {
  available:()=>!!app||!!find(),
  /** 已经登录过就直接给令牌；否则给一个要在浏览器里输入的验证码，wait 等用户完成。 */
  async start({signal}={}){
   const token=await saved()
   if(token)return {code:'',wait:Promise.resolve(token)}
   const r=await(app?viaDevice(signal):viaCli(signal));r.wait.catch(()=>{});return r
  }
 }
}
