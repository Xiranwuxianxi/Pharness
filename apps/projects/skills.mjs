// Skills：按需加载的说明文档。Pharness 只读取 SKILL.md 的名字与简介给模型挑选，
// 需要时再把正文交给模型（渐进式披露）。不执行任何脚本，不安装任何东西。
import {lstatSync,readFileSync,readdirSync} from 'node:fs'
import {fileURLToPath} from 'node:url'
import {homedir} from 'node:os'
import {isAbsolute,join} from 'node:path'

export const SKILL_NAME_MAX=64
export const SKILL_DESC_MAX=1000
export const SKILL_BODY_MAX=20000
const NAME=/^[a-z0-9][a-z0-9._-]{0,63}$/i
const fail=code=>{throw Object.assign(Error(code),{code})}

/** 随程序自带的 Skill。优先级最低：用户自己装的同名 Skill 总是盖过它。 */
export const BUILTIN_SKILLS=fileURLToPath(new URL('./skills-builtin',import.meta.url))
/** 用户级目录：导入和在线安装都放在这里。 */
export const userSkillDir=(home=homedir())=>join(home,'.pharness','skills')
/** 技能目录：项目内 .pharness/skills、用户级 ~/.pharness/skills、PHARNESS_SKILL_DIRS 指定的目录，最后是程序自带的。 */
export function skillRoots({projectRoot='',env=process.env,home=homedir(),platform=process.platform,builtin=''}={}){
 const out=[]
 const add=dir=>{if(typeof dir==='string'&&dir&&!out.includes(dir))out.push(dir)}
 if(projectRoot)add(join(projectRoot,'.pharness','skills'))
 if(home)add(userSkillDir(home))
 for(const dir of String(env.PHARNESS_SKILL_DIRS??'').split(platform==='win32'?';':':'))if(dir.trim())add(dir.trim())
 if(builtin)add(builtin)
 return out
}

