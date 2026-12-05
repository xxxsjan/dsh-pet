'use strict';
/**
 * 系统窗口调整：对齐 danmu-ji 的 win_adjust.rs——客户区目标 + DPI 换算 + 回读补偿；
 * 改样式后按目标再调一次尺寸，避免白边。
 *
 * 不引入 ffi 依赖：用一次性 PowerShell Add-Type 调 user32 / dwmapi。
 * **绝不能 sync 调 PowerShell**：execFileSync 会堵死 Electron 主进程，这里只走异步。
 *
 * 目标窗口可能是别的进程：只做读取 + SetWindowPos / SetWindowLong / DWM 属性，不注入、不持久化。
 * 标题栏样式备份在 Node 进程内存里（PowerShell 是一次性进程，C# 静态 Map 跨不过进程），重启后丢失。
 * @module dsh-pet/runtime/electron-helper/main/win-adjust
 */
const { execFile } = require('node:child_process');

const PS_TIMEOUT_MS = 8000;
const MIN_SIZE = 50;
const MAX_SIZE = 10000;
const SWP_NOSIZE = 0x0001;
const SWP_NOMOVE = 0x0002;
const SWP_NOZORDER = 0x0004;
const SWP_NOACTIVATE = 0x0010;
const SWP_FRAMECHANGED = 0x0020;
const SW_RESTORE = 9;
const MONITOR_DEFAULTTONEAREST = 2;

