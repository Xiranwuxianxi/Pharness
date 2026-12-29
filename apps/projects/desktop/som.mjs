// Set-of-Mark (SoM) 编号融合与纯 Node PNG 叠加层。
// 复用 png.mjs 编解码：零第三方依赖，仅叠加在已涂黑的副本上，绝不重新暴露被遮盖的敏感区域。
import {decodePng,encodePng} from './png.mjs'

const INTERACTIVE_ROLES=/button|edit|textfield|textbox|combobox|checkbox|radio|tab|link|hyperlink|menuitem|listitem|treeitem|slider|spinner|document/i
const MAX_MARKS_DEFAULT=60

// 3×5 极简清晰位图字模（0–9），纯像素绘制，不依赖系统字体库。
const GLYPHS={
  '0':['111','101','101','101','111'],
  '1':['010','110','010','010','111'],
  '2':['111','001','111','100','111'],
  '3':['111','001','111','001','111'],
  '4':['101','101','111','001','001'],
  '5':['111','100','111','001','111'],
  '6':['111','100','111','101','111'],
  '7':['111','001','001','010','010'],
  '8':['111','101','111','101','111'],
  '9':['111','101','111','001','111'],
}

function clampRect(r,width,height){
  const x=Math.max(0,Math.floor(Number(r.x)||0))
  const y=Math.max(0,Math.floor(Number(r.y)||0))
  const right=Math.min(width,Math.ceil((Number(r.x)||0)+(Number(r.w)||0)))
  const bottom=Math.min(height,Math.ceil((Number(r.y)||0)+(Number(r.h)||0)))
  const w=right-x,h=bottom-y
  return w>=4&&h>=4?{x,y,w,h}:null
}

function iou(a,b){
  const x1=Math.max(a.x,b.x),y1=Math.max(a.y,b.y)
  const x2=Math.min(a.x+a.w,b.x+b.w),y2=Math.min(a.y+a.h,b.y+b.h)
  const iw=Math.max(0,x2-x1),ih=Math.max(0,y2-y1)
  const inter=iw*ih
  if(!inter)return 0
  return inter/(a.w*a.h+b.w*b.h-inter)
}

function overlapsAny(box,redactedRects){
  if(!redactedRects?.length)return false
  for(const r of redactedRects){
    const x1=Math.max(box.x,r.x),y1=Math.max(box.y,r.y)
    const x2=Math.min(box.x+box.w,r.x+r.w),y2=Math.min(box.y+box.h,r.y+r.h)
    if(x2>x1&&y2>y1)return true
  }
  return false
}

function toImageRect(item,windowRect,sx,sy){
  const wx=Number(windowRect?.x)||0,wy=Number(windowRect?.y)||0
  return {x:(Number(item.x)-wx)*sx,y:(Number(item.y)-wy)*sy,w:Number(item.w)*sx,h:Number(item.h)*sy}
}

/**
 * 融合 UIA 节点与 OCR 文本框，去重并跳过已涂黑的敏感区域，生成稳定编号表。
 * 返回的 x/y 为屏幕/原始矩形中心（可直接用于 click），box 为图像素坐标（用于绘制）。
 */
export function buildMarks({nodes=[],ocr=[],width=0,height=0,windowRect=null,redactedRects=[],maxMarks=MAX_MARKS_DEFAULT}={}){
  const wWin=Number(windowRect?.w)||width,hWin=Number(windowRect?.h)||height
  const sx=wWin>0&&width>0?width/wWin:1
  const sy=hWin>0&&height>0?height/hWin:1
  const candidates=[]

  for(const n of nodes){
    if(!n||n.password||n.enabled===false)continue
    if(!INTERACTIVE_ROLES.test(String(n.role||'')))continue
    const raw=clampRect(toImageRect(n,windowRect,sx,sy),width,height)
    if(!raw)continue
    if(raw.w>width*0.92&&raw.h>height*0.92)continue // 忽略整窗容器
    if(overlapsAny(raw,redactedRects))continue
    candidates.push({
      source:'uia',
      ref:n.ref??null,
      role:String(n.role||''),
      label:String(n.name||n.value||'').trim().slice(0,80),
      box:raw,
      x:Math.round((Number(n.x)||0)+(Number(n.w)||0)/2),
      y:Math.round((Number(n.y)||0)+(Number(n.h)||0)/2),
      w:Math.round(Number(n.w)||0),
      h:Math.round(Number(n.h)||0),
    })
  }

  for(const o of ocr){
    if(!o||!String(o.text||'').trim())continue
    const raw=clampRect(toImageRect(o,windowRect,sx,sy),width,height)
    if(!raw)continue
    if(overlapsAny(raw,redactedRects))continue
    candidates.push({
      source:'ocr',
      ref:null,
      role:'text',
      label:String(o.text).trim().slice(0,80),
      box:raw,
      x:Math.round((Number(o.x)||0)+(Number(o.w)||0)/2),
      y:Math.round((Number(o.y)||0)+(Number(o.h)||0)/2),
      w:Math.round(Number(o.w)||0),
      h:Math.round(Number(o.h)||0),
    })
  }

  // UIA 优先于 OCR；去重 IoU >= 0.55 的重叠候选。
  const picked=[]
  for(const c of candidates){
    if(picked.some(p=>iou(p.box,c.box)>=0.55))continue
    picked.push(c)
    if(picked.length>=maxMarks)break
  }
  return picked.map((m,i)=>({id:i+1,...m}))
}

