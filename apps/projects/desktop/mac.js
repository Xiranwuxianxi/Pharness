'use strict';

// Pharness macOS JXA desktop bridge (executed via: osascript -l JavaScript mac.js <json>)
// Uses application-level background input only (Accessibility actions/attributes + CGEventPostToPid).
// Conservative ES5/JXA syntax so both macOS osascript and `node --check` accept it.

function makeErr(code, message) {
  var err = new Error(message);
  err.pharnessCode = code;
  return err;
}

function safeStr(v, maxLen) {
  if (v === null || v === undefined) return '';
  var s = String(v);
  if (maxLen && s.length > maxLen) return s.slice(0, maxLen);
  return s;
}

function safeNum(v, fallback) {
  var n = Number(v);
  return isFinite(n) ? n : (fallback === undefined ? 0 : fallback);
}

function importFramework(name) {
  try {
    ObjC.import(name);
    return true;
  } catch (e) {
    return false;
  }
}

function hasAccessibility() {
  if (importFramework('ApplicationServices')) {
    try {
      if (typeof $.AXIsProcessTrusted === 'function') {
        return Boolean($.AXIsProcessTrusted());
      }
    } catch (e) {}
  }
  try {
    var se = Application('System Events');
    se.applicationProcesses();
    return true;
  } catch (e) {
    return false;
  }
}

function hasScreenRecording() {
  if (importFramework('CoreGraphics')) {
    try {
      if (typeof $.CGPreflightScreenCaptureAccess === 'function') {
        return Boolean($.CGPreflightScreenCaptureAccess());
      }
    } catch (e) {}
  }
  return false;
}

function isScreenLocked() {
  if (importFramework('CoreGraphics')) {
    try {
      if (typeof $.CGSessionCopyCurrentDictionary === 'function') {
        var dict = $.CGSessionCopyCurrentDictionary();
        if (dict) {
          var info = ObjC.deepUnwrap(dict);
          if (info && info.CGSSessionScreenIsLocked) return true;
        }
      }
    } catch (e) {}
  }
  return false;
}

function isPidEventSupported() {
  if (!importFramework('CoreGraphics')) return false;
  try {
    return typeof $.CGEventPostToPid === 'function';
  } catch (e) {
    return false;
  }
}

function isScrollSupported() {
  if (!isPidEventSupported()) return false;
  try {
    return typeof $.CGEventCreateScrollWheelEvent2 === 'function';
  } catch (e) {
    return false;
  }
}

function ensureControlReady() {
  if (isScreenLocked()) {
    throw makeErr('secure_desktop', '当前无法操作系统安全桌面（屏幕已锁定）');
  }
  if (!hasAccessibility()) {
    throw makeErr(
      'permission',
      '缺少辅助功能权限，请在 系统设置 → 隐私与安全性 → 辅助功能 中允许 Pharness（或运行 osascript 的终端）'
    );
  }
}

function getFrontmostPid(se) {
  try {
    var front = se.applicationProcesses.whose({ frontmost: true });
    if (front && front.length > 0) {
      return Number(front[0].unixId());
    }
  } catch (e) {}
  return null;
}

function getCGWindowsRaw() {
  if (!importFramework('CoreGraphics')) {
    throw makeErr('unsupported', '无法加载 macOS CoreGraphics 框架');
  }
  var optOnScreen = $.kCGWindowListOptionOnScreenOnly !== undefined ? $.kCGWindowListOptionOnScreenOnly : 1;
  var optNoDesktop = $.kCGWindowListExcludeDesktopElements !== undefined ? $.kCGWindowListExcludeDesktopElements : 16;
  var nullWinId = $.kCGNullWindowID !== undefined ? $.kCGNullWindowID : 0;
  var cfList = $.CGWindowListCopyWindowInfo(optOnScreen | optNoDesktop, nullWinId);
  if (!cfList) return [];
  var list = ObjC.deepUnwrap(cfList);
  return Array.isArray(list) ? list : [];
}

function getProcessWindowTitles(se, pid, cache) {
  var key = String(pid);
  if (Object.prototype.hasOwnProperty.call(cache, key)) return cache[key];
  var titles = [];
  try {
    var procs = se.applicationProcesses.whose({ unixId: pid });
    if (procs && procs.length > 0) {
      var wins = procs[0].windows();
      for (var i = 0; i < wins.length; i++) {
        var name = '';
        var pos = [0, 0];
        var sz = [0, 0];
        try { name = safeStr(wins[i].name(), 300).trim(); } catch (e) {}
        try { pos = wins[i].position(); } catch (e) {}
        try { sz = wins[i].size(); } catch (e) {}
        titles.push({
          name: name,
          x: safeNum(pos && pos[0], 0),
          y: safeNum(pos && pos[1], 0),
          w: safeNum(sz && sz[0], 0),
          h: safeNum(sz && sz[1], 0),
          used: false
        });
      }
    }
  } catch (e) {}
  cache[key] = titles;
  return titles;
}

