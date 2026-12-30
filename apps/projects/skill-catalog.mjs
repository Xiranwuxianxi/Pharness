// Read-only Skill catalog: search and download from two public directories.
// HTTPS only, host allowlist, manual redirects, no cookies or credentials.

import {createHash} from 'node:crypto'

const UA='skill-catalog/1'
const HOSTS=new Set(['api.skillhub.cn','skillhub-1388575217.cos.accelerate.myqcloud.com','clawhub.ai'])
const SLUG=/^[a-z0-9][a-z0-9._-]{0,63}$/i
const OWNER=/^[a-z0-9@][a-z0-9._-]{0,79}$/i
const SEARCH_TTL=5*60*1000
const CAT_TTL=24*60*60*1000
const SEARCH_CACHE_MAX=50
const JSON_MAX=3*1024*1024
const FILE_MAX=2*1024*1024
const TOTAL_MAX=20*1024*1024
const FILE_COUNT_MAX=300
const CONCURRENCY=6
const MAX_REDIRECTS=3
const NAME_MAX=80
const DESC_MAX=500
const SCRIPT_RE=/\.(?:[cm]?js|jsx|ts|tsx|py|rb|sh|bash|zsh|ps1|bat|cmd|php|pl|lua|exe|dll|so|dylib)$/i
const MALICIOUS=new Set(['malicious','malware','unsafe','dangerous','infected','blocked','bad'])
const BENIGN=new Set(['benign','clean','safe','ok','pass'])

const fail=(code,extra)=>{throw Object.assign(new Error(code),{code,...extra})}

function clip(value,max){
  const raw=typeof value==='string'?value:typeof value==='number'&&Number.isFinite(value)?String(value):''
  let out=''
  for(const ch of raw){
    const c=ch.codePointAt(0)
    if(c<32||c===127||(c>=128&&c<=159))continue
    out+=ch
    if(out.length>=max)break
  }
  return out
}

function asInt(value){
  const n=typeof value==='number'?value:typeof value==='string'&&value.trim()?Number(value):NaN
  return Number.isFinite(n)?Math.max(0,Math.floor(n)):0
}

function asBool(value){
  return value===true||value==='true'||value===1||value==='1'
}

function header(res,name){
  const h=res?.headers
  if(!h)return ''
  if(typeof h.get==='function')return h.get(name)||h.get(name.toLowerCase())||''
  return h[name]||h[name.toLowerCase()]||''
}

function parseUrl(raw,base){
  try{return new URL(raw,base)}catch{fail('bad_response')}
}

function assertSafeUrl(url){
  if(url.protocol!=='https:')fail('bad_response')
  if(url.username||url.password)fail('bad_response')
  if(!HOSTS.has(url.hostname))fail('bad_response')
  return url
}

function checkSlug(slug){
  if(typeof slug!=='string'||!SLUG.test(slug))fail('bad_response')
  return slug
}

function checkOwner(owner){
  if(typeof owner!=='string'||!OWNER.test(owner))fail('bad_response')
  return owner
}

function safePath(path){
  if(typeof path!=='string'||!path||path.length>240)return false
  if(path.includes('..')||path.includes('\\')||path.includes(':'))return false
  if(path.startsWith('/')||/^[a-zA-Z]:/.test(path))return false
  for(const ch of path){
    const c=ch.codePointAt(0)
    if(c<32||c===127)return false
  }
  return true
}

function homepage(source,owner,slug){
  if(source==='skillhub')return 'https://skillhub.cn/'+encodeURIComponent(owner)+'/'+encodeURIComponent(slug)
  return 'https://clawhub.ai/'+encodeURIComponent(owner)+'/'+encodeURIComponent(slug)
}

function itemOf(source,row){
  const slug=clip(row.slug,64)
  const owner=clip(row.owner,80)
  return {
    source,
    slug,
    owner,
    name:clip(row.name,NAME_MAX)||slug,
    description:clip(row.description,DESC_MAX),
    downloads:asInt(row.downloads),
    verified:row.verified===true,
    needsKey:row.needsKey===true,
    version:clip(row.version,64),
    page:homepage(source,owner,slug)
  }
}