/** Add-Type 的共享 P/Invoke 定义：每个命令脚本都会重新编译一次（PowerShell 是一次性进程）。 */
const P_INVOKE = `
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;

public static class DshPetWinAdjust {
  public delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);

  [StructLayout(LayoutKind.Sequential)]
  public struct RECT { public int Left; public int Top; public int Right; public int Bottom; }

  [StructLayout(LayoutKind.Sequential)]
  public struct MONITORINFO { public int cbSize; public RECT rcMonitor; public RECT rcWork; public uint dwFlags; }

  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumWindowsProc cb, IntPtr lParam);
  [DllImport("user32.dll")] public static extern IntPtr GetWindow(IntPtr hWnd, uint uCmd);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool IsWindow(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr hWnd);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetWindowTextW(IntPtr hWnd, StringBuilder sb, int max);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetClassNameW(IntPtr hWnd, StringBuilder sb, int max);
  [DllImport("user32.dll")] public static extern bool GetClientRect(IntPtr hWnd, out RECT r);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr hWnd, out RECT r);
  [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr hWnd, IntPtr after, int x, int y, int cx, int cy, uint flags);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hWnd, int cmd);
  [DllImport("user32.dll")] public static extern int GetWindowLong(IntPtr hWnd, int index);
  [DllImport("user32.dll")] public static extern int SetWindowLong(IntPtr hWnd, int index, int value);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint pid);
  [DllImport("user32.dll")] public static extern IntPtr MonitorFromWindow(IntPtr hWnd, uint flags);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern bool GetMonitorInfoW(IntPtr monitor, ref MONITORINFO info);
  [DllImport("user32.dll")] public static extern bool SetProcessDpiAwarenessContext(IntPtr context);
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] public static extern uint GetDpiForWindow(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool AdjustWindowRectExForDpi(ref RECT r, int style, bool menu, int exStyle, uint dpi);
  [DllImport("user32.dll")] public static extern bool AdjustWindowRectEx(ref RECT r, int style, bool menu, int exStyle);
  [DllImport("dwmapi.dll")] public static extern int DwmGetWindowAttribute(IntPtr hWnd, int attr, out int value, int size);
  [DllImport("dwmapi.dll")] public static extern int DwmSetWindowAttribute(IntPtr hWnd, int attr, ref int value, int size);
  [DllImport("shell32.dll")] public static extern bool IsUserAnAdmin();

  const int GWL_STYLE = -16;
  const int GWL_EXSTYLE = -20;
  const uint GW_OWNER = 4;
  const int DWMWA_CLOAKED = 14;
  const int DWMWA_BORDER_COLOR = 35;
  const int DWMWA_COLOR_NONE = -2;
  const int DWMWA_COLOR_DEFAULT = -1;
  const int WS_CHILD = 0x40000000;
  const int WS_CAPTION = 0x00c00000;
  const int WS_THICKFRAME = 0x00040000;
  const int WS_SYSMENU = 0x00080000;
  const int WS_MINIMIZEBOX = 0x00020000;
  const int WS_MAXIMIZEBOX = 0x00010000;
  const int WS_BORDER = 0x00800000;
  const int WS_DLGFRAME = 0x00400000;
  const int WS_EX_TOOLWINDOW = 0x00000080;
  const int WS_EX_WINDOWEDGE = 0x00000100;
  const int WS_EX_CLIENTEDGE = 0x00000200;
  const int WS_EX_DLGMODALFRAME = 0x00000001;
  const int WS_EX_STATICEDGE = 0x00020000;
  const int FRAME_MASK = WS_CAPTION | WS_THICKFRAME;
  const int EX_FRAME_MASK = WS_EX_WINDOWEDGE | WS_EX_CLIENTEDGE | WS_EX_DLGMODALFRAME | WS_EX_STATICEDGE;
  const int CAPTION_EXTRA_MASK = WS_SYSMENU | WS_MINIMIZEBOX | WS_MAXIMIZEBOX | WS_BORDER | WS_DLGFRAME;

  public class WindowInfo {
    public long Hwnd { get; set; }
    public string Title { get; set; }
    public uint Pid { get; set; }
    public int ClientW { get; set; }
    public int ClientH { get; set; }
    public bool Minimized { get; set; }
    public bool CaptionVisible { get; set; }
  }

  public class Result {
    public bool ok { get; set; }
    public string error { get; set; }
    public WindowInfo info { get; set; }
    public int style { get; set; }
    public int exStyle { get; set; }
  }

  static Result Fail(string msg) { return new Result { ok = false, error = msg }; }
  static Result Ok(IntPtr h) { return new Result { ok = true, info = RefreshInfo(h) }; }

  static string Title(IntPtr h) {
    StringBuilder sb = new StringBuilder(512);
    if (GetWindowTextW(h, sb, sb.Capacity) <= 0) return "";
    return sb.ToString();
  }

  static bool Client(IntPtr h, out int w, out int hgt) {
    w = 0; hgt = 0;
    RECT r;
    if (!GetClientRect(h, out r)) return false;
    w = r.Right - r.Left;
    hgt = r.Bottom - r.Top;
    return w > 0 && hgt > 0;
  }

  static bool Outer(IntPtr h, out int w, out int hgt) {
    w = 0; hgt = 0;
    RECT r;
    if (!GetWindowRect(h, out r)) return false;
    w = r.Right - r.Left;
    hgt = r.Bottom - r.Top;
    return w > 0 && hgt > 0;
  }

  public static WindowInfo RefreshInfo(IntPtr h) {
    int cw, ch;
    Client(h, out cw, out ch);
    int style = GetWindowLong(h, GWL_STYLE);
    return new WindowInfo {
      Hwnd = h.ToInt64(),
      Title = Title(h),
      Pid = 0,
      ClientW = cw,
      ClientH = ch,
      Minimized = IsIconic(h),
      CaptionVisible = (style & WS_CAPTION) != 0
    };
  }

  /// 客户区目标 → 外框：优先 AdjustWindowRectExForDpi（按窗口真实样式与 DPI），失败回退非 DPI 版。
  static bool OuterForClient(IntPtr h, int cw, int ch, out int ow, out int oh) {
    ow = 0; oh = 0;
    int style = GetWindowLong(h, GWL_STYLE);
    int ex = GetWindowLong(h, GWL_EXSTYLE);
    RECT r = new RECT { Left = 0, Top = 0, Right = cw, Bottom = ch };
    uint dpi = GetDpiForWindow(h);
    bool ok = false;
    if (dpi > 0) ok = AdjustWindowRectExForDpi(ref r, style, false, ex, dpi);
    if (!ok) {
      r = new RECT { Left = 0, Top = 0, Right = cw, Bottom = ch };
      ok = AdjustWindowRectEx(ref r, style, false, ex);
    }
    if (!ok) return false;
    ow = r.Right - r.Left;
    oh = r.Bottom - r.Top;
    return ow > 0 && oh > 0;
  }

  static Result ResizeCore(IntPtr h, int w, int hgt) {
    if (!IsWindow(h)) return Fail("窗口已关闭");
    if (IsIconic(h)) ShowWindow(h, ${SW_RESTORE});
    int ow, oh;
    if (!OuterForClient(h, w, hgt, out ow, out oh)) return Fail("计算窗口边框失败");
    if (!SetWindowPos(h, IntPtr.Zero, 0, 0, ow, oh, ${SWP_NOMOVE | SWP_NOZORDER | SWP_NOACTIVATE})) return Fail("调整窗口失败（可能被系统或权限拒绝）");
    // 回读客户区：有偏差就按 1:1 补一次（对齐 danmu-ji / sj-app）。
    int gotW, gotH;
    if (Client(h, out gotW, out gotH) && (gotW != w || gotH != hgt)) {
      int curW, curH;
      if (Outer(h, out curW, out curH)) {
        int fixW = curW + (w - gotW);
        int fixH = curH + (hgt - gotH);
        if (fixW > 0 && fixH > 0) SetWindowPos(h, IntPtr.Zero, 0, 0, fixW, fixH, ${SWP_NOMOVE | SWP_NOZORDER | SWP_NOACTIVATE});
      }
    }
    return Ok(h);
  }

  public static Result Resize(IntPtr h, int w, int hgt) {
    return ResizeCore(h, w, hgt);
  }

  public static Result Center(IntPtr h) {
    if (!IsWindow(h)) return Fail("窗口已关闭");
    if (IsIconic(h)) ShowWindow(h, ${SW_RESTORE});
    IntPtr mon = MonitorFromWindow(h, ${MONITOR_DEFAULTTONEAREST});
    MONITORINFO info = new MONITORINFO();
    info.cbSize = Marshal.SizeOf(typeof(MONITORINFO));
    if (mon == IntPtr.Zero || !GetMonitorInfoW(mon, ref info)) return Fail("读取显示器工作区失败");
    int w, hgt;
    if (!Outer(h, out w, out hgt)) return Fail("读取窗口位置失败");
    int x = info.rcWork.Left + ((info.rcWork.Right - info.rcWork.Left) - w) / 2;
    int y = info.rcWork.Top + ((info.rcWork.Bottom - info.rcWork.Top) - hgt) / 2;
    if (!SetWindowPos(h, IntPtr.Zero, x, y, 0, 0, ${SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE})) return Fail("窗口居中失败");
    return Ok(h);
  }

  static void ApplyFrameChanged(IntPtr h) {
    SetWindowPos(h, IntPtr.Zero, 0, 0, 0, 0, ${SWP_NOSIZE | SWP_NOMOVE | SWP_NOZORDER | SWP_NOACTIVATE | SWP_FRAMECHANGED});
  }

  static void SetBorderNone(IntPtr h, bool none) {
    // danmu-ji：DWMWA_COLOR_NONE = 0xFFFFFFFE，恢复默认 = 0xFFFFFFFF（都按 int 传 -2/-1）。
    int color = none ? DWMWA_COLOR_NONE : DWMWA_COLOR_DEFAULT;
    DwmSetWindowAttribute(h, DWMWA_BORDER_COLOR, ref color, sizeof(int));
  }

  /// 隐藏标题栏：备份 style + exStyle，清样式与边框，改完按目标客户区再调一次尺寸（防白边）。
  public static Result HideCaption(IntPtr h, int targetW, int targetH) {
    if (!IsWindow(h)) return Fail("窗口已关闭");
    int style = GetWindowLong(h, GWL_STYLE);
    int ex = GetWindowLong(h, GWL_EXSTYLE);
    int nextStyle = style & ~(FRAME_MASK | CAPTION_EXTRA_MASK);
    int nextEx = ex & ~EX_FRAME_MASK;
    SetWindowLong(h, GWL_STYLE, nextStyle);
    SetWindowLong(h, GWL_EXSTYLE, nextEx);
    SetBorderNone(h, true);
    ApplyFrameChanged(h);
    if (targetW > 0 && targetH > 0) ResizeCore(h, targetW, targetH);
    Result r = Ok(h);
    r.style = style;
    r.exStyle = ex;
    return r;
  }

  /// 恢复标题栏：有备份就精确回填 style + exStyle，否则按默认样式补回；改完同样再调一次尺寸。
  public static Result ShowCaption(IntPtr h, int style, int exStyle, int targetW, int targetH) {
    if (!IsWindow(h)) return Fail("窗口已关闭");
    if (style != 0) SetWindowLong(h, GWL_STYLE, style);
    else SetWindowLong(h, GWL_STYLE, GetWindowLong(h, GWL_STYLE) | FRAME_MASK | CAPTION_EXTRA_MASK);
    if (exStyle != 0) SetWindowLong(h, GWL_EXSTYLE, exStyle);
    SetBorderNone(h, false);
    ApplyFrameChanged(h);
    if (targetW > 0 && targetH > 0) ResizeCore(h, targetW, targetH);
    return Ok(h);
  }

  public static List<WindowInfo> ListWindows(uint selfPid) {
    List<WindowInfo> list = new List<WindowInfo>();
    EnumWindows((h, l) => {
      if (!IsWindowVisible(h)) return true;
      if ((GetWindowLong(h, GWL_STYLE) & WS_CHILD) != 0) return true;
      if (GetWindow(h, GW_OWNER) != IntPtr.Zero) return true;
      int cloaked = 0;
      DwmGetWindowAttribute(h, DWMWA_CLOAKED, out cloaked, sizeof(int));
      if (cloaked != 0) return true;
      uint pid;
      GetWindowThreadProcessId(h, out pid);
      if (pid == selfPid) return true;
      int ex = GetWindowLong(h, GWL_EXSTYLE);
      if ((ex & WS_EX_TOOLWINDOW) != 0) return true;
      StringBuilder title = new StringBuilder(512);
      if (GetWindowTextW(h, title, title.Capacity) <= 0) return true;
      StringBuilder cls = new StringBuilder(256);
      GetClassNameW(h, cls, cls.Capacity);
      string c = cls.ToString();
      if (c == "Progman" || c == "WorkerW" || c == "Shell_TrayWnd" || c == "Shell_SecondaryTrayWnd" || c == "ForegroundStaging") return true;
      int cw, ch;
      if (!Client(h, out cw, out ch)) return true;
      WindowInfo wi = RefreshInfo(h);
      wi.Pid = pid;
      list.Add(wi);
      return true;
    }, IntPtr.Zero);
    return list;
  }

  public static bool IsAdmin() { return IsUserAnAdmin(); }
}
`;

