import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {CONNECTORS,SLUG_RE} from './connectors.mjs'
import {
  REMOTE_PRESETS,REMOTE_AUTH,REMOTE_TRANSPORTS,MAX_SCOPES,
  presetBySlug,validateRemotePreset,remotePresetSummary
} from './remote-presets.mjs'

const good=(over={})=>({slug:'notion',auth:'oauth',transport:'streamable-http',endpoint:'',
  docsUrl:'https://developers.notion.com/docs/mcp',scopes:[],tokenHint:'hint',verified:false,...over})

test('every preset slug exists in CONNECTORS and is unique',()=>{
  const slugs=REMOTE_PRESETS.map(p=>p.slug)
  assert.equal(new Set(slugs).size,slugs.length)
  for(const s of slugs){
    assert.match(s,SLUG_RE)
    assert.ok(CONNECTORS.some(c=>c.slug===s),'missing in catalog: '+s)
  }
})

test('presets only cover catalog entries that are transport remote',()=>{
  for(const p of REMOTE_PRESETS){
    assert.equal(CONNECTORS.find(c=>c.slug===p.slug).transport,'remote',p.slug)
  }
})

test('covers the requested slugs',()=>{
  for(const s of ['notion','linear','figma','gitlab','gitee','jira','asana','trello','discord','telegram','home-assistant','wikipedia','arxiv'])
    assert.ok(presetBySlug(s),s)
})

test('all presets stay verified:false with empty endpoint',()=>{
  for(const p of REMOTE_PRESETS){
    assert.equal(p.verified,false,p.slug)
    assert.equal(p.endpoint,'',p.slug)
  }
})

test('every shipped preset passes validation and has the full shape',()=>{
  const keys=['auth','docsUrl','endpoint','scopes','slug','tokenHint','transport','verified']
  for(const p of REMOTE_PRESETS){
    assert.deepEqual(Object.keys(p).sort(),keys,p.slug)
    assert.ok(REMOTE_AUTH.includes(p.auth))
    assert.ok(REMOTE_TRANSPORTS.includes(p.transport))
    assert.ok(p.docsUrl.startsWith('https://'),p.slug)
    assert.ok(p.tokenHint.length>0,p.slug)
    assert.deepEqual(validateRemotePreset(p),{ok:true,errors:[]},p.slug)
  }
})

test('auth none presets declare no scopes',()=>{
  for(const p of REMOTE_PRESETS.filter(p=>p.auth==='none'))assert.deepEqual([...p.scopes],[])
})

test('presets are frozen',()=>{
  assert.ok(Object.isFrozen(REMOTE_PRESETS))
  const p=presetBySlug('notion')
  assert.ok(Object.isFrozen(p)&&Object.isFrozen(p.scopes))
  assert.throws(()=>{'use strict';p.verified=true})
  assert.equal(presetBySlug('notion').verified,false)
})

test('presetBySlug trims and returns null for unknown input',()=>{
  assert.equal(presetBySlug('  linear ').slug,'linear')
  assert.equal(presetBySlug('slack'),null)
  assert.equal(presetBySlug('nope'),null)
  assert.equal(presetBySlug(''),null)
  assert.equal(presetBySlug(null),null)
  assert.equal(presetBySlug(undefined),null)
})

test('validate accepts valid entries',()=>{
  assert.deepEqual(validateRemotePreset(good()),{ok:true,errors:[]})
  assert.equal(validateRemotePreset(good({endpoint:'https://example.com/mcp'})).ok,true)
  assert.equal(validateRemotePreset(good({endpoint:'https://example.com/mcp?v=1',verified:true})).ok,true)
  assert.equal(validateRemotePreset(good({auth:'bearer',scopes:['read_api','read:user']})).ok,true)
  assert.equal(validateRemotePreset(good({slug:'wikipedia',auth:'none'})).ok,true)
  const {scopes,docsUrl,tokenHint,endpoint,...minimal}=good()
  assert.equal(validateRemotePreset(minimal).ok,true)
})

test('validate rejects non-objects',()=>{
  for(const v of [null,undefined,'x',1,[]])
    assert.deepEqual(validateRemotePreset(v),{ok:false,errors:['preset_invalid']})
})

test('validate rejects bad and unknown slugs',()=>{
  assert.deepEqual(validateRemotePreset(good({slug:'Bad Slug'})).errors,['slug_invalid'])
  assert.deepEqual(validateRemotePreset(good({slug:''})).errors,['slug_invalid'])
  assert.deepEqual(validateRemotePreset(good({slug:42})).errors,['slug_invalid'])
  assert.deepEqual(validateRemotePreset(good({slug:'a'.repeat(30)})).errors,['slug_invalid'])
  assert.deepEqual(validateRemotePreset(good({slug:'not-in-catalog'})).errors,['slug_unknown'])
})

test('validate rejects bad auth and transport',()=>{
  for(const auth of ['basic','OAuth','',undefined,null,1])
    assert.deepEqual(validateRemotePreset(good({auth})).errors,['auth_invalid'],String(auth))
  for(const transport of ['sse','stdio','http',undefined])
    assert.deepEqual(validateRemotePreset(good({transport})).errors,['transport_invalid'],String(transport))
})

