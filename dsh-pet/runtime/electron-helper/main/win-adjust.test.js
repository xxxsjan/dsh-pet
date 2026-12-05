'use strict';
/**
 * win-adjust 纯函数：HWND/尺寸校验与 PowerShell 输出解析（不调 PowerShell）。
 */
const { describe, test } = require('node:test');
const assert = require('node:assert/strict');
const { normalizeHwnd, normalizeSize, parseJsonLines, MIN_SIZE, MAX_SIZE } = require('./win-adjust.js');

describe('normalizeHwnd', () => {
  test('接受十进制句柄', () => {
    assert.equal(normalizeHwnd('132456'), '132456');
    assert.equal(normalizeHwnd(132456), '132456');
    assert.equal(normalizeHwnd(' 789 '), '789');
  });

  test('拒绝 0、负数和非数字', () => {
    assert.equal(normalizeHwnd('0'), '');
    assert.equal(normalizeHwnd('-1'), '');
    assert.equal(normalizeHwnd('abc'), '');
    assert.equal(normalizeHwnd(''), '');
    assert.equal(normalizeHwnd(null), '');
  });
});

describe('normalizeSize', () => {
  test('接受边界内整数', () => {
    assert.equal(normalizeSize(MIN_SIZE), MIN_SIZE);
    assert.equal(normalizeSize(MAX_SIZE), MAX_SIZE);
    assert.equal(normalizeSize('800'), 800);
  });

  test('拒绝越界与小数', () => {
    assert.equal(normalizeSize(MIN_SIZE - 1), null);
    assert.equal(normalizeSize(MAX_SIZE + 1), null);
    assert.equal(normalizeSize(1.5), null);
    assert.equal(normalizeSize('abc'), null);
  });
});

describe('parseJsonLines', () => {
  test('逐行解析并把 BOM 行当合法 JSON', () => {
    const text = '\uFEFF{"a":1}\r\nnot json\n{"b":2}\n';
    assert.deepEqual(parseJsonLines(text), [{ a: 1 }, { b: 2 }]);
  });

  test('空输入返回空数组', () => {
    assert.deepEqual(parseJsonLines(''), []);
    assert.deepEqual(parseJsonLines('\n\n'), []);
  });
});