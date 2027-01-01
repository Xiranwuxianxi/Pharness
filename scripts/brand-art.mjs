// 画应用图标和安装包配图。改了样子再运行一次：node scripts/brand-art.mjs，然后提交 src-tauri/icons 和 src-tauri/installer。
import {mkdirSync,writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {fileURLToPath,pathToFileURL} from 'node:url'
import {crc32,deflateSync} from 'node:zlib'

const clamp=(v,a=0,b=1)=>Math.min(b,Math.max(a,v)),mix=(a,b,t)=>a.map((v,i)=>v+(b[i]-v)*t),smooth=t=>{t=clamp(t);return t*t*(3-2*t)}
const hex=s=>[1,3,5].map(i=>parseInt(s.slice(i,i+2),16))
// 图标按 128 格画：圆角方块加一个略向右倾的 P。
export const inTile=(x,y)=>Math.hypot(Math.max(0,Math.abs(x-64)-34),Math.max(0,Math.abs(y-64)-34))<=29.5
export const inP=(x,y)=>{
 const u=x+(y-64)*.21,ring=Math.hypot(u-75,y-52)
 return (u>=35&&u<51&&y>=29&&y<=99)||(u>=51&&u<75&&((y>=29&&y<44)||(y>=60&&y<=75)))||(u>=75&&ring<=23&&ring>=8)
}
const A=hex('#5a6cff'),B=hex('#3f34d3'),WHITE=[255,255,255]
/** 返回 [r,g,b,a]，a 为 0 到 1。 */
const mark=(x,y)=>!inTile(x,y)?[0,0,0,0]:[...(inP(x,y)?WHITE:mix(A,B,smooth((x*.35+y)/165))),1]

/** 每个像素取 s×s 个点平均，边缘就平滑。 */
function render(w,h,at,s=4){
 const out=Buffer.alloc(w*h*4)
 for(let y=0;y<h;y++)for(let x=0;x<w;x++){
  let r=0,g=0,b=0,a=0
  for(let j=0;j<s;j++)for(let i=0;i<s;i++){const c=at(x+(i+.5)/s,y+(j+.5)/s);r+=c[0]*c[3];g+=c[1]*c[3];b+=c[2]*c[3];a+=c[3]}
  if(a)out.set([r/a,g/a,b/a,a/s/s*255].map(Math.round),(y*w+x)*4)
 }
 return out
}
const be=x=>{const b=Buffer.alloc(4);b.writeUInt32BE(x);return b}
const part=(k,v)=>{const d=Buffer.concat([Buffer.from(k),v]);return Buffer.concat([be(v.length),d,be(crc32(d))])}
export function png(w,h,rgba){
 const rows=Buffer.alloc(h*(w*4+1));for(let y=0;y<h;y++)rgba.copy(rows,y*(w*4+1)+1,y*w*4,(y+1)*w*4)
 return Buffer.concat([Buffer.from('89504e470d0a1a0a','hex'),part('IHDR',Buffer.concat([be(w),be(h),Buffer.from([8,6,0,0,0])])),part('IDAT',deflateSync(rows,{level:9})),part('IEND',Buffer.alloc(0))])
}
// 安装程序只认不压缩的 24 位 BMP，自下而上，每行补齐到 4 字节。
export function bmp(w,h,rgba){
 const row=(w*3+3)&~3,out=Buffer.alloc(54+row*h);out.write('BM');out.writeUInt32LE(out.length,2);out.writeUInt32LE(54,10)
 out.writeUInt32LE(40,14);out.writeInt32LE(w,18);out.writeInt32LE(h,22);out.writeUInt16LE(1,26);out.writeUInt16LE(24,28);out.writeUInt32LE(row*h,34);out.writeInt32LE(5669,38);out.writeInt32LE(5669,42)
 for(let y=0;y<h;y++)for(let x=0;x<w;x++){const i=(y*w+x)*4,o=54+(h-1-y)*row+x*3;out[o]=rgba[i+2];out[o+1]=rgba[i+1];out[o+2]=rgba[i]}
 return out
}
// 小尺寸用老式位图，256 用 PNG：各版本 Windows 都认。
function dib(n,rgba){
 const line=((n+31)>>5)*4,out=Buffer.alloc(40+n*n*4+line*n);out.writeUInt32LE(40,0);out.writeInt32LE(n,4);out.writeInt32LE(n*2,8);out.writeUInt16LE(1,12);out.writeUInt16LE(32,14);out.writeUInt32LE(n*n*4+line*n,20)
 for(let y=0;y<n;y++)for(let x=0;x<n;x++){
  const i=(y*n+x)*4,r=n-1-y,o=40+(r*n+x)*4;out[o]=rgba[i+2];out[o+1]=rgba[i+1];out[o+2]=rgba[i];out[o+3]=rgba[i+3]
  if(!rgba[i+3])out[40+n*n*4+r*line+(x>>3)]|=128>>(x&7)
 }
 return out
}
export function ico(list){
 const head=Buffer.alloc(6+16*list.length);head.writeUInt16LE(1,2);head.writeUInt16LE(list.length,4);let at=head.length
 list.forEach(({n,data},i)=>{const o=6+i*16;head[o]=head[o+1]=n===256?0:n;head.writeUInt16LE(1,o+4);head.writeUInt16LE(32,o+6);head.writeUInt32LE(data.length,o+8);head.writeUInt32LE(at,o+12);at+=data.length})
 return Buffer.concat([head,...list.map(x=>x.data)])
}
const icon=n=>render(n,n,(x,y)=>mark(x*128/n,y*128/n),n<=64?8:4)

// ===== 安装界面 =====
const over=(base,c,a)=>mix(base,c,clamp(a))
const glow=(x,y,cx,cy,r)=>Math.exp(-((x-cx)**2+(y-cy)**2)/(r*r))
// 点到折线的距离，用来画连线。
function away(x,y,line){let d=1e9;for(let i=1;i<line.length;i++){const [ax,ay]=line[i-1],[bx,by]=line[i],dx=bx-ax,dy=by-ay,t=clamp(((x-ax)*dx+(y-ay)*dy)/(dx*dx+dy*dy));d=Math.min(d,Math.hypot(x-ax-dx*t,y-ay-dy*t))}return d}
/** 图标放在 (cx,cy)，边长 size；外面带一圈柔和的影子。 */
function stamp(c,x,y,cx,cy,size,shadow,strength=.45){
 const u=(x-cx)/size*128+64,v=(y-cy)/size*128+64,m=mark(u,v);if(m[3])return m.slice(0,3)
 const d=Math.hypot(Math.max(0,Math.abs(u-64)-34),Math.max(0,Math.abs(v-70)-34))-29.5
 return over(c,shadow,strength*Math.exp(-Math.max(0,d)/13))
}
// 欢迎页和完成页左边的竖图，按 164×314 设计：图标连着四件东西，呼应首页横幅。
const TOP=hex('#eef1ff'),LOW=hex('#c9d0ff'),LINE=hex('#7f8cff'),DOT=hex('#4f5cf0'),SHADE=hex('#3a35b8')
const LINES=[[[82,138],[40,96],[40,58]],[[82,138],[124,96],[124,72]],[[82,138],[36,184],[36,236]],[[82,138],[128,184],[128,262]],[[82,138],[82,286]]]
function side(x,y){
 let c=mix(TOP,LOW,smooth(y/314))
 c=over(c,WHITE,.85*glow(x,y,26,20,90));c=over(c,hex('#a9a3ff'),.5*glow(x,y,150,300,110));c=over(c,hex('#9fd8ff'),.35*glow(x,y,6,250,80))
 for(const l of LINES){
  const d=away(x,y,l),[ex,ey]=l.at(-1),e=Math.hypot(x-ex,y-ey)
  c=over(c,LINE,d<.7?.75:.16*Math.exp(-d/3))
  if(e<9)c=over(c,WHITE,.95);if(e<9&&e>7.9)c=over(c,LINE,.9);if(e<3.4)c=DOT
 }
 return [...stamp(c,x,y,82,138,84,SHADE),1]
}
// 其余页面右上角，按 150×57 设计：白底，和窗口连成一片。
const top=(x,y)=>[...stamp(WHITE,x,y,122,28,38,SHADE,.22),1]
// macOS 拖拽窗口，按 660×400 设计：左边放应用，右边放“应用程序”，中间一支箭头。
function disk(x,y){
 let c=mix(WHITE,hex('#e6e9ff'),smooth((x*.3+y)/560));c=over(c,hex('#b9b4ff'),.4*glow(x,y,650,400,230));c=over(c,hex('#bfe6ff'),.35*glow(x,y,0,390,200))
 const d=Math.min(away(x,y,[[286,178],[372,178]]),away(x,y,[[352,158],[373,178],[352,198]]))
 return [...(d<3?LINE:c),1]
}

export function art(){
 const sizes=[48,16,20,24,32,40,64,128,256],out={}
 // 窗口和托盘取第一张，所以把 48 放在最前。
 out['icons/icon.ico']=ico(sizes.map(n=>{const p=icon(n);return {n,data:n===256?png(n,n,p):dib(n,p)}}))
 for(const [name,n] of [['32x32',32],['128x128',128],['128x128@2x',256],['icon',512]])out['icons/'+name+'.png']=png(n,n,icon(n))
 const k=2
 out['installer/sidebar.bmp']=bmp(164*k,314*k,render(164*k,314*k,(x,y)=>side(x/k,y/k),2))
 out['installer/header.bmp']=bmp(150*k,57*k,render(150*k,57*k,(x,y)=>top(x/k,y/k),3))
 out['installer/dmg.png']=png(660,400,render(660,400,disk,2))
 return out
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
 const root=fileURLToPath(new URL('../src-tauri/',import.meta.url))
 for(const d of ['icons','installer'])mkdirSync(join(root,d),{recursive:true})
 for(const [name,data] of Object.entries(art())){writeFileSync(join(root,name),data);console.log(name,data.length)}
}