test('validate rejects http, credentials, hash and malformed endpoints',()=>{
  const code=endpoint=>validateRemotePreset(good({endpoint})).errors
  assert.deepEqual(code('http://example.com/mcp'),['endpoint_not_https'])
  assert.deepEqual(code('ftp://example.com/mcp'),['endpoint_not_https'])
  assert.deepEqual(code('ws://example.com/mcp'),['endpoint_not_https'])
  assert.deepEqual(code('https://user:pass@example.com/mcp'),['endpoint_credentials'])
  assert.deepEqual(code('https://user@example.com/mcp'),['endpoint_credentials'])
  assert.deepEqual(code('https://example.com/mcp#frag'),['endpoint_hash'])
  assert.deepEqual(code('https://example.com/mcp#'),['endpoint_hash'])
  assert.deepEqual(code('not a url'),['endpoint_invalid'])
  assert.deepEqual(code('https://exa mple.com'),['endpoint_invalid'])
  assert.deepEqual(code('https://example.com/\n'),['endpoint_invalid'])
  assert.deepEqual(code('https://example.com/'+'a'.repeat(2100)),['endpoint_too_long'])
  assert.deepEqual(code(123),['endpoint_type'])
})

test('validate rejects bad docsUrl',()=>{
  assert.deepEqual(validateRemotePreset(good({docsUrl:'http://example.com'})).errors,['docs_url_not_https'])
  assert.deepEqual(validateRemotePreset(good({docsUrl:'https://a:b@example.com'})).errors,['docs_url_credentials'])
})

test('validate rejects bad scopes',()=>{
  const code=(scopes,auth='oauth')=>validateRemotePreset(good({scopes,auth})).errors
  assert.deepEqual(code('read'),['scopes_invalid'])
  assert.deepEqual(code(null),['scopes_invalid'])
  assert.deepEqual(code({0:'read'}),['scopes_invalid'])
  assert.deepEqual(code(Array.from({length:MAX_SCOPES+1},(_,i)=>'s'+i)),['scopes_too_many'])
  assert.deepEqual(code(Array.from({length:MAX_SCOPES},(_,i)=>'s'+i)),[])
  assert.deepEqual(code([1]),['scope_invalid'])
  assert.deepEqual(code(['']),['scope_invalid'])
  assert.deepEqual(code(['has space']),['scope_invalid'])
  assert.deepEqual(code(['a\nb']),['scope_invalid'])
  assert.deepEqual(code(['x'.repeat(129)]),['scope_invalid'])
  assert.deepEqual(code(['\u8bfb']),['scope_invalid'])
  assert.deepEqual(code(['read','read']),['scope_duplicate'])
  assert.deepEqual(validateRemotePreset(good({slug:'arxiv',auth:'none',scopes:['read']})).errors,['scopes_without_auth'])
})

test('validate rejects bad tokenHint and verified',()=>{
  assert.deepEqual(validateRemotePreset(good({tokenHint:5})).errors,['token_hint_invalid'])
  assert.deepEqual(validateRemotePreset(good({tokenHint:'x'.repeat(201)})).errors,['token_hint_invalid'])
  assert.deepEqual(validateRemotePreset(good({tokenHint:'a\u0000b'})).errors,['token_hint_invalid'])
  assert.deepEqual(validateRemotePreset(good({verified:'false'})).errors,['verified_invalid'])
  assert.deepEqual(validateRemotePreset(good({verified:undefined})).errors,['verified_invalid'])
  assert.deepEqual(validateRemotePreset(good({verified:true})).errors,['verified_without_endpoint'])
})

test('validate collects multiple codes and never echoes input',()=>{
  const secret='https://tok3n:s3cret@example.com/x#y'
  const r=validateRemotePreset({slug:'NOPE',auth:'x',transport:'y',endpoint:secret,scopes:'z',verified:1})
  assert.equal(r.ok,false)
  assert.deepEqual(r.errors,['slug_invalid','auth_invalid','transport_invalid','endpoint_credentials','scopes_invalid','verified_invalid'])
  for(const e of r.errors)assert.match(e,/^[a-z_]+$/)
  assert.ok(!JSON.stringify(r).includes('s3cret'))
})

test('remotePresetSummary counts honestly',()=>{
  const s=remotePresetSummary()
  assert.equal(s.total,REMOTE_PRESETS.length)
  assert.deepEqual(Object.keys(s.byAuth).sort(),['bearer','none','oauth'])
  assert.equal(s.byAuth.bearer+s.byAuth.oauth+s.byAuth.none,s.total)
  assert.deepEqual(s.byAuth,{bearer:9,oauth:2,none:2})
  assert.equal(s.verifiedCount,0)
})

test('module source and data are English-only (ASCII)',()=>{
  const src=readFileSync(new URL('./remote-presets.mjs',import.meta.url),'utf8')
  const bad=[...src].findIndex(ch=>ch.charCodeAt(0)>0x7e||(ch.charCodeAt(0)<0x20&&ch!=='\n'&&ch!=='\r'))
  assert.equal(bad,-1,'non-ASCII character at index '+bad)
  assert.match(JSON.stringify(REMOTE_PRESETS),/^[\x20-\x7e]*$/)
})