function matchFallbackTitle(entries, x, y, w, h) {
  var best = null;
  var bestDist = Infinity;
  for (var i = 0; i < entries.length; i++) {
    var item = entries[i];
    if (item.used || !item.name) continue;
    var dist = Math.abs(item.x - x) + Math.abs(item.y - y) + Math.abs(item.w - w) + Math.abs(item.h - h);
    if (dist < bestDist) {
      bestDist = dist;
      best = item;
    }
  }
  if (best) {
    best.used = true;
    return best.name;
  }
  return '';
}

function opStatus() {
  var acc = hasAccessibility();
  var scr = hasScreenRecording();
  var locked = isScreenLocked();
  var pidOk = isPidEventSupported();
  var scrollOk = isScrollSupported();
  return {
    accessibility: acc,
    screenRecording: scr,
    secureDesktop: locked,
    pidEventSupported: pidOk,
    scrollSupported: scrollOk
  };
}

function opListWindows() {
  var raw = getCGWindowsRaw();
  var se = Application('System Events');
  var acc = hasAccessibility();
  var frontPid = acc ? getFrontmostPid(se) : null;
  var titleCache = {};
  var windows = [];
  var activeAssigned = false;

  for (var i = 0; i < raw.length && windows.length < 100; i++) {
    var w = raw[i];
    if (!w) continue;
    var layer = safeNum(w.kCGWindowLayer, -1);
    if (layer !== 0) continue;
    if (w.kCGWindowIsOnscreen === false || w.kCGWindowIsOnscreen === 0) continue;

    var bounds = w.kCGWindowBounds || {};
    var x = Math.round(safeNum(bounds.X, 0));
    var y = Math.round(safeNum(bounds.Y, 0));
    var width = Math.round(safeNum(bounds.Width, 0));
    var height = Math.round(safeNum(bounds.Height, 0));
    if (width <= 0 || height <= 0) continue;

    var id = Math.round(safeNum(w.kCGWindowNumber, 0));
    if (id <= 0) continue;

    var pid = Math.round(safeNum(w.kCGWindowOwnerPID, 0));
    var app = safeStr(w.kCGWindowOwnerName, 200).trim();
    var title = safeStr(w.kCGWindowName, 300).trim();

    if (!title && acc && pid > 0) {
      var entries = getProcessWindowTitles(se, pid, titleCache);
      title = matchFallbackTitle(entries, x, y, width, height);
    }
    if (!title) continue;

    var isActive = false;
    if (!activeAssigned && frontPid !== null && pid === frontPid) {
      isActive = true;
      activeAssigned = true;
    }

    windows.push({
      id: id,
      title: title,
      app: app,
      pid: pid,
      x: x,
      y: y,
      w: width,
      h: height,
      active: isActive
    });
  }

  return { windows: windows };
}

function findCGWindow(windowId) {
  var targetId = Number(windowId);
  var raw = getCGWindowsRaw();
  for (var i = 0; i < raw.length; i++) {
    var w = raw[i];
    if (!w) continue;
    if (Number(w.kCGWindowNumber) === targetId) {
      var bounds = w.kCGWindowBounds || {};
      return {
        id: targetId,
        pid: Math.round(safeNum(w.kCGWindowOwnerPID, 0)),
        app: safeStr(w.kCGWindowOwnerName, 200).trim(),
        title: safeStr(w.kCGWindowName, 300).trim(),
        x: Math.round(safeNum(bounds.X, 0)),
        y: Math.round(safeNum(bounds.Y, 0)),
        w: Math.round(safeNum(bounds.Width, 0)),
        h: Math.round(safeNum(bounds.Height, 0))
      };
    }
  }
  return null;
}

function opWindowInfo(req) {
  var info = findCGWindow(req.windowId);
  if (!info) {
    throw makeErr('stale_ref', '找不到指定窗口，窗口可能已关闭');
  }
  info.screenRecording = hasScreenRecording();
  return info;
}

