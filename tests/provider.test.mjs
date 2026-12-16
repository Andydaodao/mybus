// Synthetic fixtures are confined to offline tests; never used as live UI data.
import test from 'node:test';
import assert from 'node:assert/strict';
import { fetchTripArrivals } from '../public/provider.mjs';

const trip = { stopName: '测试站', resolved: { lineId: 'test-line', direction: 0,
  sourceDestination: '测试终点', targetOrder: 4, stationId: 'test-station', lat: 31, lng: 121 } };
const line = { lineId: 'test-line', direction: 0, endSn: '测试终点' };
const primary = buses => ({ line, targetOrder: 4, realData: true, buses });
const bus = seconds => ({ order: 3, eta: { travelTime: seconds } });

test('主接口有有效预测时仅发一个请求', async () => {
  const calls = [];
  const result = await fetchTripArrivals(trip, '034', async path => { calls.push(path); return primary([bus(120)]); });
  assert.deepEqual(calls, ['/v1/lines/realtime']);
  assert.deepEqual(result.etaSeconds, [120]);
});

test('主接口空列表时尝试最近来车接口，不把空列表断言为停运', async () => {
  const calls = [];
  const result = await fetchTripArrivals(trip, '034', async (path, params) => {
    calls.push(path);
    assert.equal(params.target_order, '4');
    return path.endsWith('/realtime') ? primary([]) : { targetOrder: 4, buses: [bus(90)] };
  });
  assert.equal(calls.length, 2);
  assert.equal(result.endpoint, '/v1/lines/buses');
  assert.deepEqual(result.etaSeconds, [90]);
});

test('主路径超时仅尝试一次备用路径，成功时使用上游值', async () => {
  const calls = [];
  const result = await fetchTripArrivals(trip, '034', async path => {
    calls.push(path);
    if (path.endsWith('/realtime')) throw new DOMException('request timed out', 'TimeoutError');
    return { targetOrder: 4, buses: [bus(0)] };
  });
  assert.equal(calls.length, 2);
  assert.equal(result.state, 'ok');
  assert.deepEqual(result.etaSeconds, [0]);
});

test('浏览器网络或 CORS 失败不重复请求同一服务', async () => {
  let count = 0;
  await assert.rejects(fetchTripArrivals(trip, '034', async () => {
    count++; throw new TypeError('Failed to fetch');
  }), TypeError);
  assert.equal(count, 1);
});

test('主接口限流或拒绝访问后不换路径继续请求', async () => {
  for (const status of [401, 403, 429]) {
    let count = 0;
    await assert.rejects(fetchTripArrivals(trip, '034', async () => {
      count++; const error = new Error('HTTP ' + status); error.httpStatus = status; throw error;
    }));
    assert.equal(count, 1);
  }
});

test('错误站序不能通过备用接口掩盖或混为正确来车', async () => {
  let count = 0;
  await assert.rejects(fetchTripArrivals(trip, '034', async () => { count++; return { ...primary([bus(10)]), targetOrder: 12 }; }), { code: 'identity_mismatch' });
  assert.equal(count, 1);
  await assert.rejects(fetchTripArrivals(trip, '034', async path => path.endsWith('/realtime') ? primary([]) : { targetOrder: 12, buses: [bus(10)] }), { code: 'identity_mismatch' });
});

test('两个路径都没有 ETA 时保留无数据状态，不生成预测', async () => {
  const result = await fetchTripArrivals(trip, '034', async path => path.endsWith('/realtime') ? primary([]) : { targetOrder: 4, buses: [] });
  assert.equal(result.state, 'no_vehicle');
  assert.deepEqual(result.etaSeconds, []);
});

test('异常时间戳和真实数据标志仍参与主接口过滤', async () => {
  const result = await fetchTripArrivals(trip, '034', async path => path.endsWith('/realtime') ? { ...primary([bus(10)]), realData: false } : { targetOrder: 4, buses: [] });
  assert.equal(result.state, 'unknown');
  assert.equal(result.reason, 'realtime_not_confirmed');
});
