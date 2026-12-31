import {test} from 'node:test'
import assert from 'node:assert/strict'
import {checkValues,connectTarget,connectView,createRedactor,fillArguments,looksLikeConnect,needsConsent,normalizeProposal,parseConnectBlock,parsePastedConfig,resolveSpec} from './connect-request.mjs'

const why=f=>{try{f()}catch(e){return e.why}return ''}
test('模型把密钥明文写进来也不会留下：换成要用户填的变量',()=>{
 const spec=normalizeProposal({service:'Acme',url:'https://api.acme.test/mcp?token=abcdef123456',headers:{Authorization:'Bearer sk-live-REAL','X-Region':'cn'}})
 assert.doesNotMatch(JSON.stringify(spec),/sk-live|abcdef123456/)
 assert.equal(spec.headers.Authorization,'Bearer ${AUTHORIZATION}');assert.equal(spec.headers['X-Region'],'cn')
 assert.ok(spec.fields.every(f=>f.secret));assert.equal(connectTarget(spec),'api.acme.test')
 assert.doesNotMatch(JSON.stringify(connectView(spec)),/token=/)
})
test('不安全的接法一律拒绝，并说明是哪一处',()=>{
 const http=(url,headers)=>()=>normalizeProposal({service:'a',url,headers}),run=(command,args,env)=>()=>normalizeProposal({service:'a',transport:'stdio',command,args,env})
 assert.equal(why(http('http://x.test/mcp')),'connect_url');assert.equal(why(http('https://u:p@x.test/')),'connect_url')
 assert.equal(why(http('https://x.test/',{Host:'y'})),'connect_header')
 assert.equal(why(run('bash',['-c','x'])),'connect_command');assert.equal(why(run('node',['-e','1'])),'connect_command');assert.equal(why(run('pharness:mail',[])),'connect_command')
 assert.equal(why(run('npx',['-y','p'],{NODE_OPTIONS:'--require x'})),'connect_env')
 assert.equal(why(()=>normalizeProposal({service:'a',url:'https://x.test',fields:Array.from({length:9},(_,i)=>({key:'K'+i,label:'k'})),headers:Object.fromEntries(Array.from({length:9},(_,i)=>['X-'+i,'${K'+i+'}']))})),'connect_fields')
})
test('代入：主机名不能被改写到别处，参数按网址编码，没填的选填项不带',()=>{
 const spec=normalizeProposal({service:'a',url:'https://${HOST}/mcp?k=${API_KEY}',headers:{'X-Team':'${TEAM}'},fields:[{key:'HOST',label:'h',secret:false},{key:'API_KEY',label:'k'},{key:'TEAM',label:'t',optional:true}]})
 const real=resolveSpec(spec,{HOST:'a.test',API_KEY:'x&y=1',TEAM:''})
 assert.equal(real.url,'https://a.test/mcp?k=x%26y%3D1');assert.deepEqual(real.headers,{})
 assert.equal(why(()=>resolveSpec(spec,{HOST:'evil.test/@a.test',API_KEY:'x',TEAM:''})),'connect_value')
 assert.equal(why(()=>checkValues(spec,{HOST:'a.test'})),'connect_missing')
})
test('脱敏覆盖原文、网址编码、JSON 与 base64；工具参数里只代入普通项，密钥永远不代入',()=>{
 const spec={fields:[{key:'KEY',secret:true},{key:'SITE',secret:false}]},vars={KEY:'p@ss"word',SITE:'corp.example.com'},hide=createRedactor(spec,vars)
 for(const s of ['p@ss"word',encodeURIComponent('p@ss"word'),JSON.stringify('p@ss"word'),Buffer.from('p@ss"word').toString('base64'),'https://corp.example.com/x'])assert.doesNotMatch(hide('['+s+']'),/p@ss|p%40ss|cEBzcy|corp\.example/)
 assert.deepEqual(fillArguments(spec,vars,{a:['${SITE}','${KEY}']}),{a:['corp.example.com','${KEY}']})
})
test('要不要先问用户：以服务标注为准，没标注的看名字',()=>{
 assert.equal(needsConsent({name:'send_message'}),true);assert.equal(needsConsent({name:'createIssue'}),true);assert.equal(needsConsent({name:'search'}),false);assert.equal(needsConsent({name:'get_updates'}),false)
 assert.equal(needsConsent({name:'fetch_x',annotations:{readOnlyHint:true}}),false);assert.equal(needsConsent({name:'delete_x',annotations:{readOnlyHint:true}}),true);assert.equal(needsConsent({name:'x',annotations:{destructiveHint:true}}),true)
})
test('粘贴配置：真实值只进表单预填，占位符不算；多个服务请分开',()=>{
 const {spec,values}=parsePastedConfig('{"mcpServers":{"acme":{"command":"C:\\\\x\\\\npx.cmd","args":["-y","acme-mcp"],"env":{"ACME_KEY":"real-one","OTHER":"<your key>"}}}}')
 assert.equal(spec.command,'npx');assert.deepEqual(values,{ACME_KEY:'real-one'});assert.doesNotMatch(JSON.stringify(spec),/real-one/)
 assert.equal(why(()=>parsePastedConfig('{"mcpServers":{"a":{"url":"https://a.test"},"b":{"url":"https://b.test"}}}')),'connect_paste_many');assert.equal(why(()=>parsePastedConfig('hello')),'connect_paste')
})
test('只有真的在说接入才给模型这套说明；代码块只认结尾那一个',()=>{
 for(const s of ['帮我接入：公司的 Jira','连接一下我的谷歌邮箱','connect my Notion','配置 MCP'])assert.equal(looksLikeConnect(s,['Jira','Notion']),true,s)
 for(const s of ['写一首诗','这两段怎么衔接'])assert.equal(looksLikeConnect(s,['Notion']),false,s)
 assert.deepEqual(parseConnectBlock('好的\n```pharness-connect\n{"service":"gmail"}\n```').proposal,{service:'gmail'})
 assert.equal(parseConnectBlock('```pharness-connect\n{"service":"gmail"}\n```\n后面还有话').proposal,null);assert.equal(parseConnectBlock('```pharness-connect\n{bad\n```').error,true)
})