/** 每条命令都拼一份 Add-Type：PowerShell 进程用完即退，编译开销约几百毫秒。 */
function buildScript(command) {
  return [
    "$ErrorActionPreference = 'Stop'",
    '[Console]::OutputEncoding = [System.Text.Encoding]::UTF8',
    'Add-Type -TypeDefinition @"',
    P_INVOKE,
    '"@',
    '[void][DshPetWinAdjust]::SetProcessDpiAwarenessContext([IntPtr](-4))',
    '[void][DshPetWinAdjust]::SetProcessDPIAware()',
    command,
  ].join('\n');
}

/**
 * 异步跑一段 PowerShell，返回 stdout。
 * @param {string} command - 追加在 Add-Type 之后的 PowerShell 语句。
 * @returns {Promise<string>}
 */
function runPowerShell(command) {
  return new Promise((resolve, reject) => {
    execFile(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', buildScript(command)],
      { windowsHide: true, timeout: PS_TIMEOUT_MS, maxBuffer: 4 * 1024 * 1024 },
      (error, stdout, stderr) => {
        if (error) {
          const detail = String(stderr || '').trim() || error.message;
          reject(new Error(`PowerShell 执行失败：${detail}`));
          return;
        }
        resolve(String(stdout || ''));
      },
    );
  });
}

