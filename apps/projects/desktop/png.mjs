import {deflateSync,inflateSync,crc32} from 'node:zlib'
import {randomBytes} from 'node:crypto'

// 纯 Node 的 PNG 编解码，只为截图涂黑服务：读 8 位非隔行的灰度/RGB/RGBA，写 8 位 RGBA。
const SIGNATURE=Buffer.from([0x89,0x50,0x4e,0x47,0x0d,0x0a,0x1a,0x0a])
const CHANNELS={0:1,2:3,4:2,6:4}
const MAX_PIXELS=100_000_000
const unsupported=()=>Object.assign(Error('截图格式不支持'),{code:'unsupported_png'})

// 只读文件头取宽高；不是 PNG 时按不支持处理。
export function pngSize(buffer){
 if(!Buffer.isBuffer(buffer)||buffer.length<33||!buffer.subarray(0,8).equals(SIGNATURE)||buffer.toString('latin1',12,16)!=='IHDR')throw unsupported()
 return {width:buffer.readUInt32BE(16),height:buffer.readUInt32BE(20)}
}

export function decodePng(buffer){
 const {width,height}=pngSize(buffer)
 const depth=buffer[24],type=buffer[25],channels=CHANNELS[type]
 // 位深、颜色类型、压缩、过滤、隔行：只接受最常见的组合，其余一律拒绝，不猜测。
 if(depth!==8||!channels||buffer[26]||buffer[27]||buffer[28]||!width||!height||width*height>MAX_PIXELS)throw unsupported()
 const parts=[]
 for(let at=8;at+12<=buffer.length;){
   const size=buffer.readUInt32BE(at),name=buffer.toString('latin1',at+4,at+8)
   if(at+12+size>buffer.length)throw unsupported()
   if(name==='IDAT')parts.push(buffer.subarray(at+8,at+8+size))
   // tRNS 会让部分像素透明，这里不解释它，按不支持处理。
   if(name==='tRNS')throw unsupported()
   if(name==='IEND')break
   at+=12+size
 }
 const stride=width*channels,expected=(stride+1)*height
 let raw
 try{raw=inflateSync(Buffer.concat(parts),{maxOutputLength:expected})}catch{throw unsupported()}
 if(raw.length!==expected)throw unsupported()
 // 逐行还原过滤器：a 为左侧字节，b 为上一行，c 为左上。
 let previous=Buffer.alloc(stride)
 const data=Buffer.alloc(width*height*4)
 for(let y=0,out=0;y<height;y++){
   const start=y*(stride+1),filter=raw[start],line=raw.subarray(start+1,start+1+stride)
   if(filter>4)throw unsupported()
   if(filter)for(let i=0;i<stride;i++){
     const a=i>=channels?line[i-channels]:0,b=previous[i],c=i>=channels?previous[i-channels]:0
     let add
     if(filter===1)add=a
     else if(filter===2)add=b
     else if(filter===3)add=(a+b)>>1
     else{
       const p=a+b-c,pa=Math.abs(p-a),pb=Math.abs(p-b),pc=Math.abs(p-c)
       add=pa<=pb&&pa<=pc?a:pb<=pc?b:c
     }
     line[i]=line[i]+add
   }
   for(let i=0;i<stride;i+=channels,out+=4){
     const gray=channels<3
     data[out]=line[i]
     data[out+1]=gray?line[i]:line[i+1]
     data[out+2]=gray?line[i]:line[i+2]
     data[out+3]=channels===4?line[i+3]:channels===2?line[i+1]:255
   }
   previous=line
 }
 return {width,height,data}
}

function chunk(name,body){
 const out=Buffer.alloc(body.length+12)
 out.writeUInt32BE(body.length,0)
 out.write(name,4,'latin1')
 body.copy(out,8)
 out.writeUInt32BE(crc32(out.subarray(4,body.length+8)),body.length+8)
 return out
}

// 只写 IHDR/IDAT/IEND，原文件里的文本等附加信息不会带入。
export function encodePng({width,height,data}){
 const stride=width*4
 if(!width||!height||data.length!==stride*height)throw unsupported()
 const header=Buffer.alloc(13)
 header.writeUInt32BE(width,0)
 header.writeUInt32BE(height,4)
 header[8]=8;header[9]=6
 const raw=Buffer.alloc((stride+1)*height)
 for(let y=0;y<height;y++)data.copy(raw,y*(stride+1)+1,y*stride,(y+1)*stride)
 return Buffer.concat([SIGNATURE,chunk('IHDR',header),chunk('IDAT',deflateSync(raw,{level:6})),chunk('IEND',Buffer.alloc(0))])
}

// 不可逆涂黑：先用随机字节覆写原像素，再整块写成不透明纯黑。不做马赛克或模糊。
export function redactRects(buffer,rects){
 const image=decodePng(buffer),{width,height,data}=image
 let redactions=0
 for(const rect of rects){
   const left=Math.max(0,Math.floor(rect.x)),top=Math.max(0,Math.floor(rect.y))
   const right=Math.min(width,Math.ceil(rect.x+rect.w)),bottom=Math.min(height,Math.ceil(rect.y+rect.h))
   const w=right-left,h=bottom-top
   if(!(w>0&&h>0))continue
   const noise=randomBytes(w*h*4)
   for(let y=0;y<h;y++)noise.copy(data,((top+y)*width+left)*4,y*w*4,(y+1)*w*4)
   noise.fill(0)
   for(let i=3;i<noise.length;i+=4)noise[i]=255
   for(let y=0;y<h;y++)noise.copy(data,((top+y)*width+left)*4,y*w*4,(y+1)*w*4)
   redactions++
 }
 return {png:encodePng(image),redactions}
}