function resolveProcessAndWindow(se, windowId) {
  var info = findCGWindow(windowId);
  if (!info) {
    throw makeErr('stale_ref', '找不到指定窗口，窗口可能已关闭');
  }
  var procs = null;
  try {
    procs = se.applicationProcesses.whose({ unixId: info.pid });
  } catch (e) {
    throw makeErr('permission', '无法访问目标应用进程，请检查辅助功能权限');
  }
  if (!procs || procs.length === 0) {
    throw makeErr('stale_ref', '找不到目标窗口对应的应用进程');
  }
  var proc = procs[0];
  var wins = [];
  try {
    wins = proc.windows();
  } catch (e) {
    throw makeErr('permission', '无法读取应用窗口列表，请检查辅助功能权限');
  }
  if (!wins || wins.length === 0) {
    throw makeErr('stale_ref', '目标应用当前没有可访问的窗口');
  }

  var bestWin = null;
  var bestScore = Infinity;
  for (var i = 0; i < wins.length; i++) {
    var candidate = wins[i];
    var wName = '';
    var pos = [0, 0];
    var sz = [0, 0];
    try { wName = safeStr(candidate.name(), 300).trim(); } catch (e) {}
    try { pos = candidate.position(); } catch (e) {}
    try { sz = candidate.size(); } catch (e) {}
    var dist =
      Math.abs(safeNum(pos && pos[0], 0) - info.x) +
      Math.abs(safeNum(pos && pos[1], 0) - info.y) +
      Math.abs(safeNum(sz && sz[0], 0) - info.w) +
      Math.abs(safeNum(sz && sz[1], 0) - info.h);
    var namePenalty = info.title && wName !== info.title ? 10000 : 0;
    var score = dist + namePenalty;
    if (score < bestScore) {
      bestScore = score;
      bestWin = candidate;
    }
  }

  return { proc: proc, win: bestWin || wins[0], info: info };
}

function readElementRole(el) {
  var role = '';
  var subrole = '';
  try { role = safeStr(el.role(), 120); } catch (e) {}
  try { subrole = safeStr(el.subrole(), 120); } catch (e) {}
  return {
    role: role,
    subrole: subrole,
    isPassword: role === 'AXSecureTextField' || subrole === 'AXSecureTextField'
  };
}

function isElementOrAncestorPassword(el) {
  var cur = el;
  for (var depth = 0; cur && depth < 5; depth++) {
    var r = readElementRole(cur);
    if (r.isPassword) return true;
    try {
      var parentAttr = cur.attributes.byName('AXParent');
      cur = parentAttr ? parentAttr.value() : null;
    } catch (e) {
      break;
    }
  }
  return false;
}

function isProcessFocusedPassword(proc) {
  try {
    var focusedAttr = proc.attributes.byName('AXFocusedUIElement');
    var el = focusedAttr ? focusedAttr.value() : null;
    if (!el) return false;
    return isElementOrAncestorPassword(el);
  } catch (e) {
    return false;
  }
}

function readElementInfo(el, ref, parentRef, fallbackName) {
  var r = readElementRole(el);
  var name = '';
  try { name = safeStr(el.title(), 200).trim(); } catch (e) {}
  if (!name) {
    try { name = safeStr(el.name(), 200).trim(); } catch (e) {}
  }
  if (!name) {
    try { name = safeStr(el.description(), 200).trim(); } catch (e) {}
  }
  if (!name && fallbackName) name = fallbackName;

  var value = '';
  if (!r.isPassword) {
    try {
      var rawVal = el.value();
      if (typeof rawVal === 'string' || typeof rawVal === 'number' || typeof rawVal === 'boolean') {
        value = safeStr(rawVal, 500);
      }
    } catch (e) {}
  }

  var enabled = true;
  try {
    var en = el.enabled();
    if (typeof en === 'boolean') enabled = en;
  } catch (e) {}

  var x = 0;
  var y = 0;
  var w = 0;
  var h = 0;
  try {
    var pos = el.position();
    if (pos && pos.length >= 2) {
      x = Math.round(safeNum(pos[0], 0));
      y = Math.round(safeNum(pos[1], 0));
    }
  } catch (e) {}
  try {
    var sz = el.size();
    if (sz && sz.length >= 2) {
      w = Math.round(safeNum(sz[0], 0));
      h = Math.round(safeNum(sz[1], 0));
    }
  } catch (e) {}

  return {
    ref: ref,
    parent: parentRef,
    role: r.role || 'AXUnknown',
    name: name,
    value: r.isPassword ? '' : value,
    password: r.isPassword,
    enabled: enabled,
    x: x,
    y: y,
    w: w,
    h: h
  };
}

// expect 协议（与 desktop.mjs / Linux 一致）：
// - 请求里没有 expect 字段：不核对。
// - expect 为 null：没有确认过任何控件，不得对具体控件执行动作。
// - expect 为 {role, name}：必须与界面树同一套 role/name 格式一致；某一项为 null 表示该项不核对。
var STALE_MESSAGE = '界面可能已变化，目标控件与读取界面树时不一致，请重新读取界面树后再操作';
var UNVERIFIED_POINT = '无法通过辅助功能接口核对坐标处的控件，界面可能已变化，请重新读取界面树后再点击';

