// Skills：按需加载的说明文档。Pharness 只读取 SKILL.md 的名字与简介给模型挑选，
// 需要时再把正文交给模型（渐进式披露）。不执行任何脚本，不安装任何东西。
import {lstatSync,readFileSync,readdirSync} from 'node:fs'
import {homedir} from 'node:os'
import {isAbsolute,join} from 'node:path'

export const SKILL_NAME_MAX=64
export const SKILL_DESC_MAX=1000
export const SKILL_BODY_MAX=20000
const NAME=/^[a-z0-9][a-z0-9._-]{0,63}$/i
const fail=code=>{throw Object.assign(Error(code),{code})}

/** 技能目录：项目内 .pharness/skills、用户级 ~/.pharness/skills，以及 PHARNESS_SKILL_DIRS 指定的目录。 */
export function skillRoots({projectRoot='',env=process.env,home=homedir(),platform=process.platform}={}){
 const out=[]
 const add=dir=>{if(typeof dir==='string'&&dir&&!out.includes(dir))out.push(dir)}
 if(projectRoot)add(join(projectRoot,'.pharness','skills'))
 if(home)add(join(home,'.pharness','skills'))
 for(const dir of String(env.PHARNESS_SKILL_DIRS??'').split(platform==='win32'?';':':'))if(dir.trim())add(dir.trim())
 return out
}

/** 解析 SKILL.md 开头的 frontmatter；只认 name 与 description 两个键。 */
export function parseFrontmatter(text){
 const raw=String(text??'').replace(/^\uFEFF/,'')
 if(!raw.startsWith('---'))return {name:'',description:'',body:raw}
 const end=raw.indexOf('\n---',3)
 if(end<0)return {name:'',description:'',body:raw}
 const head=raw.slice(3,end),body=raw.slice(end+4).replace(/^\r?\n/,'')
 const fields={}
 for(const line of head.split(/\r?\n/)){
  const m=/^([A-Za-z_][A-Za-z0-9_-]*)\s*:\s*(.*)$/.exec(line)
  if(!m)continue
  const value=m[2].trim().replace(/^["'](.*)["']$/,'$1')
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

export function isSkillDir(dir){
 return typeof dir==='string'&&isAbsolute(dir)
}