function statusKind(status){
  const s=String(status??'').trim().toLowerCase()
  if(!s)return 'missing'
  if(MALICIOUS.has(s)||s.includes('malic'))return 'malicious'
  if(BENIGN.has(s))return 'benign'
  return 'other'
}

function skillhubSecurity(reports){
  const keen=reports?.keen
  const sanbu=reports?.sanbu
  const k=statusKind(keen?.status)
  const s=statusKind(sanbu?.status)
  const text=clip([keen?.statusText,sanbu?.statusText].filter(Boolean).join('; '),DESC_MAX)
  if(k==='malicious'||s==='malicious')return {status:'unsafe',text:text||'malicious'}
  if(k==='missing'||s==='missing')return {status:'unknown',text:text||'missing report'}
  if(k==='benign'&&s==='benign')return {status:'safe',text:text||'benign'}
  return {status:'warn',text:text||'warn'}
}

function clawhubSecurity(scan){
  const sec=scan?.security
  if(!sec||typeof sec!=='object')return {status:'unknown',text:'missing report'}
  const kind=statusKind(sec.status)
  const warn=sec.hasWarnings===true
  const text=clip(sec.statusText||sec.status||'',DESC_MAX)
  if(kind==='malicious')return {status:'unsafe',text:text||'malicious'}
  if(kind==='missing')return {status:'unknown',text:'missing report'}
  if(warn)return {status:'warn',text:text||'warnings'}
  if(kind==='benign')return {status:'safe',text:text||'clean'}
  return {status:'warn',text:text||'warn'}
}

