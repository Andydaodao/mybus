const base = 'https://ts-api.tundrey.com';
const button = document.querySelector('#test-chelaile');
const buttonLabel = document.querySelector('#button-label');
const status = document.querySelector('#status');
const output = document.querySelector('#result');
const cards = new Map([...document.querySelectorAll('.bus-card')].map(card => [Number(card.dataset.direction), card]));
const results = new Map();
const resolved = new Map();
let lastStarted = 0;
let nextAllowedAt = 0;
let busy = false;
window.probeResult = null;

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const timeText = iso => new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false }).format(new Date(iso));
const etaText = seconds => seconds < 60 ? '即将到站' : `约 ${Math.ceil(seconds / 60)} 分钟`;

function renderCard(direction, result) {
  const card = cards.get(direction);
  if (!card) return;
  if (result.destination) card.querySelector('.destination').textContent = result.destination;
  const stale = result.fetchedAt && Date.now() - Date.parse(result.fetchedAt) > 90000;
  const state = stale && ['ok', 'unknown', 'no_vehicle'].includes(result.state) ? 'stale' : result.state;
  card.dataset.state = state;
  const seconds = result.etaSeconds?.[0];
  let value = '—', unit = '', caption, label;
  if (state === 'loading') { caption = '正在查询实时到站…'; label = '查询中'; }
  else if (state === 'error') { value = '查询失败'; caption = result.message; label = '连接异常'; }
  else if (state === 'unknown') { value = '时间未知'; caption = '本次未提供有效到站时间，请稍后再查'; label = '暂无预测'; }
  else if (state === 'no_vehicle') { value = '暂无车辆'; caption = '本次查询未返回在途车辆'; label = '已查询'; }
  else if (state === 'stale') { value = '数据过期'; caption = '这是旧数据，请刷新后再判断'; label = '请刷新'; }
  else {
    value = seconds < 60 ? '即将到站' : String(Math.ceil(seconds / 60));
    unit = seconds < 60 ? '' : '分钟';
    caption = '预计到站 · 以实际车况为准';
    label = '实时查询';
  }
  card.querySelector('.data-label').textContent = label;
  const metric = card.querySelector('.eta-value');
  metric.textContent = value;
  metric.classList.toggle('is-text', value.length > 3 && !/^\d+$/.test(value));
  card.querySelector('.eta-unit').textContent = unit;
  card.querySelector('.eta-caption').textContent = caption;
  card.querySelector('.next-arrival').textContent = state === 'loading' ? '正在获取班次信息…' : state === 'stale' ? '班次信息已过期' : state === 'error' ? '稍后可手动重试' : result.etaSeconds?.length > 1 ? `下一班 ${etaText(result.etaSeconds[1])}` : '下一班时间暂未提供';
  card.querySelector('.queried-at').textContent = result.fetchedAt ? `西藏中路站 · 查询于 ${timeText(result.fetchedAt)}` : '西藏中路站';
}

function friendlyError(error) {
  if (error.httpStatus === 429) return '查询次数较多，请按提示稍后刷新';
  if (error.name === 'TimeoutError' || error.name === 'AbortError') return '连接超时，请稍后刷新';
  if (error instanceof TypeError) return '暂时连不上公交服务，请检查网络后重试';
  if (error.httpStatus) return '公交服务暂时不可用，请稍后重试';
  return '暂时无法确认这趟车的到站信息';
}

async function get(path, params, report) {
  const url = new URL(path, base);
  url.search = new URLSearchParams(params);
  const started = performance.now();
  const record = { path, params, queriedAt: new Date().toISOString(), origin: location.origin };
  report.requests.push(record);
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(20000), credentials: 'omit' });
    record.httpStatus = response.status;
    record.elapsedMs = Math.round(performance.now() - started);
    if (!response.ok) {
      const error = new Error(`HTTP ${response.status}`);
      error.httpStatus = response.status;
      if (response.status === 429) {
        const retry = response.headers.get('Retry-After');
        const delay = retry && /^\d+$/.test(retry) ? Number(retry) * 1000 : retry ? Date.parse(retry) - Date.now() : 60000;
        nextAllowedAt = Math.max(nextAllowedAt, Date.now() + (Number.isFinite(delay) ? Math.max(60000, delay) : 60000));
      }
      throw error;
    }
    const data = await response.json();
    if (data.error) throw new Error('上游接口错误');
    record.browserReadSucceeded = true;
    return data;
  } catch (error) {
    record.elapsedMs = Math.round(performance.now() - started);
    record.browserReadSucceeded = false;
    record.error = error.name + ': ' + error.message;
    throw error;
  }
}

