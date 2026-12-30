import {test} from 'node:test'
import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {createSkillCatalog} from './skill-catalog.mjs'

const sha=buf=>createHash('sha256').update(buf).digest('hex')

function headers(map={}){
  const lower={}
  for(const [k,v] of Object.entries(map))lower[k.toLowerCase()]=v
  return {get:name=>lower[String(name).toLowerCase()]??null}
}

function jsonRes(data,status=200,extra={}){
  const body=Buffer.from(typeof data==='string'?data:JSON.stringify(data),'utf8')
  return {
    status,
    headers:headers({'content-type':'application/json',...extra}),
    arrayBuffer:async()=>body.buffer.slice(body.byteOffset,body.byteOffset+body.byteLength)
  }
}

function textRes(text,status=200,extra={}){
  const body=Buffer.isBuffer(text)?text:Buffer.from(String(text),'utf8')
  return {
    status,
    headers:headers(extra),
    arrayBuffer:async()=>body.buffer.slice(body.byteOffset,body.byteOffset+body.byteLength)
  }
}

function redirectRes(location,status=302){
  return {status,headers:headers({location}),arrayBuffer:async()=>new ArrayBuffer(0)}
}

function streamRes(chunks,status=200){
  let i=0
  return {
    status,
    headers:headers(),
    body:{
      getReader(){
        return {
          async read(){
            if(i>=chunks.length)return {done:true,value:undefined}
            return {done:false,value:chunks[i++]}
          },
          async cancel(){}
        }
      }
    }
  }
}

function skillhubSearch(skills,total=skills.length){
  return {code:0,data:{total,skills}}
}

function hubSkill(over={}){
  return {
    slug:'demo-skill',
    name:'Demo Skill',
    description:'English desc',
    description_zh:'中文简介',
    downloads:12,
    installs:3,
    verified:true,
    version:'1.2.0',
    labels:{requires_api_key:'true'},
    namespace:{handle:'acme'},
    category:'dev',
    ...over
  }
}

function makeFetch(handler){
  const calls=[]
  const fetch=async(url,opts={})=>{
    calls.push({url:String(url),opts})
    return handler(String(url),opts,calls)
  }
  fetch.calls=calls
  return fetch
}

function catalog(handler,extra={}){
  const fetch=makeFetch(handler)
  return {api:createSkillCatalog({fetch,now:extra.now??(()=>extra.t??0),timeoutMs:extra.timeoutMs??15000}),fetch}
}

test('skillhub search maps fields, prefers zh description, strips controls, caches 5 minutes',async()=>{
  let t=1000
  const fetch=makeFetch(url=>{
    assert.match(url,/^https:\/\/api\.skillhub\.cn\/api\/skills\?/)
    const u=new URL(url)
    assert.equal(u.searchParams.get('keyword'),'pdf')
    assert.equal(u.searchParams.get('sortBy'),'score')
    assert.equal(u.searchParams.get('pageSize'),'20')
    assert.equal(u.searchParams.get('category'),'dev')
    return jsonRes(skillhubSearch([hubSkill({name:'Demo\u0000Skill',description_zh:'中文\u0007简介'})],9))
  })
  const api=createSkillCatalog({fetch,now:()=>t})
  const first=await api.search({source:'skillhub',query:'pdf',category:'dev',page:1})
  assert.equal(first.source,'skillhub')
  assert.equal(first.total,9)
  assert.equal(first.page,1)
  assert.equal(first.items.length,1)
  assert.deepEqual(first.items[0],{
    source:'skillhub',slug:'demo-skill',owner:'acme',name:'DemoSkill',
    description:'中文简介',downloads:12,verified:true,needsKey:true,version:'1.2.0',
    page:'https://skillhub.cn/acme/demo-skill'
  })
  first.items[0].name='mutated'
  t+=4*60*1000
  const second=await api.search({source:'skillhub',query:'pdf',category:'dev',page:1})
  assert.equal(fetch.calls.length,1)
  assert.equal(second.items[0].name,'DemoSkill')
  t+=2*60*1000
  await api.search({source:'skillhub',query:'pdf',category:'dev',page:1})
  assert.equal(fetch.calls.length,2)
})

