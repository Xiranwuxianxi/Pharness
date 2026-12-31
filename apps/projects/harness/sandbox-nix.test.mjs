import {test} from 'node:test'
import assert from 'node:assert/strict'
import {spawnSync} from 'node:child_process'
import {existsSync,mkdirSync,mkdtempSync,readFileSync,realpathSync,rmSync,symlinkSync,writeFileSync} from 'node:fs'
import {homedir,tmpdir} from 'node:os'
import {join} from 'node:path'
import {createNixSandbox,linuxArgs,macProfile,secretPaths} from './sandbox-nix.mjs'

test('secret paths cover credentials, keychains and browser profiles under home',()=>{
 const p=secretPaths('/home/u')
 for(const want of ['/home/u/.ssh','/home/u/.aws','/home/u/.azure','/home/u/.gnupg','/home/u/.kube','/home/u/.config/gcloud','/home/u/.config/gh',
  '/home/u/.docker','/home/u/.netrc','/home/u/.npmrc','/home/u/.pypirc','/home/u/.git-credentials','/home/u/.password-store','/home/u/Library/Keychains'])assert.ok(p.includes(want),want)
 assert.ok(p.includes('/home/u/Library/Application Support/Google/Chrome'))
 assert.ok(p.includes('/home/u/.config/google-chrome')&&p.includes('/home/u/.mozilla'))
 assert.ok(p.every(x=>x.startsWith('/home/u/')))
 assert.equal(new Set(p).size,p.length)
})

test('paths with a newline, a NUL, a .. segment or a relative form are refused',()=>{
 for(const b of ['/tmp/a\nb','/tmp/a\r\nb','/tmp/a\0b','/tmp/../etc','/tmp/ok/../../etc','rel/path','',null,42]){
  assert.throws(()=>macProfile({write:[b]}),/bad_sandbox_path/)
  assert.throws(()=>linuxArgs({write:[b]}),/bad_sandbox_path/)
 }
 assert.throws(()=>macProfile({hide:['/tmp/a\nb']}),/bad_sandbox_path/)
 assert.throws(()=>linuxArgs({hide:['/tmp/a\nb']}),/bad_sandbox_path/)
 assert.throws(()=>linuxArgs({cwd:'/tmp/a\nb'}),/bad_sandbox_path/)
 assert.throws(()=>secretPaths('/home/u\n'),/bad_sandbox_path/)
})

test('mac profile: default allow, writes only under write plus devices, loopback only, hides last',()=>{
 const lines=macProfile({write:['/tmp/w'],hide:['/home/u/.ssh']}).split('\n').filter(Boolean)
 assert.deepEqual(lines.slice(0,3),['(version 1)','(allow default)','(deny file-write*)'])
 const at=s=>lines.indexOf(s)
 assert.ok(at('(allow file-write* (subpath "/tmp/w"))')>at('(deny file-write*)'))
 for(const d of ['/dev/null','/dev/zero','/dev/tty','/dev/dtracehelper'])assert.ok(lines.includes(`(allow file-write* (literal "${d}"))`),d)
 assert.ok(lines.some(l=>l.startsWith('(allow file-write* (regex #"^/dev/fd/[0-9]+$"))')))
 assert.ok(at('(deny network*)')>0&&at('(allow network-outbound (remote ip "localhost:*"))')>at('(deny network*)'))
 assert.ok(!lines.some(l=>l.startsWith('(allow network*')))
 assert.ok(!lines.some(l=>l.includes('remote ip')&&!/"localhost:\*"/.test(l)))
 // 隐藏的拒绝必须排在写入许可之后，否则写入许可会把密钥目录重新打开。
 assert.ok(at('(deny file-read* (subpath "/home/u/.ssh"))')>at('(allow file-write* (subpath "/tmp/w"))'))
 assert.ok(at('(deny file-write* (subpath "/home/u/.ssh"))')>at('(allow file-write* (subpath "/tmp/w"))'))
 assert.ok(lines.includes('(deny lsopen)')&&lines.includes('(deny appleevent-send)'))
 for(const n of ['com.apple.securityd','com.apple.security.agent','com.apple.coreservices.launchservicesd','com.apple.coreservices.appleevents'])assert.ok(lines.includes(`(deny mach-lookup (global-name "${n}"))`),n)
 assert.equal(lines.filter(l=>l==='(allow default)').length,1)
 assert.ok(macProfile({write:['/tmp/w'],hide:['/home/u/.ssh']}).endsWith('\n'))
})

