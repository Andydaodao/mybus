// Synthetic arrivals are confined to these offline unit tests.
import test from 'node:test';
import assert from 'node:assert/strict';
import { ArrivalFailover, BackupQuota, normalizeApiZero } from '../public/redundancy.mjs';

const now = Date.parse('2026-12-17T07:00:00+08:00');
const trip = { id: 'am-home', lineName: '测试环线', stopName: '测试站',
  resolved: { physicalStopId: 'correct-platform', sourceDestination: '测试终点', lat: 31, lng: 121 } };
const response = (buses = []) => ({ code: 0, data: { city: '上海', station: '测试站', station_id: 'correct-platform',
  coord_type: 'WGS-84', lat: 31, lng: 121, direction: 1, updated_at: '2026-12-17 07:00:00',
  lines: [{ line: '测试环线', terminal: '测试终点', buses }] } });
function storage() {
  const map = new Map();
  return { getItem: key => map.get(key) ?? null, setItem: (key, value) => map.set(key, value) };
}
const networkError = () => { throw new TypeError('Failed to fetch'); };

test('备用校验物理站台、线路终点，分钟预测不伪造秒精度或源更新时间', () => {
  const data = response([{ travel_minutes: 7, arrival_timestamp: now + 420000, status: '2站', stops_remaining: 2 },
    { travel_minutes: 1, status: '已过站' }, { travel_minutes: null }, { travel_minutes: -1 }]);
  const result = normalizeApiZero(data, trip, now);
  assert.deepEqual(result.etaSeconds, [420]);
  assert.equal(result.precision, 'minute');
  assert.equal(result.sourceUpdatedAt, null);
  assert.equal(result.responseGeneratedAt, new Date(now).toISOString());
  for (const mutate of [d => d.data.station_id = 'opposite', d => d.data.direction = 2,
    d => d.data.lines[0].terminal = 'wrong-terminal', d => d.data.lines.push(d.data.lines[0])]) {
    const invalid = structuredClone(data); mutate(invalid);
    assert.throws(() => normalizeApiZero(invalid, trip, now), { code: 'identity_mismatch' });
  }
});

test('业务失败、过期和异常时间不成为有效备用预测', () => {
  assert.throws(() => normalizeApiZero({ code: 4030 }, trip, now), { businessCode: 4030 });
  assert.throws(() => normalizeApiZero(response(), trip, now + 120001), { code: 'stale_response' });
  const result = normalizeApiZero(response([{ travel_minutes: 7, arrival_timestamp: now + 900000 }]), trip, now);
  assert.equal(result.state, 'unknown');
  assert.deepEqual(result.etaSeconds, []);
  assert.equal(normalizeApiZero(response(), trip, now).state, 'no_vehicle');
});

test('主源成功不消耗备用，主源故障只给当前通勤方向查询备用', async () => {
  const gate = new ArrivalFailover(new BackupQuota(storage(), () => now), () => now);
  let count = 0;
  const backup = async () => { count++; return response(); };
  const healthy = await gate.query(trip, { primary: async () => ({ state: 'ok' }), backup, active: true });
  assert.equal(healthy.source, 'chelaile'); assert.equal(count, 0);
  await assert.rejects(gate.query(trip, { primary: networkError, backup, active: false }), { backupStatus: 'inactive_trip' });
  assert.equal(count, 0);
  const fallback = await gate.query(trip, { primary: networkError, backup, active: true });
  assert.equal(fallback.source, 'apizero'); assert.equal(count, 1);
});

test('主源429只冷却主源，独立备用仍可用且主源不被重复调用', async () => {
  const gate = new ArrivalFailover(new BackupQuota(storage(), () => now), () => now);
  let primaryCalls = 0, backupCalls = 0;
  const primary = async () => { primaryCalls++; throw Object.assign(new Error('limited'), { httpStatus: 429, retryAfter: '120' }); };
  const backup = async () => { backupCalls++; return response(); };
  const first = await gate.query(trip, { primary, backup, active: true });
  const second = await gate.query(trip, { primary, backup, active: true });
  assert.equal(first.source, 'apizero'); assert.equal(second.reused, true);
  assert.equal(gate.primaryUntil, now + 120000);
  assert.equal(primaryCalls, 1); assert.equal(backupCalls, 1);
  assert.equal(second.fetchedAt, first.fetchedAt);
});

test('主源身份异常不通过备用隐藏', async () => {
  const gate = new ArrivalFailover(new BackupQuota(storage(), () => now), () => now);
  let called = false;
  await assert.rejects(gate.query(trip, { primary: async () => { throw Object.assign(new Error(), { code: 'identity_mismatch' }); },
    backup: async () => { called = true; return response(); }, active: true }), { code: 'identity_mismatch' });
  assert.equal(called, false);
});

test('滚动24小时最多五次，早上最多三次，为晚上保留两次，刷新页面不会清空', async () => {
  let time = now;
  const saved = storage();
  const quota = new BackupQuota(saved, () => time);
  for (let i = 0; i < 3; i++) await quota.reserve('am-home');
  await assert.rejects(async () => quota.reserve('am-home'), { code: 'backup_budget_exhausted' });
  const reopened = new BackupQuota(saved, () => time);
  await reopened.reserve('pm-home'); await reopened.reserve('pm-home');
  await assert.rejects(async () => reopened.reserve('pm-home'), { code: 'backup_budget_exhausted' });
  time += 86400001;
  await reopened.reserve('am-home');
  assert.equal(reopened.read().attempts.length, 1);
});

test('备用失败也消耗次数，间隔内不重试；服务额度用完后停止调用', async () => {
  let time = now, count = 0;
  const quota = new BackupQuota(storage(), () => time);
  const gate = new ArrivalFailover(quota, () => time);
  const backup = async () => { count++; throw Object.assign(new Error(), { businessCode: 4030, code: 'backup_budget_exhausted' }); };
  await assert.rejects(gate.query(trip, { primary: networkError, backup, active: true }), { backupStatus: 'backup_budget_exhausted' });
  await assert.rejects(gate.query(trip, { primary: networkError, backup, active: true }), { backupStatus: 'backup_cooldown' });
  time += 61000;
  await assert.rejects(gate.query(trip, { primary: networkError, backup, active: true }), { backupStatus: 'backup_budget_exhausted' });
  assert.equal(count, 1); assert.equal(quota.read().attempts.length, 1);
});

test('存储不可用时不冒险无上限调用匿名接口', async () => {
  const quota = new BackupQuota({ getItem() { throw new Error(); } }, () => now);
  await assert.rejects(async () => quota.reserve('am-home'), { code: 'backup_storage_unavailable' });
});

test('主源元数据服务故障仍可独立使用已核对站台；无站台身份时不浪费备用次数', async () => {
  const gate = new ArrivalFailover(new BackupQuota(storage(), () => now), () => now);
  let count = 0;
  const backup = async () => { count++; return response(); };
  const primary = async () => { throw Object.assign(new Error('metadata unavailable'), { httpStatus: 502 }); };
  const result = await gate.query(trip, { primary, backup, active: true });
  assert.equal(result.source, 'apizero');
  await assert.rejects(gate.query({ ...trip, resolved: undefined }, { primary, backup, active: true }), { backupStatus: 'backup_mapping_unavailable' });
  assert.equal(count, 1);
});