test('skillhub empty query sorts by downloads; cache holds at most 50 queries',async()=>{
  const fetch=makeFetch(url=>{
    const u=new URL(url)
    const keyword=u.searchParams.get('keyword')
    assert.equal(u.searchParams.get('sortBy'),keyword?'score':'downloads')
    return jsonRes(skillhubSearch([] ,0))
  })
  const api=createSkillCatalog({fetch,now:()=>1})
  await api.search({source:'skillhub'})
  assert.equal(fetch.calls.length,1)
  for(let i=0;i<50;i++)await api.search({source:'skillhub',query:'q'+i})
  await api.search({source:'skillhub'})
  assert.equal(fetch.calls.length,52)
})

test('clawhub search with and without query',async()=>{
  const fetch=makeFetch(url=>{
    if(url.startsWith('https://clawhub.ai/api/v1/search?')){
      const u=new URL(url)
      assert.equal(u.searchParams.get('q'),'git')
      assert.equal(u.searchParams.get('limit'),'20')
      return jsonRes({results:[{
        displayName:'Git Helper',downloads:44,
        install:{reference:'bob/git-helper'},
        native:{ownerHandle:'bob',skill:{slug:'git-helper',summary:'do git'}}
      }]})
    }
    if(url.startsWith('https://clawhub.ai/api/v1/skills?')){
      const u=new URL(url)
      assert.equal(u.searchParams.get('sort'),'downloads')
      return jsonRes({items:[{
        ownerHandle:'ann',slug:'notes',displayName:'Notes',summary:'n',
        stats:{downloads:8},latestVersion:{version:'0.1.0'}
      }]})
    }
    throw new Error('unexpected '+url)
  })
  const api=createSkillCatalog({fetch,now:()=>1})
  const found=await api.search({source:'clawhub',query:'git'})
  assert.equal(found.items[0].owner,'bob')
  assert.equal(found.items[0].slug,'git-helper')
  assert.equal(found.items[0].page,'https://clawhub.ai/bob/git-helper')
  const listed=await api.search({source:'clawhub'})
  assert.equal(listed.items[0].version,'0.1.0')
  assert.equal(listed.items[0].downloads,8)
  const page2=await api.search({source:'clawhub',page:2})
  assert.deepEqual(page2.items,[])
})

test('categories cached for one day and skip inactive',async()=>{
  let t=0
  const fetch=makeFetch(url=>{
    assert.equal(url,'https://api.skillhub.cn/api/v1/categories')
    return jsonRes({items:[
      {key:'dev',name:'开发',nameEn:'Dev',active:true},
      {key:'old',name:'旧',nameEn:'Old',active:false}
    ]})
  })
  const api=createSkillCatalog({fetch,now:()=>t})
  const a=await api.categories()
  assert.deepEqual(a,[{key:'dev',name:'开发',nameEn:'Dev'}])
  t+=23*60*60*1000
  await api.categories()
  assert.equal(fetch.calls.length,1)
  t+=2*60*60*1000
  await api.categories()
  assert.equal(fetch.calls.length,2)
})

test('requests omit cookies and credentials and send User-Agent',async()=>{
  const fetch=makeFetch((url,opts)=>{
    assert.equal(opts.credentials,'omit')
    assert.equal(opts.redirect,'manual')
    assert.equal(opts.headers['User-Agent'],'skill-catalog/1')
    assert.equal(opts.headers.Cookie,undefined)
    assert.equal(opts.headers.cookie,undefined)
    return jsonRes({items:[]})
  })
  await createSkillCatalog({fetch}).categories()
})

