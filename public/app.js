import { STORAGE_KEY, validateConfig, selectStop, normalizeArrivals, activeTripId, etaPresentation } from './commute.mjs';

const base = 'https://ts-api.tundrey.com';
const $ = selector => document.querySelector(selector);
const cards = new Map(), results = new Map(), inFlight = new Map(), metadata = new Map();
let config, busy = false, nextAllowedAt = 0, lastActive = '', storageAvailable = true;
const clock = value => new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false }).format(new Date(value));
window.probeResult = null;
window.probeAutoStarted = false;

function save() {
  try { localStorage.setItem(STORAGE_KEY, JSON.stringify(config)); }
  catch { storageAvailable = false; }
}

function buildCards() {
  $('#arrivals').replaceChildren();
  cards.clear(); results.clear();
  for (const trip of config.trips) {
    const card = document.createElement('article');
    card.className = 'bus-card'; card.dataset.trip = trip.id;
    const morning = trip.id === 'am-home';
    const icon = morning ? '<circle cx="12" cy="12" r="4"/><path d="M12 2v2m0 16v2M2 12h2m16 0h2M4.93 4.93l1.42 1.42m11.3 11.3 1.42 1.42M4.93 19.07l1.42-1.42m11.3-11.3 1.42-1.42"/>' : '<path d="M20.9 13A9 9 0 0 1 11 3.1 9 9 0 1 0 20.9 13Z"/>';
    card.innerHTML = '<div class="card-heading"><div class="scene-heading"><span class="scene-icon" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none">' + icon + '</svg></span><div><h2 class="scene-label"></h2><span class="scene-time"></span></div></div><span class="line-badge"></span></div><div class="journey"><span class="stop-label">上车站</span><p class="boarding-stop"></p><p class="destination"></p></div><div class="prediction"><div class="prediction-heading"><span>下一辆预计还有</span><span class="data-label">待查询</span></div><div class="eta"><span class="eta-value">—</span><span class="eta-unit"></span></div><p class="eta-caption">正在获取下一辆车…</p><p class="arrival-clock"></p></div><div class="next-arrival">正在查询</div><div class="card-meta"><p class="queried-at"></p><p class="service-hours"></p></div>';
    card.querySelector('.line-badge').textContent = trip.lineName.replace(/路$/, '') + ' 路';
    card.querySelector('.scene-label').textContent = morning ? '早上去地铁' : '晚上回家';
    card.querySelector('.scene-time').textContent = morning ? '早间通勤' : '晚间通勤';
    card.querySelector('.boarding-stop').textContent = trip.stopName;
    card.querySelector('.destination').textContent = '→  往 ' + trip.towardsStop;
    $('#arrivals').append(card); cards.set(trip.id, card);
  }
  $('#line-title').textContent = '上海 · ' + [...new Set(config.trips.map(t => t.lineName.replace(/路$/, '') + ' 路'))].join(' / ');
  $('#export-config').hidden = false;
  orderCards();
}

function orderCards() {
  if (!config) return;
  const active = activeTripId();
  if (active === lastActive) return;
  lastActive = active;
  // Keep the user's spatial order stable: morning left/top, evening right/bottom.
  for (const trip of [...config.trips].sort((a, b) => Number(b.id === 'am-home') - Number(a.id === 'am-home'))) {
    const card = cards.get(trip.id); card.classList.toggle('is-active', trip.id === active);
    $('#arrivals').append(card);
    if (trip.id === active) { $('#active-station').textContent = trip.id === 'am-home' ? '现在是早间时段' : '现在是晚间时段'; $('#active-scene').textContent = '北京时间'; }
  }
}

