#!/usr/bin/env node
// 桌面能力实测矩阵：在本机真实跑一遍后台适配器的只读能力，以及接管路径的拒绝分支。
// 只读为主：接管输入只测「窗口不存在」这种必然被拒绝的分支，绝不产生物理输入。
// 非 Windows 平台一律标成待实机，不伪造通过。
// 用法：node scripts/desktop-matrix.mjs [--json <文件>] [--target <窗口标题片段>]
import {existsSync,readFileSync,writeFileSync} from 'node:fs'
import {fileURLToPath} from 'node:url'
import {dirname,join} from 'node:path'

const HERE=dirname(fileURLToPath(import.meta.url))
const DESKTOP_DIR=join(HERE,'..','apps','projects','desktop')

// 静态检查用：后台路径里不允许出现的物理输入接口。
export const PHYSICAL_APIS=['SendInput','mouse_event','keybd_event','SetCursorPos','SendKeys','SetForegroundWindow']

export const CHECKS=[
  {id:'adapter-status',title:'后台适配器能启动并报出平台'},
  {id:'list-windows',title:'能列出本机窗口'},
  {id:'tree',title:'能读取目标窗口的界面树'},
  {id:'screenshot',title:'截图有真实尺寸和内容'},
  {id:'ocr',title:'文字识别可用（没有语言包时如实标为跳过）'},
  {id:'forms',title:'填表计划只给占位符'},
  {id:'reflex',title:'快捷短句只解析不执行'},
  {id:'static-isolation',title:'后台路径零物理输入，接管实现独立成文件'},
  {id:'drive-reject',title:'接管输入对不存在的窗口直接拒绝'},
  {id:'drive-not-loaded',title:'默认后台适配器不加载接管模块'},
]

/** 非 Windows 平台不做任何实测，全部如实标成待实机。 */
export function planFor(platform){
  if(platform==='win32')return CHECKS.map(c=>({...c,status:'pending'}))
  return CHECKS.map(c=>({...c,status:'pending-machine',detail:'未在 '+platform+' 实机验证'}))
}

export function summarize(results=[]){
  const count=s=>results.filter(r=>r.status===s).length
  const failed=count('fail')
  return {
    total:results.length,
    pass:count('pass'),
    fail:failed,
    skipped:count('skipped'),
    pendingMachine:count('pending-machine'),
    ok:failed===0&&count('pending-machine')===0,
    verified:count('pass')+count('skipped')+failed,
  }
}

function readScript(name){
  const path=join(DESKTOP_DIR,name)
  return existsSync(path)?readFileSync(path,'utf8'):null
}

export function staticIsolation(){
  const win=readScript('win.ps1')??'',winJs=readScript('win.mjs')??''
  const drive=readScript('drive-win.ps1')??''
  const hits=PHYSICAL_APIS.filter(api=>win.includes(api)||winJs.includes(api))
  // LockSetForegroundWindow 只是防止前台被抢，不是接管输入；单独说明，避免误报。
  const lockOnly=hits.length===1&&hits[0]==='SetForegroundWindow'&&(win.includes('LockSetForegroundWindow')||winJs.includes('LockSetForegroundWindow'))
  if(!hits.length)return {status:'pass',detail:'后台路径没有物理输入接口'}
  if(lockOnly)return {status:'pass',detail:'只有 LockSetForegroundWindow（防止前台被抢），没有真实输入'}
  return {status:'fail',detail:'后台路径出现物理输入接口：'+hits.join(', ')}
}