test('skillhub detail security: both benign safe, malicious unsafe, missing unknown',async()=>{
  const files={count:2,files:[
    {path:'SKILL.md',sha256:'aa',size:4},
    {path:'scripts/run.py',sha256:'bb',size:8}
  ]}
  const make=reports=>makeFetch(url=>{
    if(url.includes('/files?'))return jsonRes(files)
    if(url.includes('/api/v1/skills/demo-skill?')){
      return jsonRes({latestVersion:{version:'1.2.0'},securityReports:reports,skill:{displayName:'Demo Skill'}})
    }
    throw new Error(url)
  })
  const safe=await createSkillCatalog({fetch:make({
    keen:{status:'benign',statusText:'ok'},
    sanbu:{status:'benign',statusText:'ok'}
  })}).detail({source:'skillhub',slug:'demo-skill',owner:'acme'})
  assert.equal(safe.security.status,'safe')
  assert.equal(safe.hasScripts,true)
  assert.equal(safe.files.length,2)
  const unsafe=await createSkillCatalog({fetch:make({
    keen:{status:'benign',statusText:'ok'},
    sanbu:{status:'malicious',statusText:'bad'}
  })}).detail({source:'skillhub',slug:'demo-skill',owner:'acme'})
  assert.equal(unsafe.security.status,'unsafe')
  const unknown=await createSkillCatalog({fetch:make({
    keen:{status:'benign',statusText:'ok'}
  })}).detail({source:'skillhub',slug:'demo-skill',owner:'acme'})
  assert.equal(unknown.security.status,'unknown')
})

test('clawhub detail tolerates missing version fields and maps scan',async()=>{
  const fetch=makeFetch(url=>{
    if(url.includes('/scan?'))return jsonRes({security:{status:'clean',hasWarnings:true}})
    if(url.includes('/versions/'))return jsonRes({version:{}})
    if(url.includes('/api/v1/skills/notes?')){
      return jsonRes({skill:{slug:'notes',displayName:'Notes',summary:'n'},latestVersion:{version:'0.1.0'}})
    }
    throw new Error(url)
  })
  const detail=await createSkillCatalog({fetch}).detail({source:'clawhub',slug:'notes',owner:'ann'})
  assert.equal(detail.security.status,'warn')
  assert.deepEqual(detail.files,[])
  assert.equal(detail.name,'Notes')
})

test('download follows allowlisted redirect, verifies hash, needs SKILL.md',async()=>{
  const skillMd=Buffer.from('# demo\n','utf8')
  const script=Buffer.from('print(1)\n','utf8')
  const fetch=makeFetch(url=>{
    if(url.includes('/files?'))return jsonRes({count:2,files:[
      {path:'SKILL.md',sha256:sha(skillMd),size:skillMd.length},
      {path:'run.py',sha256:sha(script),size:script.length}
    ]})
    if(url.includes('/api/v1/skills/demo-skill?')){
      return jsonRes({
        latestVersion:{version:'1.2.0'},
        securityReports:{keen:{status:'benign',statusText:'ok'},sanbu:{status:'benign',statusText:'ok'}},
        skill:{displayName:'Demo Skill'}
      })
    }
    if(url.includes('/file?')&&url.includes('path=SKILL.md')){
      return redirectRes('https://skillhub-1388575217.cos.accelerate.myqcloud.com/pkg/SKILL.md')
    }
    if(url==='https://skillhub-1388575217.cos.accelerate.myqcloud.com/pkg/SKILL.md')return textRes(skillMd)
    if(url.includes('/file?')&&url.includes('path=run.py'))return textRes(script)
    throw new Error(url)
  })
  const pack=await createSkillCatalog({fetch}).download({source:'skillhub',slug:'demo-skill',owner:'acme'})
  assert.equal(pack.name,'demo-skill')
  assert.equal(pack.version,'1.2.0')
  assert.equal(pack.security.status,'safe')
  assert.equal(pack.files.length,2)
  assert.equal(Buffer.isBuffer(pack.files[0].data),true)
  assert.equal(pack.files.find(f=>f.path==='SKILL.md').data.toString(),'# demo\n')
})