function hasExpect(req) {
  return Boolean(req) && Object.prototype.hasOwnProperty.call(req, 'expect');
}

function matchesExpect(info, expect) {
  if (expect === undefined) return true;
  if (expect === null || typeof expect !== 'object') return false;
  var role = expect.role;
  var name = expect.name;
  if (role !== null && role !== undefined && String((info && info.role) || '') !== String(role)) return false;
  if (name !== null && name !== undefined && String((info && info.name) || '') !== String(name)) return false;
  return true;
}

function identityOf(el, fallbackName) {
  var info = readElementInfo(el, '', null, fallbackName || '');
  return {
    role: safeStr(info.role, 120) || 'AXUnknown',
    name: safeStr(info.name, 200)
  };
}

function stale() {
  throw makeErr('stale_ref', STALE_MESSAGE);
}

function checkTargetExpect(req, el, fallbackName) {
  if (!hasExpect(req)) return;
  if (!matchesExpect(identityOf(el, fallbackName), req.expect)) stale();
}

// 与 desktop.mjs 的 hitAt 相同：可用、未隐藏、包含该点的最小控件；面积相同取树中靠后的。
function hitAtNodes(nodes, x, y) {
  var best = null;
  var area = Infinity;
  if (!nodes) return null;
  for (var i = 0; i < nodes.length; i++) {
    var e = nodes[i];
    if (!e || e.enabled === false || e.visible === false) continue;
    if (!(e.w > 0 && e.h > 0)) continue;
    if (!(x >= e.x && y >= e.y && x < e.x + e.w && y < e.y + e.h)) continue;
    var a = e.w * e.h;
    if (a <= area) {
      area = a;
      best = e;
    }
  }
  return best;
}

function fallbackAllowed(req, info) {
  if (!hasExpect(req) || req.expect === null || typeof req.expect !== 'object') return true;
  var role = req.expect.role;
  var name = req.expect.name;
  var title = String((info && (info.title || info.app)) || '');
  var roleOk = role === null || role === undefined || role === 'AXWindow' || role === 'window';
  var nameOk = name === null || name === undefined || String(name) === title;
  return roleOk && nameOk;
}

function checkPointExpect(req, se, info) {
  if (!hasExpect(req)) return;
  var tree = null;
  try {
    var resolved = resolveProcessAndWindow(se, req.windowId);
    var maxDepth = Math.max(1, Math.min(20, Math.round(safeNum(req.maxDepth, 6))));
    var maxNodes = Math.max(1, Math.min(500, Math.round(safeNum(req.maxNodes, 200))));
    tree = walkTree(resolved.win, resolved.info, maxDepth, maxNodes, null);
  } catch (e) {
    if (e && (e.pharnessCode === 'secure_desktop' || e.pharnessCode === 'permission')) throw e;
    if (!fallbackAllowed(req, info)) throw makeErr('stale_ref', UNVERIFIED_POINT);
    return;
  }
  var hit = hitAtNodes(tree.nodes, req.x, req.y);
  if (req.expect === null || typeof req.expect !== 'object') {
    // 没有确认过控件时，只允许点在窗口本身，不能落到具体控件上。
    if (hit && hit.parent !== null && hit.parent !== undefined) stale();
    return;
  }
  if (!hit || !matchesExpect(hit, req.expect)) stale();
}

function walkTree(win, info, maxDepth, maxNodes, targetIndex) {
  var nodes = [];
  var foundEl = null;
  var count = 0;
  var deadline = Date.now() + 7000;

  function visit(el, parentRef, depth, fallbackName) {
    if (count >= maxNodes) return;
    if (Date.now() > deadline) return;

    var myIdx = count;
    var myRef = String(myIdx);
    count++;

    if (targetIndex !== null) {
      if (myIdx === targetIndex) {
        foundEl = el;
        return;
      }
    } else {
      nodes.push(readElementInfo(el, myRef, parentRef, fallbackName));
    }

    if (depth >= maxDepth) return;

    var children = null;
    try {
      children = el.uiElements();
    } catch (e) {
      children = null;
    }
    if (!children || !children.length) return;

    for (var i = 0; i < children.length; i++) {
      if (count >= maxNodes || foundEl !== null || Date.now() > deadline) break;
      visit(children[i], myRef, depth + 1, '');
    }
  }

  visit(win, null, 0, info.title || info.app);
  return { nodes: nodes, element: foundEl };
}