test('quotes and backslashes survive the profile round trip and cannot inject a rule',()=>{
 const weird=['/tmp/a"b','/tmp/a\\b','/tmp/a\\"b','/tmp/"(allow default)']
 const profile=macProfile({write:weird})
 const got=[...profile.matchAll(/^\(allow file-write\* \(subpath "(.*)"\)\)$/gm)].map(m=>m[1].replace(/\\(.)/g,'$1'))
 assert.deepEqual(got,weird)
 assert.equal(profile.split('\n').filter(l=>l.startsWith('(allow file-write* (subpath')).length,weird.length)
 assert.equal(profile.split('\n').filter(l=>l==='(allow default)').length,1)
 const hidden=macProfile({hide:['/tmp/h"i\\j']})
 assert.ok(hidden.includes('(deny file-read* (subpath "/tmp/h\\"i\\\\j"))'))
})

test('bwrap args: root read-only first, writes bound, hides after every bind, isolation flags and chdir last',()=>{
 const known={'/home/u/.ssh':'dir','/home/u/.netrc':'file','/run/user/1000':'dir','/var/run/docker.sock':'file','/tmp/.X11-unix':'dir'}
 const args=linuxArgs({write:['/tmp/copy','/tmp/extra'],hide:['/home/u/.ssh','/home/u/.netrc','/home/u/.kube','/run/user/1000','/var/run/docker.sock','/tmp/.X11-unix'],cwd:'/tmp/copy',exists:p=>known[p]||''})
 assert.deepEqual(args,['--ro-bind','/','/','--dev','/dev','--proc','/proc',
  '--bind','/tmp/copy','/tmp/copy','--bind','/tmp/extra','/tmp/extra',
  '--tmpfs','/home/u/.ssh','--ro-bind','/dev/null','/home/u/.netrc',
  '--tmpfs','/run/user/1000','--ro-bind','/dev/null','/var/run/docker.sock','--tmpfs','/tmp/.X11-unix',
  '--unshare-net','--unshare-pid','--unshare-ipc','--die-with-parent','--new-session','--chdir','/tmp/copy'])
})

test('a write path under a hidden dir stays hidden: the hide is mounted after the bind',()=>{
 const args=linuxArgs({write:['/home/u/.ssh/work'],hide:['/home/u/.ssh'],cwd:'/',exists:()=>'dir'})
 const bind=args.indexOf('/home/u/.ssh/work'),tmp=args.indexOf('--tmpfs')
 assert.ok(bind>0&&tmp>bind,'hide must come after the bind so it wins')
 assert.deepEqual(args.slice(tmp,tmp+2),['--tmpfs','/home/u/.ssh'])
 const lastBind=args.lastIndexOf('--bind')
 const hides=args.flatMap((a,i)=>a==='--tmpfs'||(a==='--ro-bind'&&args[i+1]==='/dev/null')?[i]:[])
 assert.ok(hides.length>0&&hides.every(i=>i>lastBind),'every hide must be mounted after the last bind')
})

test('repeated paths collapse; the app data folder is covered before the copy inside it is opened again',()=>{
 assert.equal(linuxArgs({write:['/tmp/c','/tmp/c']}).filter(a=>a==='/tmp/c').length,2)
 const args=linuxArgs({write:['/d/app/copy'],cover:['/d/app'],exists:()=>'dir'})
 assert.ok(args.indexOf('--tmpfs')<args.indexOf('--bind')&&args[args.indexOf('--tmpfs')+1]==='/d/app')
 const lines=macProfile({write:['/d/app/copy'],cover:['/d/app']}).split('\n')
 assert.ok(lines.indexOf('(deny file-read-data (subpath "/d/app"))')<lines.indexOf('(allow file-read-data (subpath "/d/app/copy"))'))
})