test('download refuses unsafe, hash mismatch, missing SKILL.md, bad host redirect',async()=>{
  const skillMd=Buffer.from('# demo\n','utf8')
  const base=(reports,files,fileHandler)=>makeFetch(url=>{
    if(url.includes('/files?'))return jsonRes({count:files.length,files})
    if(url.includes('/api/v1/skills/demo-skill?')){
      return jsonRes({latestVersion:{version:'1'},securityReports:reports,skill:{displayName:'D'}})
    }
    if(url.includes('/file?'))return fileHandler(url)
    throw new Error(url)
  })
  const benign={keen:{status:'benign',statusText:'ok'},sanbu:{status:'benign',statusText:'ok'}}
  await assert.rejects(
    createSkillCatalog({fetch:base(
      {keen:{status:'malicious',statusText:'x'},sanbu:{status:'benign',statusText:'ok'}},
      [{path:'SKILL.md',sha256:sha(skillMd),size:7}],
      ()=>textRes(skillMd)
    )}).download({source:'skillhub',slug:'demo-skill',owner:'acme'}),
    {code:'unsafe'}
  )
  await assert.rejects(
    createSkillCatalog({fetch:base(
      benign,
      [{path:'SKILL.md',sha256:'00'.repeat(32),size:7}],
      ()=>textRes(skillMd)
    )}).download({source:'skillhub',slug:'demo-skill',owner:'acme'}),
    {code:'hash_mismatch'}
  )
  await assert.rejects(
    createSkillCatalog({fetch:base(
      benign,
      [{path:'readme.md',sha256:sha(skillMd),size:7}],
      ()=>textRes(skillMd)
    )}).download({source:'skillhub',slug:'demo-skill',owner:'acme'}),
    {code:'no_skill_md'}
  )
  await assert.rejects(
    createSkillCatalog({fetch:base(
      benign,
      [{path:'SKILL.md',sha256:sha(skillMd),size:7}],
      ()=>redirectRes('https://evil.example/SKILL.md')
    )}).download({source:'skillhub',slug:'demo-skill',owner:'acme'}),
    {code:'bad_response'}
  )
})

test('download skips illegal paths and counts streamed bytes against limits',async()=>{
  const skillMd=Buffer.from('# demo\n','utf8')
  const fetch=makeFetch(url=>{
    if(url.includes('/files?'))return jsonRes({count:3,files:[
      {path:'SKILL.md',sha256:sha(skillMd),size:skillMd.length},
      {path:'../secret.txt',size:1},
      {path:'C:/abs.txt',size:1}
    ]})
    if(url.includes('/api/v1/skills/demo-skill?')){
      return jsonRes({
        latestVersion:{version:'1'},
        securityReports:{keen:{status:'benign',statusText:'ok'},sanbu:{status:'benign',statusText:'ok'}},
        skill:{displayName:'D'}
      })
    }
    if(url.includes('path=SKILL.md'))return streamRes([skillMd])
    throw new Error(url)
  })
  const pack=await createSkillCatalog({fetch}).download({source:'skillhub',slug:'demo-skill',owner:'acme'})
  assert.equal(pack.files.length,1)
  assert.equal(pack.skipped.length,2)
  assert.equal(pack.skipped[0].reason,'bad_path')
})

test('download aborts when a streamed file exceeds 2MB',async()=>{
  const big=Buffer.alloc(2*1024*1024+1,97)
  const fetch=makeFetch(url=>{
    if(url.includes('/files?'))return jsonRes({count:1,files:[{path:'SKILL.md',size:10}]})
    if(url.includes('/api/v1/skills/demo-skill?')){
      return jsonRes({
        latestVersion:{version:'1'},
        securityReports:{keen:{status:'benign',statusText:'ok'},sanbu:{status:'benign',statusText:'ok'}},
        skill:{displayName:'D'}
      })
    }
    if(url.includes('/file?'))return streamRes([big.subarray(0,1024),big.subarray(1024)])
    throw new Error(url)
  })
  await assert.rejects(
    createSkillCatalog({fetch}).download({source:'skillhub',slug:'demo-skill',owner:'acme'}),
    {code:'bad_response'}
  )
})

