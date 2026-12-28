// Key 也可以只存成系统环境变量：连接里写 $变量名，数据库只留名字，不留 Key。
import {execFile} from 'node:child_process'
const NAME=/^(?:\$|env:)([A-Za-z_][A-Za-z0-9_]{0,99})$/
export const envRef=text=>{const m=NAME.exec(String(text??'').trim());return m?'env:'+m[1]:''}
export const isEnvRef=ref=>typeof ref==='string'&&ref.startsWith('env:')&&!!envRef(ref)
/** 先看当前进程；Windows 上刚保存的用户变量旧进程看不到，再直接查一次注册表。 */
export async function readEnvKey(ref){
 const name=envRef(ref).slice(4)
 if(!name)throw Error('环境变量名无效')
 let value=process.env[name]
 if(!value&&process.platform==='win32')value=await new Promise(done=>execFile('reg.exe',['query','HKCU\\Environment','/v',name],{windowsHide:true,timeout:5000},(e,out)=>done(e?'':/REG_(?:EXPAND_)?SZ\s+(.*)/.exec(String(out))?.[1]?.trim()??'')))
 if(!value)throw Error('没有找到保存 Key 的环境变量')
 return value
}
