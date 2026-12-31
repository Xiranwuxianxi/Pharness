import assert from 'node:assert/strict'
import {test} from 'node:test'
import {crc32, deflateRawSync, deflateSync} from 'node:zlib'
import {pdfPages, plainText, readText} from './doc-text.mjs'

function zip(parts) {
 const local=[], central=[]
 let offset=0
 for (const [name, body] of Object.entries(parts)) {
  const path=Buffer.from(name), data=Buffer.from(body), stored=name==='mimetype'
  const compressed=stored?data:deflateRawSync(data)
  const header=Buffer.alloc(30), entry=Buffer.alloc(46)
  header.writeUInt32LE(0x04034b50)
  header.writeUInt16LE(20,4)
  header.writeUInt16LE(stored?0:8,8)
  header.writeUInt32LE(crc32(data),14)
  header.writeUInt32LE(compressed.length,18)
  header.writeUInt32LE(data.length,22)
  header.writeUInt16LE(path.length,26)
  entry.writeUInt32LE(0x02014b50)
  entry.writeUInt16LE(20,4)
  header.copy(entry,6,4,30)
  entry.writeUInt32LE(offset,42)
  local.push(header,path,compressed)
  central.push(entry,path)
  offset+=header.length+path.length+compressed.length
 }
 const index=Buffer.concat(central), end=Buffer.alloc(22), count=central.length/2
 end.writeUInt32LE(0x06054b50)
 end.writeUInt16LE(count,8)
 end.writeUInt16LE(count,10)
 end.writeUInt32LE(index.length,12)
 end.writeUInt32LE(offset,16)
 return Buffer.concat([...local,index,end])
}

const latin=value=>Buffer.from(value,'latin1')
function stream(body, attributes='', flate=false) {
 const data=flate?deflateSync(latin(body)):latin(body)
 return Buffer.concat([latin(`<< /Length ${data.length} ${flate?'/Filter /FlateDecode':''} ${attributes} >>\nstream\n`),data,latin('\nendstream')])
}

function pdf(objects, {packed=[], trailer=''}={}) {
 const parts=[latin('%PDF-1.5\n%\xe2\xe3\xcf\xd3\n')], offsets=new Map()
 let length=parts[0].length
 const append=(number,body)=>{
  offsets.set(number,length)
  const object=Buffer.concat([latin(`${number} 0 obj\n`),latin(body),latin('\nendobj\n')])
  parts.push(object)
  length+=object.length
 }
 for (const [number,body] of Object.entries(objects)) {
  if (!packed.includes(+number)) append(+number,body)
 }
 const size=Math.max(...Object.keys(objects).map(Number))+1
 if (packed.length) {
  let head='', body=''
  for (const number of packed) {
   head+=`${number} ${body.length} `
   body+=objects[number]+'\n'
  }
  append(size,stream(head+body,`/Type /ObjStm /N ${packed.length} /First ${head.length}`,true))
  const start=length, entries=Buffer.alloc((size+2)*7)
  entries.writeUInt16BE(65535,5)
  for (let n=1;n<size+2;n++) {
   const at=n*7, index=packed.indexOf(n)
   entries[at]=index>=0?2:1
   entries.writeUInt32BE(index>=0?size:n===size+1?start:offsets.get(n),at+1)
   entries.writeUInt16BE(index>=0?index:0,at+5)
  }
  append(size+1,stream(entries.toString('latin1'),`/Type /XRef /Size ${size+2} /Root 1 0 R /W [1 4 2]`,true))
  parts.push(latin(`startxref\n${start}\n%%EOF\n`))
 } else {
  const entries=['0000000000 65535 f \n']
  for (let n=1;n<size;n++) entries.push(`${String(offsets.get(n)).padStart(10,'0')} 00000 n \n`)
  parts.push(latin(`xref\n0 ${size}\n${entries.join('')}trailer\n<< /Size ${size} /Root 1 0 R ${trailer} >>\nstartxref\n${length}\n%%EOF\n`))
 }
 return Buffer.concat(parts)
}