function render(trip, result) {
  const card = cards.get(trip.id);
  if (!card) return;
  const stale = result.fetchedAt && Date.now() - Date.parse(result.fetchedAt) > 90000;
  const state = stale && ['ok', 'unknown', 'no_vehicle'].includes(result.state) ? 'stale' : result.state;
  card.dataset.state = state;
  let value = '—', unit = '', caption, label;
  if (state === 'loading') { caption = '正在查询下一辆车…'; label = '查询中'; }
  else if (state === 'pending') { value = '等待查询'; caption = '首次确认后，打开页面即自动查询'; label = '等待同意'; }
  else if (state === 'error') { value = '查询失败'; caption = result.message; label = '连接异常'; }
  else if (state === 'no_vehicle') { value = '暂无来车'; caption = '本次实时查询未返回车辆'; label = '已查询'; }
  else if (state === 'unknown') { value = '时间未知'; caption = '来源暂未提供有效到站时间'; label = '暂无预测'; }
  else if (state === 'stale') { value = '数据过期'; caption = '请刷新后再判断出发时间'; label = '请刷新'; }
  else { ({ value, unit } = etaPresentation(result.etaSeconds[0])); caption = '下一辆预计到站 · 以实际车况为准'; label = '实时查询'; }
  card.querySelector('.data-label').textContent = label;
  const metric = card.querySelector('.eta-value'); metric.textContent = value; metric.classList.toggle('is-text', value.length > 3 && !/^\d+$/.test(value));
  card.querySelector('.eta-unit').textContent = unit;
  card.querySelector('.eta-caption').textContent = caption;
  card.querySelector('.arrival-clock').textContent = state === 'ok' ? '预计 ' + clock(Date.parse(result.fetchedAt) + result.etaSeconds[0] * 1000) + ' 到站' : '';
  card.querySelector('.next-arrival').textContent = state === 'ok' && result.etaSeconds.length > 1 ? '再下一辆：' + etaLabel(result.etaSeconds[1]) : state === 'pending' ? '尚未查询实时数据' : state === 'loading' ? '正在获取班次信息…' : state === 'stale' ? '班次信息已过期' : '再下一辆时间暂未提供';
  card.querySelector('.queried-at').textContent = result.fetchedAt ? '查询于 ' + clock(result.fetchedAt) : '';
  const stop = trip.resolved;
  card.querySelector('.service-hours').textContent = stop?.firstTime && stop?.lastTime ? `起点站发车 ${stop.firstTime}–${stop.lastTime} · 非本站首末班` : '';
}

function etaLabel(seconds) { const p = etaPresentation(seconds); return p.unit ? `约 ${p.value} ${p.unit}` : p.value; }
function friendly(error) {
  if (error.httpStatus === 429) return '查询较频繁，稍后自动恢复';
  if (['TimeoutError', 'AbortError'].includes(error.name)) return '连接超时，稍后重试';
  if (error instanceof TypeError) return '暂时连不上公交服务，请检查网络';
  return error.httpStatus ? '公交服务暂时不可用' : '暂时无法确认站台或到站信息';
}

function request(path, params, report, cache = false) {
  const url = new URL(path, base); url.search = new URLSearchParams(params);
  const key = url.href;
  if (cache && metadata.has(key)) return metadata.get(key);
  if (inFlight.has(key)) return inFlight.get(key);
  const task = (async () => {
    const row = { path, params, queriedAt: new Date().toISOString() };
    report.requests.push(row);
    const started = performance.now();
    try {
      const response = await fetch(url, { credentials: 'omit', signal: AbortSignal.timeout(15000), cache: 'no-store' });
      row.httpStatus = response.status;
      if (!response.ok) {
        const error = new Error('HTTP ' + response.status); error.httpStatus = response.status;
        if (response.status === 429) {
          const retry = response.headers.get('Retry-After');
          const delay = retry && /^\d+$/.test(retry) ? Number(retry) * 1000 : retry ? Date.parse(retry) - Date.now() : 60000;
          nextAllowedAt = Math.max(nextAllowedAt, Date.now() + (Number.isFinite(delay) ? Math.max(60000, delay) : 60000));
        }
        throw error;
      }
      const data = await response.json();
      if (data.error) throw new Error('上游数据错误');
      row.browserReadSucceeded = true;
      return data;
    } catch (error) { row.error = error.name + ': ' + error.message; throw error; }
    finally { row.elapsedMs = Math.round(performance.now() - started); }
  })();
  inFlight.set(key, task);
  if (cache) metadata.set(key, task);
  task.finally(() => inFlight.delete(key)).catch(() => { if (cache) metadata.delete(key); });
  return task;
}

