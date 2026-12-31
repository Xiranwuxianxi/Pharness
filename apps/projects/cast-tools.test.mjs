import {test} from 'node:test'
import assert from 'node:assert/strict'
import {linkSync,mkdirSync,mkdtempSync,readFileSync,rmSync,symlinkSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {fileTools} from './cast-tools.mjs'
import {callHttp} from './assistants-http.mjs'

function fixture(t){
 const temp=mkdtempSync(join(tmpdir(),'pharness-cast-tools-')),root=join(temp,'project')
 mkdirSync(root);mkdirSync(join(root,'.git'));mkdirSync(join(root,'.ssh'))
 for(const name of ['a.txt','.env','.ssh/id_rsa','.git/config','fixture.pem'])writeFileSync(join(root,name),'needle')
 writeFileSync(join(temp,'outside.txt'),'outside')
 t.after(()=>rmSync(temp,{recursive:true,force:true}))
 return {root,temp}
}

test('file tools enforce project, Git, secret and link boundaries for reads and writes',t=>{
 const {root,temp}=fixture(t),read=fileTools(root,false),write=fileTools(root,true)
 linkSync(join(temp,'outside.txt'),join(root,'hardlink'))
 symlinkSync(temp,join(root,'link'),process.platform==='win32'?'junction':'dir')
 const run=(tools,name,args)=>tools.run(name,JSON.stringify(args))
 assert.equal(run(read,'list_files',{}),'a.txt')
 assert.equal(run(read,'search_text',{query:'needle'}),'a.txt:1: needle')
 for(const path of ['../outside.txt','..\\outside.txt',join(temp,'outside.txt'),'.env','.ssh/id_rsa','.git/config','.GIT/config','fixture.pem','link/outside.txt','hardlink','a.txt:stream','NUL.txt']){
  assert.match(run(read,'read_file',{path}),/^ERROR:/,path)
  assert.match(run(write,'write_file',{path,content:'bad'}),/^ERROR:/,path)
 }
 assert.match(run(read,'write_file',{path:'a.txt',content:'bad'}),/^ERROR:/)
 assert.match(run(write,'replace_in_file',{path:'a.txt',old_text:'needle',new_text:'changed'}),/^updated/)
 assert.match(run(write,'write_file',{path:'sub/b.txt',content:'new'}),/^written/)
 assert.equal(readFileSync(join(root,'a.txt'),'utf8'),'changed')
 assert.equal(readFileSync(join(temp,'outside.txt'),'utf8'),'outside')
})

test('HTTP tools process only offered calls, pass through tokens and keep the truncated final answer',async t=>{
 const {root}=fixture(t),seen=[]
 const request=(id,name,args)=>({id,type:'function',function:{name,arguments:JSON.stringify(args)}})
 t.mock.method(globalThis,'fetch',async(_url,opts)=>{
  const body=JSON.parse(opts.body);seen.push(body)
  if(seen.length===1)return Response.json({choices:[{message:{tool_calls:[request('1','write_file',{path:'result.txt',content:'done'}),request('2','read_file',{path:'.env'})],reasoning_content:'thought '.repeat(200000)}}]})
  assert.equal(body.messages.at(-2).content,'written result.txt')
  assert.match(body.messages.at(-1).content,/ERROR/)
  return Response.json({model:'served-model',choices:[{finish_reason:'length',message:{content:'a'.repeat(1300000)}}]})
 })
 const result=await callHttp({member:{url:'https://fixture.invalid/v1',model:'configured',tools:true,max_tokens:90000},env:{AGENT_CAST_MAX_OUTPUT_MB:'1'},folder:root,write:true,prompt:'edit'})
 assert.equal(seen[0].max_tokens,90000)
 assert.equal(result.model,'served-model');assert.equal(result.answer.length,1048576)
 assert.match(result.problems.join('\n'),/token limit[\s\S]*1 MB/)
 assert.equal(readFileSync(join(root,'result.txt'),'utf8'),'done')
})

test('HTTP token limit defaults to the provider and ordinary calls do not offer file tools',async t=>{
 t.mock.method(globalThis,'fetch',async(_url,opts)=>{
  const body=JSON.parse(opts.body)
  assert.equal(Object.hasOwn(body,'max_tokens'),false)
  assert.equal(Object.hasOwn(body,'tools'),false)
  return Response.json({choices:[{message:{content:'ok'}}]})
 })
 const result=await callHttp({member:{url:'https://fixture.invalid/v1',model:'configured',tools:true},prompt:'think'})
 assert.equal(result.answer,'ok')
})
