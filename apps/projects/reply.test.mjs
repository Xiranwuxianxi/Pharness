// 回复排版：先转义再加标签；网页内容和模型输出都可能带恶意片段。
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {replyHtml as r} from './public/reply.js'

test('没有排版符号的回复照原样显示',()=>{for(const s of ['你好','第一行\n第二行','a < b & c','snake_case_name','2026-12-30'])assert.equal(r(s),null,s)})
test('常见排版',()=>{
 assert.equal(r('**做了什么**\n- 追加一行 `a.md`\n- 核对'),'<p><strong>做了什么</strong></p><ul><li>追加一行 <code>a.md</code></li><li>核对</li></ul>')
 assert.equal(r('# 标题\n\n正文'),'<h3>标题</h3><p>正文</p>')
 assert.equal(r('3. 三\n4. 四'),'<ol start="3"><li>三</li><li>四</li></ol>')
 assert.equal(r('- a\n  - b\n- c'),'<ul><li>a<ul><li>b</li></ul></li><li>c</li></ul>')
 assert.equal(r('1. a\n\n2. b'),'<ol><li>a</li><li>b</li></ol>')
 assert.equal(r('```js\nif(a<b){}\n**x**\n```'),'<pre data-lang="js"><code>if(a&lt;b){}\n**x**</code></pre>')
 assert.equal(r('| a | b |\n| --- | :-: |\n| 1 | `x|y` |').includes('<th>a</th><th>b</th>'),true)
 assert.equal(r('> 引用\n> 第二行'),'<blockquote><p>引用<br>第二行</p></blockquote>')
 assert.equal(r('- [x] 好\n- [ ] 没好'),'<ul><li class="done">好</li><li class="todo">没好</li></ul>')
 assert.equal(r('a\n\n---\n\nb'),'<p>a</p><hr><p>b</p>')
})
test('不把算式、通配符和流式中途的半截符号认错',()=>{
 assert.equal(r('2 * 3 * 4'),'<p>2 * 3 * 4</p>');assert.equal(r('*.js 和 *.ts'),'<p>*.js 和 *.ts</p>');assert.equal(r('**没写完'),'<p>**没写完</p>');assert.equal(r('```py\nprint(1)'),'<pre data-lang="py"><code>print(1)</code></pre>')
})
test('链接：只有 http(s) 能点；末尾标点不算进地址',()=>{
 assert.equal(r('见 https://a.com/x。'),'<p>见 <a href="https://a.com/x" target="_blank" rel="noopener noreferrer">https://a.com/x</a>。</p>')
 assert.match(r('[文档](https://a.com/b?c=1&d=2)'),/<a href="https:\/\/a\.com\/b\?c=1&amp;d=2"[^>]*>文档<\/a>/)
 for(const bad of ['[x](javascript:alert(1))','[x](data:text/html,1)','![x](file:///c:/a.png)','[x](JaVaScRiPt:alert`1`)'])assert.doesNotMatch(r(bad),/<a |<img|href/i,bad)
})
test('任何输入都不会带出没有转义的标签或属性',()=>{
 const parts=['<script>alert(1)</script>','<img src=x onerror=alert(1)>','"onmouseover="x','**','`','```','[a](https://e.com/"onclick="x)','https://e.com/<b>','</article>','\u00000\u0000','| a |\n|--|\n','> ','- ','\n','*','~~',"'"]
 const ok=/^(?:<\/?(?:p|strong|em|del|code|ul|ol|li|blockquote|h[3-6]|table|thead|tbody|tr|th|td)>|<(?:br|hr)>|<ol start="\d+">|<li class="(?:todo|done)">|<pre(?: data-lang="[\w+#.-]+")?>|<\/pre>|<div class="md-table">|<\/div>|<a href="https?:\/\/[^"<>]*" target="_blank" rel="noopener noreferrer">|<\/a>)$/
 let seed=7;const rand=n=>(seed=(seed*1103515245+12345)%2147483648)%n
 for(let i=0;i<4000;i++){const s=Array.from({length:1+rand(9)},()=>parts[rand(parts.length)]).join(rand(2)?' ':''),html=r(s);if(html===null)continue;for(const tag of html.match(/<[^>]*>?/g)??[])assert.match(tag,ok,JSON.stringify(s)+' → '+html);assert.ok(!html.includes('\u0000'))}
})
test('很长或刻意构造的输入也很快',()=>{
 for(const s of ['*'.repeat(50000),'['.repeat(50000),'`a'.repeat(30000),'**a '.repeat(30000),'- '.repeat(40000),'>'.repeat(50000),'|'.repeat(50000)+'\n'+'|--'.repeat(20000),'  '.repeat(20000)+'- x','https://a.com/'+')'.repeat(50000)]){const from=performance.now();r(s);const ms=performance.now()-from;assert.ok(ms<1500,s.slice(0,8)+' '+ms)}
 assert.equal(r('*'.repeat(200001)),null)
})
