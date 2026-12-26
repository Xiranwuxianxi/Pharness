import { DatabaseSync } from 'node:sqlite'
import { randomUUID } from 'node:crypto'
import { closeSync, fstatSync, fsyncSync, lstatSync, mkdirSync, openSync, realpathSync, unlinkSync, writeFileSync } from 'node:fs'
import { dirname, isAbsolute, join, parse, relative, resolve, sep } from 'node:path'

const MAX_IMAGE = 5 * 1024 * 1024
const topics = [
  ['回顾', /回顾|复盘|周报|月报|年报|年度总结|学习笔记|复习记录/],
  ['素材', /素材|参考图|灵感收集|摘抄|选题库/],
  ['人工智能', /人工智能|大模型|智能体|机器学习|深度学习|神经网络|提示词|向量检索|\b(ai|agents?|llm|gpt|rag|transformers?|sglang|mcp)\b/i],
  ['硬件与机器人', /机器人|传感器|开发板|树莓派|显卡|机械臂|单片机|\b(ros2?|arduino|raspberry pi|esp32)\b/i],
  ['英语学习', /雅思|托福|英语|词组|单词|语法|\b(ielts|toefl|vocabulary|grammar)\b/i],
  ['内容创作', /剪辑|文案|口播|公众号|自媒体|小红书|短视频|封面|分镜/],
  ['软件工程', /开发|代码|编程|数据库|架构|部署|前端|后端|\b(git|rust|javascript|python|typescript|sql|api|linux)\b/i],
]
function suggest(text) {
  return topics.find(([,pattern]) => pattern.test(text))?.[0] ?? '待分类'
}
function field(s,max,required=false) {
  if(s == null) s=''
  if(typeof s !== 'string' || s.length>max || s.includes('\0')) throw Error('内容不合法或超过 '+max+' 字限制')
  if(required && !s.trim()) throw Error('请填写必填内容')
  return s.trim()
}
function topicName(value) {
  const topic=field(value,48,true)
  // One directory segment only, including on Windows filesystems and sync clients.
  if(/[<>:"/\\|?*\x00-\x1f\x7f#^[\]]/.test(topic) || /^\.|\.$/.test(topic) ||
    /^(con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³]|conin\$|conout\$)(\.|$)/i.test(topic)) {
    throw Error('分类必须是单个有效的文件夹名称')
  }
  return topic
}
export function decodeImage(url) {
  if(url==null || url==='')return null
  if(typeof url!=='string' || url.length>4*Math.ceil(MAX_IMAGE/3)+32)throw Error('图片最多为 5 MB')
  const match=/^data:image\/(png|jpeg|webp);base64,([A-Za-z0-9+/]+={0,2})$/.exec(url)
  if(!match)throw Error('请提供 PNG、JPEG 或 WebP 图片')
  const [,kind,data]=match
  const bytes=Buffer.from(data,'base64')
  if(bytes.length>MAX_IMAGE)throw Error('图片最多为 5 MB')
  const signature=bytes.subarray(0,12).toString('hex')
  const valid=kind==='png'?signature.startsWith('89504e470d0a1a0a'):
    kind==='jpeg'?signature.startsWith('ffd8ff'):
    signature.startsWith('52494646') && signature.endsWith('57454250')
  if(!valid || bytes.toString('base64')!==data)throw Error('图片的文件头或编码与声明格式不符')
  return {ext:kind==='jpeg'?'jpg':kind,bytes}
}
function identity(stat) {return String(stat.dev)+'/'+String(stat.ino)}
function inspectDirectory(path) {
  const info=lstatSync(path,{bigint:true})
  if(!info.isDirectory() || info.isSymbolicLink() || relative(path,realpathSync.native(path))!==''){
    throw Error('笔记目录不能是符号链接或重定向目录')
  }
  return identity(info)
}
function inspectNotesDir(input,create=false) {
  if(!isAbsolute(input) || (process.platform==='win32' && !/^[A-Za-z]:[\\/]/.test(input)))throw Error('请选择已有的本机绝对路径')
  const path=resolve(input)
  let current=parse(path).root
  try {
    for(const segment of path.slice(current.length).split(sep).filter(Boolean)){
      current=join(current,segment)
      if(create){
        try{lstatSync(current)}catch(e){
          if(e.code!=='ENOENT')throw e
          try{mkdirSync(current,{mode:0o700})}catch(err){if(err.code!=='EEXIST')throw err}
        }
      }
      inspectDirectory(current)
    }
    return {path,identity:inspectDirectory(path)}
  } catch(e) {
    if(e.code)throw Error('笔记目录不存在或无法访问')
    throw e
  }
}
function publicationFolder(binding,topic) {
  if(!binding)throw Error('请先绑定笔记目录')
  const checkRoot=()=>{
    if(inspectNotesDir(binding.path).identity!==binding.identity)throw Error('笔记目录已变更，请重新绑定')
  }
  checkRoot()
  const folders=new Map()
  function check(){
    checkRoot()
    for(const [path,original] of folders){
      if(inspectDirectory(path)!==original)throw Error('笔记目录已变更，请重试')
    }
  }
  let dir=binding.path
  for(const name of ['Pharness',topicName(topic)]){
    check()
    dir=join(dir,name)
    try{mkdirSync(dir,{mode:0o700})}catch(e){if(e.code!=='EEXIST')throw e}
    folders.set(dir,inspectDirectory(dir))
  }
  return {dir,check}
}
function literal(text) {
  // User, webpage and model content must not turn into active Markdown or wiki-link embeds.
  let length=3
  for(const match of text.matchAll(/`+/g))length=Math.max(length,match[0].length+1)
  const fence='`'.repeat(length)
  return [fence,text,fence].join('\n')
}
function markdown(item,evidence,imageName) {
  const title=item.title.replace(/[\r\n]+/g,' ').replace(/([\\`*_[\]<>#!|])/g,'\\$1')
  const lines=['# '+title,'核验时间 '+new Date().toISOString(),
    '## 来源',literal(item.source),'## 核验依据',literal(evidence),
    '## 原文',item.text?literal(item.text):'原始内容为图片。']
  if(imageName)lines.push('## 原图','![原图]('+imageName+')')
  lines.push('## 模型整理（可编辑）',item.summary?literal(item.summary):'暂无整理内容。')
  lines.push('## 回顾与练习','- [ ] 合上笔记后，用自己的话复述这条内容。\n- [ ] 举一个具体应用或反例。\n- [ ] 重看出处，说明哪些条件会改变结论。')
  return lines.join('\n\n')+'\n'
}

export function knowledge(file,options={}){
  if(file!==':memory:')mkdirSync(dirname(file),{recursive:true,mode:0o700})
  const db=new DatabaseSync(file)
  db.exec(`PRAGMA busy_timeout=4000; PRAGMA journal_mode=WAL;
    CREATE TABLE IF NOT EXISTS kb_vault (id INTEGER PRIMARY KEY CHECK(id=1),path TEXT NOT NULL,identity TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS kb_items (
      id INTEGER PRIMARY KEY AUTOINCREMENT, title TEXT NOT NULL, text TEXT NOT NULL, source TEXT NOT NULL,
      image TEXT NOT NULL, topic TEXT NOT NULL, summary TEXT NOT NULL DEFAULT '', created INTEGER NOT NULL,
      status TEXT NOT NULL DEFAULT 'inbox' CHECK(status IN ('inbox','published')),
      evidence TEXT NOT NULL DEFAULT '',path TEXT NOT NULL DEFAULT '',imagePath TEXT NOT NULL DEFAULT ''
    );`)
  const get=id=>{
    if(!Number.isSafeInteger(id) || id<1)throw Error('无效的知识条目')
    const row=db.prepare('SELECT * FROM kb_items WHERE id=?').get(id)
    if(!row)throw Error('知识条目不存在')
    return row
  }
  const vault=()=>db.prepare('SELECT * FROM kb_vault WHERE id=1').get()
  let vaultNotice=''
  if(options.defaultVault && !vault()){
    try{
      const current=inspectNotesDir(field(options.defaultVault,4096,true),true)
      db.prepare('INSERT OR IGNORE INTO kb_vault VALUES(1,?,?)').run(current.path,current.identity)
    } catch(e){
      // 默认目录不可用（例如被符号链接重定向）不应阻止整个服务启动；提示用户手动绑定。
      vaultNotice='默认笔记目录不可用，请在知识库页面手动选择已有目录。'+String(e?.message||'')
    }
  }
  function handle(a){
    if(a.op==='kbState'){
      const items=db.prepare(`SELECT id,title,topic,status,substr(text,1,150) AS excerpt,substr(summary,1,250) AS summary,source,
        image<>'' AS hasImage,created FROM kb_items ORDER BY id DESC`).all()
      for(const item of items)item.hasImage=!!item.hasImage
      return {vault:vault()?.path??'',items,...(vaultNotice?{vaultNotice}:{})}
    }
    if(a.op==='kbGet')return get(a.id)
    if(a.op==='kbBind'){
      const current=inspectNotesDir(field(a.path,4096,true))
      db.prepare('INSERT OR REPLACE INTO kb_vault VALUES(1,?,?)').run(current.path,current.identity)
      vaultNotice=''
      return {vault:current.path}
    }
    if(a.op==='kbCapture'){
      const text=a.text??'',image=a.image??''
      field(text,100000)
      decodeImage(image)
      if(!text.trim() && !image)throw Error('请先输入原文或添加图片')
      const title=field(a.title,120)||Array.from(text.trim().split(/\r?\n/)[0]).slice(0,40).join('')||'图片摘录'
      const topic=topicName(field(a.topic,48)||suggest(title+' '+text))
      const result=db.prepare('INSERT INTO kb_items(title,text,source,image,topic,created) VALUES(?,?,?,?,?,?)')
        .run(title,text,field(a.source,2048),image,topic,Date.now())
      return get(result.lastInsertRowid)
    }
    if(a.op==='kbUpdate'){
      const row=get(a.id)
      const changed=db.prepare(`UPDATE kb_items SET title=?,topic=?,summary=?,source=?,evidence=? WHERE id=? AND status='inbox'`)
        .run(field(a.title??row.title,120,true),topicName(a.topic??row.topic),field(a.summary??row.summary,20000),field(a.source??row.source,2048),field(a.evidence??row.evidence,4000),a.id)
      if(!changed.changes)throw Error('已发布的笔记不可修改')
      return get(a.id)
    }
    if(a.op!=='kbPublish')throw Error('未知知识库操作')
    const written=[]
    let folder
    db.exec('BEGIN IMMEDIATE')
    try{
      const row=get(a.id)
      if(row.status==='published'){db.exec('COMMIT');return row}
      if(a.verified!==true || !row.source.trim() || !field(a.evidence,4000))throw Error('请填写出处、核验依据，并明确确认已核验')
      const evidence=a.evidence.trim()
      const image=decodeImage(row.image)
      folder=publicationFolder(vault(),row.topic)
      function create(name,contents){
        folder.check()
        const target=join(folder.dir,name)
        const fd=openSync(target,'wx',0o600)
        try{
          written.push([target,identity(fstatSync(fd,{bigint:true}))])
          folder.check()
          writeFileSync(fd,contents)
          fsyncSync(fd)
        } finally{closeSync(fd)}
        return target
      }
      const key=row.id+'-'+randomUUID()
      const slug=Array.from(row.title.replace(/[^\p{L}\p{N} _-]/gu,'_')).slice(0,40).join('').trim()
      const imageName=image?'attachment-'+key+'.'+image.ext:''
      const imagePath=image?create(imageName,image.bytes):''
      const path=create((slug||'摘录')+'-'+key+'.md',markdown(row,evidence,imageName))
      folder.check()
      db.prepare("UPDATE kb_items SET status='published',evidence=?,path=?,imagePath=? WHERE id=?").run(evidence,path,imagePath,row.id)
      const result=get(row.id)
      db.exec('COMMIT')
      return result
    }catch(e){
      db.exec('ROLLBACK')
      for(const [path,original] of written.reverse()){
        try{
          folder.check()
          if(identity(lstatSync(path,{bigint:true}))===original)unlinkSync(path)
        }catch{/* Avoid touching a directory entry that changed during publication. */}
      }
      if(e.code)throw Error('笔记写入失败，请检查目录权限、可用空间和文件名')
      throw e
    }
  }
  return {handle,close:()=>db.close()}
}
