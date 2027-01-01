// 助手能力卡：把“装了”和“现在能完成什么”分开。只汇总已有事实，不启动助手、不发请求、不存凭据。
// 没有证据就写 unknown；程序、接入方式或策略变了，旧证据自动失效。
import {createHash} from 'node:crypto'
import {resolvePolicy} from './access.mjs'

// 启动参数或限制方式有变化时递增，旧的“回答过”随即作废。
export const CAPABILITY_REVISION=1
/** files：启动入口文件的 [路径,大小,修改时间]；只留摘要，不留路径。 */
export function fingerprint({kind,model='',effort='',files=[],platform=process.platform}){
 return createHash('sha256').update(JSON.stringify([CAPABILITY_REVISION,platform,kind,model||'',effort||'',files])).digest('hex').slice(0,16)
}
/**
 * launch：ok | broken | missing | remote | unknown（只检查入口是否存在且能解析，不代表能启动）
 * evidence：{chat:{at,fp},read:{at,fp}}，由真实回答写入
 * block 是当前最先要处理的一件事，action 是对应的动作；note 不阻塞但要让用户知道。
 */
export function capabilityCard({kind,launch='unknown',fp='',evidence=null,quota={},key=true,using='',now=Date.now()}={}){
 const current=policy=>{const e=evidence?.[policy];return e&&typeof e.at==='string'&&fp&&e.fp===fp?e.at.slice(0,10):null}
 const read=current('read'),chat=current('chat'),stale=!read&&!chat&&!!(evidence?.read||evidence?.chat)
 const cooling=Number(quota.cooldownUntil)>now,waiting=quota.exhausted&&!(quota.resetAt&&quota.resetAt<=now)
 const account=quota.kind==='auth'&&cooling?'login':waiting?'exhausted':cooling?'cooldown':read||chat?'ok':'unknown'
 const attended=resolvePolicy(kind,'read'),alone=resolvePolicy(kind,'read',{attended:false})
 const facts={found:launch!=='missing',launch,account,answered:{read,chat,stale},policy:{bot:attended,unattended:alone},...(using?{using}:{})}
 const block=launch==='missing'?{code:'missing',action:'install'}:launch==='broken'?{code:'broken',action:'reinstall'}:key===false?{code:'key',action:'choose_other'}:
  attended!=='allow'?{code:'unsupported',action:'choose_other'}:account==='login'?{code:'login',action:'login'}:
  account==='exhausted'?{code:'exhausted',action:'wait',until:quota.resetAt??null}:account==='cooldown'?{code:'cooldown',action:'wait',until:quota.cooldownUntil}:null
 return {facts,block,note:!block&&alone==='needs_human'?'needs_human':!block&&!read?'untested':null}
}
