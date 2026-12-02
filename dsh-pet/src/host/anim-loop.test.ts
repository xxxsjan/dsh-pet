/**
 * 宿主自播链（anim-loop）单元测试 —— 钉住 fixedEnabled 必须从宠物实例读取。
 *
 * fixedEnabled 是 pets[] 的实例级字段，不在条目顶层 conf 上。宿主调度器一旦从 conf 读，
 * 会恒为 undefined → 掷骰仍抽 turn/move → 写移动动画名 → 桌面端走真实位移，
 * 表现为「设置页勾了固定不动，宠物还是跑着跑着跑到屏幕中间」。
 * 这里走完整 readAllConfig 管线 + Math.random 钉死，验证固定时永不写移动/转向动画。
 * 另钉住 categories.actions 是字符串数组（见 shared/types.Category）：宿主曾按 {name} 对象读，
 * 导致档内动作全被过滤、固定后只剩 idle 一段循环——正是「固定后没动作了」的根因。
 *
 * 跑法：node --experimental-strip-types --test src/host/anim-loop.test.ts
 */
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

import { AnimLoop } from './anim-loop.ts';
import { PollStateStore } from './state.ts';
import type { ConfigPaths } from './config.ts';

/** 内置默认配置的最小合法形态。move 权重给满、idle 给 0，固定失效时必掷到 move。 */
const BASE = {
  pets: [
    {
      id: 'main',
      name: '主宠',
      size: 462,
      balanceEnabled: false,
      whisperEnabled: false,
      workStatusEnabled: false,
      fixedEnabled: false,
      clickSoundEnabled: true,
      clickSoundVolume: 0.5,
      display: 'both',
      position: { corner: 'top-right', marginX: 24, marginY: 100 },
    },
  ],
  animations: {
    idle: ['待机'],
    turn: ['转向'],
    drag: ['拖拽'],
    clicks: ['点击'],
    moves: {
      default: { minDist: 100, maxDist: 300, margin: 20, leadSec: 2, tailSec: 2 },
      actions: [{ name: '螃蟹走路' }],
    },
    categories: [],
    events: { balance: ['余额'], whisper: ['碎碎念'], workStatus: ['工作'] },
  },
  animationWeights: { idle: 0, turn: 0, move: 100 },
};

/** 建一套临时配置路径；default 可覆盖 animations，overlay 只覆盖实例固定开关。 */
function makePaths(fixedEnabled: boolean, baseExtra?: Record<string, unknown>): ConfigPaths {
  const dir = mkdtempSync(join(tmpdir(), 'blue-fish-animloop-test-'));
  const paths: ConfigPaths = {
    defaultFile: join(dir, 'default.jsonc'),
    userFile: join(dir, 'main-config.jsonc'),
    petDir: join(dir, 'pet'),
  };
  writeFileSync(paths.defaultFile, JSON.stringify({ ...BASE, ...baseExtra }));
  writeFileSync(paths.userFile, JSON.stringify({ pets: [{ ...BASE.pets[0], fixedEnabled }] }));
  return paths;
}

const pathsWithFixed = (fixedEnabled: boolean): ConfigPaths => makePaths(fixedEnabled);

/** 建一个带内存 state 的调度器；日志收进数组便于断言无异常。 */
function makeLoop(paths: ConfigPaths): { loop: AnimLoop; state: PollStateStore; warns: string[] } {
  const state = new PollStateStore();
  const warns: string[] = [];
  const loop = new AnimLoop({
    configPaths: paths,
    state,
    log: {
      info: () => {},
      warn: (m) => warns.push(m),
      error: (m) => warns.push(m),
    },
  });
  return { loop, state, warns };
}

describe('AnimLoop —— fixedEnabled 实例级字段读取与掷骰门禁', () => {
  test('固定开启时，无论掷骰落在哪一档都不写移动/转向动画', () => {
    const move = ['螃蟹走路', '转向'];
    // move 权重 100%：掷骰恒落在 move 档；fixed 生效时应退到 idle（categories 为空 → idle 兜底）。
    for (const roll of [0, 0.3, 0.5, 0.9, 0.999]) {
      const original = Math.random;
      Math.random = () => roll;
      try {
        const { loop, state } = makeLoop(pathsWithFixed(true));
        loop.start('main');
        const anim = state.read().pets['main']?.anim?.data as { name?: string } | undefined;
        assert.ok(anim && typeof anim.name === 'string', '固定开启时仍应写出自播 anim');
        assert.ok(!move.includes(anim.name), '固定开启时不应写 move/turn 动画：' + anim.name);
        assert.equal(anim.name, '待机', 'categories 为空时应退回 idle 池');
      } finally {
        Math.random = original;
      }
    }
  });

  test('固定开启时，action 档从字符串分类里抽动作，而不是退回 idle', () => {
    // 真实配置里 categories[].actions 是字符串数组（悠闲哼歌…），宿主曾按 {name} 读导致全过滤。
    const withCats = makePaths(true, {
      animations: {
        ...BASE.animations,
        categories: [{ id: '小动作', weight: 100, actions: ['悠闲哼歌', '伸懒腰'] }],
      },
    });
    const { loop, state } = makeLoop(withCats);
    const original = Math.random;
    Math.random = () => 0.5; // fixed=true, move 权重归零 → action 档
    try {
      loop.start('main');
      const anim = state.read().pets['main']?.anim?.data as { name?: string } | undefined;
      assert.ok(
        ['悠闲哼歌', '伸懒腰'].includes(anim?.name ?? ''),
        '固定后应从字符串分类池抽动作，实际写：' + anim?.name,
      );
    } finally {
      Math.random = original;
    }
  });

  test('固定关闭时，掷到 move 档写出移动动画（守卫本身有效，不是全被挡掉）', () => {
    const { loop, state } = makeLoop(pathsWithFixed(false));
    const original = Math.random;
    Math.random = () => 0.5; // idle=0, turn=0, move=100 → move 档
    try {
      loop.start('main');
      const anim = state.read().pets['main']?.anim?.data as { name?: string } | undefined;
      assert.equal(anim?.name, '螃蟹走路', '固定关闭时应按权重写出移动动画');
    } finally {
      Math.random = original;
    }
  });
});
