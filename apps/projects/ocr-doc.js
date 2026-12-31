// macOS 离线识别：由 osascript 运行，用系统自带的 PDFKit 与 Vision。输出格式与 ocr-doc.ps1 相同。
ObjC.import('Foundation');ObjC.import('AppKit');ObjC.import('Quartz');ObjC.import('Vision')
function run(){
 var env=$.NSProcessInfo.processInfo.environment,get=function(k){return ObjC.unwrap(env.objectForKey(k))||''}
 var out=$.NSFileHandle.fileHandleWithStandardOutput
 var say=function(o){out.writeData($(JSON.stringify(o)+'\n').dataUsingEncoding($.NSUTF8StringEncoding))}
 var read=function(data){
  var ask=$.VNRecognizeTextRequest.alloc.init
  ask.recognitionLevel=0;ask.usesLanguageCorrection=true
  try{ask.recognitionLanguages=$(['zh-Hans','en-US'])}catch(e){}
  var work=$.VNImageRequestHandler.alloc.initWithDataOptions(data,$({}))
  if(!work.performRequestsError($([ask]),null))return ''
  var found=ask.results,lines=[]
  for(var i=0;i<found.count;i++){var best=found.objectAtIndex(i).topCandidates(1);if(best.count)lines.push(ObjC.unwrap(best.objectAtIndex(0).string))}
  return ObjC.unwrap($(lines.join('\n')).dataUsingEncoding($.NSUTF8StringEncoding).base64EncodedStringWithOptions(0))
 }
 var url=$.NSURL.fileURLWithPath(get('PHARNESS_DOC')),pages=get('PHARNESS_PAGES')
 if(!pages){say({page:1,text:read($.NSData.dataWithContentsOfURL(url))});return}
 var pdf=$.PDFDocument.alloc.initWithURL(url)
 pages.split(',').map(Number).forEach(function(n){
  if(n<1||n>pdf.pageCount)return
  try{
   var page=pdf.pageAtIndex(n-1),box=page.boundsForBox(0),k=Math.min(1900/box.size.width,2600/box.size.height)
   var image=page.thumbnailOfSizeForBox($.NSMakeSize(box.size.width*k,box.size.height*k),0)
   say({page:n,text:read(image.TIFFRepresentation)})
  }catch(e){say({page:n,text:''})}
 })
}
