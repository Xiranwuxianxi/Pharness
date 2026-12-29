import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,rmSync,writeFileSync,chmodSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {AGENTVOICE_PROBE,findOnPath,probeAgentVoice} from './localprobe.mjs'

test('探测结果如实反映端口与启动器，缺一项都不算就绪',async()=>{
  const both=await probeAgentVoice({connect:async()=>true,lookup:()=>'/opt/av.cmd'})
  assert.deepEqual(both,{slug:'agentvoice',http:true,command:true,commandPath:'/opt/av.cmd',ready:true})
  const portOnly=await probeAgentVoice({connect:async()=>true,lookup:()=>null})
  assert.equal(portOnly.ready,false)
  assert.equal(portOnly.command,false)
  const commandOnly=await probeAgentVoice({connect:async()=>false,lookup:()=>'av'})
  assert.equal(commandOnly.ready,false)
  assert.equal(commandOnly.http,false)
})

test('探测失败不算就绪，也不会抛出',async()=>{
  const failed=await probeAgentVoice({connect:async()=>{throw Error('boom')},lookup:()=>{throw Error('boom')}})
  assert.deepEqual(failed,{slug:'agentvoice',http:false,command:false,commandPath:null,ready:false})
})

test('真实端口探测：未监听的端口返回 false，且很快结束',async()=>{
  const started=Date.now()
  const result=await probeAgentVoice({host:'127.0.0.1',port:1,timeoutMs:500,lookup:()=>null})
  assert.equal(result.http,false)
  assert.ok(Date.now()-started<5000,'探测必须有界')
  assert.equal(AGENTVOICE_PROBE.port,8765)
})

test('PATH 查找只找文件、不运行它，并遵守平台扩展名与可执行位',t=>{
  const root=mkdtempSync(join(tmpdir(),'pharness-probe-'))
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  writeFileSync(join(root,'av'),'#!/bin/sh\necho should-not-run\n')
  writeFileSync(join(root,'av.cmd'),'@echo off\n')
  // Windows 主机上没有 Unix 权限位：可执行位断言只在非 Windows 上成立。
  if(process.platform!=='win32'){
    chmodSync(join(root,'av'),0o755)
    writeFileSync(join(root,'plain'),'x')
    chmodSync(join(root,'plain'),0o644)
    assert.equal(findOnPath('av',{env:{PATH:root},platform:'linux'}),join(root,'av'))
    assert.equal(findOnPath('plain',{env:{PATH:root},platform:'linux'}),null,'没有可执行位的不算')
  }
  assert.equal(findOnPath('missing',{env:{PATH:root},platform:'linux'}),null)
  // Windows 侧按 PATHEXT 找 .cmd，命令名已带扩展名时不再追加。
  // Windows 文件名不区分大小写：PATHEXT 给出什么扩展名，就按什么大小写拼出来。
  const ci=(a,b)=>String(a).toLowerCase()===String(b).toLowerCase()
  assert.ok(ci(findOnPath('av',{env:{PATH:root,PATHEXT:'.CMD'},platform:'win32'}),join(root,'av.cmd')))
  assert.ok(ci(findOnPath('av.cmd',{env:{PATH:root,PATHEXT:'.CMD'},platform:'win32'}),join(root,'av.cmd')))
  assert.equal(findOnPath('av',{env:{PATH:root,PATHEXT:'.EXE'},platform:'win32'}),null)
  assert.equal(findOnPath('av',{env:{},platform:'linux'}),null,'空 PATH 不报错')
})