/** 解析 SKILL.md 开头的 frontmatter；只认 name 与 description 两个键。 */
export function parseFrontmatter(text){
 const raw=String(text??'').replace(/^\uFEFF/,'')
 if(!raw.startsWith('---'))return {name:'',description:'',body:raw}
 const end=raw.indexOf('\n---',3)
 if(end<0)return {name:'',description:'',body:raw}
 const head=raw.slice(3,end),body=raw.slice(end+4).replace(/^\r?\n/,'')
 const fields={},lines=head.split(/\r\n|\r|\n/)
 for(let i=0;i<lines.length;i++){
  const m=/^([A-Za-z_][A-Za-z0-9_-]*)\s*:\s*(.*)$/.exec(lines[i])
  if(!m)continue
  // 很多 Skill 把说明写成多行：`description: >-` 换行缩进，或直接折到下一行。缩进的后续行都算这个键的内容。
  const more=[]
  while(i+1<lines.length&&(/^[ \t]+\S/.test(lines[i+1])||!lines[i+1].trim()))more.push(lines[++i].trim())
  const first=m[2].trim(),block=/^[|>][-+0-9]*(?:\s+#.*)?$/.test(first)
  const value=[block?'':first,...more].filter(Boolean).join(' ').replace(/^(["'])(.*)\1$/,'$2')
  if(!Object.hasOwn(fields,m[1]))fields[m[1]]=value
 }
 return {name:String(fields.name??'').slice(0,SKILL_NAME_MAX),description:String(fields.description??'').slice(0,SKILL_DESC_MAX),body}
}

function readOne(dir,name){
 const base=join(dir,name)
 let st
 try{st=lstatSync(base)}catch{return null}
 if(st.isSymbolicLink()||!st.isDirectory())return null
 const file=join(base,'SKILL.md')
 let fs
 try{fs=lstatSync(file)}catch{return null}
 if(fs.isSymbolicLink()||!fs.isFile()||fs.size>SKILL_BODY_MAX*4)return null
 let text
 try{text=readFileSync(file,'utf8')}catch{return null}
 const parsed=parseFrontmatter(text)
 return {name,description:parsed.description,body:parsed.body.slice(0,SKILL_BODY_MAX),truncated:parsed.body.length>SKILL_BODY_MAX,source:dir}
}

/** 列出可用技能（名字与简介）；同名时靠前的目录优先。 */
export function listSkills(roots){
 const seen=new Set(),out=[]
 for(const dir of roots){
  let names
  try{names=readdirSync(dir)}catch{continue}
  for(const name of names.sort()){
   if(!NAME.test(name)||seen.has(name.toLowerCase()))continue
   const skill=readOne(dir,name)
   if(!skill)continue
   seen.add(name.toLowerCase())
   out.push({name:skill.name,description:skill.description,source:dir})
  }
 }
 return out
}

/** 读取一个技能的正文。 */
export function readSkill(roots,name){
 if(typeof name!=='string'||!NAME.test(name))fail('bad_args')
 const wanted=name.toLowerCase()
 for(const dir of roots){
  let names
  try{names=readdirSync(dir)}catch{continue}
  for(const candidate of names){
   if(candidate.toLowerCase()!==wanted)continue
   const skill=readOne(dir,candidate)
   if(skill)return skill
  }
 }
 fail('not_found')
}

// ---- 按需查找：装得再多，每次也只把最相关的几条交给模型 ----
export const SKILL_LIST_MAX=40
const terms=text=>{
 const s=String(text??'').toLowerCase(),out=new Set(s.match(/[a-z0-9]{2,}/g)??[])
 for(const run of s.match(/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]+/gu)??[]){
  if(run.length===1)out.add(run)
  for(let i=0;i+2<=run.length;i++)out.add(run.slice(i,i+2))
 }
 return [...out]
}
/** 名字命中比简介命中更重；没有查询词时保持传入顺序。返回 {items,total}。 */
export function searchSkills(list,query='',limit=SKILL_LIST_MAX){
 const words=terms(query)
 if(!words.length)return {items:list.slice(0,limit),total:list.length}
 const scored=list.map((s,i)=>{
  const name=s.name.toLowerCase(),desc=String(s.description??'').toLowerCase()
  let score=0
  for(const w of words)score+=name.includes(w)?3:desc.includes(w)?1:0
  return {s,i,score}
 }).filter(x=>x.score>0).sort((a,b)=>b.score-a.score||a.i-b.i)
 return {items:scored.slice(0,limit).map(x=>x.s),total:scored.length}
}
const FILES_MAX=60,FILE_BYTES=256*1024,HIDDEN=new Set(['node_modules','__pycache__','venv'])
/** 一个 Skill 自带的其他文件（相对路径）。链接和点开头的条目不列。 */
export function skillFiles(skill){
 const base=join(skill.source,skill.name),out=[]
 const walk=(dir,rel,depth)=>{
  let entries
  try{entries=readdirSync(dir,{withFileTypes:true})}catch{return}
  for(const e of entries.sort((a,b)=>a.name<b.name?-1:1)){
   if(out.length>=FILES_MAX)return
   if(e.name.startsWith('.')||HIDDEN.has(e.name)||e.isSymbolicLink())continue
   const path=rel?rel+'/'+e.name:e.name
   if(e.isDirectory()){if(depth<4)walk(join(dir,e.name),path,depth+1)}
   else if(e.isFile()&&path!=='SKILL.md')out.push(path)
  }
 }
 walk(base,'',0)
 return out
}
/** 读一个附带文档。路径逐段核对，任何一段是链接就拒绝；只读文本，从不执行。 */
export function readSkillFile(skill,path){
 if(typeof path!=='string'||path.length>300||/[\\:\u0000-\u001f]/.test(path))fail('bad_args')
 const parts=path.split('/')
 if(parts.some(p=>!p||p.startsWith('.')))fail('bad_args')
 let at=join(skill.source,skill.name)
 for(const [i,part] of parts.entries()){
  at=join(at,part)
  let st
  try{st=lstatSync(at)}catch{fail('not_found')}
  if(st.isSymbolicLink()||(i<parts.length-1?!st.isDirectory():!st.isFile()))fail('not_found')
  if(i===parts.length-1&&st.size>FILE_BYTES)fail('too_large')
 }
 const data=readFileSync(at)
 if(data.includes(0))fail('not_text')
 const text=data.toString('utf8')
 return {text:text.slice(0,SKILL_BODY_MAX),truncated:text.length>SKILL_BODY_MAX}
}

export function isSkillDir(dir){
 return typeof dir==='string'&&isAbsolute(dir)
}
