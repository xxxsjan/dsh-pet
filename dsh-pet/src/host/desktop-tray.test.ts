/**
 * 桌面托盘的行为契约（runtime/electron-helper/main/tray.js + main/tray-menu.js）。
 *
 * 三条行为必须成立：快照的 on 来自配置、点一下写回相反的一档、退出项按运行形态决定自己退还是交给宿主。
 * 依赖全由调用方注入（含 Electron 的 Tray/BrowserWindow/ipcMain），所以这里不需要真的 Electron。
 */
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

interface PetSnapshot {
  id: string;
  name: string;
  display: string;
  on: boolean;
}
interface TraySnapshot {
  pets: PetSnapshot[];
  obsCapture: boolean;
  canQuit: boolean;
}
interface ActionResult {
  ok: boolean;
  error?: string;
}
interface TrayApi {
  start(): Promise<void>;
  refresh(): Promise<void>;
  exists(): boolean;
  destroy(): void;
  snapshot(): Promise<TraySnapshot | null>;
  togglePet(id: string): Promise<ActionResult>;
  toggleObs(): Promise<ActionResult>;
  quit(): void;
}

const { createTray } = createRequire(import.meta.url)('../../runtime/electron-helper/main/tray.js') as {
  createTray(deps: Record<string, unknown>): TrayApi;
};

type Handler = (event: unknown, ...args: unknown[]) => unknown;

/** 造一套假依赖：记录宿主请求、IPC 频道、推送状态与退出调用。 */
function harness(options: {
  appMode?: boolean;
  isBridge?: boolean;
  canQuit?: boolean;
  pets?: Array<Record<string, unknown>>;
  obsCaptureEnabled?: boolean;
  trayEnabled?: boolean;
}) {
  const requests: string[] = [];
  const bodies: string[] = [];
  const quits: string[] = [];
  const handlers = new Map<string, Handler>();
  const sent: Array<{ channel: string; payload: unknown }> = [];
  const trayEvents = new Map<string, () => void>();
  const windows: FakeWindow[] = [];
  let pets = options.pets ?? [];
  let obsEnabled = options.obsCaptureEnabled;

  class FakeWindow {
    webContents = {
      send: (channel: string, payload: unknown) => sent.push({ channel, payload }),
    };
    destroyed = false;
    constructor(_opts: unknown) {
      windows.push(this);
    }
    on(_event: string, _cb: unknown): void {}
    loadFile(): Promise<void> {
      return Promise.resolve();
    }
    setBounds(_bounds: unknown, _animate?: boolean): void {}
    show(): void {}
    focus(): void {}
    isDestroyed(): boolean {
      return this.destroyed;
    }
    close(): void {
      this.destroyed = true;
    }
  }

  const BrowserWindow = Object.assign(
    function (this: unknown, opts: unknown) {
      return new FakeWindow(opts);
    },
    { fromWebContents: (sender: unknown) => (sender === windows[0] ? windows[0] : null) },
  );
  class FakeTray {
    setToolTip(): void {}
    on(event: string, cb: () => void): void {
      trayEvents.set(event, cb);
    }
    getBounds(): { x: number; y: number; width: number; height: number } {
      return { x: 100, y: 100, width: 16, height: 16 };
    }
    destroy(): void {}
  }

  const deps = {
    app: { quit: () => quits.push('app.quit') },
    Tray: FakeTray,
    nativeImage: {
      createFromPath: () => ({ isEmpty: () => false, resize: () => ({ setTemplateImage: () => {} }) }),
    },
    BrowserWindow,
    ipcMain: { handle: (channel: string, handler: Handler) => handlers.set(channel, handler) },
    screen: {
      getCursorScreenPoint: () => ({ x: 0, y: 0 }),
      getDisplayMatching: () => ({ workArea: { x: 0, y: 0, width: 1920, height: 1080 } }),
      getPrimaryDisplay: () => ({ workArea: { x: 0, y: 0, width: 1920, height: 1080 } }),
    },
    dpi: { forcedScale: 0, primaryScale: 0 },
    hostRequest: async (method: string, url: string, body?: string) => {
      requests.push(method + ' ' + url);
      if (body !== undefined) bodies.push(body);
      if (url.endsWith('/config')) {
        return {
          status: 200,
          body: JSON.stringify({
            main: {
              pets,
              ...(options.trayEnabled !== undefined ? { trayEnabled: options.trayEnabled } : {}),
              ...(obsEnabled !== undefined ? { obsCaptureEnabled: obsEnabled } : {}),
            },
          }),
        };
      }
      if (url.endsWith('/quit')) {
        return { status: 200, body: JSON.stringify({ canQuit: options.canQuit === true }) };
      }
      return { status: 200, body: '{}' };
    },
    callbackUrl: () => 'http://127.0.0.1:1/bridge',
    isBridge: options.isBridge ?? false,
    appMode: options.appMode ?? false,
    petRoute: '/blue-fish',
    platform: { templateImage: false },
    helperDir: '.',
  };

  const tray = createTray(deps);
  return {
    tray,
    requests,
    bodies,
    quits,
    handlers,
    sent,
    trayEvents,
    windows,
    setPets(next: Array<Record<string, unknown>>) {
      pets = next;
    },
  };
}