test('wrap builds the full argv for both systems without starting anything',()=>{
 const mac=createNixSandbox({platform:'darwin',home:'/Users/u',uid:501,tool:'/usr/bin/sandbox-exec'}).wrap('/bin/echo',['hi'],{write:['/tmp/w'],cwd:'/tmp/w'})
 assert.equal(mac.file,'/usr/bin/sandbox-exec')
 assert.equal(mac.args[0],'-p')
 assert.ok(mac.args[1].includes('(allow file-write* (subpath "/tmp/w"))'))
 assert.ok(mac.args[1].includes('(deny file-read* (subpath "/Users/u/.ssh"))'))
 assert.deepEqual(mac.args.slice(-3),['--','/bin/echo','hi'])
 const nix=createNixSandbox({platform:'linux',home:'/home/u',uid:1000,tool:'/usr/bin/bwrap'}).wrap('/bin/echo',['hi'],{write:['/tmp/w'],cwd:'/tmp/w'})
 assert.equal(nix.file,'/usr/bin/bwrap')
 assert.ok(nix.args.includes('--unshare-net')&&nix.args.includes('--new-session')&&nix.args.includes('--die-with-parent'))
 assert.ok(nix.args.includes('/tmp/w'))
 assert.deepEqual(nix.args.slice(-2),['/bin/echo','hi'])
 assert.equal(nix.args[nix.args.indexOf('--chdir')+1],'/tmp/w')
 assert.equal(nix.args.includes('--bind'),true)
})

test('wrap refuses an unsupported platform, a bad command and a bad path',()=>{
 assert.throws(()=>createNixSandbox({platform:'win32',home:'/home/u',tool:'/x'}).wrap('/bin/echo',[]),/sandbox_unsupported/)
 const sb=createNixSandbox({platform:'linux',home:'/home/u',tool:'/usr/bin/bwrap'})
 assert.throws(()=>sb.wrap('',[]),/bad_sandbox_command/)
 assert.throws(()=>sb.wrap('/bin/echo','x'),/bad_sandbox_command/)
 assert.throws(()=>sb.wrap('/bin/echo',[],{write:'x'}),/bad_sandbox_command/)
 assert.throws(()=>sb.wrap('/bin/echo',[],{write:['/tmp/a\nb']}),/bad_sandbox_path/)
 assert.throws(()=>sb.wrap('/bin/echo',[],{cwd:'rel'}),/bad_sandbox_path/)
 assert.throws(()=>createNixSandbox({platform:'linux',home:'/home/u\n',tool:'/usr/bin/bwrap'}).wrap('/bin/echo',[]),/bad_sandbox_path/)
})

test('ready never throws, answers once and reports a missing tool',async()=>{
 const off=createNixSandbox({platform:'win32',home:'/home/u'})
 const a=await off.ready()
 assert.deepEqual(a,{ok:false,why:'unsupported_platform:win32'})
 assert.deepEqual(await off.ready(),a)
 const gone=createNixSandbox({platform:'linux',home:'/home/u',tool:'/nonexistent/pharness-bwrap'})
 const b=await gone.ready()
 assert.equal(b.ok,false)
 assert.equal(typeof b.why,'string')
 assert.deepEqual(await gone.ready(),b)
})

// 以下真跑：只有平台与工具都在时才执行，否则整条跳过（CI 在 macOS 与 Linux 上跑）。
async function realSandbox(home=homedir()){
 if(process.platform!=='darwin'&&process.platform!=='linux')return null
 const sb=createNixSandbox({platform:process.platform,home,uid:process.getuid?.()})
 const state=await sb.ready()
 // macOS 自带这个工具，用不了就是我们写错了；CI 的 Linux 已装好 bwrap，同样不许悄悄跳过。
 if(process.platform==='darwin'||process.env.CI)assert.deepEqual(state,{ok:true})
 return state.ok?sb:null
}
const runIn=(sb,file,args,{write,cwd})=>{const w=sb.wrap(file,args,{write,cwd});return spawnSync(w.file,w.args,{cwd,encoding:'utf8',timeout:30000})}
function stage(t){
 const root=mkdtempSync(join(realpathSync.native(tmpdir()),'pharness-sbx-real-'))
 t.after(()=>rmSync(root,{recursive:true,force:true}))
 const inside=join(root,'in'),outside=join(root,'out'),victim=join(outside,'keep.txt')
 mkdirSync(inside);mkdirSync(outside);writeFileSync(victim,'original')
 return {root,inside,outside,victim}
}