/**
 * 把 stdout 按行解析成 JSON，忽略非 JSON 行（PowerShell 偶尔会混入警告）。
 * @param {string} text
 * @returns {Array<Record<string, unknown>>}
 */
function parseJsonLines(text) {
  const out = [];
  for (const raw of String(text).split(/\r?\n/)) {
    const line = raw.replace(/^\uFEFF/, '').trim();
    if (!line) continue;
    try {
      const value = JSON.parse(line);
      if (value && typeof value === 'object') out.push(value);
    } catch {
      /* 非 JSON 行忽略 */
    }
  }
  return out;
}

/**
 * 取最后一条结果；PS 失败时返回的对象带 ok=false。
 * @param {string} text
 * @returns {Record<string, unknown>}
 */
function readResult(text) {
  const rows = parseJsonLines(text);
  const row = rows[rows.length - 1];
  if (!row) throw new Error('窗口调整没有返回结果');
  if (row.ok === false) throw new Error(String(row.error || '窗口调整失败'));
  return row;
}

/**
 * @param {unknown} value
 * @returns {string} 合法十进制 HWND 字符串；非法返回空串。
 */
function normalizeHwnd(value) {
  const text = String(value == null ? '' : value).trim();
  if (!/^\d{1,20}$/.test(text)) return '';
  const n = Number(text);
  return Number.isSafeInteger(n) && n > 0 ? text : '';
}

