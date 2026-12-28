// M1 policy wrapper. quota.mjs remains the independent W13 parser, unchanged.
import {parseQuotaError} from './quota.mjs'
import {stripVTControlCharacters} from 'node:util'

export const QUOTA_COOLDOWN_MS=30_000
export const QUOTA_REASONS=Object.freeze({
 quota:'Explicit quota exhaustion reported.',
 credits:'Explicit insufficient credits reported.',
 rate_limit:'Request rate limited; plan exhaustion is not established.',
 auth:'Authentication or login is required.',
 network:'Network request failed or timed out.',
 unknown:'Response could not be verified; a controlled probe is required.',
 imported:'Imported quota is unverified; a controlled probe is required.',
 manual:'Manual retry requested; verification is pending.'
})
// Never persist provider output, paths, environment values or credentials as a reason.
export function quotaReason(value){
 return Object.values(QUOTA_REASONS).includes(value)?value:''
}
export function classify({text='',exitCode,httpStatus,now=0}={}){
 const out=(kind='unknown',exhausted=false,resetAt=null,confidence='none',reason=QUOTA_REASONS[kind])=>({kind,exhausted,resetAt,confidence,reason})
 if(!Number.isSafeInteger(now)||now<0)return out()
 const status=Number(httpStatus)
 const failed=status>=400||(exitCode!==undefined&&exitCode!==null&&exitCode!==0)
 if(typeof text!=='string')return out()
 text=stripVTControlCharacters(text.slice(0,65536))
 // Some CLIs return zero for provider errors. Require an explicit error envelope,
 // so successful prose explaining quota errors remains ordinary content.
 const errorContext=/^\s*(?:error|fatal|exception)\s*[:：]|"error"\s*:\s*(?:\{|"[^"\s])|"is_error"\s*:\s*true/im.test(text)
 if(!failed&&!errorContext&&(exitCode===0||(status>=200&&status<300)))return out('none',false,null,'none','')
 // W13's compact grammar is retained; normalize spaces between duration components.
 text=text.replace(/(\d+[hms])\s+(?=\d+[hms]\b)/gi,'$1')
 if(status===401||/\b(?:unauthorized|not logged in|login required|authentication (?:failed|required)|invalid (?:api[ _-]?key|credentials))\b|(?:please|must) (?:run \/login|sign[ -]?in|log[ -]?in)|需要登录|请.*登录/i.test(text))return out('auth',false,null,'explicit')
 if(/\b(?:timeout|timed out|ETIMEDOUT|ECONNRESET|ECONNREFUSED|ENOTFOUND|fetch failed|network (?:error|failure|unavailable)|connection (?:reset|refused))\b|网络|超时/i.test(text))return out('network',false,null,'inferred')
 const credits=/out of credits|insufficient[_ ]credits|(?:credit balance)(?:\s*(?:is|:|=))?\s*(?:0\b|zero\b|insufficient\b|exhausted\b|too low\b)|(?:insufficient|exhausted|zero) credit balance|余额不足/i.test(text)
 const quota=/insufficient_quota|quota[ _-](?:reached|exceeded|exhausted)|(?:exceeded|exhausted) (?:your )?(?:current )?quota|(?:usage|spending) limit (?:reached|exceeded)|(?:reached|exceeded|hit) (?:your |the )?(?:usage|spending) limit|额度.*(?:用尽|耗尽|不足)/i.test(text)
 let parsed
 try{parsed=parseQuotaError(text,{now})}catch{return out()}
 // Only relative durations from W13 are trusted here. A timezone-free clock is not UTC.
 let resetAt=/(?:resets?|try again) in\s+\d+[hms]/i.test(text)?parsed.resetAt:null
 const iso=/(?:resets? (?:at|on)|try again at)\s+(\d{4}-\d\d-\d\dT\d\d:\d\d(?::\d\d(?:\.\d{1,3})?)?(?:Z|[+-]\d\d:\d\d))/i.exec(text)
 if(resetAt===null&&iso){const at=Date.parse(iso[1]);if(Number.isSafeInteger(at)&&at>now)resetAt=at}
 if(!Number.isSafeInteger(resetAt)||resetAt<now)resetAt=null
 if(credits)return out('credits',true,null,'explicit')
 // A short-lived 429 quota is normally a request window, unless the provider explicitly
 // identifies insufficient account quota. Do not present it as plan exhaustion.
 const rate=status===429||/rate.?limit|too many requests|\b429\b/i.test(text)
 if(rate&&!/insufficient_quota/i.test(text)&&(resetAt!==null&&resetAt-now<=QUOTA_COOLDOWN_MS||/per (?:second|minute)|requests? per|tokens? per/i.test(text)))return out('rate_limit',false,resetAt,'explicit')
 if(quota)return out('quota',true,resetAt,'explicit')
 if(rate)return out('rate_limit',false,resetAt,'explicit')
 return out()
}