async function measure(target){
  const {createAdapter}=await import('../apps/projects/desktop/win.mjs')
  const {createDriveAdapter}=await import('../apps/projects/desktop/drive-win.mjs')
  const {planFormFill}=await import('../apps/projects/desktop/forms.mjs')
  const {matchReflex}=await import('../apps/projects/desktop/reflex.mjs')
  const results=[]
  const add=(id,status,detail,ms)=>results.push({id,title:CHECKS.find(c=>c.id===id).title,status,detail:String(detail??''),ms:ms??null})
  const timed=async(id,fn)=>{const t=Date.now();try{const r=await fn();add(id,r.status,r.detail,Date.now()-t)}catch(x){add(id,'fail',x?.message||String(x),Date.now()-t)}}
  const adapter=createAdapter()
  try{
    await timed('adapter-status',async()=>{
      const s=await adapter.status()
      return {status:'pass',detail:'返回 '+JSON.stringify(s).slice(0,120)}
    })
    let windows=[]
    await timed('list-windows',async()=>{
      const r=await adapter.listWindows()
      windows=(r?.windows??r?.list??[]).filter(w=>w&&Number.isSafeInteger(w.id))
      if(!windows.length)return {status:'fail',detail:'没有列出任何窗口'}
      const tiny=windows.filter(w=>!(w.w>=200&&w.h>=200)).length
      return {status:'pass',detail:windows.length+' 个窗口'+(tiny?'（其中 '+tiny+' 个尺寸过小，不适合截图）':'')}
    })
    // 只挑看得见的正常窗口：1x1 的窗口截图本来就只有 1x1，拿它验截图质量会得出错误结论。
    const usable=windows.filter(w=>w.w>=200&&w.h>=200)
    const picked=(target?usable.find(w=>String(w.title||'').includes(target)):null)??usable[0]??null
    let nodes=[]
    if(picked){
      await timed('tree',async()=>{
        const r=await adapter.getTree({windowId:picked.id,maxDepth:4,maxNodes:60})
        nodes=r?.nodes??r?.tree??[]
        const flat=Array.isArray(nodes)?nodes:[]
        return {status:'pass',detail:'窗口「'+(picked.title||picked.id)+'」节点 '+flat.length+(r?.truncated?'（已截断）':'')}
      })
      let png=null
      await timed('screenshot',async()=>{
        const shot=await adapter.screenshot({windowId:picked.id})
        png=shot.png
        const bytes=png?.length??0
        if(shot.width!==picked.w||shot.height!==picked.h)return {status:'fail',detail:'截图尺寸 '+shot.width+'x'+shot.height+' 与窗口 '+picked.w+'x'+picked.h+' 不一致'}
        if(bytes<2000)return {status:'fail',detail:'截图异常：'+shot.width+'x'+shot.height+'，只有 '+bytes+' 字节'}
        return {status:'pass',detail:shot.width+'x'+shot.height+'，'+bytes+' 字节'}
      })
      await timed('ocr',async()=>{
        if(!png)return {status:'skipped',detail:'没有可识别的截图'}
        try{
          const r=await adapter.ocr({png})
          const words=Array.isArray(r?.words)?r.words:[]
          return {status:'pass',detail:'识别出 '+words.length+' 个词'}
        }catch(x){
          if(x?.code==='ocr_unavailable')return {status:'skipped',detail:'系统没有可用的文字识别语言包'}
          throw x
        }
      })
    }else{
      for(const id of ['tree','screenshot','ocr'])add(id,'skipped','没有尺寸正常的可见窗口')
    }
    await timed('forms',async()=>{
      // 真实窗口未必有密码框：始终追加一个合成密码字段来验证「敏感字段必须跳过」，并在结果里写明。
      const sample=[...nodes,{ref:'r-synthetic',role:'edit',name:'密码'}]
      const plan=planFormFill(sample,['邮箱'])
      const bad=(plan.plan||[]).filter(p=>!/^\{\{.+\}\}$/.test(String(p.placeholder||'')))
      if(bad.length)return {status:'fail',detail:'计划里出现了非占位符的值'}
      const skippedSensitive=(plan.skipped||[]).some(k=>/密码/.test(JSON.stringify(k)))
      if(!skippedSensitive)return {status:'fail',detail:'密码字段没有被跳过'}
      return {status:'pass',detail:'可填 '+(plan.plan||[]).length+' 项，跳过 '+(plan.skipped||[]).length+' 项（含合成密码字段）'}
    })
    await timed('reflex',async()=>{
      // 反射只解析：命中就给出结构化动作，复合句一律交给模型；这里只读返回值，不执行任何动作。
      const scroll=matchReflex('向下滚 5'),mark=matchReflex('点击 #3'),compound=matchReflex('向下滚 5 然后点击 #3')
      if(scroll?.fast!==true||scroll.op!=='scroll')return {status:'fail',detail:'滚动短句没有被解析：'+JSON.stringify(scroll)}
      if(mark?.fast!==true||mark.op!=='click_mark')return {status:'fail',detail:'点击编号没有被解析：'+JSON.stringify(mark)}
      if(compound!==null)return {status:'fail',detail:'复合句没有被拒绝：'+JSON.stringify(compound)}
      return {status:'pass',detail:'短句被解析，复合句被拒绝，都没有执行'}
    })
    results.push({id:'static-isolation',title:CHECKS.find(c=>c.id==='static-isolation').title,...staticIsolation(),ms:null})
    await timed('drive-reject',async()=>{
      const drive=createDriveAdapter()
      if(!drive)return {status:'skipped',detail:'本机没有接管输入实现'}
      try{
        await drive.click({windowId:2147483647,x:1,y:1})
        return {status:'fail',detail:'不存在的窗口竟然被接受了'}
      }catch(x){
        if(x?.code==='no_window')return {status:'pass',detail:'返回 no_window，没有产生物理输入'}
        throw x
      }finally{try{drive.stop?.()}catch{}}
    })
    await timed('drive-not-loaded',async()=>{
      const src=readFileSync(join(HERE,'..','apps','projects','desktop.mjs'),'utf8')
      const dynamic=src.includes("import('./desktop/drive-win.mjs')")
      const staticImport=/^\s*import .*drive-win\.mjs/m.test(src)
      if(staticImport)return {status:'fail',detail:'接管模块被静态导入，后台路径会跟着加载'}
      return {status:dynamic?'pass':'fail',detail:dynamic?'只在需要时动态加载':'找不到动态加载'}
    })
  }finally{try{await adapter.stop?.()}catch{}}
  return results
}