/**
 * @param {unknown} value
 * @returns {number|null} 50..10000 的整数；越界返回 null。
 */
function normalizeSize(value) {
  const n = Number(value);
  if (!Number.isInteger(n) || n < MIN_SIZE || n > MAX_SIZE) return null;
  return n;
}

/** 当前 helper 是否为管理员（高完整性）进程：决定能否改管理员窗口。进程内权限不变，缓存一次。 */
let elevatedCache = null;
async function isElevated() {
  if (process.platform !== 'win32') return false;
  if (elevatedCache !== null) return elevatedCache;
  const text = await runPowerShell("if ([DshPetWinAdjust]::IsAdmin()) { 'admin' } else { 'normal' }");
  elevatedCache = /(^|\s)admin(\s|$)/.test(String(text));
  return elevatedCache;
}

/** 标题栏样式备份：HWND → { style, exStyle }。PowerShell 是一次性进程，备份只能放 Node 侧。 */
const captionStyles = new Map();

/** 把 C# 的 WindowInfo（PascalCase）映射成前端结构。 */
function mapInfo(info) {
  return {
    hwnd: String(info && info.Hwnd || ''),
    title: String(info && info.Title || ''),
    clientW: Number(info && info.ClientW) || 0,
    clientH: Number(info && info.ClientH) || 0,
    captionVisible: !!(info && info.CaptionVisible),
  };
}

/**
 * 枚举可见、有标题、非本进程的顶层窗口，按标题排序（对齐 danmu-ji）。
 * @returns {Promise<Array<{hwnd:string,title:string,clientW:number,clientH:number,captionVisible:boolean}>>}
 */