test('download uses at most 6 concurrent file fetches',async()=>{
  const skillMd=Buffer.from('# demo\n','utf8')
  const files=[{path:'SKILL.md',sha256:sha(skillMd),size:skillMd.length}]
  for(let i=0;i<8;i++)files.push({path:'f'+i+'.txt',size:1})
  let inflight=0,max=0
  const fetch=makeFetch(async url=>{
    if(url.includes('/files?'))return jsonRes({count:files.length,files})
    if(url.includes('/api/v1/skills/demo-skill?')){
      return jsonRes({
        latestVersion:{version:'1'},
        securityReports:{keen:{status:'benign',statusText:'ok'},sanbu:{status:'benign',statusText:'ok'}},
        skill:{displayName:'D'}
      })
    }
    if(url.includes('/file?')){
      inflight++
      max=Math.max(max,inflight)
      await new Promise(r=>setTimeout(r,30))
      inflight--
      if(url.includes('path=SKILL.md'))return textRes(skillMd)
      return textRes('x')
    }
    throw new Error(url)
  })
  await createSkillCatalog({fetch}).download({source:'skillhub',slug:'demo-skill',owner:'acme'})
  assert.equal(max<=6,true)
  assert.equal(max>=2,true)
})

test('error codes: 429, 404, offline, timeout, oversized json, bad slug',async()=>{
  await assert.rejects(
    createSkillCatalog({fetch:makeFetch(()=>jsonRes({},429))}).categories(),
    {code:'rate_limited'}
  )
  await assert.rejects(
    createSkillCatalog({fetch:makeFetch(()=>jsonRes({},404))}).detail({source:'skillhub',slug:'demo-skill',owner:'acme'}),
    {code:'not_found'}
  )
  await assert.rejects(
    createSkillCatalog({fetch:makeFetch(()=>{throw new Error('net')})}).categories(),
    {code:'offline'}
  )
  await assert.rejects(
    createSkillCatalog({
      timeoutMs:40,
      fetch:makeFetch((url,opts)=>new Promise((_,reject)=>{
        opts.signal.addEventListener('abort',()=>reject(Object.assign(new Error('aborted'),{name:'AbortError'})))
      }))
    }).categories(),
    {code:'timeout'}
  )
  const huge='{"items":['+('{"key":"k","name":"n","nameEn":"e","active":true},'.repeat(200000))+']}'
  await assert.rejects(
    createSkillCatalog({fetch:makeFetch(()=>jsonRes(huge))}).categories(),
    {code:'bad_response'}
  )
  await assert.rejects(
    createSkillCatalog({fetch:makeFetch(()=>jsonRes({}))}).detail({source:'skillhub',slug:'../x',owner:'acme'}),
    {code:'bad_response'}
  )
  await assert.rejects(
    createSkillCatalog({fetch:makeFetch(()=>jsonRes({}))}).detail({source:'clawhub',slug:'notes',owner:'bad owner'}),
    {code:'bad_response'}
  )
})

test('http redirect and more than 3 hops are rejected',async()=>{
  await assert.rejects(
    createSkillCatalog({fetch:makeFetch(()=>redirectRes('http://api.skillhub.cn/api/v1/categories'))}).categories(),
    {code:'bad_response'}
  )
  let n=0
  await assert.rejects(
    createSkillCatalog({fetch:makeFetch(()=>{
      n++
      return redirectRes('https://api.skillhub.cn/api/v1/categories?h='+n)
    })}).categories(),
    {code:'bad_response'}
  )
})

test('clawhub download reads text files',async()=>{
  const skillMd='# claw\n'
  const fetch=makeFetch(url=>{
    if(url.includes('/scan?'))return jsonRes({security:{status:'clean',hasWarnings:false}})
    if(url.includes('/versions/0.1.0'))return jsonRes({version:{version:'0.1.0',files:[{path:'SKILL.md',size:7,sha256:sha(Buffer.from(skillMd))}]}})
    if(url.includes('/file?')){
      const u=new URL(url)
      assert.equal(u.searchParams.get('path'),'SKILL.md')
      assert.equal(u.searchParams.get('ownerHandle'),'ann')
      return textRes(skillMd)
    }
    if(url.includes('/api/v1/skills/notes?')){
      return jsonRes({skill:{slug:'notes',displayName:'Notes',summary:'n'},latestVersion:{version:'0.1.0'}})
    }
    throw new Error(url)
  })
  const pack=await createSkillCatalog({fetch}).download({source:'clawhub',slug:'notes',owner:'ann'})
  assert.equal(pack.files[0].data.toString(),skillMd)
  assert.equal(pack.security.status,'safe')
})
