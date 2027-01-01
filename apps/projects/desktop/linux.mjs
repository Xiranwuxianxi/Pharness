// Pharness Linux 桌面操控适配器（应用级后台定向输入版）：
// - X11：wmctrl/xdotool 只读枚举窗口，ImageMagick import/gnome-screenshot/scrot 后台截图，
//   AT-SPI 界面树、动作/文本写入、按坐标点击与滚动（GTK/Qt 等应用会忽略 XSendEvent 合成事件，
//   所以优先走 AT-SPI，只有目标没有 AT-SPI 时才回退 python3 ctypes libX11 XSendEvent），
//   xdotool --window 定向文本与快捷键（部分应用会忽略合成按键，属 X11 后台输入的限制）。
// - Wayland：grim/gnome-screenshot 全屏截图，仅在 python3 + AT-SPI 可用时提供应用级操作；
//   不支持的能力如实返回 unsupported，绝不回退物理级模拟。
// 所有外部命令均通过 execFile(cmd, args) 传参，绝不经 shell 拼接用户输入。
import {execFile} from 'node:child_process'
import {randomUUID} from 'node:crypto'
import {accessSync, constants as fsConstants} from 'node:fs'
import {readFile, unlink} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {delimiter, join} from 'node:path'

const VALID_ERROR_CODES = new Set([
  'password_field',
  'secure_desktop',
  'permission',
  'unsupported',
  'background_unsupported',
  'timeout',
  'missing_dependency',
  'stale_ref',
  'invalid_args',
])

const KEY_ALIASES = {
  enter: 'enter',
  return: 'enter',
  esc: 'esc',
  escape: 'esc',
  space: 'space',
  ' ': 'space',
  tab: 'tab',
  backspace: 'backspace',
  delete: 'delete',
  del: 'delete',
  up: 'up',
  arrowup: 'up',
  down: 'down',
  arrowdown: 'down',
  left: 'left',
  arrowleft: 'left',
  right: 'right',
  arrowright: 'right',
  home: 'home',
  end: 'end',
  pageup: 'pageup',
  page_up: 'pageup',
  pgup: 'pageup',
  pagedown: 'pagedown',
  page_down: 'pagedown',
  pgdn: 'pagedown',
  f1: 'f1',
  f2: 'f2',
  f3: 'f3',
  f4: 'f4',
  f5: 'f5',
  f6: 'f6',
  f7: 'f7',
  f8: 'f8',
  f9: 'f9',
  f10: 'f10',
  f11: 'f11',
  f12: 'f12',
}

const MOD_ALIASES = {
  ctrl: 'ctrl',
  control: 'ctrl',
  alt: 'alt',
  option: 'alt',
  shift: 'shift',
  cmd: 'super',
  command: 'super',
  meta: 'super',
  win: 'super',
  super: 'super',
}

const XKB_KEYSYM = {
  enter: 'Return',
  esc: 'Escape',
  space: 'space',
  tab: 'Tab',
  backspace: 'BackSpace',
  delete: 'Delete',
  up: 'Up',
  down: 'Down',
  left: 'Left',
  right: 'Right',
  home: 'Home',
  end: 'End',
  pageup: 'Prior',
  pagedown: 'Next',
  f1: 'F1',
  f2: 'F2',
  f3: 'F3',
  f4: 'F4',
  f5: 'F5',
  f6: 'F6',
  f7: 'F7',
  f8: 'F8',
  f9: 'F9',
  f10: 'F10',
  f11: 'F11',
  f12: 'F12',
}

const SCROLL_DIRECTIONS = new Set(['up', 'down', 'left', 'right'])
const X11_SCROLL_BUTTON = {up: 4, down: 5, left: 6, right: 7}
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])