function hasScripts(files){
  return files.some(f=>SCRIPT_RE.test(f.path)||/(^|\/)scripts\//i.test(f.path))
}

function fileMeta(row){
  const path=typeof row?.path==='string'?row.path:''
  return {path,size:asInt(row?.size),sha256:clip(row?.sha256,128).toLowerCase()}
}

function sha256Hex(buf){
  return createHash('sha256').update(buf).digest('hex')
}

async function mapPool(list,limit,fn){
  const out=new Array(list.length)
  let next=0
  let firstErr=null
  async function worker(){
    while(next<list.length&&!firstErr){
      const i=next++
      try{out[i]=await fn(list[i],i)}
      catch(e){firstErr=firstErr||e}
    }
  }
  const n=Math.min(limit,list.length)
  await Promise.all(Array.from({length:n},worker))
  if(firstErr)throw firstErr
  return out
}

export function createSkillCatalog({fetch:fetchImpl=globalThis.fetch,now=Date.now,timeoutMs=15000}={}){
  if(typeof fetchImpl!=='function')fail('bad_response')
  const clock=typeof now==='function'?now:Date.now
  const limitMs=Number.isFinite(timeoutMs)&&timeoutMs>0?Math.floor(timeoutMs):15000
  const searchCache=new Map()
  let catCache=null

  function cacheGet(key){
    const hit=searchCache.get(key)
    if(!hit)return null
    if(clock()-hit.at>=SEARCH_TTL){searchCache.delete(key);return null}
    searchCache.delete(key)
    searchCache.set(key,hit)
    return structuredClone(hit.value)
  }

  function cacheSet(key,value){
    if(searchCache.has(key))searchCache.delete(key)
    searchCache.set(key,{at:clock(),value:structuredClone(value)})
    while(searchCache.size>SEARCH_CACHE_MAX){
      const first=searchCache.keys().next().value
      searchCache.delete(first)
    }
  }

  async function request(url,signal,{json=true,maxBytes=JSON_MAX,onBytes}={}){
    let current=assertSafeUrl(parseUrl(url))
    const started=Date.now()
    for(let hop=0;hop<=MAX_REDIRECTS;hop++){
      if(signal?.aborted)throw signal.reason??Object.assign(new Error('aborted'),{code:'aborted'})
      const left=limitMs-(Date.now()-started)
      if(left<=0)fail('timeout')
      const ctl=new AbortController()
      let timedOut=false
      const timer=setTimeout(()=>{timedOut=true;ctl.abort()},left)
      const onAbort=()=>ctl.abort()
      signal?.addEventListener('abort',onAbort,{once:true})
      let res
      try{
        res=await fetchImpl(current.href,{
          method:'GET',
          headers:{'User-Agent':UA,Accept:json?'application/json':'*/*'},
          redirect:'manual',
          credentials:'omit',
          signal:ctl.signal
        })
      }catch(e){
        clearTimeout(timer)
        signal?.removeEventListener('abort',onAbort)
        if(timedOut)fail('timeout')
        if(signal?.aborted)throw signal.reason??e
        fail('offline')
      }
      const status=res?.status??0
      if(status>=300&&status<400){
        clearTimeout(timer)
        signal?.removeEventListener('abort',onAbort)
        const loc=header(res,'location')
        if(!loc)fail('bad_response')
        if(hop===MAX_REDIRECTS)fail('bad_response')
        current=assertSafeUrl(parseUrl(loc,current.href))
        continue
      }
      try{
        if(status===429)fail('rate_limited')
        if(status===404)fail('not_found')
        if(status<200||status>=300)fail('bad_response')
        const buf=await readBody(res,maxBytes,onBytes,()=>timedOut||Date.now()-started>=limitMs,signal)
        clearTimeout(timer)
        signal?.removeEventListener('abort',onAbort)
        if(json){
          let data
          try{data=JSON.parse(buf.toString('utf8'))}catch{fail('bad_response')}
          if(data===null||typeof data!=='object')fail('bad_response')
          return data
        }
        return buf
      }catch(e){
        clearTimeout(timer)
        signal?.removeEventListener('abort',onAbort)
        if(e?.code)throw e
        if(timedOut)fail('timeout')
        if(signal?.aborted)throw signal.reason??e
        fail('offline')
      }
    }
    fail('bad_response')
  }

  async function readBody(res,maxBytes,onBytes,isLate,signal){
    const chunks=[]
    let size=0
    const push=chunk=>{
      const buf=Buffer.isBuffer(chunk)?chunk:Buffer.from(chunk)
      size+=buf.length
      if(size>maxBytes)fail('bad_response')
      onBytes?.(buf.length)
      chunks.push(buf)
    }
    if(res.body?.getReader){
      const reader=res.body.getReader()
      try{
        for(;;){
          if(isLate())fail('timeout')
          if(signal?.aborted)throw signal.reason??Object.assign(new Error('aborted'),{code:'aborted'})
          const {done,value}=await reader.read()
          if(done)break
          if(value)push(value)
        }
      }catch(e){
        try{await reader.cancel()}catch{}
        throw e
      }
    }else if(typeof res.arrayBuffer==='function'){
      push(Buffer.from(await res.arrayBuffer()))
    }else if(typeof res.text==='function'){
      push(Buffer.from(await res.text(),'utf8'))
    }else fail('bad_response')
    return Buffer.concat(chunks)
  }

  async function searchSkillhub({query,category,page,signal}){
    const q=new URLSearchParams()
    q.set('keyword',query)
    q.set('category',category)
    q.set('sortBy',query?'score':'downloads')
    q.set('page',String(page))
    q.set('pageSize','20')
    const data=await request('https://api.skillhub.cn/api/skills?'+q.toString(),signal)
    if(data.code!==0||!data.data||typeof data.data!=='object')fail('bad_response')
    const skills=Array.isArray(data.data.skills)?data.data.skills:[]
    const items=[]
    for(const row of skills){
      const slug=typeof row?.slug==='string'?row.slug:''
      const owner=typeof row?.namespace?.handle==='string'?row.namespace.handle:''
      if(!SLUG.test(slug)||!OWNER.test(owner))continue
      const desc=row.description_zh||row.description||''
      items.push(itemOf('skillhub',{
        slug,owner,
        name:row.name,
        description:desc,
        downloads:row.downloads,
        verified:row.verified===true,
        needsKey:asBool(row.labels?.requires_api_key),
        version:row.version
      }))
    }
    return {source:'skillhub',total:asInt(data.data.total),page,items}
  }

  async function searchClawhub({query,page,signal}){
    if(page!==1)return {source:'clawhub',total:0,page,items:[]}
    if(query){
      const q=new URLSearchParams({q:query,limit:'20'})
      const data=await request('https://clawhub.ai/api/v1/search?'+q.toString(),signal)
      const results=Array.isArray(data.results)?data.results:null
      if(!results)fail('bad_response')
      const items=[]
      for(const row of results){
        const ref=typeof row?.install?.reference==='string'?row.install.reference:''
        const slash=ref.indexOf('/')
        const owner=row?.native?.ownerHandle||(slash>0?ref.slice(0,slash):'')
        const slug=row?.native?.skill?.slug||(slash>0?ref.slice(slash+1):'')
        if(!SLUG.test(slug)||!OWNER.test(owner))continue
        items.push(itemOf('clawhub',{
          slug,owner,
          name:row.displayName,
          description:row?.native?.skill?.summary||'',
          downloads:row.downloads,
          verified:false,
          needsKey:false,
          version:''
        }))
      }
      return {source:'clawhub',total:items.length,page,items}
    }
    const q=new URLSearchParams({sort:'downloads',limit:'20'})
    const data=await request('https://clawhub.ai/api/v1/skills?'+q.toString(),signal)
    const list=Array.isArray(data.items)?data.items:null
    if(!list)fail('bad_response')
    const items=[]
    for(const row of list){
      const slug=typeof row?.slug==='string'?row.slug:''
      const owner=typeof row?.ownerHandle==='string'?row.ownerHandle:''
      if(!SLUG.test(slug)||!OWNER.test(owner))continue
      items.push(itemOf('clawhub',{
        slug,owner,
        name:row.displayName,
        description:row.summary||'',
        downloads:row?.stats?.downloads,
        verified:false,
        needsKey:false,
        version:row?.latestVersion?.version||''
      }))
    }
    return {source:'clawhub',total:items.length,page,items}
  }

  async function loadSkillhub(slug,owner,signal){
    const ns=encodeURIComponent(owner)
    const id=encodeURIComponent(slug)
    const info=await request('https://api.skillhub.cn/api/v1/skills/'+id+'?namespace='+ns,signal)
    const filesData=await request('https://api.skillhub.cn/api/v1/skills/'+id+'/files?namespace='+ns,signal)
    const files=(Array.isArray(filesData.files)?filesData.files:[]).map(fileMeta)
    const security=skillhubSecurity(info.securityReports)
    const base=itemOf('skillhub',{
      slug,owner,
      name:info?.skill?.displayName||slug,
      description:'',
      downloads:0,
      verified:false,
      needsKey:false,
      version:info?.latestVersion?.version||''
    })
    return {...base,security,files,hasScripts:hasScripts(files)}
  }

  async function loadClawhub(slug,owner,signal){
    const q='ownerHandle='+encodeURIComponent(owner)
    const id=encodeURIComponent(slug)
    const info=await request('https://clawhub.ai/api/v1/skills/'+id+'?'+q,signal)
    const version=clip(info?.latestVersion?.version||'',64)
    let files=[]
    if(version){
      const ver=await request('https://clawhub.ai/api/v1/skills/'+id+'/versions/'+encodeURIComponent(version)+'?'+q,signal)
      const list=Array.isArray(ver?.version?.files)?ver.version.files:[]
      files=list.map(fileMeta)
    }
    let scan=null
    try{scan=await request('https://clawhub.ai/api/v1/skills/'+id+'/scan?'+q,signal)}
    catch(e){if(e?.code!=='not_found')throw e}
    const security=clawhubSecurity(scan)
    const base=itemOf('clawhub',{
      slug,
      owner,
      name:info?.skill?.displayName||slug,
      description:info?.skill?.summary||'',
      downloads:0,
      verified:false,
      needsKey:false,
      version
    })
    return {...base,security,files,hasScripts:hasScripts(files)}
  }

  function fileUrl(source,slug,owner,path){
    if(source==='skillhub'){
      return 'https://api.skillhub.cn/api/v1/skills/'+encodeURIComponent(slug)+'/file?path='+encodeURIComponent(path)+'&namespace='+encodeURIComponent(owner)
    }
    return 'https://clawhub.ai/api/v1/skills/'+encodeURIComponent(slug)+'/file?path='+encodeURIComponent(path)+'&ownerHandle='+encodeURIComponent(owner)
  }

  return {
    async search({source,query='',category='',page=1,signal}={}){
      if(source!=='skillhub'&&source!=='clawhub')fail('bad_response')
      const q=clip(String(query??''),200)
      const cat=clip(String(category??''),80)
      const pg=Number.isInteger(page)&&page>0?page:1
      const key=JSON.stringify([source,q,cat,pg])
      const cached=cacheGet(key)
      if(cached)return cached
      const result=source==='skillhub'
        ?await searchSkillhub({query:q,category:cat,page:pg,signal})
        :await searchClawhub({query:q,page:pg,signal})
      cacheSet(key,result)
      return structuredClone(result)
    },

    async categories({signal}={}){
      if(catCache&&clock()-catCache.at<CAT_TTL)return structuredClone(catCache.value)
      const data=await request('https://api.skillhub.cn/api/v1/categories',signal)
      const items=Array.isArray(data.items)?data.items:null
      if(!items)fail('bad_response')
      const value=[]
      for(const row of items){
        if(row?.active===false)continue
        const key=clip(row?.key,80)
        if(!key)continue
        value.push({key,name:clip(row?.name,NAME_MAX),nameEn:clip(row?.nameEn,NAME_MAX)})
      }
      catCache={at:clock(),value}
      return structuredClone(value)
    },

    async detail({source,slug,owner,signal}={}){
      if(source!=='skillhub'&&source!=='clawhub')fail('bad_response')
      checkSlug(slug)
      checkOwner(owner)
      return source==='skillhub'?loadSkillhub(slug,owner,signal):loadClawhub(slug,owner,signal)
    },

    async download({source,slug,owner,signal}={}){
      if(source!=='skillhub'&&source!=='clawhub')fail('bad_response')
      checkSlug(slug)
      checkOwner(owner)
      const info=source==='skillhub'?await loadSkillhub(slug,owner,signal):await loadClawhub(slug,owner,signal)
      if(info.security.status==='unsafe')fail('unsafe')
      if(info.files.length>FILE_COUNT_MAX)fail('bad_response')
      const skipped=[]
      const wanted=[]
      for(const file of info.files){
        if(!safePath(file.path)){skipped.push({path:clip(file.path,240),reason:'bad_path'});continue}
        if(file.size>FILE_MAX)fail('bad_response')
        wanted.push(file)
      }
      let total=0
      const files=await mapPool(wanted,CONCURRENCY,async file=>{
        const data=await request(fileUrl(source,slug,owner,file.path),signal,{
          json:false,
          maxBytes:FILE_MAX,
          onBytes:n=>{
            total+=n
            if(total>TOTAL_MAX)fail('bad_response')
          }
        })
        if(file.sha256){
          const got=sha256Hex(data)
          if(got!==file.sha256.toLowerCase())fail('hash_mismatch')
        }
        return {path:file.path,data}
      })
      if(!files.some(f=>f.path==='SKILL.md'||f.path.toLowerCase()==='skill.md'))fail('no_skill_md')
      return {name:slug,version:info.version,security:info.security,files,skipped}
    }
  }
}