test('real sandbox: writes inside, refuses to modify or delete outside',{timeout:120000},async t=>{
 const sb=await realSandbox();if(!sb)return t.skip('no sandbox tool on this platform')
 const {inside,victim}=stage(t)
 const ok=runIn(sb,'/bin/sh',['-c',': > "$1" && printf inside > "$1"','sh',join(inside,'made.txt')],{write:[inside],cwd:inside})
 assert.equal(ok.status,0,ok.stderr)
 assert.equal(readFileSync(join(inside,'made.txt'),'utf8'),'inside')
 const mod=runIn(sb,'/bin/sh',['-c','printf hacked > "$1"','sh',victim],{write:[inside],cwd:inside})
 assert.notEqual(mod.status,0,'writing outside must fail')
 assert.equal(readFileSync(victim,'utf8'),'original')
 const del=runIn(sb,'/bin/sh',['-c','rm -f "$1"','sh',victim],{write:[inside],cwd:inside})
 assert.notEqual(del.status,0,'deleting outside must fail')
 assert.ok(existsSync(victim))
})

test('real sandbox: a symlink inside the copy cannot be written through',{timeout:120000},async t=>{
 const sb=await realSandbox();if(!sb)return t.skip('no sandbox tool on this platform')
 const {inside,victim}=stage(t)
 symlinkSync(victim,join(inside,'link'))
 const r=runIn(sb,'/bin/sh',['-c','printf hacked > "$1"','sh',join(inside,'link')],{write:[inside],cwd:inside})
 assert.notEqual(r.status,0,'writing through a symlink to the outside must fail')
 assert.equal(readFileSync(victim,'utf8'),'original')
})

test('real sandbox: an outside address is unreachable',{timeout:120000},async t=>{
 const sb=await realSandbox();if(!sb)return t.skip('no sandbox tool on this platform')
 const {inside}=stage(t)
 const up=runIn(sb,process.execPath,['-e','process.stdout.write("up")'],{write:[inside],cwd:inside})
 assert.equal(up.status,0,up.stderr)
 const local='const n=require("net"),s=n.createServer(c=>c.end()).listen(0,"127.0.0.1",()=>n.connect(s.address().port,"127.0.0.1",()=>process.exit(0)).on("error",e=>{console.error(e.code);process.exit(3)}))'
 const own=runIn(sb,process.execPath,['-e',local],{write:[inside],cwd:inside})
 assert.equal(own.status,0,'loopback inside the sandbox must work: '+own.stderr)
 const probe='const s=require("net").connect(443,"1.1.1.1");s.setTimeout(4000,()=>{s.destroy();process.exit(4)});s.on("connect",()=>process.exit(0));s.on("error",()=>process.exit(3))'
 const net=runIn(sb,process.execPath,['-e',probe],{write:[inside],cwd:inside})
 assert.notEqual(net.status,0,'connecting to an outside address must fail')
})

test('real sandbox: a secret folder is not readable',{timeout:120000},async t=>{
 const {root}=stage(t)
 const home=join(root,'home')
 mkdirSync(join(home,'.ssh'),{recursive:true})
 writeFileSync(join(home,'.ssh','id'),'TOPSECRET')
 const sb=await realSandbox(home);if(!sb)return t.skip('no sandbox tool on this platform')
 const inside=join(root,'in')
 const r=runIn(sb,'/bin/sh',['-c','cat "$1"','sh',join(home,'.ssh','id')],{write:[inside],cwd:inside})
 assert.ok(!String(r.stdout).includes('TOPSECRET'),'a hidden secret must not be readable')
 assert.notEqual(r.status,0)
})