function opGetTree(req) {
  ensureControlReady();
  var se = Application('System Events');
  var resolved = resolveProcessAndWindow(se, req.windowId);
  var maxDepth = Math.max(1, Math.min(20, Math.round(safeNum(req.maxDepth, 6))));
  var maxNodes = Math.max(1, Math.min(500, Math.round(safeNum(req.maxNodes, 200))));
  var out = walkTree(resolved.win, resolved.info, maxDepth, maxNodes, null);
  return { nodes: out.nodes };
}

function opFocus(req) {
  ensureControlReady();
  var info = findCGWindow(req.windowId);
  if (!info) {
    throw makeErr('stale_ref', '找不到指定窗口，窗口可能已关闭');
  }
  return { ok: true };
}

function makeCGPoint(px, py) {
  try {
    if (typeof $.CGPointMake === 'function') return $.CGPointMake(px, py);
  } catch (e) {}
  return { x: px, y: py };
}

function postMouseClickToPid(pid, x, y) {
  if (!isPidEventSupported() || typeof $.CGEventCreateMouseEvent !== 'function') {
    throw makeErr('background_unsupported', '当前 macOS 环境不支持进程级后台鼠标事件');
  }
  var px = Math.round(safeNum(x, 0));
  var py = Math.round(safeNum(y, 0));
  try {
    var pt = makeCGPoint(px, py);
    var evDown = $.kCGEventLeftMouseDown !== undefined ? $.kCGEventLeftMouseDown : 1;
    var evUp = $.kCGEventLeftMouseUp !== undefined ? $.kCGEventLeftMouseUp : 2;
    var btnLeft = $.kCGMouseButtonLeft !== undefined ? $.kCGMouseButtonLeft : 0;
    var down = $.CGEventCreateMouseEvent(null, evDown, pt, btnLeft);
    var up = $.CGEventCreateMouseEvent(null, evUp, pt, btnLeft);
    if (!down || !up) {
      throw makeErr('background_unsupported', '无法创建进程级后台鼠标事件');
    }
    $.CGEventPostToPid(pid, down);
    delay(0.02);
    $.CGEventPostToPid(pid, up);
  } catch (e) {
    if (e && e.pharnessCode) throw e;
    throw makeErr('background_unsupported', '向目标进程发送后台鼠标点击事件失败');
  }
}

function opClick(req) {
  ensureControlReady();
  var se = Application('System Events');
  var info = findCGWindow(req.windowId);
  if (!info) {
    throw makeErr('stale_ref', '找不到指定窗口，窗口可能已关闭');
  }

  if (req.ref !== undefined && req.ref !== null && req.ref !== '') {
    var targetIdx = Number(req.ref);
    if (!isFinite(targetIdx) || targetIdx < 0) {
      throw makeErr('invalid_args', '元素 ref 格式无效');
    }
    var resolved = resolveProcessAndWindow(se, req.windowId);
    var maxDepth = Math.max(1, Math.min(20, Math.round(safeNum(req.maxDepth, 6))));
    var maxNodes = Math.max(1, Math.min(500, Math.round(safeNum(req.maxNodes, 200))));
    var found = walkTree(resolved.win, resolved.info, maxDepth, maxNodes, targetIdx);
    if (!found.element) {
      throw makeErr('stale_ref', '找不到指定的界面元素，界面可能已变化，请重新获取界面树');
    }
    var el = found.element;
    checkTargetExpect(req, el, targetIdx === 0 ? (resolved.info.title || resolved.info.app) : '');
    try {
      el.actions.byName('AXPress').perform();
      return { ok: true, via: 'ax' };
    } catch (e) {}
    try {
      el.actions.byName('AXConfirm').perform();
      return { ok: true, via: 'ax' };
    } catch (e) {}

    var pos = null;
    var sz = null;
    try { pos = el.position(); } catch (e) {}
    try { sz = el.size(); } catch (e) {}
    if (pos && pos.length >= 2 && sz && sz.length >= 2 && safeNum(sz[0], 0) > 0 && safeNum(sz[1], 0) > 0) {
      var cx = Math.round(safeNum(pos[0], 0) + safeNum(sz[0], 0) / 2);
      var cy = Math.round(safeNum(pos[1], 0) + safeNum(sz[1], 0) / 2);
      postMouseClickToPid(info.pid, cx, cy);
      return { ok: true, via: 'pid' };
    }
    throw makeErr('background_unsupported', '目标元素不支持辅助功能点击且缺少有效坐标');
  }

  checkPointExpect(req, se, info);
  postMouseClickToPid(info.pid, req.x, req.y);
  return { ok: true, via: 'pid' };
}