// 内联 AT-SPI Python3 脚本（可通过 options.atspiScript 覆盖），参数通过 argv[1] JSON 传入。
export const DEFAULT_ATSPI_SCRIPT = `
import json, sys, time
import gi
gi.require_version('Atspi', '2.0')
from gi.repository import Atspi

def safe_str(val, limit=500):
    if val is None:
        return ''
    s = str(val)
    return s[:limit] if len(s) > limit else s

def is_password(acc):
    try:
        role_name = (acc.get_role_name() or '').lower()
        if role_name == 'password text':
            return True
    except Exception:
        pass
    try:
        if acc.get_role() == Atspi.Role.PASSWORD_TEXT:
            return True
    except Exception:
        pass
    return False

def get_extents(acc):
    try:
        comp = acc.get_component_iface()
        if comp:
            ext = comp.get_extents(Atspi.CoordType.SCREEN)
            return int(ext.x), int(ext.y), max(0, int(ext.width)), max(0, int(ext.height))
    except Exception:
        pass
    return 0, 0, 0, 0

def get_enabled(acc):
    try:
        st = acc.get_state_set()
        if st:
            return bool(st.contains(Atspi.StateType.ENABLED))
    except Exception:
        pass
    return True

def states_of(acc):
    try:
        return acc.get_state_set()
    except Exception:
        return None

# 返回 True/False；状态集不可查时返回 None（视为未知，不据此排除）。
def has_state(st, name):
    if st is None:
        return None
    try:
        return bool(st.contains(getattr(Atspi.StateType, name)))
    except Exception:
        return None

# 隐藏页、未映射的控件不参与坐标命中。
def is_shown(st):
    return has_state(st, 'SHOWING') is not False and has_state(st, 'VISIBLE') is not False

# 与 walk 输出的 role/name 完全相同的规范化，期望核对才能对上。
def role_of(acc):
    try:
        return safe_str(acc.get_role_name(), 120) or 'unknown'
    except Exception:
        return 'unknown'

def name_of(acc):
    try:
        return safe_str(acc.get_name(), 200).strip()
    except Exception:
        return ''

# expect 协议（与 desktop.mjs 一致）：
# - 请求里没有 expect 字段：调用方不要求核对（直接调用适配器的旧调用方）。
# - expect 为 null：调用方没有确认过任何控件（读树失败或坐标处没有控件），只按窗口判断过风险；
#   此时适配器若要对某个具体控件执行动作，一律拒绝。
# - expect 为 {role, name}：目标控件必须与之一致；某一项为 null 表示该项不核对。
NO_EXPECT = object()
STALE_MESSAGE = '界面可能已变化，目标控件与读取界面树时不一致，请重新读取界面树后再操作'

def expect_of(req):
    if 'expect' not in req:
        return NO_EXPECT
    return req.get('expect')

def matches_expect(acc, expect):
    if expect is NO_EXPECT:
        return True
    if not isinstance(expect, dict):
        return False
    role = expect.get('role')
    name = expect.get('name')
    if role is not None and role_of(acc) != str(role):
        return False
    if name is not None and name_of(acc) != str(name):
        return False
    return True

def reply(obj):
    print(json.dumps(obj))

def stale():
    reply({'ok': False, 'code': 'stale_ref', 'message': STALE_MESSAGE})

# 文本类控件的第 0 个动作通常是 activate（GTK3 GtkEntry 会触发默认按钮、提交表单），坐标点击不能调用。
TEXT_ROLES = ('text', 'entry', 'password text', 'editbar', 'paragraph', 'document text', 'terminal', 'spin button')

def is_text_like(acc):
    if role_of(acc).lower() in TEXT_ROLES:
        return True
    return has_state(states_of(acc), 'EDITABLE') is True

def get_value(acc, pwd):
    if pwd:
        return ''
    try:
        ti = acc.get_text_iface()
        if ti:
            n = ti.get_character_count()
            if n > 0:
                return safe_str(ti.get_text(0, min(n, 500)), 500)
    except Exception:
        pass
    return ''

# 列出候选窗口 (app_pid, win, name)。给了 pid 时跳过已知 pid 不同的应用；pid 未知（<=0）的应用保留，按标题规则处理。
def window_candidates(pid):
    out = []
    desktop = Atspi.get_desktop(0)
    if not desktop:
        return out
    for i in range(desktop.get_child_count()):
        try:
            app = desktop.get_child_at_index(i)
            if not app:
                continue
            app_pid = -1
            try:
                app_pid = int(app.get_process_id())
            except Exception:
                pass
            if pid and app_pid > 0 and app_pid != pid:
                continue
            for j in range(app.get_child_count()):
                try:
                    win = app.get_child_at_index(j)
                    if win:
                        out.append((app_pid, win, safe_str(win.get_name(), 300).strip()))
                except Exception:
                    continue
        except Exception:
            continue
    return out

# wmctrl 几何与 AT-SPI 窗口范围比对；窗口管理器的边框与阴影会带来几十像素偏差。
GEOMETRY_TOLERANCE = 48

def geometry_known(acc):
    _, _, w, h = get_extents(acc)
    return w > 0 and h > 0

def geometry_close(acc, geom):
    if not isinstance(geom, dict):
        return False
    x, y, w, h = get_extents(acc)
    if w <= 0 or h <= 0:
        return False
    try:
        gx, gy, gw, gh = int(geom['x']), int(geom['y']), int(geom['w']), int(geom['h'])
    except Exception:
        return False
    t = GEOMETRY_TOLERANCE
    return abs(x - gx) <= t and abs(y - gy) <= t and abs(w - gw) <= t and abs(h - gh) <= t

# 返回 (窗口, None) 或 (None, 'not_found' | 'ambiguous')。
# - pid 已知：先取该 pid 下标题完全一致的唯一窗口；该 pid 只有一个窗口时，标题不一致须几何也吻合（几何未知时接受）；
#   多个窗口时用 wmctrl 几何挑出唯一吻合的一个，挑不出就是 ambiguous，绝不随便取第一个。
# - pid 为 0（或该 pid 的应用不报告 pid）：要求标题完全一致且唯一，多个同名窗口为 ambiguous。
def locate_window(pid, title, geom):
    cands = window_candidates(pid)
    if pid:
        mine = [c for c in cands if c[0] == pid]
        if mine:
            exact = [c for c in mine if title and c[2] == title]
            if len(exact) == 1:
                return exact[0][1], None
            pool = exact or mine
            if len(pool) == 1:
                win = pool[0][1]
                if exact or not isinstance(geom, dict) or not geometry_known(win) or geometry_close(win, geom):
                    return win, None
                return None, 'not_found'
            near = [c for c in pool if geometry_close(c[1], geom)]
            if len(near) == 1:
                return near[0][1], None
            return None, 'ambiguous'
        cands = [c for c in cands if c[0] <= 0]
    exact = [c for c in cands if title and c[2] == title]
    if len(exact) == 1:
        return exact[0][1], None
    if len(exact) > 1:
        return None, 'ambiguous'
    return None, 'not_found'

# 密码框检测宁可多查：同 pid 的全部窗口，或标题相同/包含标题的全部窗口，任一焦点在密码框即视为密码框。
def password_check_windows(pid, title):
    cands = window_candidates(pid)
    if pid:
        mine = [c[1] for c in cands if c[0] == pid]
        if mine:
            return mine[:8]
    return [c[1] for c in cands if title and (c[2] == title or title in c[2])][:8]

def find_active_window():
    desktop = Atspi.get_desktop(0)
    if not desktop:
        return None
    try:
        for i in range(desktop.get_child_count()):
            app = desktop.get_child_at_index(i)
            if not app:
                continue
            for j in range(app.get_child_count()):
                win = app.get_child_at_index(j)
                if not win:
                    continue
                try:
                    st = win.get_state_set()
                    if st and st.contains(Atspi.StateType.ACTIVE):
                        return win
                except Exception:
                    continue
    except Exception:
        pass
    return None

def find_focused_in_root(root_acc, budget_sec=1.5):
    if root_acc is None:
        return None
    deadline = time.monotonic() + budget_sec
    stack = [(root_acc, 0)]
    visited = 0
    while stack and visited < 300 and time.monotonic() < deadline:
        acc, depth = stack.pop()
        visited += 1
        try:
            st = acc.get_state_set()
            if st and st.contains(Atspi.StateType.FOCUSED):
                return acc
        except Exception:
            pass
        if depth >= 10:
            continue
        try:
            for k in range(acc.get_child_count()):
                ch = acc.get_child_at_index(k)
                if ch:
                    stack.append((ch, depth + 1))
        except Exception:
            continue
    return None

def write_editable_text(el, text, prefer_insert=False):
    try:
        ed = el.get_editable_text_iface()
        if not ed:
            return False
        if prefer_insert:
            pos = 0
            try:
                ti = el.get_text_iface()
                if ti:
                    c = ti.get_caret_offset()
                    pos = c if c >= 0 else ti.get_character_count()
            except Exception:
                pos = 0
            if ed.insert_text(pos, text, len(text.encode('utf-8'))):
                return True
        if ed.set_text_contents(text):
            return True
        if not prefer_insert:
            if ed.insert_text(0, text, len(text.encode('utf-8'))):
                return True
    except Exception:
        pass
    return False

def walk(win, max_depth, max_nodes, target_idx=None, deadline=None):
    nodes = []
    found = [None]
    counter = [0]

    def visit(acc, parent_ref, depth):
        if counter[0] >= max_nodes or found[0] is not None:
            return
        if deadline and time.monotonic() > deadline:
            return
        idx = counter[0]
        ref = str(idx)
        counter[0] += 1
        if target_idx is not None:
            if idx == target_idx:
                found[0] = acc
                return
        else:
            pwd = is_password(acc)
            role = 'unknown'
            try:
                role = safe_str(acc.get_role_name(), 120) or 'unknown'
            except Exception:
                pass
            name = ''
            try:
                name = safe_str(acc.get_name(), 200).strip()
            except Exception:
                pass
            x, y, w, h = get_extents(acc)
            nodes.append({
                'ref': ref,
                'parent': parent_ref,
                'role': role,
                'name': name,
                'value': get_value(acc, pwd),
                'password': pwd,
                'enabled': get_enabled(acc),
                'visible': is_shown(states_of(acc)),
                'x': x, 'y': y, 'w': w, 'h': h,
            })
        if depth >= max_depth:
            return
        ccount = 0
        try:
            ccount = acc.get_child_count()
        except Exception:
            return
        for k in range(ccount):
            if counter[0] >= max_nodes or found[0] is not None:
                break
            if deadline and time.monotonic() > deadline:
                break
            try:
                child = acc.get_child_at_index(k)
                if child:
                    visit(child, ref, depth + 1)
            except Exception:
                continue

    visit(win, None, 0)
    return nodes, found[0]

def node_action(acc):
    try:
        act = acc.get_action_iface()
        if act and act.get_n_actions() > 0:
            return act
    except Exception:
        pass
    return None

# 坐标命中：只沿范围包含该点的节点向下走（范围未知的节点继续向下但不作候选），跳过隐藏子树，
# 只把 ENABLED 的节点作为候选；取面积最小者，面积相同取后访问到的（更深）那个，与 desktop.mjs 的判定一致。
# 不使用 Component.grab_focus：GTK3 的实现会 present 窗口，违背不切前台的约束。
def hit_test(win, px, py, deadline, max_depth=8, max_nodes=300):
    best = None
    stack = [(win, 0)]
    visited = 0
    while stack and visited < max_nodes:
        if deadline and time.monotonic() > deadline:
            break
        acc, depth = stack.pop()
        visited += 1
        st = states_of(acc)
        if not is_shown(st):
            continue
        x, y, w, h = get_extents(acc)
        known = w > 0 and h > 0
        if known:
            if not (x <= px < x + w and y <= py < y + h):
                continue
            if has_state(st, 'ENABLED') is not False:
                area = w * h
                if best is None or area <= best[0]:
                    best = (area, acc)
        if depth >= max_depth:
            continue
        try:
            cc = acc.get_child_count()
        except Exception:
            cc = 0
        for k in range(cc - 1, -1, -1):
            try:
                ch = acc.get_child_at_index(k)
                if ch:
                    stack.append((ch, depth + 1))
            except Exception:
                continue
    return best[1] if best else None

def is_vertical_bar(acc, w, h):
    st = states_of(acc)
    if has_state(st, 'VERTICAL') is True:
        return True
    if has_state(st, 'HORIZONTAL') is True:
        return False
    return h > w

def inside_rect(rect, px, py):
    x, y, w, h = rect
    return w > 0 and h > 0 and x <= px < x + w and y <= py < y + h

def rect_distance(rect, px, py):
    x, y, w, h = rect
    dx = max(x - px, 0, px - (x + w))
    dy = max(y - py, 0, py - (y + h))
    return dx * dx + dy * dy

# 收集可见、可用、带数值接口的滚动条 (val, rect, parent_rect, vertical, order)。
def collect_scroll_bars(win, deadline, max_depth=8, max_nodes=300):
    bars = []
    stack = [(win, 0, (0, 0, 0, 0))]
    visited = 0
    while stack and visited < max_nodes:
        if deadline and time.monotonic() > deadline:
            break
        acc, depth, prect = stack.pop()
        visited += 1
        st = states_of(acc)
        if not is_shown(st):
            continue
        rect = get_extents(acc)
        if 'scroll bar' in role_of(acc).lower():
            if has_state(st, 'ENABLED') is not False and rect[2] > 0 and rect[3] > 0:
                try:
                    val = acc.get_value_iface()
                except Exception:
                    val = None
                if val:
                    bars.append((val, rect, prect, is_vertical_bar(acc, rect[2], rect[3]), visited))
            continue
        if depth >= max_depth:
            continue
        try:
            cc = acc.get_child_count()
        except Exception:
            cc = 0
        for k in range(cc - 1, -1, -1):
            try:
                ch = acc.get_child_at_index(k)
                if ch:
                    stack.append((ch, depth + 1, rect))
            except Exception:
                continue
    return bars

# 只选一个滚动条，纵向与横向不互相替代：
# 有坐标时取所在滚动区域（滚动条的父节点）包含该点的最小区域，其次取自身包含该点的，再其次取离该点最近的；
# 没有坐标时取所在区域最大的（通常是正文）。
def pick_scroll_bar(bars, want_vertical, px=None, py=None):
    same = [b for b in bars if b[3] == want_vertical]
    if not same:
        return None
    if px is not None and py is not None:
        area = [b for b in same if inside_rect(b[2], px, py)]
        if area:
            return sorted(area, key=lambda b: (b[2][2] * b[2][3], -b[4]))[0]
        own = [b for b in same if inside_rect(b[1], px, py)]
        if own:
            return own[0]
        return sorted(same, key=lambda b: (rect_distance(b[1], px, py), b[4]))[0]
    return sorted(same, key=lambda b: (-(b[2][2] * b[2][3]), b[4]))[0]

def main():
    req = json.loads(sys.argv[1])
    op = req.get('op')
    max_depth = int(req.get('maxDepth') or 6)
    max_nodes = int(req.get('maxNodes') or 200)
    deadline = time.monotonic() + 6.0

    if op == 'window_focused_is_password':
        wins = password_check_windows(req.get('pid') or 0, req.get('title') or '')
        if not wins:
            active = find_active_window()
            wins = [active] if active is not None else []
        budget = max(0.3, 2.5 / max(1, len(wins)))
        password = False
        for win in wins:
            focused = find_focused_in_root(win, budget)
            if focused is not None and is_password(focused):
                password = True
                break
        print(json.dumps({'ok': True, 'password': password}))
        return

    if op == 'wayland_click':
        win = find_active_window()
        if win is None:
            print(json.dumps({'ok': False, 'code': 'background_unsupported', 'message': 'Wayland AT-SPI 未找到活动窗口'}))
            return
        el = None
        if req.get('ref') is not None:
            _, el = walk(win, max_depth, max_nodes, int(req['ref']), deadline)
        else:
            el = find_focused_in_root(win)
        if el is None:
            print(json.dumps({'ok': False, 'code': 'stale_ref', 'message': '找不到指定的辅助功能元素'}))
            return
        try:
            act = el.get_action_iface()
            if act and act.get_n_actions() > 0 and act.do_action(0):
                print(json.dumps({'ok': True, 'method': 'action'}))
                return
        except Exception:
            pass
        print(json.dumps({'ok': False, 'code': 'background_unsupported', 'message': '目标元素不支持 AT-SPI 动作触发'}))
        return

    if op == 'wayland_type':
        win = find_active_window()
        if win is None:
            print(json.dumps({'ok': False, 'code': 'background_unsupported', 'message': 'Wayland AT-SPI 未找到活动窗口'}))
            return
        el = None
        if req.get('ref') is not None:
            _, el = walk(win, max_depth, max_nodes, int(req['ref']), deadline)
        else:
            el = find_focused_in_root(win)
        if el is None:
            print(json.dumps({'ok': False, 'code': 'background_unsupported', 'message': '未找到可通过 AT-SPI 写入文本的焦点元素'}))
            return
        if is_password(el):
            print(json.dumps({'ok': False, 'code': 'password_field', 'message': '禁止向密码框输入内容'}))
            return
        if write_editable_text(el, str(req.get('text') or ''), prefer_insert=(req.get('ref') is None)):
            print(json.dumps({'ok': True, 'method': 'editable'}))
            return
        print(json.dumps({'ok': False, 'code': 'background_unsupported', 'message': '目标元素不支持 AT-SPI 文本写入'}))
        return

    win, missing = locate_window(req.get('pid') or 0, req.get('title') or '', req.get('geom'))
    if win is None:
        if missing == 'ambiguous':
            reply({'ok': False, 'code': 'ambiguous', 'message': 'AT-SPI 中有多个可能对应的窗口，无法确定目标窗口，已取消操作'})
        else:
            reply({'ok': False, 'code': 'not_found', 'message': 'AT-SPI 未找到匹配窗口'})
        return

    if op == 'tree':
        nodes, _ = walk(win, max_depth, max_nodes, None, deadline)
        print(json.dumps({'ok': True, 'nodes': nodes}))
        return

    if op == 'click_ref':
        _, el = walk(win, max_depth, max_nodes, int(req['ref']), deadline)
        if el is None:
            print(json.dumps({'ok': False, 'code': 'stale_ref', 'message': '找不到指定的界面元素，界面可能已变化，请重新获取界面树'}))
            return
        if not matches_expect(el, expect_of(req)):
            stale()
            return
        if is_text_like(el):
            reply({'ok': False, 'code': 'background_unsupported', 'message': '目标是文本输入框，点击它可能触发提交；请直接按控件编号输入文字'})
            return
        act = node_action(el)
        if act is not None:
            # 只尝试这一个控件的这一个动作；失败不换别的方式重试，避免动作重复或升级到外层控件。
            try:
                done = bool(act.do_action(0))
            except Exception:
                done = False
            if done:
                reply({'ok': True, 'method': 'action'})
            else:
                reply({'ok': False, 'code': 'background_unsupported', 'message': '目标元素的 AT-SPI 动作执行失败'})
            return
        # 元素没有任何动作时，交给上层按该元素中心发送 XSendEvent。
        x, y, w, h = get_extents(el)
        if w > 0 and h > 0:
            print(json.dumps({'ok': True, 'method': 'coords', 'x': x + w // 2, 'y': y + h // 2}))
            return
        print(json.dumps({'ok': False, 'code': 'background_unsupported', 'message': '目标元素不支持 AT-SPI 点击且无有效坐标'}))
        return

    if op == 'click_at':
        px = float(req.get('x'))
        py = float(req.get('y'))
        target = hit_test(win, px, py, deadline, 8, 300)
        if target is None:
            reply({'ok': True, 'method': 'none'})
            return
        # 先核对再动作：不一致时不执行任何动作。
        if not matches_expect(target, expect_of(req)):
            stale()
            return
        if is_text_like(target):
            reply({'ok': False, 'code': 'background_unsupported', 'message': '坐标处是文本输入框，后台点击无法在不切换前台的情况下聚焦它；请按控件编号直接输入文字'})
            return
        act = node_action(target)
        if act is None:
            reply({'ok': True, 'method': 'none'})
            return
        try:
            done = bool(act.do_action(0))
        except Exception:
            done = False
        if done:
            reply({'ok': True, 'method': 'action'})
        else:
            reply({'ok': False, 'code': 'background_unsupported', 'message': '坐标处控件的 AT-SPI 动作执行失败'})
        return

    if op == 'scroll':
        direction = str(req.get('direction') or '')
        amount = max(1, min(100, int(req.get('amount') or 1)))
        want_vertical = direction in ('up', 'down')
        sign = 1 if direction in ('down', 'right') else -1
        px = req.get('x')
        py = req.get('y')
        if px is None or py is None:
            px = py = None
        else:
            px, py = float(px), float(py)
        pick = pick_scroll_bar(collect_scroll_bars(win, deadline), want_vertical, px, py)
        if pick is None:
            reply({'ok': True, 'method': 'none'})
            return
        val = pick[0]
        try:
            cur = float(val.get_current_value())
            lo = float(val.get_minimum_value())
            hi = float(val.get_maximum_value())
            try:
                step = float(val.get_minimum_increment())
            except Exception:
                step = 0.0
            if not (step > 0):
                step = max(1.0, (hi - lo) / 10.0)
            nxt = min(hi, max(lo, cur + sign * step * amount))
            if abs(nxt - cur) < 1e-9:
                # 已经滚到尽头：滚动条找到了，只是没有可滚的距离。
                reply({'ok': True, 'method': 'value', 'moved': False})
                return
            if val.set_current_value(nxt):
                reply({'ok': True, 'method': 'value', 'moved': True})
                return
        except Exception:
            pass
        reply({'ok': False, 'code': 'background_unsupported', 'message': '滚动条拒绝了 AT-SPI 数值修改'})
        return

    if op == 'type_ref':
        _, el = walk(win, max_depth, max_nodes, int(req['ref']), deadline)
        if el is None:
            print(json.dumps({'ok': False, 'code': 'stale_ref', 'message': '找不到指定的界面元素，界面可能已变化，请重新获取界面树'}))
            return
        if not matches_expect(el, expect_of(req)):
            stale()
            return
        if is_password(el):
            print(json.dumps({'ok': False, 'code': 'password_field', 'message': '禁止向密码框输入内容'}))
            return
        if write_editable_text(el, str(req.get('text') or ''), prefer_insert=False):
            print(json.dumps({'ok': True, 'method': 'editable'}))
            return
        print(json.dumps({'ok': False, 'code': 'background_unsupported', 'message': '目标元素不支持 AT-SPI 后台文本写入'}))
        return

    if op == 'type_window_focused':
        focused = find_focused_in_root(win)
        if focused is None:
            print(json.dumps({'ok': True, 'method': 'none'}))
            return
        if is_password(focused):
            print(json.dumps({'ok': False, 'code': 'password_field', 'message': '目标窗口当前焦点位于密码框，已阻止输入'}))
            return
        if write_editable_text(focused, str(req.get('text') or ''), prefer_insert=True):
            print(json.dumps({'ok': True, 'method': 'editable'}))
            return
        print(json.dumps({'ok': True, 'method': 'none'}))
        return

    print(json.dumps({'ok': False, 'code': 'invalid_args', 'message': '不支持的 AT-SPI 操作'}))

try:
    main()
except Exception:
    print(json.dumps({'ok': False, 'code': 'unsupported', 'message': 'AT-SPI 执行失败'}))
`.trim()