async function resolve(trip, report) {
  const age = Date.now() - Date.parse(trip.resolved?.resolvedAt);
  if (trip.resolved && age >= -60000 && age < 86400000) return trip.resolved;
  const data = await request('/v1/search', { city_id: config.cityId, keyword: trip.lineName }, report, true);
  const matches = data.lines?.filter(line => !line.isSubway && line.name.replace(/路$/, '') === trip.lineName.replace(/路$/, ''));
  if (matches?.length !== 1 || !matches[0].directions?.length) throw new Error('线路不唯一');
  const details = await Promise.all(matches[0].directions.map(async direction => {
    const detail = await request('/v1/lines/detail', { city_id: config.cityId, line_id: direction.lineId }, report, true);
    if (detail.line?.lineId !== direction.lineId || detail.line?.direction !== direction.direction || detail.line?.endSn !== direction.endSn) throw new Error('线路身份不匹配');
    return detail;
  }));
  trip.resolved = selectStop(trip, details); save(); return trip.resolved;
}

async function refresh() {
  if (!config || busy || Date.now() < nextAllowedAt || !queryAuthorized) return;
  busy = true; nextAllowedAt = Date.now() + 60000;
  window.probeResult = null; window.probeAutoStarted = true;
  $('#button-label').textContent = '正在查询'; $('#test-chelaile').disabled = true;
  $('#status').textContent = '正在查询你的早晚两趟车…';
  for (const trip of config.trips) { results.set(trip.id, { state: 'loading' }); render(trip, results.get(trip.id)); }
  const report = { startedAt: new Date().toISOString(), origin: location.origin, browser: navigator.userAgent, sourceUpdatedAt: null, requests: [], directions: [] };
  await Promise.all(config.trips.map(async trip => {
    try {
      const stop = await resolve(trip, report);
      const data = await request('/v1/lines/realtime', { city_id: config.cityId, line_id: stop.lineId, target_order: String(stop.targetOrder), station_id: stop.stationId, lat: String(stop.lat), lng: String(stop.lng) }, report);
      const fetchedAt = new Date().toISOString();
      const normalized = normalizeArrivals(data, stop, Date.parse(fetchedAt));
      const result = { ...normalized, tripId: trip.id, destination: trip.towardsStop, stopName: trip.stopName, realData: data.realData === true, targetOrder: stop.targetOrder, physicalStopId: stop.physicalStopId, fetchedAt, sourceUpdatedAt: null };
      results.set(trip.id, result); report.directions.push(result); render(trip, result);
    } catch (error) {
      const result = { state: 'error', tripId: trip.id, message: friendly(error) };
      report.directions.push(result); results.set(trip.id, result); render(trip, result);
    }
  }));
  report.finishedAt = new Date().toISOString();
  report.browserCors = report.directions.every(d => d.state !== 'error') ? 'PASS' : 'NOT_CONFIRMED';
  report.realtimeEta = report.directions.some(d => d.state === 'ok') ? 'PASS' : 'NOT_CONFIRMED';
  window.probeResult = report;
  $('#result').textContent = JSON.stringify(report, null, 2);
  const failed = report.directions.filter(d => d.state === 'error').length;
  $('#status').textContent = failed ? '部分查询暂未成功，稍后自动重试' : '已更新 · 页面在前台时每分钟查询';
  if (!storageAvailable) $('#status').textContent += ' · 当前浏览器无法保存设置';
  busy = false; updateButton();
}