describe('createTray —— 快照与切换', () => {
  test('on 来自配置：含 desktop / both 的被打勾，web（历史档）/ none 不打勾', async () => {
    const { tray } = harness({
      pets: [
        { name: 'a', id: 'a', display: 'both' },
        { name: 'b', id: 'b', display: 'web' },
        { name: 'c', id: 'c', display: 'desktop' },
        { name: 'd', id: 'd', display: 'none' },
      ],
    });
    const snapshot = await tray.snapshot();
    assert.deepEqual(
      snapshot?.pets.map((pet) => pet.on),
      [true, false, true, false],
    );
  });

  test('点一下写回相反的一档：勾着的（both / desktop）→ none，其余（none / 历史 web）→ desktop', async () => {
    const cases: ReadonlyArray<readonly [string, string]> = [
      ['both', 'none'],
      ['web', 'desktop'],
      ['desktop', 'none'],
      ['none', 'desktop'],
    ];
    for (const [from, to] of cases) {
      const { tray, requests, bodies } = harness({ pets: [{ name: 'a', id: 'a', display: from }] });
      const result = await tray.togglePet('a');
      assert.equal(result.ok, true);
      assert.ok(requests.includes('POST /blue-fish/pet-display'), `display=${from} 时应把新值写回宿主`);
      assert.equal(
        (JSON.parse(bodies[0] ?? '{}') as { display?: string }).display,
        to,
        `display=${from} 应写成 ${to}（浏览器半侧已移除，不再写 web）`,
      );
    }
  });

  test('窗口模式来自配置，点一下 POST /obs-capture', async () => {
    const { tray, requests, bodies } = harness({
      pets: [{ name: 'a', id: 'a', display: 'both' }],
      obsCaptureEnabled: true,
    });
    assert.equal((await tray.snapshot())?.obsCapture, true);
    const result = await tray.toggleObs();
    assert.equal(result.ok, true);
    assert.ok(requests.includes('POST /blue-fish/obs-capture'));
    assert.equal((JSON.parse(bodies[0] ?? '{}') as { enabled?: boolean }).enabled, false);
  });
});

describe('createTray —— 退出项的分支', () => {
  test('应用模式：自己 app.quit()，不请求宿主', async () => {
    const { tray, quits, requests } = harness({
      appMode: true,
      pets: [{ name: 'a', id: 'a', display: 'both' }],
    });
    assert.equal((await tray.snapshot())?.canQuit, true);
    tray.quit();
    assert.deepEqual(quits, ['app.quit']);
    assert.equal(
      requests.some((request) => request.startsWith('POST') && request.endsWith('/quit')),
      false,
    );
  });

  test('bridge 且宿主允许：把退出交给宿主（自己退会被当成崩溃重启）', async () => {
    const { tray, quits, requests } = harness({
      isBridge: true,
      canQuit: true,
      pets: [{ name: 'a', id: 'a', display: 'both' }],
    });
    assert.equal((await tray.snapshot())?.canQuit, true);
    tray.quit();
    assert.deepEqual(quits, [], 'bridge 下不得自己退');
    assert.ok(requests.includes('POST /blue-fish/quit'), '必须把退出请求交给宿主');
  });

  test('bridge 且宿主不允许：快照里不出现退出按钮', async () => {
    const { tray } = harness({
      isBridge: true,
      canQuit: false,
      pets: [{ name: 'a', id: 'a', display: 'both' }],
    });
    assert.equal((await tray.snapshot())?.canQuit, false);
  });
});

describe('createTray —— 重建后刷新', () => {
  test('refresh 重读配置并把新快照推给已打开的弹窗', async () => {
    const h = harness({ pets: [{ name: 'a', id: 'a', display: 'both' }] });
    await h.tray.start();
    assert.equal(h.tray.exists(), true);
    h.trayEvents.get('click')?.();
    await new Promise((resolve) => setTimeout(resolve, 0));
    const ready = h.handlers.get('tray-menu:ready')?.({ sender: h.windows[0] });
    assert.deepEqual(
      (ready as TraySnapshot).pets.map((pet) => pet.on),
      [true],
    );
    h.setPets([{ name: 'a', id: 'a', display: 'web' }]);
    await h.tray.refresh();
    const pushed = h.sent.filter((item) => item.channel === 'tray-menu:state');
    assert.equal(pushed.length, 1, 'refresh 应推一次新快照');
    assert.deepEqual(
      (pushed[0]?.payload as TraySnapshot).pets.map((pet) => pet.on),
      [false],
      '配置变了开关要跟着变',
    );
  });

  test('托盘开关关掉或没有宠物时，不建托盘也不刷新', async () => {
    const disabled = harness({ pets: [{ name: 'a', id: 'a', display: 'both' }], trayEnabled: false });
    assert.equal(await disabled.tray.snapshot(), null);
    await disabled.tray.refresh();
    assert.equal(disabled.sent.length, 0);
    const empty = harness({ pets: [] });
    assert.equal(await empty.tray.snapshot(), null);
  });
});