// 内联 X11 ctypes XSendEvent 脚本（可通过 options.xsendScript 覆盖）：
// 向目标窗口直接发送 ButtonPress/ButtonRelease 事件，不移动真实鼠标指针、不切换前台焦点。
export const DEFAULT_X11_XSEND_SCRIPT = `
import ctypes, ctypes.util, json, sys, time

class XButtonEvent(ctypes.Structure):
    _fields_ = [
        ('type', ctypes.c_int),
        ('serial', ctypes.c_ulong),
        ('send_event', ctypes.c_int),
        ('display', ctypes.c_void_p),
        ('window', ctypes.c_ulong),
        ('root', ctypes.c_ulong),
        ('subwindow', ctypes.c_ulong),
        ('time', ctypes.c_ulong),
        ('x', ctypes.c_int),
        ('y', ctypes.c_int),
        ('x_root', ctypes.c_int),
        ('y_root', ctypes.c_int),
        ('state', ctypes.c_uint),
        ('button', ctypes.c_uint),
        ('same_screen', ctypes.c_int),
    ]

class XEvent(ctypes.Union):
    _fields_ = [
        ('xbutton', XButtonEvent),
        ('pad', ctypes.c_long * 24),
    ]

def load_x11():
    lib_name = ctypes.util.find_library('X11') or 'libX11.so.6'
    return ctypes.CDLL(lib_name)

def main():
    req = json.loads(sys.argv[1])
    win_id = int(req['windowId'])
    button = int(req['button'])
    repeat = max(1, min(100, int(req.get('amount') or 1)))
    has_coords = req.get('x') is not None and req.get('y') is not None

    try:
        x11 = load_x11()
    except Exception:
        print(json.dumps({'ok': False, 'code': 'unsupported', 'message': '无法加载 libX11，无法执行后台 XSendEvent 输入'}))
        return

    x11.XOpenDisplay.argtypes = [ctypes.c_char_p]
    x11.XOpenDisplay.restype = ctypes.c_void_p
    x11.XCloseDisplay.argtypes = [ctypes.c_void_p]
    x11.XCloseDisplay.restype = ctypes.c_int
    x11.XFlush.argtypes = [ctypes.c_void_p]
    x11.XFlush.restype = ctypes.c_int
    x11.XSync.argtypes = [ctypes.c_void_p, ctypes.c_int]
    x11.XSync.restype = ctypes.c_int
    x11.XGetGeometry.argtypes = [
        ctypes.c_void_p, ctypes.c_ulong,
        ctypes.POINTER(ctypes.c_ulong),
        ctypes.POINTER(ctypes.c_int), ctypes.POINTER(ctypes.c_int),
        ctypes.POINTER(ctypes.c_uint), ctypes.POINTER(ctypes.c_uint),
        ctypes.POINTER(ctypes.c_uint), ctypes.POINTER(ctypes.c_uint),
    ]
    x11.XGetGeometry.restype = ctypes.c_int
    x11.XTranslateCoordinates.argtypes = [
        ctypes.c_void_p, ctypes.c_ulong, ctypes.c_ulong,
        ctypes.c_int, ctypes.c_int,
        ctypes.POINTER(ctypes.c_int), ctypes.POINTER(ctypes.c_int),
        ctypes.POINTER(ctypes.c_ulong),
    ]
    x11.XTranslateCoordinates.restype = ctypes.c_int
    x11.XSendEvent.argtypes = [
        ctypes.c_void_p, ctypes.c_ulong, ctypes.c_int, ctypes.c_long, ctypes.POINTER(XEvent)
    ]
    x11.XSendEvent.restype = ctypes.c_int

    ERR_CB = ctypes.CFUNCTYPE(ctypes.c_int, ctypes.c_void_p, ctypes.c_void_p)
    x_err = [False]
    def on_x_err(_dpy, _ev):
        x_err[0] = True
        return 0
    cb_ref = ERR_CB(on_x_err)
    x11.XSetErrorHandler.argtypes = [ERR_CB]
    x11.XSetErrorHandler.restype = ctypes.c_void_p
    x11.XSetErrorHandler(cb_ref)

    dpy = x11.XOpenDisplay(None)
    if not dpy:
        print(json.dumps({'ok': False, 'code': 'permission', 'message': '无法连接到 X11 Display'}))
        return

    try:
        root = ctypes.c_ulong(0)
        gx, gy = ctypes.c_int(0), ctypes.c_int(0)
        gw, gh = ctypes.c_uint(0), ctypes.c_uint(0)
        bw, depth = ctypes.c_uint(0), ctypes.c_uint(0)
        ok_geo = x11.XGetGeometry(
            dpy, win_id, ctypes.byref(root),
            ctypes.byref(gx), ctypes.byref(gy),
            ctypes.byref(gw), ctypes.byref(gh),
            ctypes.byref(bw), ctypes.byref(depth),
        )
        x11.XSync(dpy, 0)
        if not ok_geo or x_err[0]:
            print(json.dumps({'ok': False, 'code': 'stale_ref', 'message': '找不到指定窗口，窗口可能已关闭'}))
            return

        cx = ctypes.c_int(0)
        cy = ctypes.c_int(0)
        rx = ctypes.c_int(0)
        ry = ctypes.c_int(0)
        child = ctypes.c_ulong(0)
        if has_coords:
            rx.value = int(req['x'])
            ry.value = int(req['y'])
            x11.XTranslateCoordinates(dpy, root.value, win_id, rx.value, ry.value, ctypes.byref(cx), ctypes.byref(cy), ctypes.byref(child))
        else:
            cx.value = max(0, int(gw.value) // 2)
            cy.value = max(0, int(gh.value) // 2)
            x11.XTranslateCoordinates(dpy, win_id, root.value, cx.value, cy.value, ctypes.byref(rx), ctypes.byref(ry), ctypes.byref(child))

        BTN_PRESS = 4
        BTN_RELEASE = 5
        BTN_PRESS_MASK = 1 << 2
        BTN_RELEASE_MASK = 1 << 3
        RELEASE_STATE = (1 << 8) if button == 1 else 0

        for _ in range(repeat):
            ev = XEvent()
            ev.xbutton.type = BTN_PRESS
            ev.xbutton.send_event = 1
            ev.xbutton.display = dpy
            ev.xbutton.window = win_id
            ev.xbutton.root = root.value
            ev.xbutton.subwindow = 0
            ev.xbutton.time = 0
            ev.xbutton.x = cx.value
            ev.xbutton.y = cy.value
            ev.xbutton.x_root = rx.value
            ev.xbutton.y_root = ry.value
            ev.xbutton.state = 0
            ev.xbutton.button = button
            ev.xbutton.same_screen = 1
            if not x11.XSendEvent(dpy, win_id, 1, BTN_PRESS_MASK, ctypes.byref(ev)):
                print(json.dumps({'ok': False, 'code': 'background_unsupported', 'message': 'XSendEvent 发送按下事件失败'}))
                return
            x11.XFlush(dpy)
            time.sleep(0.015)
            ev.xbutton.type = BTN_RELEASE
            ev.xbutton.state = RELEASE_STATE
            if not x11.XSendEvent(dpy, win_id, 1, BTN_RELEASE_MASK, ctypes.byref(ev)):
                print(json.dumps({'ok': False, 'code': 'background_unsupported', 'message': 'XSendEvent 发送释放事件失败'}))
                return
            x11.XFlush(dpy)
            if repeat > 1:
                time.sleep(0.015)

        x11.XSync(dpy, 0)
        if x_err[0]:
            print(json.dumps({'ok': False, 'code': 'background_unsupported', 'message': '目标窗口拒绝了后台 XSendEvent 输入'}))
            return
        print(json.dumps({'ok': True}))
    finally:
        x11.XCloseDisplay(dpy)

try:
    main()
except Exception:
    print(json.dumps({'ok': False, 'code': 'unsupported', 'message': 'XSendEvent 执行失败'}))
`.trim()

