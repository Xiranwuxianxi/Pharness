// 从命令注册表生成 docs/commands.md，文档不会和实际命令走样。
// 用法：node scripts/command-reference.mjs（写入）；commands.test.mjs 会核对两边一致。
import {writeFileSync} from 'node:fs'
import {fileURLToPath,pathToFileURL} from 'node:url'
import {COMMAND_GROUPS,commandList} from '../apps/projects/commands.mjs'

const cell=s=>String(s).replace(/\|/g,'\\|')
export function commandReference(){
 return `# 命令参考 / Command reference

由 \`scripts/command-reference.mjs\` 从命令注册表生成，不要手改。斜杠命令在桌面输入框和终端界面里用；「Shell 写法」在普通终端里前面加 \`pharness\`。两者调用同一个函数。
没有 Shell 写法的命令可以写成 \`pharness <命令名> [参数]\`。

Generated from the command registry. Slash commands work in the desktop composer and the terminal interface; put \`pharness\` before the shell form. Both call the same function. Commands without a listed shell form also work as \`pharness <name> [args]\`.

「需确认」表示会先说明后果再等你同意；非交互环境里一律停下，退出码 3。

${Object.entries(COMMAND_GROUPS).map(([group,[en,zh]])=>`## ${zh} / ${en}

| 命令 | 说明 | Description | Shell 写法 | 类型 |
| --- | --- | --- | --- | --- |
${commandList().filter(c=>c.group===group).map(c=>`| ${[`\`/${c.name}${c.args?' '+c.args:''}\``,c.zh+(c.alias.length?`（也可写 ${c.alias.map(a=>'/'+a).join('、')}）`:''),c.en,c.shell.map(s=>`\`${s}\``).join('、'),c.risk==='confirm'?'需确认':c.risk==='write'?'会改动':'只读'].map(cell).join(' | ')} |`).join('\n')}`).join('\n\n')}
`
}
export const REFERENCE_PATH=fileURLToPath(new URL('../docs/commands.md',import.meta.url))
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){writeFileSync(REFERENCE_PATH,commandReference());console.log(REFERENCE_PATH)}
