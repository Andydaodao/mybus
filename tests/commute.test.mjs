import test from 'node:test';
import assert from 'node:assert/strict';
import { selectStop, normalizeArrivals, activeTripId, validateConfig, etaPresentation } from '../public/commute.mjs';

const stop = (sn, order, physicalStId) => ({ sn, order, sId: 'same-name-id', physicalStId, wgsLat: 31, wgsLng: 121 });
const line = { lineId: 'test-ring', name: '测试环线', direction: 0, endSn: '起终点' };
const detail = { line, stations: [stop('起终点', 1, 'a'), stop('同名站', 2, 'correct'), stop('回家站', 4, 'b'), stop('去程站', 6, 'c'), stop('同名站', 7, 'opposite'), stop('起终点', 9, 'a')] };

test('环线按后续途经站区分同名站台，不能只比较站点 ID', () => {
  const resolved = selectStop({ lineName: '测试环线', stopName: '同名站', towardsStop: '回家站' }, [detail]);
  assert.equal(resolved.targetOrder, 2);
  assert.equal(resolved.physicalStopId, 'correct');
});

test('环线去程与回程可以共享线路方向编号', () => {
  const a = selectStop({ lineName: '测试环线', stopName: '回家站', towardsStop: '去程站' }, [detail]);
  const b = selectStop({ lineName: '测试环线', stopName: '同名站', towardsStop: '回家站' }, [detail]);
  assert.equal(a.direction, b.direction);
  assert.notEqual(a.targetOrder, b.targetOrder);
});

test('无法唯一确定站台时拒绝猜测', () => {
  assert.throws(() => selectStop({ lineName: '测试环线', stopName: '同名站', towardsStop: '起终点' }, [detail]));
  assert.throws(() => selectStop({ lineName: '测试环线', stopName: '不存在', towardsStop: '回家站' }, [detail]));
});

test('已过站车辆、非法 ETA 和时间戳矛盾均不成为下一辆', () => {
  const resolved = { lineId: line.lineId, direction: 0, sourceDestination: line.endSn, targetOrder: 4 };
  const now = 1800000000000;
  const data = { line, targetOrder: 4, realData: true, buses: [
    { order: 5, eta: { travelTime: 30 } }, { order: 2, eta: { travelTime: -1 } },
    { order: 2, eta: { travelTime: true } }, { order: 3, eta: { travelTime: 240 } },
    { order: 4, eta: { travelTime: 0 } }, { order: 1, eta: { travelTime: 20, arrivalTime: 1 } },
  ] };
  assert.deepEqual(normalizeArrivals(data, resolved, now).etaSeconds, [0, 240]);
  assert.throws(() => normalizeArrivals({ ...data, targetOrder: 7 }, resolved, now));
  assert.deepEqual(normalizeArrivals({ ...data, realData: false }, resolved, now), { state: 'unknown', etaSeconds: [] });
  assert.deepEqual(normalizeArrivals({ ...data, buses: [] }, resolved, now), { state: 'no_vehicle', etaSeconds: [] });
});

test('北京时间早晚切换独立于运行机器的时区', () => {
  assert.equal(activeTripId(new Date('2026-12-15T00:00:00Z')), 'am-home');
  assert.equal(activeTripId(new Date('2026-12-15T10:00:00Z')), 'pm-home');
  assert.equal(activeTripId(new Date('2026-12-15T16:30:00Z')), 'am-home');
});

test('导入仅保留两组配置字段，不接受授权开关或密钥', () => {
  const trips = ['am-home', 'pm-home'].map(id => ({ id, lineName: '测试环线', stopName: '同名站', towardsStop: '回家站' }));
  const config = validateConfig({ version: 1, cityId: '034', trips, queryAuthorized: true, apiKey: 'not-a-real-key' });
  assert.equal(config.queryAuthorized, undefined);
  assert.equal(config.apiKey, undefined);
  assert.throws(() => validateConfig({ ...config, trips: [trips[0], trips[0]] }));
});

test('秒级到站值转为可读分钟，不生成新 ETA', () => {
  assert.deepEqual(etaPresentation(40), { value: '即将到站', unit: '' });
  assert.deepEqual(etaPresentation(177), { value: '3', unit: '分钟' });
});