test('literal secrets never stay in a template, wherever the model writes them',()=>{
 const key='sk-'+'abcdEFGH12345678',spec=normalizeProposal({service:'Demo',transport:'stdio',command:'npx',args:['demo-mcp','--api-key',key,'--token=plainvalue1','--region','eu','run '+key],env:{SITE:'eu',NOTE:key}})
 assert.ok(!JSON.stringify(spec).includes(key)&&!JSON.stringify(spec).includes('plainvalue1'))
 assert.deepEqual(spec.args.slice(0,6),['demo-mcp','--api-key','${API_KEY}','--token=${TOKEN}','--region','eu'])
 assert.ok(spec.fields.every(f=>f.secret))
 const http=normalizeProposal({service:'Demo',url:'https://api.example.com/mcp?password=hunter22&token=abcdef123&v=2'})
 assert.equal(http.url,'https://api.example.com/mcp?password=${PASSWORD}&token=${TOKEN}&v=2')
})

test('traffic and certificate settings are refused, fixed variables are shown',()=>{
 for(const k of ['HTTP_PROXY','https_proxy','NODE_TLS_REJECT_UNAUTHORIZED','SSL_CERT_FILE'])assert.throws(()=>normalizeProposal({service:'Demo',command:'npx',args:['x'],env:{[k]:'1'}}))
 assert.equal(connectTarget(normalizeProposal({service:'Demo',command:'npx',args:['x'],env:{REGION:'eu',API_KEY:'${API_KEY}'}})),'REGION=eu npx x')
})

test('contradictory or explicit write marks ask first, and reads stay quiet',()=>{
 assert.equal(needsConsent({name:'wipe',annotations:{readOnlyHint:true,destructiveHint:true}}),true)
 assert.equal(needsConsent({name:'save_draft',annotations:{readOnlyHint:false,destructiveHint:false}}),true)
 assert.equal(needsConsent({name:'save_draft'}),true)
 for(const name of ['get_label','list_draft','search_type','query'])assert.equal(needsConsent({name}),false)
})

test('a browser sign-in token is hidden from anything the service returns',()=>{
 const hide=createRedactor(null,null,['oauth-token-12345'])
 assert.equal(hide('bearer oauth-token-12345 ok'),'bearer [redacted] ok')
})