async function listWindows() {
  if (process.platform !== 'win32') return [];
  const text = await runPowerShell(
    `[DshPetWinAdjust]::ListWindows(${process.pid}) | Sort-Object Title | ForEach-Object { $_ | ConvertTo-Json -Compress }`,
  );
  return parseJsonLines(text)
    .map((row) => ({
      hwnd: String(row.Hwnd || ''),
      title: String(row.Title || ''),
      clientW: Number(row.ClientW) || 0,
      clientH: Number(row.ClientH) || 0,
      captionVisible: !!row.CaptionVisible,
    }))
    .filter((row) => normalizeHwnd(row.hwnd) && row.title);
}

/**
 * 把目标窗口客户区改成 width × height，返回改后的实际窗口信息。
 * @returns {Promise<{hwnd:string,title:string,clientW:number,clientH:number,captionVisible:boolean}>}
 */
async function resizeWindow(hwnd, width, height) {
  const h = normalizeHwnd(hwnd);
  const w = normalizeSize(width);
  const hgt = normalizeSize(height);
  if (!h || w == null || hgt == null) throw new Error('窗口或尺寸参数无效');
  const text = await runPowerShell(
    `[DshPetWinAdjust]::Resize([IntPtr]${h}, ${w}, ${hgt}) | ConvertTo-Json -Compress`,
  );
  const result = readResult(text);
  return mapInfo(result.info);
}

/**
 * 在目标窗口所在显示器的工作区里居中，返回改后的实际窗口信息。
 * @returns {Promise<{hwnd:string,title:string,clientW:number,clientH:number,captionVisible:boolean}>}
 */
async function centerWindow(hwnd) {
  const h = normalizeHwnd(hwnd);
  if (!h) throw new Error('窗口参数无效');
  const text = await runPowerShell(`[DshPetWinAdjust]::Center([IntPtr]${h}) | ConvertTo-Json -Compress`);
  return mapInfo(readResult(text).info);
}

/**
 * 隐藏标题栏与边框，备份 style + exStyle，改完按目标客户区再调一次尺寸。
 * @returns {Promise<{hwnd:string,title:string,clientW:number,clientH:number,captionVisible:boolean}>}
 */
async function hideWindowCaption(hwnd, width, height) {
  const h = normalizeHwnd(hwnd);
  if (!h) throw new Error('窗口参数无效');
  const w = normalizeSize(width);
  const hgt = normalizeSize(height);
  const text = await runPowerShell(
    `[DshPetWinAdjust]::HideCaption([IntPtr]${h}, ${w == null ? 0 : w}, ${hgt == null ? 0 : hgt}) | ConvertTo-Json -Compress`,
  );
  const result = readResult(text);
  const style = Number(result.style);
  const exStyle = Number(result.exStyle);
  if (Number.isInteger(style) && Number.isInteger(exStyle)) captionStyles.set(h, { style, exStyle });
  return mapInfo(result.info);
}

/**
 * 恢复标题栏：有备份精确回填，没有就按默认样式补回；改完同样按目标再调一次尺寸。
 * @returns {Promise<{hwnd:string,title:string,clientW:number,clientH:number,captionVisible:boolean}>}
 */
async function showWindowCaption(hwnd, width, height) {
  const h = normalizeHwnd(hwnd);
  if (!h) throw new Error('窗口参数无效');
  const w = normalizeSize(width);
  const hgt = normalizeSize(height);
  const backup = captionStyles.get(h) || { style: 0, exStyle: 0 };
  const text = await runPowerShell(
    `[DshPetWinAdjust]::ShowCaption([IntPtr]${h}, ${backup.style}, ${backup.exStyle}, ${w == null ? 0 : w}, ${hgt == null ? 0 : hgt}) | ConvertTo-Json -Compress`,
  );
  const result = readResult(text);
  captionStyles.delete(h);
  return mapInfo(result.info);
}

module.exports = {
  listWindows,
  resizeWindow,
  centerWindow,
  hideWindowCaption,
  showWindowCaption,
  isElevated,
  normalizeHwnd,
  normalizeSize,
  parseJsonLines,
  MIN_SIZE,
  MAX_SIZE,
};