var MAC_KEY_CODES = {
  a: 0, s: 1, d: 2, f: 3, h: 4, g: 5, z: 6, x: 7, c: 8, v: 9, b: 11,
  q: 12, w: 13, e: 14, r: 15, y: 16, t: 17,
  '1': 18, '2': 19, '3': 20, '4': 21, '6': 22, '5': 23,
  '9': 25, '7': 26, '8': 28, '0': 29,
  o: 31, u: 32, i: 34, p: 35, l: 37, j: 38, k: 40, n: 45, m: 46,
  enter: 36,
  tab: 48,
  space: 49,
  backspace: 51,
  esc: 53,
  delete: 117,
  left: 123,
  right: 124,
  down: 125,
  up: 126,
  home: 115,
  end: 119,
  pageup: 116,
  pagedown: 121,
  f1: 122,
  f2: 120,
  f3: 99,
  f4: 118,
  f5: 96,
  f6: 97,
  f7: 98,
  f8: 100,
  f9: 101,
  f10: 109,
  f11: 103,
  f12: 111
};

function computeModifierFlags(mods) {
  var maskShift = $.kCGEventFlagMaskShift !== undefined ? $.kCGEventFlagMaskShift : 0x00020000;
  var maskCtrl = $.kCGEventFlagMaskControl !== undefined ? $.kCGEventFlagMaskControl : 0x00040000;
  var maskAlt = $.kCGEventFlagMaskAlternate !== undefined ? $.kCGEventFlagMaskAlternate : 0x00080000;
  var maskCmd = $.kCGEventFlagMaskCommand !== undefined ? $.kCGEventFlagMaskCommand : 0x00100000;
  var flags = 0;
  for (var i = 0; i < mods.length; i++) {
    var m = mods[i];
    if (m === 'shift') flags |= maskShift;
    else if (m === 'ctrl') flags |= maskCtrl;
    else if (m === 'alt') flags |= maskAlt;
    else if (m === 'cmd' || m === 'meta' || m === 'super' || m === 'win') flags |= maskCmd;
  }
  return flags;
}

function postKeyEventToPid(pid, vkCode, flags) {
  if (!isPidEventSupported() || typeof $.CGEventCreateKeyboardEvent !== 'function') {
    throw makeErr('background_unsupported', '当前 macOS 环境不支持进程级后台键盘事件');
  }
  try {
    var down = $.CGEventCreateKeyboardEvent(null, vkCode, true);
    var up = $.CGEventCreateKeyboardEvent(null, vkCode, false);
    if (!down || !up) {
      throw makeErr('background_unsupported', '无法创建进程级后台键盘事件');
    }
    if (flags && typeof $.CGEventSetFlags === 'function') {
      $.CGEventSetFlags(down, flags);
      $.CGEventSetFlags(up, flags);
    }
    $.CGEventPostToPid(pid, down);
    delay(0.01);
    $.CGEventPostToPid(pid, up);
  } catch (e) {
    if (e && e.pharnessCode) throw e;
    throw makeErr('background_unsupported', '向目标进程发送后台键盘事件失败');
  }
}

function postUnicodeChunkToPid(pid, chunk) {
  if (!importFramework('Foundation')) {
    throw makeErr('background_unsupported', '无法加载 Foundation 框架以编码 Unicode 文本');
  }
  if (!isPidEventSupported() || typeof $.CGEventCreateKeyboardEvent !== 'function' ||
      typeof $.CGEventKeyboardSetUnicodeString !== 'function') {
    throw makeErr('background_unsupported', '当前 macOS JXA 环境不支持后台 Unicode 键盘事件，请改用带元素 ref 的输入');
  }
  var utf16Le = $.NSUTF16LittleEndianStringEncoding !== undefined ? $.NSUTF16LittleEndianStringEncoding : 0x94000100;
  try {
    var nsStr = $(chunk);
    var data = nsStr.dataUsingEncoding(utf16Le);
    if (!data) {
      throw makeErr('background_unsupported', '无法编码目标文本为 UTF-16');
    }
    var bytesPtr = data.bytes;
    var down = $.CGEventCreateKeyboardEvent(null, 0, true);
    var up = $.CGEventCreateKeyboardEvent(null, 0, false);
    if (!down || !up) {
      throw makeErr('background_unsupported', '无法创建后台 Unicode 键盘事件');
    }
    $.CGEventKeyboardSetUnicodeString(down, chunk.length, bytesPtr);
    $.CGEventKeyboardSetUnicodeString(up, chunk.length, bytesPtr);
    $.CGEventPostToPid(pid, down);
    delay(0.008);
    $.CGEventPostToPid(pid, up);
  } catch (e) {
    if (e && e.pharnessCode) throw e;
    throw makeErr('background_unsupported', '目标窗口不支持后台 Unicode 键盘事件注入，请改用带元素 ref 的输入');
  }
}

