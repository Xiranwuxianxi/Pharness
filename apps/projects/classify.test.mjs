import {test} from 'node:test'
import assert from 'node:assert/strict'
import {classify,QUOTA_REASONS} from './classify.mjs'

const now=Date.parse('2026-12-01T08:00:00Z')
const vectors=[
 ['M2 bare quota no exit',{text:'quota exceeded'},'quota',true,null,'explicit'],
 ['M2 low credit balance',{text:'credit balance is too low',exitCode:1},'credits',true,null,'explicit'],
 ['M2 bare low credit no exit',{text:'credit balance is too low'},'credits',true,null,'explicit'],
 ['M2 zero exit explicit error',{text:'Error: quota exceeded',exitCode:0},'quota',true,null,'explicit'],
 ['M2 zero exit ANSI error',{text:'\u001b[31mError:\u001b[0m credit balance is too low',exitCode:0},'credits',true,null,'explicit'],
 ['M2 HTTP success error envelope',{text:'{"error":{"message":"quota exceeded"}}',httpStatus:200},'quota',true,null,'explicit'],
 ['M2 empty error field succeeds',{text:'{"error":"","message":"quota report completed"}',exitCode:0},'none',false,null,'none'],
 ['M2 successful error explanation',{text:'The report explains error: quota exceeded, with examples.',exitCode:0},'none',false,null,'none'],
 ['M2 record count 1429',{text:'1429 records',exitCode:1},'unknown',false,null,'none'],
 ['M2 bounded 429',{text:'HTTP 429: too many requests',exitCode:1},'rate_limit',false,null,'explicit'],
 ['M2 ANSI inside quota',{text:'quota\u001b[31m exceeded\u001b[0m',exitCode:1},'quota',true,null,'explicit'],
 ['M2 ANSI inside credits',{text:'credit balance is \u001b[1mtoo low\u001b[0m',exitCode:1},'credits',true,null,'explicit'],
 ['M2 spaced duration',{text:'quota exceeded; resets in 2h 30m',exitCode:1},'quota',true,now+9000000,'explicit'],
 ['M2 three spaced components',{text:'quota exceeded; resets in 2h 30m 15s',exitCode:1},'quota',true,now+9015000,'explicit'],
 ['M2 invalid spaced components',{text:'quota exceeded; resets in 2h 99m',exitCode:1},'quota',true,null,'explicit'],
 ['M2 rate never exhausted',{text:'rate_limit exceeded; resets in 2h 30m',exitCode:1},'rate_limit',false,now+9000000,'explicit'],
 ['M2 successful quota content',{text:'Completed quota report for 1429 records',exitCode:0},'none',false,null,'none'],
 ['M2 OSC decoration',{text:'\u001b]0;private-title\u0007quota exceeded',exitCode:1},'quota',true,null,'explicit'],
 ['explicit quota',{text:'insufficient_quota',exitCode:1},'quota',true,null,'explicit'],
 ['bare quota exceeded',{text:'quota exceeded',exitCode:1},'quota',true,null,'explicit'],
 ['your quota',{text:'exceeded your quota',exitCode:1},'quota',true,null,'explicit'],
 ['relative reset',{text:'quota reached; resets in 1h2m3s',exitCode:1},'quota',true,now+3723000,'explicit'],
 ['no timezone',{text:'usage limit reached; try again at 9:00 AM',exitCode:1},'quota',true,null,'explicit'],
 ['ISO timezone',{text:'quota reached; try again at 2026-12-01T10:00:00+01:00',exitCode:1},'quota',true,now+3600000,'explicit'],
 ['credits',{text:'out of credits; resets in 1h',exitCode:1},'credits',true,null,'explicit'],
 ['zero credit balance',{text:'credit balance: 0',exitCode:1},'credits',true,null,'explicit'],
 ['positive credit balance',{text:'credit balance: 100',exitCode:1},'unknown',false,null,'none'],
 ['short 429',{text:'too many requests; try again in 5s',httpStatus:429},'rate_limit',false,now+5000,'explicit'],
 ['status 429',{text:'',httpStatus:429},'rate_limit',false,null,'explicit'],
 ['short quota 429',{text:'quota exceeded; try again in 5s',httpStatus:429},'rate_limit',false,now+5000,'explicit'],
 ['per minute quota 429',{text:'quota exceeded: requests per minute',httpStatus:429},'rate_limit',false,null,'explicit'],
 ['account quota 429',{text:'insufficient_quota; try again in 5s',httpStatus:429},'quota',true,now+5000,'explicit'],
 ['401 wins over quota',{text:'quota exceeded; login required',httpStatus:401},'auth',false,null,'explicit'],
 ['login',{text:'Not logged in · Please run /login',exitCode:1},'auth',false,null,'explicit'],
 ['timeout',{text:'request timed out',exitCode:1},'network',false,null,'inferred'],
 ['network',{text:'fetch failed ECONNRESET',exitCode:1},'network',false,null,'inferred'],
 ['malformed',{text:'{broken json',exitCode:1},'unknown',false,null,'none'],
 ['bare retry',{text:'try again in 5s',exitCode:1},'unknown',false,null,'none'],
 ['clock alone',{text:'try again at 9:00 AM',exitCode:1},'unknown',false,null,'none'],
 ['successful quota discussion',{text:'quota exceeded means you should retry',exitCode:0},'none',false,null,'none'],
 ['successful HTTP',{text:'out of credits',httpStatus:200},'none',false,null,'none'],
 ['invalid duration',{text:'quota exceeded; resets in 2h99m',exitCode:1},'quota',true,null,'explicit'],
 ['invalid input',{text:null,exitCode:1},'unknown',false,null,'none'],
 ['ambiguous resource exhausted',{text:'RESOURCE_EXHAUSTED',exitCode:1},'unknown',false,null,'none'],
 ['resource rate limit',{text:'RESOURCE_EXHAUSTED: rate limit',httpStatus:429},'rate_limit',false,null,'explicit'],
 ['credit purchase suggestion',{text:'add credits',exitCode:1},'unknown',false,null,'none'],
 ['plain login request',{text:'please login',exitCode:1},'auth',false,null,'explicit'],
]
for(const [label,input,kind,exhausted,resetAt,confidence] of vectors)test('M1 classify: '+label,()=>{
 const result=classify({...input,now})
 assert.deepEqual({kind:result.kind,exhausted:result.exhausted,resetAt:result.resetAt,confidence:result.confidence},{kind,exhausted,resetAt,confidence})
 assert.ok(result.reason.length<=400)
 assert.ok(result.reason===''||Object.values(QUOTA_REASONS).includes(result.reason))
})
test('M1 classifier never retains output secrets, paths, env or prompt text',()=>{
 const result=classify({text:'quota exceeded token=private-secret /home/private C:\\private OPENAI_API_KEY=private-key '+ 'x'.repeat(1000),exitCode:1,now})
 assert.equal(result.reason,QUOTA_REASONS.quota)
 assert.ok(!JSON.stringify(result).includes('private'))
 assert.equal(classify({text:'quota exceeded',exitCode:1,now:NaN}).exhausted,false)
})