function makeError(code, message) {
  const safeCode = VALID_ERROR_CODES.has(code) ? code : 'unsupported'
  return Object.assign(new Error(message), {code: safeCode})
}

function defaultExec(cmd, args, opts = {}) {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, {
      timeout: opts.timeout ?? 10000,
      maxBuffer: opts.maxBuffer ?? 4 * 1024 * 1024,
      env: opts.env,
      encoding: 'utf8',
    }, (err, stdout, stderr) => {
      if (err) {
        err.stdout = stdout
        err.stderr = stderr
        reject(err)
        return
      }
      resolve({stdout: String(stdout ?? ''), stderr: String(stderr ?? '')})
    })
  })
}

function createDefaultWhich(env, platform) {
  const isWin = platform === 'win32'
  return async function which(cmd) {
    if (!cmd || typeof cmd !== 'string') return null
    const pathEnv = String(env.PATH || env.Path || '')
    const dirs = pathEnv.split(delimiter).filter(Boolean)
    const exts = isWin
      ? String(env.PATHEXT || '.EXE;.CMD;.BAT').split(';').filter(Boolean)
      : ['']
    for (const dir of dirs) {
      for (const ext of exts) {
        const full = join(dir, cmd + ext)
        try {
          accessSync(full, isWin ? fsConstants.F_OK : fsConstants.X_OK)
          return full
        } catch {
          // continue searching PATH
        }
      }
    }
    return null
  }
}

