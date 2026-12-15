/**
 * 标题栏模型名的取值口径：宠物单独指定 > 当前连接 > 未配置。
 *
 * 跑法：node --experimental-strip-types --test src/client/chat/model-label.test.ts
 */
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';

import { chatModelLabel } from './model-label.ts';

describe('chatModelLabel —— 对话标题栏显示的模型名', () => {
  test('宠物单独指定了 chatModel → 用它的模型名', () => {
    assert.equal(
      chatModelLabel(
        { chatModel: { provider: 'deepseek', model: 'deepseek-chat' } },
        {
          provider: 'openai',
          model: 'gpt-4o',
        },
      ),
      'deepseek-chat',
    );
  });

  test('宠物没指定 → 回落到当前连接的模型', () => {
    assert.equal(chatModelLabel({}, { provider: 'openai', model: 'gpt-4o' }), 'gpt-4o');
  });

  test('两处都没有 / 只有空白 → 未配置模型', () => {
    assert.equal(chatModelLabel({}, null), '未配置模型');
    assert.equal(chatModelLabel({ chatModel: { model: '   ' } }, { provider: 'openai', model: '' }), '未配置模型');
  });

  test('宠物 chatModel 只有服务商没有模型 → 不当作已指定', () => {
    assert.equal(chatModelLabel({ chatModel: { provider: 'openai' } }, { provider: '', model: 'gpt-4o' }), 'gpt-4o');
  });
});
