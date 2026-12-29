import {test} from 'node:test'
import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {createServer} from 'node:http'
import {
 createPkcePair,
 validateOauthEndpoint,
 normalizeScopes,
 buildAuthorizeUrl,
 startLoopbackCallback,
 exchangeCode,
 refreshAccessToken,
 revokeToken
} from './oauth-pkce.mjs'

async function withServer(handler,fn){
 const server=createServer(handler)
 await new Promise(r=>server.listen(0,'127.0.0.1',r))
 const base='http://127.0.0.1:'+server.address().port
 try{await fn(base)}finally{
  server.closeAllConnections?.()
  await new Promise(r=>server.close(()=>r()))
 }
}

test('createPkcePair produces RFC 7636 S256 challenge and unique state',()=>{
 const a=createPkcePair()
 const b=createPkcePair()
 assert.equal(a.method,'S256')
 assert.ok(a.verifier.length>=43)
 const expected=createHash('sha256').update(a.verifier,'ascii').digest('base64url')
 assert.equal(a.challenge,expected)
 assert.notEqual(a.verifier,b.verifier)
 assert.notEqual(a.state,b.state)
})

test('validateOauthEndpoint blocks http, embedded creds, hash, and private targets',async()=>{
 await assert.rejects(()=>validateOauthEndpoint('http://example.com/oauth'),{code:'oauth_blocked'})
 await assert.rejects(()=>validateOauthEndpoint('https://user:pass@example.com/oauth'),{code:'oauth_blocked'})
 await assert.rejects(()=>validateOauthEndpoint('https://example.com/oauth#frag'),{code:'oauth_blocked'})
 await assert.rejects(()=>validateOauthEndpoint('https://127.0.0.1/oauth',{guard:async()=>false}),{code:'oauth_blocked'})
 const ok=await validateOauthEndpoint('https://auth.example.com/token',{guard:async h=>h==='auth.example.com'})
 assert.equal(ok,'https://auth.example.com/token')
})

test('buildAuthorizeUrl sets PKCE params, deduplicates scopes, and keeps reserved keys intact',async()=>{
 const url=await buildAuthorizeUrl({
  authorizationEndpoint:'https://auth.example.com/authorize',
  clientId:'cid-1',
  redirectUri:'http://127.0.0.1:4321/callback',
  state:'st-1',
  challenge:'ch-1',
  scopes:['read','write','read'],
  resource:'https://api.example.com/mcp',
  extra:{prompt:'consent',state:'evil-override'}
 },{guard:async()=>true})
 const u=new URL(url)
 assert.equal(u.searchParams.get('response_type'),'code')
 assert.equal(u.searchParams.get('code_challenge_method'),'S256')
 assert.equal(u.searchParams.get('code_challenge'),'ch-1')
 assert.equal(u.searchParams.get('state'),'st-1')
 assert.equal(u.searchParams.get('scope'),'read write')
 assert.equal(u.searchParams.get('resource'),'https://api.example.com/mcp')
 assert.equal(u.searchParams.get('prompt'),'consent')
 assert.deepEqual(normalizeScopes('a b a'),['a','b'])
})

test('startLoopbackCallback ignores wrong path/state and resolves on valid code',async()=>{
 const cb=await startLoopbackCallback({expectedState:'good-state',timeoutMs:5000})
 try{
  const wrongPath=await fetch(cb.redirectUri.replace('/callback','/other?code=x&state=good-state'))
  assert.equal(wrongPath.status,404)
  const wrongState=await fetch(cb.redirectUri+'?code=evil&state=bad-state')
  assert.equal(wrongState.status,400)
  const okRes=await fetch(cb.redirectUri+'?code=auth-123&state=good-state')
  assert.equal(okRes.status,200)
  const got=await cb.waitForCode()
  assert.deepEqual(got,{code:'auth-123',state:'good-state'})
 }finally{cb.close()}
})

test('startLoopbackCallback rejects access_denied and timeout cleanly',async()=>{
 const cb1=await startLoopbackCallback({expectedState:'s1',timeoutMs:5000})
 try{
  const r=await fetch(cb1.redirectUri+'?error=access_denied&state=s1')
  assert.equal(r.status,400)
  await assert.rejects(()=>cb1.waitForCode(),{code:'oauth_denied'})
 }finally{cb1.close()}

 const cb2=await startLoopbackCallback({expectedState:'s2',timeoutMs:80})
 try{
  await assert.rejects(()=>cb2.waitForCode(),{code:'oauth_timeout'})
 }finally{cb2.close()}
})

test('exchangeCode, refreshAccessToken, and revokeToken work and refuse redirects',async()=>{
 const seen=[]
 await withServer((req,res)=>{
  let body=''
  req.on('data',c=>{body+=c})
  req.on('end',()=>{
   const params=Object.fromEntries(new URLSearchParams(body))
   seen.push({path:req.url,params})
   if(req.url==='/redirect'){
    res.writeHead(307,{Location:'http://127.0.0.1/elsewhere'})
    res.end()
    return
   }
   if(req.url==='/expired'){
    res.writeHead(400,{'Content-Type':'application/json'})
    res.end(JSON.stringify({error:'invalid_grant',error_description:'super-secret-token'}))
    return
   }
   if(req.url==='/revoke'){
    res.writeHead(200)
    res.end()
    return
   }
   res.writeHead(200,{'Content-Type':'application/json'})
   res.end(JSON.stringify({access_token:'at-1',refresh_token:'rt-1',token_type:'Bearer',expires_in:60,scope:'read'}))
  })
 },async base=>{
  const tok=await exchangeCode({
   tokenEndpoint:base+'/token',
   clientId:'cid',
   code:'code-1',
   redirectUri:'http://127.0.0.1:1/callback',
   verifier:'v-1'
  },{allowLoopbackForTests:true,nowMs:1000})
  assert.equal(tok.accessToken,'at-1')
  assert.equal(tok.refreshToken,'rt-1')
  assert.equal(tok.expiresAt,61000)

  const ref=await refreshAccessToken({
   tokenEndpoint:base+'/token',
   clientId:'cid',
   refreshToken:'rt-1',
   scopes:['read']
  },{allowLoopbackForTests:true,nowMs:2000})
  assert.equal(ref.accessToken,'at-1')
  assert.equal(seen[1].params.grant_type,'refresh_token')

  const rev=await revokeToken({
   revocationEndpoint:base+'/revoke',
   clientId:'cid',
   token:'rt-1'
  },{allowLoopbackForTests:true})
  assert.deepEqual(rev,{ok:true,status:200})

  await assert.rejects(()=>exchangeCode({
   tokenEndpoint:base+'/redirect',
   clientId:'cid',
   code:'c',
   redirectUri:'http://127.0.0.1:1/callback',
   verifier:'v'
  },{allowLoopbackForTests:true}),{code:'oauth_redirect_refused'})

  await assert.rejects(()=>refreshAccessToken({
   tokenEndpoint:base+'/expired',
   clientId:'cid',
   refreshToken:'rt-bad'
  },{allowLoopbackForTests:true}),e=>{
   assert.equal(e.code,'oauth_expired')
   assert.ok(!e.message.includes('super-secret-token'))
   return true
  })
 })
})
