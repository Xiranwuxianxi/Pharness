import {closeSync, constants, fstatSync, lstatSync, mkdirSync, openSync, readdirSync, readFileSync, realpathSync, renameSync, unlinkSync, writeFileSync} from 'node:fs'
import {dirname, isAbsolute, join, relative, sep} from 'node:path'
import {IGNORED_DIRS, isSensitive} from './evidence.mjs'

const MAX_READ=60000, MAX_LIST=500, MAX_HITS=100, MAX_FILE=5*1048576, MAX_ENTRIES=40000
const PRIVATE=/^(?:\.git(?:config|modules|-credentials)?|\.ssh|\.aws|\.azure|\.gnupg|\.kube|\.docker|\.config|\.codex|\.claude|\.agents|\.mcp\.json|auth\.json|\.envrc|.*\.env|.*\.(?:keystore|jks)|id_(?:rsa|dsa|ecdsa|ed25519).*|authorized_keys|known_hosts)$/i
const blocked=part=>IGNORED_DIRS.has(part.toLowerCase())||PRIVATE.test(part)||isSensitive(part)
const invalid=part=>!part||part==='..'||/[\x00-\x1f\x7f<>:"|?*]|[. ]$/.test(part)||/^(?:con|prn|aux|nul|clock\$|conin\$|conout\$|com[1-9¹²³]|lpt[1-9¹²³])(?:\s*\.|$)/i.test(part)
const str=description=>({type:'string',description})
const pathParam=str('Path relative to the project root.')
const tool=(name,description,properties,required=[])=>({type:'function',function:{name,description,parameters:{type:'object',properties,required}}})
const READ=[
  tool('list_files','List text or binary files recursively.',{path:pathParam}),
  tool('read_file','Read part of a UTF-8 file.',{path:pathParam,offset:{type:'integer'}},['path']),
  tool('search_text','Find lines containing plain text, case-insensitive.',{path:pathParam,query:str('Text to find.')},['query'])
]
const WRITE=[
  tool('write_file','Create or replace a UTF-8 file.',{path:pathParam,content:str('Full new content.')},['path','content']),
  tool('replace_in_file','Replace one exact, unique piece of text.',{path:pathParam,old_text:str('Exact text to replace.'),new_text:str('Replacement text.')},['path','old_text','new_text'])
]

export function fileTools(folder,write){
  const root=realpathSync.native(folder)
  const show=file=>relative(root,file).split(sep).join('/')||'.'
  function locate(input){
    if(input===''||input==='.')return root
    if(typeof input!=='string'||isAbsolute(input)||/^[\\/]/.test(input))throw Error('Use a relative project path.')
    let file=root
    for(const part of input.split(/[\\/]/)){
      if(part==='.')continue
      if(invalid(part)||blocked(part))throw Error('Path is outside the project or off limits.')
      file=join(file,part)
      let st
      try{st=lstatSync(file)}catch(e){if(e.code!=='ENOENT')throw e;continue}
      // 拒绝链接和短路径别名，避免读到项目外或敏感文件。
      if(st.isSymbolicLink()||relative(file,realpathSync.native(file))!==''||(!st.isDirectory()&&(!st.isFile()||st.nlink!==1)))throw Error('Links and special files are off limits.')
    }
    return file
  }
  function load(file){
    const fd=openSync(file,constants.O_RDONLY|(constants.O_NOFOLLOW||0))
    try{
      const st=fstatSync(fd)
      if(!st.isFile()||st.nlink!==1||st.size>MAX_FILE)throw Error('Use a regular text file of up to 5 MB.')
      const data=readFileSync(fd)
      if(data.includes(0))throw Error('The file is not UTF-8 text.')
      return new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(data)
    }finally{closeSync(fd)}
  }
  function* walk(dir,budget={entries:0}){
    for(const entry of readdirSync(dir,{withFileTypes:true}).sort((a,b)=>a.name.localeCompare(b.name))){
      if(++budget.entries>MAX_ENTRIES)return
      if(blocked(entry.name)||invalid(entry.name))continue
      const file=join(dir,entry.name)
      if(entry.isDirectory())yield* walk(locate(show(file)),budget)
      else if(entry.isFile()){
        try{yield locate(show(file))}catch{}
      }
    }
  }
  function save(file,content){
    if(Buffer.byteLength(content)>MAX_FILE)throw Error('File content exceeds 5 MB.')
    mkdirSync(dirname(file),{recursive:true})
    locate(show(file))
    const temp=join(dirname(file),'.pharness-'+crypto.randomUUID()+'.tmp')
    try{
      writeFileSync(temp,content,{flag:'wx',mode:0o600})
      renameSync(temp,file)
    }finally{try{unlinkSync(temp)}catch{}}
  }
  const actions={
    list_files({path='.'}){
      const files=[]
      for(const file of walk(locate(path))){
        if(files.length===MAX_LIST){files.push('(more files not shown; list a subfolder)');break}
        files.push(show(file))
      }
      return files.join('\n')||'(empty)'
    },
    read_file({path,offset=0}){
      if(!Number.isSafeInteger(offset)||offset<0)throw Error('Offset must be a nonnegative integer.')
      const text=load(locate(path)),end=offset+MAX_READ
      return text.slice(offset,end)+(end<text.length?`\n[Continue with offset ${end} of ${text.length}]`:'')
    },
    search_text({path='.',query}){
      if(typeof query!=='string'||!query)throw Error('Query must not be empty.')
      const hits=[],low=query.toLowerCase()
      for(const file of walk(locate(path))){
        let lines
        try{lines=load(file).split(/\r?\n/)}catch{continue}
        for(const [i,line] of lines.entries()){
          if(!line.toLowerCase().includes(low))continue
          hits.push(`${show(file)}:${i+1}: ${line.trim().slice(0,300)}`)
          if(hits.length===MAX_HITS)return hits.join('\n')+'\n(more matches not shown)'
        }
      }
      return hits.join('\n')||'(no matches)'
    },
    write_file({path,content}){
      if(typeof content!=='string')throw Error('Content must be text.')
      const file=locate(path)
      save(file,content)
      return `written ${show(file)}`
    },
    replace_in_file({path,old_text,new_text}){
      if(typeof old_text!=='string'||!old_text||typeof new_text!=='string')throw Error('Supply both the old and replacement text.')
      const file=locate(path),text=load(file),at=text.indexOf(old_text)
      if(at<0||text.indexOf(old_text,at+1)>=0)throw Error('The old text must occur exactly once.')
      save(file,text.slice(0,at)+new_text+text.slice(at+old_text.length))
      return `updated ${show(file)}`
    }
  }
  const definitions=write?[...READ,...WRITE]:READ
  const names=new Set(definitions.map(t=>t.function.name))
  return {definitions,run(name,raw){
    try{
      if(!names.has(name))throw Error('Unknown tool.')
      const args=typeof raw==='string'?JSON.parse(raw||'{}'):raw??{}
      if(!args||typeof args!=='object'||Array.isArray(args))throw Error('Arguments must be an object.')
      return actions[name](args)
    }catch(e){return 'ERROR: '+(e.code?'The file operation failed.':e.message)}
  }}
}