async function main(){
  const args=process.argv.slice(2)
  const jsonAt=args.indexOf('--json'),targetAt=args.indexOf('--target')
  const jsonFile=jsonAt>=0?args[jsonAt+1]:null,target=targetAt>=0?args[targetAt+1]:''
  const platform=process.platform
  if(platform!=='win32'){
    const results=planFor(platform)
    const summary=summarize(results)
    for(const r of results)console.log('[pending-machine] '+r.id+' — '+r.title+'（'+r.detail+'）')
    console.log('\n未在 '+platform+' 实机验证，'+summary.total+' 项全部待实机。')
    if(jsonFile)writeFileSync(jsonFile,JSON.stringify({platform,ranAt:new Date().toISOString(),summary,results},null,2)+'\n')
    return
  }
  const results=await measure(target)
  const summary=summarize(results)
  for(const r of results)console.log('['+r.status+'] '+r.id+' — '+r.detail+(r.ms!=null?'（'+r.ms+' ms）':''))
  console.log('\n'+summary.pass+' 通过，'+summary.fail+' 失败，'+summary.skipped+' 跳过，共 '+summary.total+' 项。')
  if(jsonFile)writeFileSync(jsonFile,JSON.stringify({platform,ranAt:new Date().toISOString(),summary,results},null,2)+'\n')
  process.exitCode=summary.ok?0:1
}

if(process.argv[1]&&fileURLToPath(import.meta.url)===process.argv[1]){
  main().catch(x=>{console.error('矩阵运行失败：'+(x?.message||x));process.exitCode=1})
}