export function resolveMark(marks,markId){
  const id=Number(markId)
  if(!Number.isSafeInteger(id)||id<1)return null
  return marks.find(m=>m.id===id)??null
}

function setPx(data,width,height,x,y,r,g,b,a=255){
  if(x<0||y<0||x>=width||y>=height)return
  const i=(y*width+x)*4
  if(a>=255){data[i]=r;data[i+1]=g;data[i+2]=b;data[i+3]=255;return}
  const f=a/255,inv=1-f
  data[i]=Math.round(r*f+data[i]*inv)
  data[i+1]=Math.round(g*f+data[i+1]*inv)
  data[i+2]=Math.round(b*f+data[i+2]*inv)
  data[i+3]=255
}

function fillRect(data,width,height,x,y,w,h,r,g,b,a=255){
  const x1=Math.max(0,x),y1=Math.max(0,y),x2=Math.min(width,x+w),y2=Math.min(height,y+h)
  for(let py=y1;py<y2;py++)for(let px=x1;px<x2;px++)setPx(data,width,height,px,py,r,g,b,a)
}

function drawBorder(data,width,height,x,y,w,h,t,r,g,b){
  fillRect(data,width,height,x,y,w,t,r,g,b,220)
  fillRect(data,width,height,x,y+h-t,w,t,r,g,b,220)
  fillRect(data,width,height,x,y,t,h,r,g,b,220)
  fillRect(data,width,height,x+w-t,y,t,h,r,g,b,220)
}

function drawDigits(data,width,height,text,x,y,scale,r,g,b){
  let cx=x
  for(const ch of String(text)){
    const rows=GLYPHS[ch]
    if(!rows){cx+=3*scale;continue}
    for(let ry=0;ry<rows.length;ry++){
      for(let rx=0;rx<rows[ry].length;rx++){
        if(rows[ry][rx]==='1')fillRect(data,width,height,cx+rx*scale,y+ry*scale,scale,scale,r,g,b,255)
      }
    }
    cx+=(rows[0].length+1)*scale
  }
}

/** 在已涂黑的 PNG 上绘制清晰编号边框（UIA=靛蓝，OCR=青蓝），返回新 PNG Buffer。 */
export function renderMarks(buffer,marks,{scale=2}={}){
  if(!marks?.length)return buffer
  const image=decodePng(buffer)
  const {width,height,data}=image
  for(const m of marks){
    const b=m.box
    if(!b)continue
    const isOcr=m.source==='ocr'
    const [r,g,bl]=isOcr?[14,132,199]:[78,85,218]
    drawBorder(data,width,height,b.x,b.y,b.w,b.h,2,r,g,bl)
    const label=String(m.id)
    const tw=(label.length*4-1)*scale
    const th=5*scale
    const px=Math.min(Math.max(0,b.x),Math.max(0,width-(tw+6)))
    const py=b.y>=th+4?b.y-th-4:Math.min(Math.max(0,b.y),Math.max(0,height-(th+4)))
    fillRect(data,width,height,px,py,tw+6,th+4,r,g,bl,240)
    drawDigits(data,width,height,label,px+3,py+2,scale,255,255,255)
  }
  return encodePng(image)
}