function updateButton() {
  if (busy || !config || !queryAuthorized) return;
  const remaining = Math.max(0, Math.ceil((nextAllowedAt - Date.now()) / 1000));
  $('#test-chelaile').disabled = remaining > 0;
  $('#button-label').textContent = remaining ? `${remaining} 秒后可刷新` : '刷新到站';
}

$('#test-chelaile').addEventListener('click', refresh);
document.addEventListener('visibilitychange', () => { if (!document.hidden) refresh(); });
window.addEventListener('pageshow', event => { if (event.persisted) refresh(); });
window.addEventListener('online', refresh);
setInterval(() => {
  updateButton(); orderCards();
  if (config) for (const trip of config.trips) if (results.has(trip.id)) render(trip, results.get(trip.id));
  if (!document.hidden && config && Date.now() >= nextAllowedAt) refresh();
}, 1000);

$('#import-config').addEventListener('click', () => $('#config-file').click());
$('#config-file').addEventListener('change', async event => {
  const file = event.target.files[0]; if (!file || busy) return;
  try {
    if (file.size > 65536) throw new Error('设置文件过大');
    config = validateConfig(JSON.parse(await file.text()));
    for (const trip of config.trips) delete trip.resolved;
    save(); lastActive = ''; nextAllowedAt = 0; activateConfig();
  } catch { $('#status').textContent = '设置文件无效，请选择导出的通勤设置 JSON'; }
  event.target.value = '';
});
$('#export-config').addEventListener('click', () => {
  if (!config) return;
  const url = URL.createObjectURL(new Blob([JSON.stringify(config, null, 2)], { type: 'application/json' }));
  const a = document.createElement('a'); a.href = url; a.download = 'mybus-settings.json'; a.click(); setTimeout(() => URL.revokeObjectURL(url), 1000);
});

let queryAuthorized = false;
function activateConfig() {
  buildCards(); window.probeReady = true;
  if (queryAuthorized) { $('#query-consent').hidden = true; refresh(); }
  else {
    $('#status').textContent = '站台已配置 · 等待确认使用公交查询服务';
    $('#button-label').textContent = '等待确认';
    $('#query-consent').hidden = false;
    $('#arrivals').before($('#query-consent'));
    for (const trip of config.trips) { const result = { state: 'pending' }; results.set(trip.id, result); render(trip, result); }
  }
}
function authorizeQueries() {
  queryAuthorized = true;
  try { localStorage.setItem('mybus.provider-consent.v1', 'ts-api.tundrey.com'); } catch {}
  $('#query-consent').hidden = true;
  refresh();
}
$('#allow-query').addEventListener('click', authorizeQueries);
async function boot() {
  try { queryAuthorized = localStorage.getItem('mybus.provider-consent.v1') === 'ts-api.tundrey.com'; } catch {}
  try { const saved = localStorage.getItem(STORAGE_KEY); if (saved) config = validateConfig(JSON.parse(saved)); } catch {}
  if (['localhost', '127.0.0.1'].includes(location.hostname)) {
    try {
      const response = await fetch('./__local_config', { cache: 'no-store', signal: AbortSignal.timeout(1500) });
      if (response.ok) {
        const data = await response.json(); config = validateConfig(data);
        if (data.queryAuthorized === true) {
          queryAuthorized = true;
          try { localStorage.setItem('mybus.provider-consent.v1', 'ts-api.tundrey.com'); } catch {}
        }
        save();
      }
    } catch {}
  }
  if (!config) {
    try {
      const response = await fetch('./config.default.json', { cache: 'no-store', signal: AbortSignal.timeout(8000) });
      if (response.ok) { config = validateConfig(await response.json()); save(); window.configSource = 'public-default'; }
    } catch {}
  }
  if (config) activateConfig();
  else {
    $('#active-station').textContent = '首次使用，导入一次通勤设置';
    $('#status').textContent = '设置会保存在本机，以后打开就自动查询';
    window.probeReady = true;
  }
}
boot();