const pageObjects=contents=>({
 1:'<< /Type /Catalog /Pages 2 0 R >>',
 2:'<< /Type /Pages /Count 1 /Kids [3 0 R] >>',
 3:'<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] /Contents 4 0 R >>',
 4:contents,
})

test('DOCX extracts paragraphs, tabs, entities, table cells and footnotes',()=>{
 const data=zip({
  'word/document.xml':'<w:document><w:body><w:p><w:r><w:t>北京 &amp; 上海</w:t><w:tab/><w:t>&#x1F642;</w:t><w:br/><w:t>next</w:t><w:instrText>HIDDEN</w:instrText></w:r></w:p><w:tbl><w:tr><w:tc><w:p><w:r><w:t>A</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>B</w:t></w:r></w:p></w:tc></w:tr></w:tbl></w:body></w:document>',
  'word/footnotes.xml':'<w:footnotes><w:footnote><w:p><w:r><w:t>Footnote</w:t></w:r></w:p></w:footnote></w:footnotes>',
 })
 assert.equal(readText('Sample.DOCX',data),'北京 & 上海\t🙂\nnext\nA\tB\n\nFootnote')
})

test('PPTX reads slides in numeric order and keeps spoken numbers in linked notes',()=>{
 const slide=text=>`<p:sld><a:p><a:r><a:t>${text}</a:t></a:r></a:p></p:sld>`
 const data=zip({
  'ppt/slides/slide10.xml':slide('Ten'),
  'ppt/slides/slide2.xml':slide('Two &amp; more'),
  'ppt/slides/_rels/slide2.xml.rels':'<Relationships><Relationship Target="../notesSlides/notesSlide7.xml"/></Relationships>',
  'ppt/notesSlides/notesSlide7.xml':'<p:notes><p:sp><p:nvSpPr><p:nvPr><p:ph type="sldNum"/></p:nvPr></p:nvSpPr><p:txBody><a:p><a:fld><a:t>2</a:t></a:fld></a:p></p:txBody></p:sp><p:sp><p:nvSpPr><p:nvPr><p:ph type="body"/></p:nvPr></p:nvSpPr><p:txBody><a:p><a:r><a:t>Release 2026</a:t></a:r></a:p></p:txBody></p:sp></p:notes>',
 })
 assert.equal(readText('slides.pptx',data),'--- slide 2 ---\nTwo & more\n[notes] Release 2026\n\n--- slide 10 ---\nTen')
})

test('XLSX reads shared rich text, inline text, numeric cells and skipped columns',()=>{
 const data=zip({
  'xl/workbook.xml':'<workbook><sheets><sheet name="Q1 &amp; Q2"/></sheets></workbook>',
  'xl/sharedStrings.xml':'<sst><si><r><t>华</t></r><rPh><t>ignored</t></rPh><r><t>东</t></r></si></sst>',
  'xl/worksheets/sheet1.xml':'<worksheet><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c><c r="C1" t="inlineStr"><is><t>A &lt; B</t></is></c><c r="E1"><v>42</v></c></row><row r="2"><c r="B2"><v>0</v></c></row></sheetData></worksheet>',
 })
 assert.equal(readText('table.xlsx',data),'--- sheet Q1 & Q2 ---\n华东\t\tA < B\t\t42\n\t0')
})

test('EPUB reads XHTML chapters and excludes markup, styles and scripts',()=>{
 const data=zip({
  mimetype:'application/epub+zip',
  'text/chapter10.xhtml':'<html><body><p>Last</p></body></html>',
  'text/chapter2.xhtml':'<html><head><title>Metadata</title></head><body><h1>Title</h1><p>One&nbsp;&amp; two<br/>下一行</p><style>hidden</style><script>ignored()</script></body></html>',
 })
 assert.equal(readText('book.epub',data),'Title\nOne & two\n下一行\n\nLast')
})