function postUnicodeTextToPid(pid, text) {
  var normalized = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  var idx = 0;
  while (idx < normalized.length) {
    var ch = normalized.charAt(idx);
    if (ch === '\n') {
      postKeyEventToPid(pid, 36, 0);
      idx++;
      continue;
    }
    if (ch === '\t') {
      postKeyEventToPid(pid, 48, 0);
      idx++;
      continue;
    }
    var end = idx;
    while (end < normalized.length && (end - idx) < 16) {
      var c = normalized.charAt(end);
      if (c === '\n' || c === '\t') break;
      end++;
    }
    // 避免在 UTF-16 高代理项处截断代理对
    if (end > idx && end < normalized.length) {
      var lastCode = normalized.charCodeAt(end - 1);
      if (lastCode >= 0xD800 && lastCode <= 0xDBFF) {
        if (end - idx > 1) {
          end--;
        } else {
          end++;
        }
      }
    }
    postUnicodeChunkToPid(pid, normalized.slice(idx, end));
    idx = end;
  }
}

function opType(req) {
  ensureControlReady();
  var se = Application('System Events');
  var resolved = resolveProcessAndWindow(se, req.windowId);
  var text = String(req.text || '');

  if (req.ref !== undefined && req.ref !== null && req.ref !== '') {
    var targetIdx = Number(req.ref);
    if (!isFinite(targetIdx) || targetIdx < 0) {
      throw makeErr('invalid_args', '元素 ref 格式无效');
    }
    var maxDepth = Math.max(1, Math.min(20, Math.round(safeNum(req.maxDepth, 6))));
    var maxNodes = Math.max(1, Math.min(500, Math.round(safeNum(req.maxNodes, 200))));
    var found = walkTree(resolved.win, resolved.info, maxDepth, maxNodes, targetIdx);
    if (!found.element) {
      throw makeErr('stale_ref', '找不到指定的界面元素，界面可能已变化，请重新获取界面树');
    }
    var el = found.element;
    checkTargetExpect(req, el, targetIdx === 0 ? (resolved.info.title || resolved.info.app) : '');
    if (isElementOrAncestorPassword(el)) {
      throw makeErr('password_field', '禁止向密码框输入内容');
    }
    try {
      el.value = text;
      return { ok: true, via: 'ax' };
    } catch (e) {}
    try {
      el.attributes.byName('AXValue').value = text;
      return { ok: true, via: 'ax' };
    } catch (e) {}
    throw makeErr('background_unsupported', '目标元素不支持通过辅助功能直接写入文本');
  }

  if (hasExpect(req)) {
    if (req.expect === null || typeof req.expect !== 'object') stale();
    var focused = null;
    try {
      var focusedAttr = resolved.proc.attributes.byName('AXFocusedUIElement');
      focused = focusedAttr ? focusedAttr.value() : null;
    } catch (e) {
      focused = null;
    }
    if (!focused) throw makeErr('stale_ref', UNVERIFIED_POINT);
    checkTargetExpect(req, focused, '');
  }

  if (isProcessFocusedPassword(resolved.proc)) {
    throw makeErr('password_field', '目标窗口当前焦点位于密码框，已阻止输入');
  }

  postUnicodeTextToPid(resolved.info.pid, text);
  return { ok: true, via: 'pid' };
}

function opKey(req) {
  ensureControlReady();
  var se = Application('System Events');
  var resolved = resolveProcessAndWindow(se, req.windowId);
  var key = String(req.key || '').toLowerCase();
  var mods = Array.isArray(req.modifiers) ? req.modifiers : [];

  var allowInPassword =
    (key === 'esc' && mods.length === 0) ||
    (key === 'tab' && (mods.length === 0 || (mods.length === 1 && mods[0] === 'shift')));

  if (!allowInPassword && isProcessFocusedPassword(resolved.proc)) {
    throw makeErr('password_field', '目标窗口当前焦点位于密码框，已阻止按键输入');
  }

  if (!Object.prototype.hasOwnProperty.call(MAC_KEY_CODES, key)) {
    throw makeErr('invalid_args', '当前 macOS 适配器不支持按键：' + key);
  }
  var vkCode = MAC_KEY_CODES[key];
  var flags = computeModifierFlags(mods);
  postKeyEventToPid(resolved.info.pid, vkCode, flags);
  return { ok: true, via: 'pid' };
}

