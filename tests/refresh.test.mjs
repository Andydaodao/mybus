import test from 'node:test';
import assert from 'node:assert/strict';
import { RefreshSchedule } from '../public/refresh.mjs';

test('打开后自动查询，但手动刷新仅防连点，不锁定一分钟', () => {
  const schedule = new RefreshSchedule();
  assert.equal(schedule.begin({ now: 1000 }), true);
  assert.equal(schedule.begin({ manual: true, now: 2000 }), false);
  schedule.finish({ now: 2500 });
  assert.equal(schedule.canStart({ manual: true, now: 5999 }), false);
  assert.equal(schedule.canStart({ manual: true, now: 6000 }), true);
  assert.equal(schedule.canStart({ now: 6000 }), false);
  assert.equal(schedule.canStart({ now: 62500 }), true);
});

test('失败、空数据后可立即手动重试，自动查询仍保持每分钟', () => {
  const schedule = new RefreshSchedule();
  schedule.begin({ now: 1000 });
  schedule.finish({ usable: false, now: 2000 });
  assert.equal(schedule.waitMs(2000), 0);
  assert.equal(schedule.canStart({ manual: true, now: 2000 }), true);
  assert.equal(schedule.canStart({ now: 2000 }), false);
});

test('真正收到 429 时，失败释放按钮不会覆盖 Retry-After', () => {
  const schedule = new RefreshSchedule();
  schedule.begin({ now: 1000 });
  schedule.rateLimit('120', 2000);
  schedule.finish({ usable: false, now: 2500 });
  assert.equal(schedule.canStart({ manual: true, now: 121999 }), false);
  assert.equal(schedule.canStart({ manual: true, now: 122000 }), true);
  assert.equal(schedule.waitMs(2500), 119500);
});

test('支持日期格式限流，未提供有效值时才默认等待 60 秒', () => {
  const schedule = new RefreshSchedule();
  const now = Date.parse('2026-12-16T01:00:00Z');
  schedule.rateLimit('Wed, 16 Dec 2026 01:00:20 GMT', now);
  assert.equal(schedule.waitMs(now), 20000);
  schedule.rateLimit('bad header', now);
  assert.equal(schedule.waitMs(now), 60000);
});

test('慢请求完成后不会被自动计时器立刻重复触发', () => {
  const schedule = new RefreshSchedule();
  schedule.begin({ now: 0 });
  schedule.finish({ now: 70000 });
  assert.equal(schedule.canStart({ now: 70001 }), false);
  assert.equal(schedule.canStart({ manual: true, now: 70001 }), true);
});

test('连续连接失败放缓自动轮询，手动可重试，成功后恢复一分钟', () => {
  const schedule = new RefreshSchedule();
  for (const [index, delay] of [60000, 120000, 240000, 300000, 300000].entries()) {
    const now = index * 1000000;
    assert.equal(schedule.begin({ manual: true, now }), true);
    schedule.finish({ usable: false, connectionFailed: true, now });
    assert.equal(schedule.autoAfter, now + delay);
    assert.equal(schedule.canStart({ manual: true, now }), true);
    assert.equal(schedule.canStart({ now: now + delay - 1 }), false);
  }
  schedule.begin({ manual: true, now: 5000000 });
  schedule.finish({ usable: true, now: 5000001 });
  assert.equal(schedule.autoAfter, 5060001);
  assert.equal(schedule.connectionFailures, 0);
});
