// Build the app mark and stage the Node runtime for the current OS/architecture.
import {mkdirSync,writeFileSync as write,copyFileSync as copy,chmodSync,existsSync,readFileSync,statSync,utimesSync} from 'node:fs'
import {fileURLToPath} from 'node:url'
import {crc32,deflateSync} from 'node:zlib'
import {join,dirname} from 'node:path'
// Rewriting an unchanged file makes Cargo rebuild the whole app on every start, so only write real changes.
const writeFileSync=(file,data)=>{if(!existsSync(file)||!readFileSync(file).equals(Buffer.from(data)))write(file,data)}
const copyFileSync=(from,to)=>{
 const a=statSync(from),b=existsSync(to)?statSync(to):null
 if(b&&a.size===b.size&&Math.abs(a.mtimeMs-b.mtimeMs)<2000)return
 copy(from,to);utimesSync(to,a.atime,a.mtime)
}
const root=fileURLToPath(new URL('../src-tauri/',import.meta.url))
if(Number(process.versions.node.split('.')[0])<24) throw Error('Requires Node 24+')
// tauri-build watches capabilities/; while the folder is missing Cargo rebuilds the app on every start.
for(const d of ['icons','runtime','capabilities']) mkdirSync(join(root,d),{recursive:true})
const bin=join(root,'runtime',process.platform==='win32'?'node.exe':'node')
copyFileSync(process.execPath,bin);chmodSync(bin,0o755)
// The Node downloads for Windows and Unix place LICENSE at different levels.
const nodeDir=dirname(process.execPath)
const license=[join(nodeDir,'LICENSE'),join(nodeDir,'..','LICENSE'),join(nodeDir,'..','share','doc','node','LICENSE')]
  .find(p=>existsSync(p)&&readFileSync(p,'utf8').includes('Node.js is licensed'))
if(license)copyFileSync(license,join(root,'runtime','NODE-LICENSE.txt'))
else console.warn('Stage the LICENSE for Node '+process.version+' in src-tauri/runtime/NODE-LICENSE.txt before distribution.')
const n=128
const be=x=>{const b=Buffer.alloc(4);b.writeUInt32BE(x);return b}
function part(k,v){const d=Buffer.concat([Buffer.from(k),v]);return Buffer.concat([be(v.length),d,be(crc32(d))])}
const pixels=Buffer.alloc(n*(4*n+1))
for(let y=0;y<n;y++)for(let x=0;x<n;x++){
 const i=y*(n*4+1)+1+x*4
 if(Math.hypot(Math.max(0,Math.abs(x-63.5)-34),Math.max(0,Math.abs(y-63.5)-34))>29)continue
 const u=x+(y-64)*.21
 const white=(u>35&&u<51&&y>=29&&y<=99)||(u>=51&&u<75&&((y>=29&&y<44)||(y>=60&&y<=75)))||(u>=75&&Math.hypot(u-75,y-52)<23&&Math.hypot(u-75,y-52)>8)
 pixels.set(white?[255,255,255,255]:[60+Math.round(y/6),78,222,255],i)
}
const png=Buffer.concat([Buffer.from('89504e470d0a1a0a','hex'),part('IHDR',Buffer.concat([be(n),be(n),Buffer.from([8,6,0,0,0])])),part('IDAT',deflateSync(pixels)),part('IEND',Buffer.alloc(0))])
writeFileSync(join(root,'icons/icon.png'),png)
const head=Buffer.from('00000100010080800000010020000000000016000000','hex')
head.writeUInt32LE(png.length,14)
writeFileSync(join(root,'icons/icon.ico'),Buffer.concat([head,png]))