export function detectSession(env = process.env) {
  const waylandDisplay = String(env?.WAYLAND_DISPLAY ?? '').trim()
  const sessionType = String(env?.XDG_SESSION_TYPE ?? '').trim().toLowerCase()
  if (waylandDisplay || sessionType === 'wayland') return 'wayland'
  const xDisplay = String(env?.DISPLAY ?? '').trim()
  if (xDisplay) return 'x11'
  return 'none'
}

export function normalizeLinuxKey(rawKey) {
  if (typeof rawKey !== 'string') throw makeError('invalid_args', '按键名必须是字符串')
  const trimmed = rawKey === ' ' ? ' ' : rawKey.trim().toLowerCase()
  if (!trimmed) throw makeError('invalid_args', '按键名不能为空')
  if (Object.prototype.hasOwnProperty.call(KEY_ALIASES, trimmed)) {
    return KEY_ALIASES[trimmed]
  }
  if (/^[a-z0-9]$/.test(trimmed)) return trimmed
  throw makeError('invalid_args', '不支持的按键名：' + trimmed.slice(0, 32))
}

export function normalizeLinuxModifiers(rawMods) {
  if (rawMods === undefined || rawMods === null) return []
  if (!Array.isArray(rawMods)) throw makeError('invalid_args', '修饰键必须是数组')
  const out = []
  const seen = new Set()
  for (const item of rawMods) {
    if (typeof item !== 'string') throw makeError('invalid_args', '修饰键必须为字符串')
    const norm = MOD_ALIASES[item.trim().toLowerCase()]
    if (!norm) throw makeError('invalid_args', '不支持的修饰键：' + item.trim().slice(0, 24))
    if (!seen.has(norm)) {
      seen.add(norm)
      out.push(norm)
    }
  }
  return out
}

export function toXdotoolKey(normKey, normMods = []) {
  const mappedKey = XKB_KEYSYM[normKey] ?? normKey
  return normMods.length > 0 ? [...normMods, mappedKey].join('+') : mappedKey
}

export function readPngDimensions(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 24) {
    throw makeError('unsupported', '截图文件不是有效的 PNG 图像')
  }
  if (!buf.subarray(0, 8).equals(PNG_SIGNATURE) || buf.subarray(12, 16).toString('ascii') !== 'IHDR') {
    throw makeError('unsupported', '截图文件缺少有效的 PNG IHDR 头')
  }
  const width = buf.readUInt32BE(16)
  const height = buf.readUInt32BE(20)
  if (!Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0) {
    throw makeError('unsupported', '截图尺寸无效')
  }
  return {width, height}
}

export function parseWmctrl(stdout, activeId = null) {
  const lines = String(stdout ?? '').split(/\r?\n/)
  const activeStr = activeId !== null && activeId !== undefined ? String(activeId) : null
  const windows = []
  const re = /^(0x[0-9a-f]+)\s+(-?\d+)\s+(\d+)\s+(-?\d+)\s+(-?\d+)\s+(\d+)\s+(\d+)\s+(\S+)\s+(\S+)(?:\s+(.*))?$/i

  for (const line of lines) {
    if (windows.length >= 100) break
    const m = line.trim().match(re)
    if (!m) continue
    const decId = Number.parseInt(m[1], 16)
    if (!Number.isSafeInteger(decId) || decId <= 0) continue
    const id = String(decId)
    const pid = Math.max(0, Number.parseInt(m[3], 10) || 0)
    const x = Number.parseInt(m[4], 10) || 0
    const y = Number.parseInt(m[5], 10) || 0
    const w = Number.parseInt(m[6], 10) || 0
    const h = Number.parseInt(m[7], 10) || 0
    if (w <= 0 || h <= 0) continue
    const rawClass = m[8] === 'N/A' ? '' : m[8]
    const app = rawClass.includes('.') ? rawClass.slice(rawClass.lastIndexOf('.') + 1) : rawClass
    const title = String(m[10] ?? '').trim()
    if (!title) continue

    windows.push({
      id,
      title: title.slice(0, 300),
      app: app.slice(0, 200),
      pid,
      x,
      y,
      w,
      h,
      active: activeStr !== null && id === activeStr,
    })
  }
  return windows
}

function parseX11WindowId(rawId, required = true) {
  if (rawId === undefined || rawId === null || rawId === '') {
    if (required) throw makeError('invalid_args', '缺少有效的窗口 ID')
    return undefined
  }
  if (typeof rawId === 'number') {
    if (!Number.isInteger(rawId) || rawId <= 0) throw makeError('invalid_args', '窗口 ID 必须为正整数')
    return String(rawId)
  }
  if (typeof rawId === 'string') {
    const s = rawId.trim()
    if (/^0x[0-9a-f]+$/i.test(s)) {
      const n = Number.parseInt(s, 16)
      if (!Number.isSafeInteger(n) || n <= 0) throw makeError('invalid_args', '窗口 ID 超出范围')
      return String(n)
    }
    if (/^\d+$/.test(s)) {
      const n = Number(s)
      if (!Number.isSafeInteger(n) || n <= 0) throw makeError('invalid_args', '窗口 ID 超出范围')
      return String(n)
    }
    throw makeError('invalid_args', '窗口 ID 格式无效')
  }
  throw makeError('invalid_args', '窗口 ID 类型无效')
}

function parseRef(rawRef) {
  if (rawRef === undefined || rawRef === null || rawRef === '') return undefined
  if (typeof rawRef === 'number') {
    if (!Number.isInteger(rawRef) || rawRef < 0) throw makeError('invalid_args', '元素 ref 必须为非负整数')
    return String(rawRef)
  }
  if (typeof rawRef === 'string') {
    const s = rawRef.trim()
    if (!/^\d+$/.test(s)) throw makeError('invalid_args', '元素 ref 格式无效')
    return s
  }
  throw makeError('invalid_args', '元素 ref 类型无效')
}

function parseFiniteCoord(val, label) {
  if (typeof val !== 'number' || !Number.isFinite(val) || Math.abs(val) > 100000) {
    throw makeError('invalid_args', label + ' 坐标必须是有效数字')
  }
  return Math.round(val)
}

function parseBoundInt(val, fallback, min, max, label) {
  if (val === undefined || val === null) return fallback
  const n = Number(val)
  if (!Number.isFinite(n) || !Number.isInteger(n) || n < min || n > max) {
    throw makeError('invalid_args', `${label} 必须是 ${min}..${max} 之间的整数`)
  }
  return n
}

function parseGeometryShell(stdout) {
  const out = {x: 0, y: 0, w: 0, h: 0}
  for (const line of String(stdout ?? '').split(/\r?\n/)) {
    const idx = line.indexOf('=')
    if (idx <= 0) continue
    const k = line.slice(0, idx).trim().toUpperCase()
    const v = Number.parseInt(line.slice(idx + 1).trim(), 10)
    if (!Number.isFinite(v)) continue
    if (k === 'X') out.x = v
    else if (k === 'Y') out.y = v
    else if (k === 'WIDTH') out.w = v
    else if (k === 'HEIGHT') out.h = v
  }
  return out
}

function parseJsonLine(stdout) {
  const text = String(stdout ?? '').trim()
  if (!text) return null
  try {
    return JSON.parse(text)
  } catch {
    const lines = text.split(/\r?\n/).map(l => l.trim()).filter(Boolean)
    for (let i = lines.length - 1; i >= 0; i--) {
      if (lines[i].startsWith('{') && lines[i].endsWith('}')) {
        try {
          return JSON.parse(lines[i])
        } catch {
          // continue upward
        }
      }
    }
    return null
  }
}

function classifyExecError(err, cmdName, fallbackMsg) {
  if (err && VALID_ERROR_CODES.has(err.code)) return err
  if (err?.code === 'ENOENT') {
    return makeError('missing_dependency', `找不到系统命令 ${cmdName}`)
  }
  if (err?.killed || err?.signal === 'SIGTERM' || err?.signal === 'SIGKILL' || err?.code === 'ETIMEDOUT') {
    return makeError('timeout', 'Linux 桌面操作超时')
  }
  const stderr = String(err?.stderr ?? '').slice(0, 400)
  if (/BadWindow|No such window|invalid window/i.test(stderr)) {
    return makeError('stale_ref', '找不到指定窗口，窗口可能已关闭')
  }
  if (/permission denied|access denied|cannot open display/i.test(stderr)) {
    return makeError('permission', '缺少 Linux 桌面访问权限（请检查 DISPLAY 会话权限）')
  }
  return makeError('unsupported', fallbackMsg)
}

