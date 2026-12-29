// 轻量本地安全体检（v0.50 #4）：只读扫描连接器、永久授权与配置风险，不联网、不读密钥明文。
const IMPLICIT_DOWNLOAD_ARGS=/^-y$|^--yes$/i

/**
 * 扫描连接器目录与安装状态，标记隐式下载（npx -y）、未验证包与远程缺失传输层。
 */
export function auditConnectors(connectors=[],installed={}){
  const findings=[]
  let remoteGap=0
  for(const c of connectors){
    if(!c)continue
    if(c.transport==='remote'){remoteGap++;continue}
    if(c.transport!=='stdio')continue
    const args=Array.isArray(c.args)?c.args:[]
    const isInstalled=!!installed[c.slug]
    if(c.command==='npx'&&args.some(a=>IMPLICIT_DOWNLOAD_ARGS.test(String(a)))){
      findings.push({
        id:'implicit-download:'+c.slug,
        severity:isInstalled?'warn':'info',
        kind:'implicit_download',
        subject:c.slug,
        message:`Connector "${c.slug}" uses "${c.command} ${args.join(' ')}" which may download packages at runtime if not cached locally.`,
      })
    }
    if(!c.verified){
      findings.push({
        id:'unverified:'+c.slug,
        severity:isInstalled?'warn':'info',
        kind:'unverified',
        subject:c.slug,
        message:`Connector "${c.slug}" is not verified on this machine.`,
      })
    }
  }
  return {findings,remoteGap}
}

/**
 * 扫描项目的 .pharness/permissions.json 永久授权，标出过宽或长期未用（超过 staleDays 天）的条目。
 */
export function auditPermanentGrants(grants=[],{now=Date.now(),staleDays=30}={}){
  const findings=[]
  const staleMs=Math.max(1,Number(staleDays)||30)*86400_000
  for(const g of grants){
    if(!g)continue
    const prog=String(g.program||'').trim()
    const first=String(g.arg??g.firstArg??'').trim()
    if(!first||first==='*'){
      findings.push({
        id:'broad-grant:'+prog,
        severity:'warn',
        kind:'broad_grant',
        subject:prog,
        message:`Permanent grant for "${prog}" has no first-argument restriction.`,
      })
    }
    const last=Number(g.lastUsedAt??g.updatedAt??0)
    if(last>0&&now-last>staleMs){
      findings.push({
        id:'stale-grant:'+prog+':'+first,
        severity:'info',
        kind:'stale_grant',
        subject:`${prog} ${first}`.trim(),
        message:`Permanent grant "${`${prog} ${first}`.trim()}" has not been used for over ${staleDays} days.`,
      })
    }
  }
  return findings
}

export function runSecurityCheck({connectors=[],installed={},grants=[],now=Date.now(),staleDays=30}={}){
  const conn=auditConnectors(connectors,installed)
  const grantFindings=auditPermanentGrants(grants,{now,staleDays})
  const findings=[...conn.findings,...grantFindings]
  return {
    ok:findings.every(f=>f.severity!=='high'),
    warnings:findings.filter(f=>f.severity==='warn').length,
    remoteMissingTransport:conn.remoteGap,
    findings,
  }
}
