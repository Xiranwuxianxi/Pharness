// Stage the Node runtime for the current OS/architecture. Icons and installer art are committed; scripts/brand-art.mjs draws them.
import {mkdirSync,copyFileSync as copy,chmodSync,existsSync,readFileSync,statSync,utimesSync} from 'node:fs'
import {fileURLToPath} from 'node:url'
import {join,dirname} from 'node:path'
// Rewriting an unchanged file makes Cargo rebuild the whole app on every start, so only copy real changes.
const copyFileSync=(from,to)=>{
 const a=statSync(from),b=existsSync(to)?statSync(to):null
 if(b&&a.size===b.size&&Math.abs(a.mtimeMs-b.mtimeMs)<2000)return
 copy(from,to);utimesSync(to,a.atime,a.mtime)
}
const root=fileURLToPath(new URL('../src-tauri/',import.meta.url))
if(Number(process.versions.node.split('.')[0])<24) throw Error('Requires Node 24+')
// tauri-build watches capabilities/; while the folder is missing Cargo rebuilds the app on every start.
for(const d of ['runtime','capabilities']) mkdirSync(join(root,d),{recursive:true})
const bin=join(root,'runtime',process.platform==='win32'?'node.exe':'node')
copyFileSync(process.execPath,bin);chmodSync(bin,0o755)
// The Node downloads for Windows and Unix place LICENSE at different levels.
const nodeDir=dirname(process.execPath)
const license=[join(nodeDir,'LICENSE'),join(nodeDir,'..','LICENSE'),join(nodeDir,'..','share','doc','node','LICENSE')]
  .find(p=>existsSync(p)&&readFileSync(p,'utf8').includes('Node.js is licensed'))
if(license)copyFileSync(license,join(root,'runtime','NODE-LICENSE.txt'))
else console.warn('Stage the LICENSE for Node '+process.version+' in src-tauri/runtime/NODE-LICENSE.txt before distribution.')