export function createAdapter(options = {}) {
  const env = options.env ?? process.env
  const hostPlatform = options.platform ?? process.platform
  const exec = options.exec ?? defaultExec
  const which = options.which ?? createDefaultWhich(env, hostPlatform)
  const atspiScript = options.atspiScript ?? DEFAULT_ATSPI_SCRIPT
  const xsendScript = options.xsendScript ?? DEFAULT_X11_XSEND_SCRIPT
  const statusCacheMs = options.statusCacheMs ?? 5000
  const timeoutMs = options.timeoutMs ?? 10000
  const screenshotTimeoutMs = options.screenshotTimeoutMs ?? 15000
  const captureTmpDir = options.tmpDir ?? tmpdir()

  let probeCache = null

  async function hasCmd(cmd) {
    try {
      return Boolean(await which(cmd))
    } catch {
      return false
    }
  }

  async function runCmd(cmd, args, customTimeout, fallbackMsg) {
    try {
      return await exec(cmd, args, {timeout: customTimeout ?? timeoutMs, env})
    } catch (err) {
      throw classifyExecError(err, cmd, fallbackMsg)
    }
  }

  async function probeEnv() {
    const now = Date.now()
    if (probeCache && statusCacheMs > 0 && now - probeCache.ts < statusCacheMs) {
      return probeCache.value
    }

    const session = detectSession(env)
    const [
      xdotool,
      wmctrl,
      magickImport,
      scrot,
      gnomeScreenshot,
      grim,
      python3,
    ] = await Promise.all([
      hasCmd('xdotool'),
      hasCmd('wmctrl'),
      hasCmd('import'),
      hasCmd('scrot'),
      hasCmd('gnome-screenshot'),
      hasCmd('grim'),
      hasCmd('python3'),
    ])

    let atspi = false
    if (python3 && session !== 'none') {
      try {
        await exec('python3', ['-c', 'import gi; gi.require_version("Atspi", "2.0"); from gi.repository import Atspi'], {
          timeout: Math.min(timeoutMs, 5000),
          env,
        })
        atspi = true
      } catch {
        atspi = false
      }
    }

    const value = {
      session,
      xdotool,
      wmctrl,
      import: magickImport,
      scrot,
      gnomeScreenshot,
      grim,
      python3,
      atspi,
    }
    probeCache = {ts: now, value}
    return value
  }

  async function runPythonJson(script, payload, customTimeout, fallbackMsg) {
    let stdout
    try {
      const res = await exec('python3', ['-c', script, JSON.stringify(payload)], {
        timeout: customTimeout ?? timeoutMs,
        env,
      })
      stdout = res?.stdout ?? ''
    } catch (err) {
      throw classifyExecError(err, 'python3', fallbackMsg)
    }
    const parsed = parseJsonLine(stdout)
    if (!parsed || typeof parsed !== 'object') {
      throw makeError('unsupported', fallbackMsg)
    }
    return parsed
  }

  function runAtspi(payload, customTimeout) {
    return runPythonJson(atspiScript, payload, customTimeout, 'AT-SPI 界面树访问失败')
  }

  async function runXSend(payload) {
    const res = await runPythonJson(xsendScript, payload, timeoutMs, 'XSendEvent 后台事件发送失败')
    if (!res.ok) {
      throw makeError(res.code || 'background_unsupported', String(res.message || '后台 XSendEvent 输入失败'))
    }
    return res
  }

  // AT-SPI 脚本按 pid、标题与 wmctrl 几何定位窗口（几何用于同一进程多个窗口时挑出目标）。
  function windowQuery(win) {
    return {pid: win?.pid || 0, title: win?.title || '', geom: win ? {x: win.x, y: win.y, w: win.w, h: win.h} : null}
  }

  // AT-SPI 明确的失败一律如实抛出并保留错误码；ambiguous（多个可能的窗口）不是「没有 AT-SPI」，不能回退。
  function atspiFailure(res, fallbackMsg) {
    const code = res?.code === 'ambiguous' ? 'background_unsupported' : res?.code
    return makeError(code || 'background_unsupported', String(res?.message || fallbackMsg))
  }

  // 调用方的 expect 协议见 DEFAULT_ATSPI_SCRIPT 中 expect_of 的注释：
  // 字段不存在＝不核对；null＝调用方没有确认过控件；{role,name}＝必须是这个控件。
  function expectField(args) {
    if (!args || !Object.prototype.hasOwnProperty.call(args, 'expect')) return {}
    const e = args.expect
    if (e === null || typeof e !== 'object') return {expect: null}
    const pick = v => (v === null || v === undefined ? null : String(v))
    return {expect: {role: pick(e.role), name: pick(e.name)}}
  }

  // AT-SPI 看不到目标窗口时，坐标点击只能回退 XSendEvent，无法核对控件。
  // 只有调用方没有要求核对、没有确认过控件，或确认的只是窗口本身（与适配器所知相同）时才允许。
  function fallbackAllowed(expected, win) {
    if (!('expect' in expected) || expected.expect === null) return true
    const {role, name} = expected.expect
    return (role === null || role === 'window') && (name === null || name === String(win?.title ?? ''))
  }

  async function checkWindowFocusedPassword(deps, win) {
    if (!deps.atspi) return false
    try {
      const res = await runAtspi(
        {op: 'window_focused_is_password', ...windowQuery(win)},
        Math.min(timeoutMs, 4000)
      )
      return Boolean(res?.ok && res?.password)
    } catch {
      return false
    }
  }

  async function status() {
    const deps = await probeEnv()
    const details = []

    if (deps.session === 'none') {
      return {
        read: false,
        control: false,
        tree: false,
        details: ['未检测到图形会话（DISPLAY / WAYLAND_DISPLAY）'],
      }
    }

    if (deps.session === 'wayland') {
      const hasShot = deps.grim || deps.gnomeScreenshot
      if (!hasShot) {
        details.push('Wayland 会话缺少截图工具，请安装 grim 或 gnome-screenshot（或改用 X11 会话）')
      } else if (deps.grim && !deps.gnomeScreenshot) {
        details.push('Wayland 会话下 grim 默认截取全屏画面')
      }
      details.push('Wayland 下仅支持辅助功能接口（AT-SPI）的应用级操作，不支持窗口枚举、界面树、聚焦、全局按键与滚动；X11 会话能力更完整')
      if (!deps.atspi) {
        details.push('未安装 python3-gi/AT-SPI，Wayland 下无可用的应用级后台操作能力')
      }
      return {
        read: Boolean(hasShot),
        control: Boolean(deps.atspi),
        tree: false,
        details,
      }
    }

    // X11 session
    const hasWindowList = deps.wmctrl || deps.xdotool
    const hasShot = deps.import || deps.scrot || deps.gnomeScreenshot
    if (!hasWindowList) {
      details.push('缺少 wmctrl 与 xdotool，无法枚举窗口')
    } else if (!deps.wmctrl) {
      details.push('未安装 wmctrl，将回退使用 xdotool 枚举窗口（速度较慢）')
    }
    if (!deps.xdotool) {
      details.push('缺少 xdotool，后台定向按键与非 AT-SPI 文本输入不可用')
    }
    if (!deps.python3) {
      details.push('缺少 python3，X11 后台坐标点击与滚轮事件（XSendEvent）不可用')
    }
    if (!hasShot) {
      details.push('缺少截图工具，请安装 ImageMagick (import)、scrot 或 gnome-screenshot')
    } else if (!deps.import) {
      details.push('未安装 ImageMagick import，截图将回退使用 gnome-screenshot 或 scrot（无法直接按后台窗口 ID 抓图）')
    }
    if (!deps.atspi) {
      details.push('未安装 python3-gi/AT-SPI，界面树仅窗口级，且无法自动检测目标窗口焦点是否为密码框')
    }

    return {
      read: Boolean(hasWindowList && hasShot),
      control: Boolean(deps.xdotool || deps.atspi),
      tree: Boolean(deps.atspi),
      details,
    }
  }

  async function listWindowsX11(deps) {
    let activeId = null
    if (deps.xdotool) {
      try {
        const act = await runCmd('xdotool', ['getactivewindow'], Math.min(timeoutMs, 3000), '读取活动窗口失败')
        const s = act.stdout.trim()
        if (/^\d+$/.test(s)) activeId = s
      } catch {
        activeId = null
      }
    }

    if (deps.wmctrl) {
      const res = await runCmd('wmctrl', ['-lpGx'], timeoutMs, 'wmctrl 枚举窗口失败')
      return {windows: parseWmctrl(res.stdout, activeId)}
    }

    if (!deps.xdotool) {
      throw makeError('missing_dependency', '缺少 wmctrl 或 xdotool，无法枚举 X11 窗口')
    }

    let searchOut = ''
    try {
      const res = await runCmd('xdotool', ['search', '--onlyvisible', '--name', '.*'], timeoutMs, 'xdotool 枚举窗口失败')
      searchOut = res.stdout
    } catch (err) {
      if (err?.code === 'timeout' || err?.code === 'missing_dependency' || err?.code === 'permission') throw err
      return {windows: []}
    }

    const ids = searchOut.split(/\r?\n/).map(s => s.trim()).filter(s => /^\d+$/.test(s)).slice(0, 120)
    const windows = []
    for (const id of ids) {
      if (windows.length >= 100) break
      try {
        const [nameRes, pidRes, geoRes] = await Promise.all([
          runCmd('xdotool', ['getwindowname', id], 3000, '读取窗口标题失败'),
          runCmd('xdotool', ['getwindowpid', id], 3000, '读取窗口进程失败').catch(() => ({stdout: '0'})),
          runCmd('xdotool', ['getwindowgeometry', '--shell', id], 3000, '读取窗口几何失败').catch(() => ({stdout: ''})),
        ])
        const title = nameRes.stdout.trim()
        if (!title) continue
        const geo = parseGeometryShell(geoRes.stdout)
        if (geo.w <= 0 || geo.h <= 0) continue
        const pid = Math.max(0, Number.parseInt(pidRes.stdout.trim(), 10) || 0)
        windows.push({
          id,
          title: title.slice(0, 300),
          app: '',
          pid,
          x: geo.x,
          y: geo.y,
          w: geo.w,
          h: geo.h,
          active: activeId !== null && id === activeId,
        })
      } catch {
        // skip transient windows
      }
    }
    return {windows}
  }

  async function listWindows() {
    const deps = await probeEnv()
    if (deps.session === 'none') {
      throw makeError('unsupported', '未检测到图形会话（DISPLAY）')
    }
    if (deps.session === 'wayland') {
      throw makeError('unsupported', 'Wayland 下不支持窗口枚举；仅支持辅助功能接口的应用级操作，或改用 X11 会话')
    }
    return listWindowsX11(deps)
  }

  async function findX11Window(deps, windowId) {
    const {windows} = await listWindowsX11(deps)
    return windows.find(w => String(w.id) === String(windowId)) || null
  }

  async function getTree(args = {}) {
    const windowId = parseX11WindowId(args?.windowId, true)
    const maxDepth = parseBoundInt(args?.maxDepth, 6, 1, 20, 'maxDepth')
    const maxNodes = parseBoundInt(args?.maxNodes, 200, 1, 500, 'maxNodes')

    const deps = await probeEnv()
    if (deps.session === 'none') {
      throw makeError('unsupported', '未检测到图形会话（DISPLAY）')
    }
    if (deps.session === 'wayland') {
      throw makeError('unsupported', 'Wayland 下不支持按窗口读取界面树；仅支持辅助功能接口的应用级操作，或改用 X11 会话')
    }

    const win = await findX11Window(deps, windowId)
    if (!win) {
      throw makeError('stale_ref', '找不到指定窗口，窗口可能已关闭')
    }

    if (deps.atspi) {
      let res = null
      try {
        res = await runAtspi({
          op: 'tree',
          ...windowQuery(win),
          maxDepth,
          maxNodes,
        })
      } catch {
        res = null
      }
      // 无法确定是哪个窗口时不能退回窗口级节点：那样截图涂黑会以为没有敏感控件。
      if (res && !res.ok && res.code === 'ambiguous') throw atspiFailure(res, 'AT-SPI 无法确定目标窗口')
      try {
        if (res?.ok && Array.isArray(res.nodes) && res.nodes.length > 0) {
          const nodes = res.nodes.slice(0, maxNodes).map((n, idx) => {
            const isPwd = Boolean(n?.password) || String(n?.role ?? '').toLowerCase() === 'password text'
            return {
              ref: String(n?.ref ?? idx),
              parent: n?.parent === null || n?.parent === undefined ? null : String(n.parent),
              role: String(n?.role ?? 'unknown').slice(0, 120),
              name: String(n?.name ?? '').slice(0, 200),
              value: isPwd ? '' : String(n?.value ?? '').slice(0, 500),
              password: isPwd,
              enabled: n?.enabled !== false,
              visible: n?.visible !== false,
              x: Math.round(Number(n?.x) || 0),
              y: Math.round(Number(n?.y) || 0),
              w: Math.max(0, Math.round(Number(n?.w) || 0)),
              h: Math.max(0, Math.round(Number(n?.h) || 0)),
            }
          })
          return {nodes}
        }
      } catch {
        // Fallback to window-level node below
      }
    }

    return {
      nodes: [
        {
          ref: '0',
          parent: null,
          role: 'window',
          name: win.title,
          value: '',
          password: false,
          enabled: true,
          x: win.x,
          y: win.y,
          w: win.w,
          h: win.h,
        },
      ],
    }
  }

  async function screenshot(args = {}) {
    const deps = await probeEnv()
    if (deps.session === 'none') {
      throw makeError('unsupported', '未检测到图形会话（DISPLAY）')
    }

    const windowId = parseX11WindowId(args?.windowId, deps.session === 'x11')
    const tmpFile = join(captureTmpDir, `pharness-linux-${process.pid}-${randomUUID()}.png`)

    const readCaptured = async () => {
      const buf = await readFile(tmpFile)
      const dims = readPngDimensions(buf)
      return {png: buf, width: dims.width, height: dims.height}
    }

    try {
      if (deps.session === 'wayland') {
        if (deps.grim) {
          await runCmd('grim', [tmpFile], screenshotTimeoutMs, 'grim 截图失败')
          return await readCaptured()
        }
        if (deps.gnomeScreenshot) {
          await runCmd('gnome-screenshot', ['-f', tmpFile], screenshotTimeoutMs, 'gnome-screenshot 截图失败')
          return await readCaptured()
        }
        throw makeError('missing_dependency', 'Wayland 会话缺少截图工具，请安装 grim 或 gnome-screenshot（或改用 X11 会话）')
      }

      // X11 background screenshot (never raises or activates window)
      if (deps.import) {
        await runCmd('import', ['-window', windowId, 'png:' + tmpFile], screenshotTimeoutMs, 'ImageMagick import 窗口截图失败')
        return await readCaptured()
      }
      if (deps.gnomeScreenshot) {
        await runCmd('gnome-screenshot', ['-w', '-f', tmpFile], screenshotTimeoutMs, 'gnome-screenshot 窗口截图失败')
        return await readCaptured()
      }
      if (deps.scrot) {
        await runCmd('scrot', ['-o', tmpFile], screenshotTimeoutMs, 'scrot 截图失败')
        return await readCaptured()
      }
      throw makeError('missing_dependency', '缺少截图工具，请安装 ImageMagick (import)、scrot 或 gnome-screenshot')
    } finally {
      await unlink(tmpFile).catch(() => {})
    }
  }

  async function focus(args = {}) {
    const deps = await probeEnv()
    if (deps.session === 'none') {
      throw makeError('unsupported', '未检测到图形会话（DISPLAY）')
    }
    if (deps.session === 'wayland') {
      throw makeError('unsupported', 'Wayland 下不支持窗口定向；仅支持辅助功能接口的应用级操作，或改用 X11 会话')
    }
    const windowId = parseX11WindowId(args?.windowId, true)
    const win = await findX11Window(deps, windowId)
    if (!win) {
      throw makeError('stale_ref', '找不到指定窗口，窗口可能已关闭')
    }
    return {ok: true}
  }

  async function click(args = {}) {
    const ref = parseRef(args?.ref)
    const deps = await probeEnv()
    if (deps.session === 'none') {
      throw makeError('unsupported', '未检测到图形会话（DISPLAY）')
    }

    if (deps.session === 'wayland') {
      if (!deps.atspi) {
        throw makeError('unsupported', 'Wayland 下未安装 python3-gi/AT-SPI，无法执行应用级点击，或改用 X11 会话')
      }
      if (ref === undefined && (args?.x !== undefined || args?.y !== undefined)) {
        throw makeError('unsupported', 'Wayland 下不支持坐标点击；仅支持辅助功能接口的应用级操作，或改用 X11 会话')
      }
      const res = await runAtspi({op: 'wayland_click', ref: ref ?? null, maxDepth: 6, maxNodes: 200})
      if (!res.ok) {
        throw makeError(res.code || 'background_unsupported', String(res.message || 'Wayland AT-SPI 点击失败'))
      }
      return {ok: true, via: 'atspi'}
    }

    // X11 background click
    const windowId = parseX11WindowId(args?.windowId, true)
    const expected = expectField(args)
    if (ref !== undefined) {
      if (!deps.atspi) {
        throw makeError('unsupported', '未安装 python3-gi/AT-SPI，无法按元素 ref 点击，请改用带窗口 ID 的坐标点击')
      }
      const win = await findX11Window(deps, windowId)
      if (!win) {
        throw makeError('stale_ref', '找不到指定窗口，窗口可能已关闭')
      }
      const res = await runAtspi({
        op: 'click_ref',
        ...windowQuery(win),
        ref,
        ...expected,
        maxDepth: 6,
        maxNodes: 200,
      })
      if (!res.ok) {
        if (res.code === 'not_found') {
          throw makeError('stale_ref', '找不到指定的界面元素，界面可能已变化，请重新获取界面树')
        }
        throw atspiFailure(res, 'AT-SPI 点击失败')
      }
      if (res.method === 'action') return {ok: true, via: 'atspi'}
      // 元素已由 AT-SPI 找到并核对过，只是没有动作接口：按它的中心发送 XSendEvent。
      if (res.method === 'coords') {
        if (!deps.python3) {
          throw makeError('unsupported', '缺少 python3，无法通过 XSendEvent 发送后台点击事件')
        }
        await runXSend({op: 'click', windowId, button: 1, amount: 1, x: Math.round(res.x), y: Math.round(res.y)})
        return {ok: true, via: 'xsend'}
      }
      throw makeError('background_unsupported', '目标元素不支持后台点击操作')
    }

    const x = parseFiniteCoord(args?.x, 'x')
    const y = parseFiniteCoord(args?.y, 'y')
    let win = null
    if (deps.atspi) {
      win = await findX11Window(deps, windowId)
      if (!win) {
        throw makeError('stale_ref', '找不到指定窗口，窗口可能已关闭')
      }
      // 超时等异常原样抛出（保留错误码），绝不再补发 XSendEvent：脚本可能已经执行了动作，只是回包没赶上。
      const res = await runAtspi(
        {op: 'click_at', ...windowQuery(win), x, y, ...expected, maxDepth: 8, maxNodes: 300},
        timeoutMs
      )
      if (res.ok && res.method === 'action') return {ok: true, via: 'atspi'}
      if (res.ok) {
        // 窗口在 AT-SPI 里，但坐标处没有可动作的控件。GTK/Qt 会忽略合成事件，回退只会得到假成功。
        throw makeError('background_unsupported', '坐标处没有可在后台触发的控件，未执行点击；请读取界面树后按控件编号操作')
      }
      if (res.code !== 'not_found') throw atspiFailure(res, 'AT-SPI 坐标点击失败')
      // 只有 AT-SPI 明确找不到该窗口（目标没有 AT-SPI）时才回退 XSendEvent。
    } else if ('expect' in expected && expected.expect !== null) {
      win = await findX11Window(deps, windowId)
    }
    if (!fallbackAllowed(expected, win)) {
      throw makeError('stale_ref', '无法通过辅助功能接口核对坐标处的控件，界面可能已变化，请重新读取界面树后再点击')
    }
    if (!deps.python3) {
      throw makeError('unsupported', '缺少 python3，无法通过 XSendEvent 执行 X11 后台坐标点击')
    }
    await runXSend({op: 'click', windowId, button: 1, amount: 1, x, y})
    return {ok: true, via: 'xsend'}
  }

  async function type(args = {}) {
    const text = args?.text
    if (typeof text !== 'string' || text.length === 0 || text.length > 10000) {
      throw makeError('invalid_args', '输入文本必须为 1..10000 字的非空字符串')
    }
    const ref = parseRef(args?.ref)

    const deps = await probeEnv()
    if (deps.session === 'none') {
      throw makeError('unsupported', '未检测到图形会话（DISPLAY）')
    }

    if (deps.session === 'wayland') {
      if (!deps.atspi) {
        throw makeError('unsupported', 'Wayland 下未安装 python3-gi/AT-SPI，无法执行应用级文本输入，或改用 X11 会话')
      }
      const res = await runAtspi({op: 'wayland_type', ref: ref ?? null, text, maxDepth: 6, maxNodes: 200})
      if (!res.ok) {
        throw makeError(res.code || 'background_unsupported', String(res.message || 'Wayland AT-SPI 文本输入失败'))
      }
      return {ok: true, via: 'atspi'}
    }

    // X11 background type
    const windowId = parseX11WindowId(args?.windowId, true)
    if (ref !== undefined) {
      if (!deps.atspi) {
        throw makeError('unsupported', '未安装 python3-gi/AT-SPI，无法按元素 ref 输入')
      }
      const win = await findX11Window(deps, windowId)
      if (!win) {
        throw makeError('stale_ref', '找不到指定窗口，窗口可能已关闭')
      }
      const res = await runAtspi({
        op: 'type_ref',
        ...windowQuery(win),
        ref,
        ...expectField(args),
        text,
        maxDepth: 6,
        maxNodes: 200,
      })
      if (!res.ok) {
        if (res.code === 'not_found') {
          throw makeError('stale_ref', '找不到指定的界面元素，界面可能已变化，请重新获取界面树')
        }
        throw atspiFailure(res, 'AT-SPI 文本输入失败')
      }
      return {ok: true, via: 'atspi'}
    }

    if (deps.atspi) {
      let win = null
      try {
        win = await findX11Window(deps, windowId)
      } catch {
        win = null
      }
      if (win) {
        const res = await runAtspi({op: 'type_window_focused', ...windowQuery(win), text})
        if (!res.ok && res.code === 'password_field') {
          throw makeError('password_field', String(res.message || '目标窗口当前焦点位于密码框，已阻止输入'))
        }
        if (res.ok && res.method === 'editable') {
          return {ok: true, via: 'atspi'}
        }
        // 脚本没能定位到唯一窗口（未找到或有多个候选）时没做过密码框检查，回退按键输入前补查一次（候选窗口全部检查）。
        if (!res.ok && (await checkWindowFocusedPassword(deps, win))) {
          throw makeError('password_field', '目标窗口当前焦点位于密码框，已阻止输入')
        }
      }
    }

    if (!deps.xdotool) {
      throw makeError('missing_dependency', '缺少 xdotool，无法执行后台定向文本输入')
    }
    await runCmd(
      'xdotool',
      ['type', '--window', windowId, '--clearmodifiers', '--delay', '12', '--', text],
      timeoutMs,
      'xdotool 后台定向输入文字失败'
    )
    return {ok: true, via: 'xsend'}
  }

  async function key(args = {}) {
    const normKey = normalizeLinuxKey(args?.key)
    const normMods = normalizeLinuxModifiers(args?.modifiers)

    const deps = await probeEnv()
    if (deps.session === 'none') {
      throw makeError('unsupported', '未检测到图形会话（DISPLAY）')
    }
    if (deps.session === 'wayland') {
      throw makeError('unsupported', 'Wayland 下不支持全局按键；仅支持辅助功能接口的应用级操作，或改用 X11 会话')
    }

    const windowId = parseX11WindowId(args?.windowId, true)
    if (!deps.xdotool) {
      throw makeError('missing_dependency', '缺少 xdotool，无法执行后台定向按键')
    }

    const allowInPassword =
      (normKey === 'esc' && normMods.length === 0) ||
      (normKey === 'tab' && (normMods.length === 0 || (normMods.length === 1 && normMods[0] === 'shift')))

    if (!allowInPassword && deps.atspi) {
      let win = null
      try {
        win = await findX11Window(deps, windowId)
      } catch {
        win = null
      }
      if (await checkWindowFocusedPassword(deps, win)) {
        throw makeError('password_field', '目标窗口当前焦点位于密码框，已阻止按键输入')
      }
    }

    const combo = toXdotoolKey(normKey, normMods)
    await runCmd(
      'xdotool',
      ['key', '--window', windowId, '--clearmodifiers', combo],
      timeoutMs,
      'xdotool 后台定向发送快捷键失败'
    )
    return {ok: true, via: 'xsend'}
  }

  async function scroll(args = {}) {
    const rawDir = typeof args?.direction === 'string' ? args.direction.trim().toLowerCase() : ''
    if (!SCROLL_DIRECTIONS.has(rawDir)) {
      throw makeError('invalid_args', '滚动方向必须是 up / down / left / right')
    }
    const amount = parseBoundInt(args?.amount, 3, 1, 100, 'amount')
    const hasX = args?.x !== undefined && args?.x !== null
    const hasY = args?.y !== undefined && args?.y !== null
    if (hasX !== hasY) {
      throw makeError('invalid_args', '滚动坐标 x 与 y 必须同时提供或同时省略')
    }
    const x = hasX ? parseFiniteCoord(args.x, 'x') : undefined
    const y = hasY ? parseFiniteCoord(args.y, 'y') : undefined

    const deps = await probeEnv()
    if (deps.session === 'none') {
      throw makeError('unsupported', '未检测到图形会话（DISPLAY）')
    }
    if (deps.session === 'wayland') {
      throw makeError('unsupported', 'Wayland 下不支持全局滚动；仅支持辅助功能接口的应用级操作，或改用 X11 会话')
    }

    const windowId = parseX11WindowId(args?.windowId, true)
    if (deps.atspi) {
      const win = await findX11Window(deps, windowId)
      if (!win) {
        throw makeError('stale_ref', '找不到指定窗口，窗口可能已关闭')
      }
      // 与坐标点击相同：超时等异常原样抛出，不补发 XSendEvent，避免重复滚动。
      const res = await runAtspi(
        {op: 'scroll', ...windowQuery(win), direction: rawDir, amount, x: x ?? null, y: y ?? null, maxDepth: 8, maxNodes: 300},
        timeoutMs
      )
      if (res.ok && res.method === 'value') return {ok: true, via: 'atspi'}
      if (res.ok) {
        throw makeError('background_unsupported', '目标窗口中没有可在后台滚动的' + (rawDir === 'up' || rawDir === 'down' ? '纵向' : '横向') + '滚动条，未执行滚动')
      }
      if (res.code !== 'not_found') throw atspiFailure(res, 'AT-SPI 滚动失败')
      // 只有 AT-SPI 明确找不到该窗口（目标没有 AT-SPI）时才回退 XSendEvent。
    }
    if (!deps.python3) {
      throw makeError('unsupported', '缺少 python3，无法通过 XSendEvent 执行 X11 后台滚动操作')
    }

    const button = X11_SCROLL_BUTTON[rawDir]
    await runXSend({
      op: 'scroll',
      windowId,
      button,
      amount,
      x: x ?? null,
      y: y ?? null,
    })
    return {ok: true, via: 'xsend'}
  }

  // Linux 下无法在不抢占按键或额外提权的前提下可靠区分实体 Esc，如实返回不支持。
  function watchEsc() {
    return {supported: false, active: false, reason: 'unsupported', stop() {}}
  }

  function stop() {
    probeCache = null
  }

  return {
    platform: 'linux',
    status,
    listWindows,
    getTree,
    screenshot,
    focus,
    click,
    type,
    key,
    scroll,
    watchEsc,
    stop,
  }
}