test('PDF reads a Flate content stream with TJ word spacing and Tj lines',()=>{
 const data=pdf(pageObjects(stream('BT /F1 12 Tf [(Hello) -240 (world)] TJ T* (Next) Tj ET','',true)))
 assert.equal(readText('text.pdf',data),'--- page 1 ---\nHello world\nNext')
})

test('PDF loads page and font dictionaries from ObjStm and decodes ToUnicode',()=>{
 const objects=pageObjects(stream('BT /F1 12 Tf [<0001> 10 <0002000300040005>] TJ ET'))
 objects[2]='<< /Type /Pages /Count 1 /Kids [3 0 R] /Resources << /Font << /F1 5 0 R >> >> >>'
 objects[5]='<< /Type /Font /Subtype /Type0 /Encoding /Identity-H /ToUnicode 6 0 R >>'
 objects[6]=stream(`begincmap
1 begincodespacerange
<0000> <FFFF>
endcodespacerange
1 beginbfchar
<0001> <4E2D>
endbfchar
2 beginbfrange
<0002> <0003> <4E00>
<0004> <0005> [<6587> <D83DDE42>]
endbfrange
endcmap`,'',true)
 assert.deepEqual(pdfPages(pdf(objects,{packed:[2,3,5]})),{pages:['中一丁文🙂'],garbled:false})
})

test('PDF marks a graphics-only page as no_text and an encrypted document as locked',()=>{
 const objects=pageObjects(stream('0 0 20 20 re f'))
 const scanned=pdf(objects)
 assert.deepEqual(pdfPages(scanned),{pages:[''],garbled:false})
 assert.throws(()=>readText('scan.pdf',scanned),{code:'no_text'})
 objects[5]='<< /Filter /Standard /V 1 /R 2 >>'
 assert.throws(()=>readText('locked.pdf',pdf(objects,{trailer:'/Encrypt 5 0 R'})),{code:'locked'})
})

test('plainText handles UTF-8, UTF-16 in both byte orders and GB18030',()=>{
 const value='中文 🙂\nSecond line', le=Buffer.from(value,'utf16le'), be=Buffer.from(le).swap16()
 assert.equal(plainText(Buffer.from(value)),value)
 assert.equal(plainText(Buffer.concat([Buffer.from([0xff,0xfe]),le])),value)
 assert.equal(plainText(Buffer.concat([Buffer.from([0xfe,0xff]),be])),value)
 assert.equal(plainText(Buffer.from('d6d0cec495328236','hex')),'中文𠀀')
})

test('plainText rejects binary content, including malformed or binary UTF-16',()=>{
 for (const hex of ['89504e470d0a1a0a0000000d','010203','fffe61000000','feff00']) {
  assert.throws(()=>plainText(Buffer.from(hex,'hex')),{code:'not_text'},hex)
 }
})

test('legacy compound .doc is old_office and a short plain-text .doc is readable',()=>{
 assert.throws(()=>readText('legacy.doc',Buffer.from('d0cf11e0a1b11ae1','hex')),{code:'old_office'})
 assert.equal(readText('short.doc',Buffer.from('Hi')),'Hi')
})

test('corrupt archives are unreadable, including an invalid local ZIP header',()=>{
 assert.throws(()=>readText('broken.docx',Buffer.from('PK\x03\x04')),{code:'unreadable'})
 const corrupt=zip({'word/document.xml':'<w:p><w:t>text</w:t></w:p>'})
 corrupt.writeUInt32LE(0,0)
 assert.throws(()=>readText('broken.docx',corrupt),{code:'unreadable'})
})

test('corrupt PDF headers and cyclic page trees fail as unreadable',()=>{
 assert.throws(()=>readText('broken.pdf',Buffer.from('bad PDF')),{code:'unreadable'})
 const cyclic=pdf({1:'<< /Type /Catalog /Pages 2 0 R >>',2:'<< /Type /Pages /Count 1 /Kids [2 0 R] >>'})
 assert.throws(()=>readText('broken.pdf',cyclic),{code:'unreadable'})
})
