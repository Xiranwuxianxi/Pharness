// 桌面帧与界面树轻量缓存：纯内存 LRU + TTL，任意输入操作后立即失效对应窗口。
// 目标：避免在同一静态画面上反复触发截屏/UIA 遍历，保持零外部依赖。
export const DEFAULT_CACHE_LIMITS={
  maxEntries:16,
  frameTtlMs:1500,
  treeTtlMs:2000,
}

function rectKey(rect){
  if(!rect||typeof rect!=='object')return ''
  return [rect.x,rect.y,rect.w,rect.h].map(n=>Number.isFinite(n)?Math.round(n):0).join(',')
}

export function createDesktopCache({
  maxEntries=DEFAULT_CACHE_LIMITS.maxEntries,
  frameTtlMs=DEFAULT_CACHE_LIMITS.frameTtlMs,
  treeTtlMs=DEFAULT_CACHE_LIMITS.treeTtlMs,
  now=()=>Date.now(),
}={}){
  const cap=Math.max(1,Math.floor(maxEntries))
  const frames=new Map()
  const trees=new Map()
  const stats={frameHits:0,frameMisses:0,treeHits:0,treeMisses:0,invalidations:0}

  const keyOf=windowId=>String(windowId??'')

  function touch(map,key,entry){
    map.delete(key)
    map.set(key,entry)
    while(map.size>cap){
      const oldest=map.keys().next().value
      map.delete(oldest)
    }
  }

  function read(map,key,ttl,rect){
    const k=keyOf(key)
    const entry=map.get(k)
    if(!entry)return null
    if(now()-entry.at>ttl){map.delete(k);return null}
    if(rect!==undefined&&entry.rect!==rectKey(rect)){map.delete(k);return null}
    touch(map,k,entry)
    return entry
  }

  return {
    getFrame(windowId,{rect}={}){
      const hit=read(frames,windowId,frameTtlMs,rect)
      if(hit){stats.frameHits++;return hit.value}
      stats.frameMisses++
      return null
    },
    setFrame(windowId,value,{rect}={}){
      const k=keyOf(windowId)
      if(!k||value==null)return
      touch(frames,k,{at:now(),rect:rectKey(rect),value})
    },
    getTree(windowId,{rect}={}){
      const hit=read(trees,windowId,treeTtlMs,rect)
      if(hit){stats.treeHits++;return hit.value}
      stats.treeMisses++
      return null
    },
    setTree(windowId,value,{rect}={}){
      const k=keyOf(windowId)
      if(!k||value==null)return
      touch(trees,k,{at:now(),rect:rectKey(rect),value})
    },
    invalidate(windowId){
      if(windowId==null){
        if(frames.size||trees.size)stats.invalidations++
        frames.clear();trees.clear()
        return
      }
      const k=keyOf(windowId)
      if(frames.delete(k)||trees.delete(k))stats.invalidations++
    },
    clear(){
      frames.clear();trees.clear()
      stats.frameHits=stats.frameMisses=stats.treeHits=stats.treeMisses=stats.invalidations=0
    },
    stats(){
      return {...stats,frames:frames.size,trees:trees.size}
    },
  }
}