button.addEventListener('click', async () => {
  if (busy || Date.now() < nextAllowedAt) return;
  lastStarted = Date.now();
  nextAllowedAt = lastStarted + 60000;
  busy = true;
  button.disabled = true;
  buttonLabel.textContent = '正在查询';
  window.probeResult = null;
  status.textContent = '正在查询两个方向的到站信息…';
  for (const direction of cards.keys()) {
    results.set(direction, { state: 'loading' });
    renderCard(direction, results.get(direction));
  }
  const report = { startedAt: new Date().toISOString(), origin: location.origin,
    publicTestLine: '上海 71 路', publicTestStop: '西藏中路',
    sourceUpdatedAt: null, sourceUpdateDescription: '源更新时间未知',
    browser: navigator.userAgent, requests: [], directions: [] };
  try {
    if (!resolved.size) {
      const search = await get('/v1/search', { city_id: '034', keyword: '71' }, report);
      const matches = search.lines?.filter(line => !line.isSubway && ['71', '71路'].includes(line.name));
      if (matches?.length !== 1 || matches[0].directions?.length !== 2 || new Set(matches[0].directions.map(d => d.direction)).size !== 2 || matches[0].directions.some(d => !cards.has(d.direction))) throw new Error('线路或方向不唯一');
      for (const direction of matches[0].directions) resolved.set(direction.direction, { direction });
    }
    for (const [directionId, entry] of resolved) {
      const direction = entry.direction;
      try {
        if (!entry.stop) {
          await sleep(1000);
          const detail = await get('/v1/lines/detail', { city_id: '034', line_id: direction.lineId }, report);
          const stops = detail.stations?.filter(stop => stop.sn === '西藏中路');
          if (detail.line?.lineId !== direction.lineId || detail.line?.endSn !== direction.endSn || detail.line?.direction !== directionId || stops?.length !== 1) throw new Error('站台或方向不匹配');
          const stop = stops[0];
          if (!Number.isFinite(stop.wgsLat) || !Number.isFinite(stop.wgsLng) || !stop.wgsLat || !stop.wgsLng || !Number.isInteger(stop.order) || stop.order < 1 || !stop.sId) throw new Error('缺少站台信息');
          entry.stop = stop;
        }
        const stop = entry.stop;
        await sleep(1000);
        const realtime = await get('/v1/lines/realtime', { city_id: '034', line_id: direction.lineId, target_order: String(stop.order), station_id: stop.sId, lat: String(stop.wgsLat), lng: String(stop.wgsLng) }, report);
        if (realtime.line?.lineId !== direction.lineId || realtime.line?.endSn !== direction.endSn || realtime.line?.direction !== directionId || realtime.targetOrder !== stop.order || !Array.isArray(realtime.buses)) throw new Error('实时响应的线路、方向或站序不匹配');
        const fetchedAt = new Date().toISOString();
        const etaSeconds = realtime.realData === true ? realtime.buses
          .filter(bus => Number.isInteger(bus.order) && bus.order >= 1 && bus.order <= stop.order)
          .filter(bus => !Number.isFinite(bus.eta?.arrivalTime) || bus.eta.arrivalTime <= 0 || Math.abs(bus.eta.arrivalTime - Date.parse(fetchedAt) - bus.eta.travelTime * 1000) <= 120000)
          .map(bus => bus.eta?.travelTime)
          .filter(seconds => Number.isFinite(seconds) && seconds >= 0 && seconds <= 86400)
          .sort((a, b) => a - b) : [];
        const state = etaSeconds.length ? 'ok' : realtime.realData === true && !realtime.buses.length ? 'no_vehicle' : 'unknown';
        const result = { state, direction: directionId, destination: direction.endSn, stationId: stop.sId, physicalStopId: stop.physicalStId ?? null,
          targetOrder: stop.order, realData: realtime.realData === true, vehicleCount: realtime.buses.length,
          etaSeconds, fetchedAt, sourceUpdatedAt: null };
        report.directions.push(result);
        results.set(directionId, result);
        renderCard(directionId, result);
      } catch (error) {
        const result = { state: 'error', direction: directionId, destination: direction.endSn, message: friendlyError(error), error: error.name + ': ' + error.message };
        report.directions.push(result);
        results.set(directionId, result);
        renderCard(directionId, result);
        if ([401, 403, 429].includes(error.httpStatus)) throw error;
      }
    }
    report.browserCors = report.directions.every(d => d.state !== 'error') ? 'PASS' : 'NOT_CONFIRMED';
    report.realtimeEta = report.directions.some(d => d.etaSeconds?.length) ? 'PASS' : 'NOT_CONFIRMED';
    const errors = report.directions.filter(d => d.state === 'error').length;
    status.textContent = errors ? '部分方向暂时查不到，请稍后刷新' : '查询完成 · 到站预测可能随路况变化';
  } catch (error) {
    report.browserCors = 'NOT_CONFIRMED';
    report.error = error.name + ': ' + error.message;
    for (const [directionId, result] of results) {
      if (result.state === 'loading') {
        const failure = { state: 'error', message: friendlyError(error) };
        results.set(directionId, failure);
        renderCard(directionId, failure);
      }
    }
    status.textContent = friendlyError(error);
  } finally {
    report.finishedAt = new Date().toISOString();
    window.probeResult = report;
    output.textContent = JSON.stringify(report, null, 2);
    busy = false;
    updateRefresh();
  }
});

function updateRefresh() {
  if (busy) return;
  const seconds = Math.max(0, Math.ceil((nextAllowedAt - Date.now()) / 1000));
  button.disabled = seconds > 0;
  buttonLabel.textContent = seconds ? `${seconds} 秒后可刷新` : lastStarted ? '刷新到站' : '查询到站';
}
// Update only query age and the refresh cooldown. Never count vehicle ETA down locally.
setInterval(() => {
  updateRefresh();
  for (const [directionId, result] of results) if (['ok', 'unknown', 'no_vehicle'].includes(result.state)) renderCard(directionId, result);
}, 1000);
window.probeReady = true;
