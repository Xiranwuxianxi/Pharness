import {test} from 'node:test'
import assert from 'node:assert/strict'
import {existsSync,readFileSync} from 'node:fs'

const root=new URL('../src-tauri/',import.meta.url),read=p=>readFileSync(new URL(p,root))
const conf=JSON.parse(read('tauri.conf.json')),png=b=>[b.readUInt32BE(16),b.readUInt32BE(20)]

test('the Windows icon carries every size the system asks for, with the window one first',()=>{
 const b=read('icons/icon.ico'),n=b.readUInt16LE(4),sizes=[...Array(n)].map((_,i)=>b[6+i*16]||256)
 assert.equal(sizes[0],48);assert.deepEqual([...sizes].sort((x,y)=>x-y),[16,20,24,32,40,48,64,128,256])
 const last=6+(n-1)*16;assert.equal(b.readUInt32LE(last+8)+b.readUInt32LE(last+12),b.length)
})
test('packages use our own artwork, in the shape each installer expects, and speak both languages',()=>{
 const {icon,windows:{nsis},macOS:{dmg}}=conf.bundle
 for(const p of [...icon,nsis.installerIcon,nsis.uninstallerIcon,nsis.headerImage,nsis.sidebarImage,dmg.background])assert.ok(existsSync(new URL(p,root)),p)
 for(const [p,w,h] of [[nsis.sidebarImage,164,314],[nsis.headerImage,150,57]]){
  const b=read(p);assert.equal(b.toString('latin1',0,2),'BM');assert.deepEqual([b.readInt32LE(18),b.readInt32LE(22),b.readUInt16LE(28),b.readUInt32LE(30)],[w*2,h*2,24,0],p)
 }
 assert.deepEqual(png(read(dmg.background)),[dmg.windowSize.width,dmg.windowSize.height])
 assert.deepEqual(nsis.languages,['English','SimpChinese'])
})
test('the installer texts exist in both languages and name the same things',()=>{
 const keys=f=>read('installer/'+f).toString('utf8').match(/^LangString \S+/gm).sort()
 assert.deepEqual(keys('chinese.nsh'),keys('english.nsh'))
 for(const f of ['chinese.nsh','english.nsh','look.nsh']){const b=read('installer/'+f);assert.notEqual(b[0],0xef,f+' must have no BOM: the packager adds one');assert.ok(!b.includes('{{'),f)}
})
