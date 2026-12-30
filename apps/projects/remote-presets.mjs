// Remote connector presets: pure data plus strict validation.
// No network, database, filesystem or UI access. Zero dependencies.
//
// Honesty rules for this table:
// - endpoint stays '' unless it is an official, documented URL that Pharness has confirmed.
//   No endpoint here has been confirmed, so every endpoint is ''. The official
//   addresses that support click-to-login live in connectors.mjs (LOGIN_ENDPOINTS).
// - verified stays false on every entry until Pharness has live-tested the connector
//   (see docs/design/v0.48-remote-connectors.md, batch B4).
// - docsUrl points at the vendor's public API documentation, not at an MCP endpoint.
import {CONNECTORS,SLUG_RE} from './connectors.mjs'

export const REMOTE_AUTH=Object.freeze(['bearer','oauth','none'])
export const REMOTE_TRANSPORTS=Object.freeze(['streamable-http'])
export const MAX_SCOPES=32
export const MAX_SCOPE_LEN=128
export const MAX_URL_LEN=2048
export const MAX_HINT_LEN=200

const P=(slug,auth,docsUrl,tokenHint,scopes=[])=>Object.freeze({
  slug,auth,transport:'streamable-http',endpoint:'',docsUrl,scopes:Object.freeze([...scopes]),tokenHint,verified:false
})

export const REMOTE_PRESETS=Object.freeze([
  P('notion','oauth','https://developers.notion.com/docs/mcp','Sign in with Notion in a visible window; Pharness never signs in for you.'),
  P('linear','oauth','https://linear.app/docs/mcp','Sign in with Linear in a visible window; Pharness never signs in for you.'),
  P('figma','bearer','https://www.figma.com/developers/api','Personal access token created in Figma account settings.'),
  P('gitlab','bearer','https://docs.gitlab.com/api/rest/','Personal access token; read_api is enough for read-only use.',['read_api']),
  P('gitee','bearer','https://gitee.com/api/v5/swagger','Personal access token created in Gitee settings.'),
  P('jira','bearer','https://developer.atlassian.com/cloud/jira/platform/rest/v3/intro/','Atlassian API token created in your Atlassian account.'),
  P('asana','bearer','https://developers.asana.com/docs','Personal access token created in the Asana developer console.'),
  P('trello','bearer','https://developer.atlassian.com/cloud/trello/rest/','Trello API key and user token from the Trello developer portal.'),
  P('discord','bearer','https://discord.com/developers/docs/intro','Bot token from the Discord developer portal; the bot must be invited to the server.'),
  P('telegram','bearer','https://core.telegram.org/bots/api','Bot token issued by BotFather.'),
  P('home-assistant','bearer','https://developers.home-assistant.io/docs/api/rest/','Long-lived access token created in your Home Assistant profile.'),
  P('wikipedia','none','https://www.mediawiki.org/wiki/API:Main_page','No token needed.'),
  P('arxiv','none','https://info.arxiv.org/help/api/index.html','No token needed.')
])

export function presetBySlug(slug){
  const s=String(slug??'').trim()
  return REMOTE_PRESETS.find(p=>p.slug===s)??null
}

const CTRL_RE=/[\u0000-\u001f\u007f]/
const SCOPE_RE=/^[\x21-\x7e]+$/

// Returns null when the URL is acceptable, otherwise an error code suffix.
function checkHttpsUrl(value){
  if(typeof value!=='string')return 'type'
  if(value.length>MAX_URL_LEN)return 'too_long'
  if(CTRL_RE.test(value)||/\s/.test(value))return 'invalid'
  let u
  try{u=new URL(value)}catch{return 'invalid'}
  if(u.protocol!=='https:')return 'not_https'
  if(u.username||u.password||/^https:\/\/[^/?#]*@/i.test(value))return 'credentials'
  if(u.hash||value.includes('#'))return 'hash'
  if(!u.hostname)return 'invalid'
  return null
}

// Strict validation. Returns {ok:true,errors:[]} or {ok:false,errors:[code,...]}.
// Codes are stable, English, snake_case and never echo input values.
export function validateRemotePreset(preset){
  const errors=[]
  if(!preset||typeof preset!=='object'||Array.isArray(preset))return {ok:false,errors:['preset_invalid']}

  const slug=preset.slug
  if(typeof slug!=='string'||!SLUG_RE.test(slug))errors.push('slug_invalid')
  else if(!CONNECTORS.some(c=>c.slug===slug))errors.push('slug_unknown')

  if(!REMOTE_AUTH.includes(preset.auth))errors.push('auth_invalid')
  if(!REMOTE_TRANSPORTS.includes(preset.transport))errors.push('transport_invalid')

  if(preset.endpoint!==undefined&&preset.endpoint!==''){
    const e=checkHttpsUrl(preset.endpoint)
    if(e)errors.push('endpoint_'+e)
  }

  if(preset.docsUrl!==undefined&&preset.docsUrl!==''){
    const e=checkHttpsUrl(preset.docsUrl)
    if(e)errors.push('docs_url_'+e)
  }

  const scopes=preset.scopes===undefined?[]:preset.scopes
  if(!Array.isArray(scopes))errors.push('scopes_invalid')
  else if(scopes.length>MAX_SCOPES)errors.push('scopes_too_many')
  else if(scopes.some(s=>typeof s!=='string'||!s.length||s.length>MAX_SCOPE_LEN||!SCOPE_RE.test(s)))errors.push('scope_invalid')
  else if(new Set(scopes).size!==scopes.length)errors.push('scope_duplicate')
  else if(preset.auth==='none'&&scopes.length)errors.push('scopes_without_auth')

  if(preset.tokenHint!==undefined&&(typeof preset.tokenHint!=='string'||preset.tokenHint.length>MAX_HINT_LEN||CTRL_RE.test(preset.tokenHint)))errors.push('token_hint_invalid')

  if(typeof preset.verified!=='boolean')errors.push('verified_invalid')
  else if(preset.verified&&!preset.endpoint)errors.push('verified_without_endpoint')

  return {ok:errors.length===0,errors}
}

export function remotePresetSummary(){
  const byAuth=Object.fromEntries(REMOTE_AUTH.map(a=>[a,0]))
  for(const p of REMOTE_PRESETS)byAuth[p.auth]++
  return {total:REMOTE_PRESETS.length,byAuth,verifiedCount:REMOTE_PRESETS.filter(p=>p.verified===true).length}
}
