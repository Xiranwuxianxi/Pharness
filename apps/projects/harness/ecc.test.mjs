import {test} from 'node:test'
import assert from 'node:assert/strict'
import {checkRunCommandArgs,flagRiskyDiffPaths} from './preflight.mjs'
import {selectMicroRules,formatMicroRules,MAX_MICRO_RULES} from './micro-rules.mjs'
import {runSecurityCheck} from './shield.mjs'
import {CONNECTORS} from '../connectors.mjs'

test('pre-flight catches duplicated program in args[0] without mutating inputs',()=>{
  const args=['node','tools/stress-starttime.mjs','24','3']
  const bad=checkRunCommandArgs({program:'node',args})
  assert.equal(bad.ok,false)
  assert.equal(bad.code,'duplicate_program')
  assert.ok(bad.hint.includes('tools/stress-starttime.mjs'))
  assert.equal(args.length,4,'never mutates caller args')

  assert.equal(checkRunCommandArgs({program:'C:\\bin\\node.exe',args:['node','a.mjs']}).code,'duplicate_program')
  assert.equal(checkRunCommandArgs({program:'node',args:['tools/stress-starttime.mjs']}).ok,true)
  assert.equal(checkRunCommandArgs({program:'git',args:['status']}).ok,true)
})

test('pre-flight flags risky CI/config/permission paths',()=>{
  const res=flagRiskyDiffPaths(['apps/projects/store.mjs','.github/workflows/desktop.yml','.pharness/permissions.json'])
  assert.equal(res.risky,true)
  assert.deepEqual(res.paths,['.github/workflows/desktop.yml','.pharness/permissions.json'])
  assert.equal(flagRiskyDiffPaths(['apps/projects/store.mjs']).risky,false)
})

test('micro-rules cap at 3 concise cards and respect disabled IDs',()=>{
  const rules=selectMicroRules({
    hasPackageJson:true,
    testScript:'node --test a.test.mjs',
    hasTauri:true,
    hasCargoToml:true,
    changedFiles:['apps/projects/public/app.js','src-tauri/src/main.rs'],
  })
  assert.equal(rules.length,MAX_MICRO_RULES)
  const filtered=selectMicroRules({hasPackageJson:true,testScript:'node --test'},{disabledIds:['node-test-format']})
  assert.equal(filtered.length,0)
  assert.ok(formatMicroRules(rules).startsWith('Project rules:\n- '))
})

test('security check flags npx -y implicit downloads, unverified connectors and stale/broad grants',()=>{
  const now=Date.now()
  const report=runSecurityCheck({
    connectors:[{slug:'github',transport:'stdio',command:'npx',args:['-y','pkg'],verified:false},{slug:'slack',transport:'stdio',command:'npx',args:['-y','pkg'],verified:false},{slug:'far',transport:'remote',verified:true}],
    installed:{github:{enabled:true}},
    grants:[
      {program:'node',firstArg:'',lastUsedAt:now},
      {program:'git',firstArg:'status',lastUsedAt:now-40*86400_000},
    ],
    now,
    staleDays:30,
  })
  assert.equal(report.ok,true)
  assert.ok(report.remoteMissingTransport>=1)
  assert.ok(report.findings.some(f=>f.kind==='implicit_download'&&f.subject==='github'&&f.severity==='warn'))
  assert.ok(report.findings.some(f=>f.kind==='unverified'&&f.subject==='slack'&&f.severity==='info'))
  assert.ok(report.findings.some(f=>f.kind==='broad_grant'&&f.subject==='node'))
  assert.ok(report.findings.some(f=>f.kind==='stale_grant'&&f.subject==='git status'))
})