function opScroll(req) {
  ensureControlReady();
  var info = findCGWindow(req.windowId);
  if (!info) {
    throw makeErr('stale_ref', '找不到指定窗口，窗口可能已关闭');
  }
  if (!isScrollSupported()) {
    throw makeErr('unsupported', '当前 macOS 环境不支持进程级后台滚轮事件');
  }

  var amount = Math.max(1, Math.min(100, Math.round(safeNum(req.amount, 3))));
  var dir = String(req.direction || '').toLowerCase();
  var wheel1 = 0;
  var wheel2 = 0;
  if (dir === 'up') wheel1 = amount;
  else if (dir === 'down') wheel1 = -amount;
  else if (dir === 'left') wheel2 = amount;
  else if (dir === 'right') wheel2 = -amount;
  else throw makeErr('invalid_args', '无效的滚动方向');

  var wheelCount = wheel2 !== 0 ? 2 : 1;
  var unitLine = $.kCGScrollEventUnitLine !== undefined ? $.kCGScrollEventUnitLine : 1;
  try {
    var ev = $.CGEventCreateScrollWheelEvent2(null, unitLine, wheelCount, wheel1, wheel2, 0);
    if (!ev) {
      throw makeErr('unsupported', '无法创建进程级后台滚轮事件');
    }
    if (req.x !== undefined && req.y !== undefined && req.x !== null && req.y !== null) {
      if (typeof $.CGEventSetLocation === 'function') {
        $.CGEventSetLocation(ev, makeCGPoint(Math.round(safeNum(req.x, 0)), Math.round(safeNum(req.y, 0))));
      }
    }
    $.CGEventPostToPid(info.pid, ev);
    return { ok: true, via: 'pid' };
  } catch (e) {
    if (e && e.pharnessCode) throw e;
    throw makeErr('unsupported', '向目标进程发送后台滚轮事件失败');
  }
}

// 仅读取硬件 HID 键盘上的 Esc（vk=53）状态：不申请额外输入监听权限，也不会被 CGEventPostToPid 合成按键误触。
function isHardwareEscSupported() {
  if (!importFramework('CoreGraphics')) return false;
  try {
    return typeof $.CGEventSourceKeyState === 'function';
  } catch (e) {
    return false;
  }
}

function isHardwareEscDown() {
  var hidState = $.kCGEventSourceStateHIDSystemState !== undefined ? $.kCGEventSourceStateHIDSystemState : 1;
  return Boolean($.CGEventSourceKeyState(hidState, 53));
}

function opWatchEsc(req) {
  if (!isHardwareEscSupported()) {
    throw makeErr('unsupported', '当前 macOS 环境无法读取硬件按键状态');
  }
  var intervalSec = Math.max(0.02, Math.min(0.2, safeNum(req.intervalMs, 40) / 1000));
  var maxMs = Math.max(200, Math.min(150000, Math.round(safeNum(req.maxMs, 15000))));
  var deadline = Date.now() + maxMs;
  var wasDown = req.follow === true ? false : isHardwareEscDown();
  while (Date.now() < deadline) {
    var down = isHardwareEscDown();
    if (down && !wasDown) {
      return { pressed: true };
    }
    wasDown = down;
    delay(intervalSec);
  }
  return { pressed: false, timeout: true };
}

function dispatch(req) {
  if (!req || typeof req !== 'object') {
    throw makeErr('invalid_args', '请求参数无效');
  }
  switch (req.op) {
    case 'status': return opStatus();
    case 'listWindows': return opListWindows();
    case 'windowInfo': return opWindowInfo(req);
    case 'getTree': return opGetTree(req);
    case 'focus': return opFocus(req);
    case 'click': return opClick(req);
    case 'type': return opType(req);
    case 'key': return opKey(req);
    case 'scroll': return opScroll(req);
    case 'watchEsc': return opWatchEsc(req);
    default:
      throw makeErr('invalid_args', '不支持的操作类型');
  }
}

function run(argv) {
  try {
    var rawArg = argv && argv.length > 0 ? String(argv[0]) : '';
    var req;
    if (rawArg === 'status') {
      req = { op: 'status' };
    } else {
      try {
        req = JSON.parse(rawArg);
      } catch (e) {
        throw makeErr('invalid_args', '请求 JSON 格式无效');
      }
    }
    var result = dispatch(req);
    return JSON.stringify({ ok: true, result: result });
  } catch (e) {
    var code = (e && e.pharnessCode) ? String(e.pharnessCode) : '';
    var msg = (e && e.message) ? String(e.message) : 'macOS 桌面操作失败';
    if (!code) {
      if (/-1743|-1719|-25211|not allowed assistive access|not authorized/i.test(msg)) {
        code = 'permission';
        msg = '缺少辅助功能或自动化权限，请在 系统设置 → 隐私与安全性 中允许 Pharness';
      } else {
        code = 'unsupported';
        msg = 'macOS 桌面操作执行失败';
      }
    }
    return JSON.stringify({ ok: false, error: { code: code, message: msg } });
  }
}
