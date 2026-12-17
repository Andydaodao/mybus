import { STORAGE_KEY, validateConfig, selectStop, activeTripId, etaPresentation } from './commute.mjs?v=6';
import { RefreshSchedule } from './refresh.mjs?v=2';
import { fetchTripArrivals } from './provider.mjs?v=2';
import { ArrivalFailover, BackupQuota } from './redundancy.mjs?v=2';

const base = 'https://ts-api.tundrey.com';
const $ = selector => document.querySelector(selector);
const cards = new Map(), results = new Map(), lastGood = new Map(), inFlight = new Map(), metadata = new Map();
const schedule = new RefreshSchedule();
const quotaStorage = { getItem: key => localStorage.getItem(key), setItem: (key, value) => localStorage.setItem(key, value) };
const quotaLock = task => navigator.locks ? navigator.locks.request('mybus-backup-quota', task) : task();
const providers = new ArrivalFailover(new BackupQuota(quotaStorage, () => Date.now(), quotaLock));
let config, lastActive = '', storageAvailable = true;
const clock = value => new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false }).format(new Date(value));
window.probeResult = null;
window.probeAutoStarted = false;

function save() {
  try { localStorage.setItem(STORAGE_KEY, JSON.stringify(config)); }
  catch { storageAvailable = false; }
}

function buildCards() {
  $('#arrivals').replaceChildren();
  cards.clear(); results.clear(); lastGood.clear();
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
    const tripButton = document.createElement('button');
    tripButton.type = 'button'; tripButton.className = 'trip-refresh'; tripButton.disabled = true;
    tripButton.textContent = morning ? '单独刷新出发这趟' : '单独刷新回家这趟';
    tripButton.addEventListener('click', () => refresh({ manual: true, tripId: trip.id }));
    card.append(tripButton);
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
  else if (state === 'error') {
    const deferred = result.backupStatus === 'inactive_trip';
    value = deferred ? '可单独查询' : '查询失败';
    caption = deferred ? '主源暂不可用；点击下方按钮可为这趟车使用应急查询' : result.message;
    label = deferred ? '应急待查询' : '服务暂不可用';
  }
  else if (state === 'no_vehicle') { value = '暂无车辆数据'; caption = '数据源返回空车辆列表，尚不能确认无车或停运'; label = '来源返回空'; }
  else if (state === 'unknown') {
    value = result.reason === 'timestamp_inconsistent' ? '数据时间异常' : '时间未知';
    caption = result.reason === 'timestamp_inconsistent' ? '返回时间戳与查询时钟不一致，未采用该预测' : result.vehicleCount ? `线路返回 ${result.vehicleCount} 辆车，暂缺本站有效预测` : '来源暂未提供有效到站时间';
    label = '预测缺失';
  }
  else if (state === 'stale') { value = '数据过期'; caption = '请刷新后再判断出发时间'; label = '请刷新'; }
  else { ({ value, unit } = etaPresentation(result.etaSeconds[0])); caption = result.updating ? '正在更新，暂时显示上次查询结果' : '下一辆预计到站 · 以实际车况为准'; label = result.updating ? '更新中' : '实时查询'; }
  card.querySelector('.data-label').textContent = label;
  const metric = card.querySelector('.eta-value'); metric.textContent = value; metric.classList.toggle('is-text', value.length > 3 && !/^\d+$/.test(value));
  card.querySelector('.eta-unit').textContent = unit;
  card.querySelector('.eta-caption').textContent = caption;
  card.querySelector('.arrival-clock').textContent = state === 'ok' ? '预计 ' + clock(Date.parse(result.fetchedAt) + result.etaSeconds[0] * 1000) + ' 到站' : '';
  card.querySelector('.next-arrival').textContent = result.previous && state !== 'ok' && state !== 'loading' ? `上次 ${clock(result.previous.fetchedAt)} 查得 ${etaLabel(result.previous.etaSeconds[0])}（旧数据）` : state === 'ok' && result.etaSeconds.length > 1 ? '再下一辆：' + etaLabel(result.etaSeconds[1]) : state === 'pending' ? '尚未查询实时数据' : state === 'loading' ? '正在获取班次信息…' : state === 'stale' ? '班次信息已过期' : '再下一辆时间暂未提供';
  card.querySelector('.queried-at').textContent = result.fetchedAt ? (result.sourceLabel ? result.sourceLabel + ' · ' : '') + '查询于 ' + clock(result.fetchedAt) + (result.reused ? ' · 保留本次查询时间' : '') : '';
  if (result.backupStatus === 'backup_budget_exhausted') card.querySelector('.eta-caption').textContent += '；本时段应急免费次数已用完';
  else if (result.backupStatus === 'inactive_trip' && state !== 'error') card.querySelector('.eta-caption').textContent += '；可点下方按钮单独使用应急查询';
  else if (result.backupStatus === 'backup_cooldown') card.querySelector('.eta-caption').textContent += '；应急查询间隔至少一分钟';
  else if (result.backupStatus) card.querySelector('.eta-caption').textContent += '；备用源本次也未取得有效结果';
  const stop = trip.resolved;
  card.querySelector('.service-hours').textContent = stop?.firstTime && stop?.lastTime ? `起点站发车 ${stop.firstTime}–${stop.lastTime} · 非本站首末班` : '';
}

function etaLabel(seconds) { const p = etaPresentation(seconds); return p.unit ? `约 ${p.value} ${p.unit}` : p.value; }
function friendly(error) {
  if (error.code === 'primary_cooldown') return '主公交服务暂不可用，正在等待重试';
  if (error.httpStatus === 429) return '主公交服务已限流，正在等待服务允许重试';
  if (['TimeoutError', 'AbortError'].includes(error.name)) return '连接超时，稍后重试';
  if (error instanceof TypeError) return '公交接口连接失败，可能是网络、服务拦截或跨域问题；暂时无法取得到站时间';
  if (error.code === 'identity_mismatch') return '返回的线路或站台不匹配，未采用该结果';
  return error.httpStatus ? `公交服务返回 HTTP ${error.httpStatus}，可重试` : '公交服务返回的数据无法确认，可重试';
}

function request(path, params, report, cache = false, timeoutMs = 10000) {
  const url = new URL(path, base); url.search = new URLSearchParams(params);
  const key = url.href;
  if (cache && metadata.has(key)) return metadata.get(key);
  if (inFlight.has(key)) return inFlight.get(key);
  const task = (async () => {
    const row = { path, params, queriedAt: new Date().toISOString() };
    report.requests.push(row);
    const started = performance.now();
    try {
      const response = await fetch(url, { credentials: 'omit', signal: AbortSignal.timeout(timeoutMs), cache: 'no-store' });
      row.httpStatus = response.status;
      if (!response.ok) {
        const error = new Error('HTTP ' + response.status); error.httpStatus = response.status;
        if (response.status === 429) {
          const retry = response.headers.get('Retry-After');
          row.retryAfter = retry;
          error.retryAfter = retry;
          providers.blockPrimary(retry);
        }
        throw error;
      }
      const data = await response.json();
      if (data.error) { const error = new Error('上游数据错误'); error.code = 'upstream_error'; throw error; }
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

async function requestBackup(trip, report) {
  const row = { provider: 'apizero', path: '/api/bus-realtime', params: { city: '上海', station: trip.stopName, direction: 1 }, queriedAt: new Date().toISOString() };
  report.requests.push(row);
  const started = performance.now();
  try {
    const response = await fetch('https://v1.apizero.cn/api/bus-realtime', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, credentials: 'omit',
      body: JSON.stringify({ type: 'query', ...row.params }), signal: AbortSignal.timeout(10000), cache: 'no-store'
    });
    row.httpStatus = response.status;
    const body = await response.json();
    row.businessCode = body.code;
    if (!response.ok || body.code !== 0) throw Object.assign(new Error('备用查询失败'), {
      code: body.code === 4030 ? 'backup_budget_exhausted' : 'backup_unavailable', httpStatus: response.status, businessCode: body.code
    });
    row.browserReadSucceeded = true;
    return body;
  } catch (error) { row.error = error.name + ': ' + error.message; throw error; }
  finally { row.elapsedMs = Math.round(performance.now() - started); }
}

async function resolve(trip, report) {
  const age = Date.now() - Date.parse(trip.resolved?.resolvedAt);
  // Verified station identities are reusable for seven days. Realtime responses
  // still validate line, direction and target stop on every query. Do not make
  // healthy cached mappings wait on search/detail during a provider outage.
  if (trip.resolved && age >= -60000 && age < 7 * 86400000) return trip.resolved;
  try {
    const data = await request('/v1/search', { city_id: config.cityId, keyword: trip.lineName }, report, true);
    const matches = data.lines?.filter(line => !line.isSubway && line.name.replace(/路$/, '') === trip.lineName.replace(/路$/, ''));
    if (matches?.length !== 1 || !matches[0].directions?.length) throw new Error('线路不唯一');
    const details = await Promise.all(matches[0].directions.map(async direction => {
      const detail = await request('/v1/lines/detail', { city_id: config.cityId, line_id: direction.lineId }, report, true);
      if (detail.line?.lineId !== direction.lineId || detail.line?.direction !== direction.direction || detail.line?.endSn !== direction.endSn) throw new Error('线路身份不匹配');
      return detail;
    }));
    trip.resolved = selectStop(trip, details); save(); return trip.resolved;
  } catch (error) {
    const temporary = ['TypeError', 'TimeoutError', 'AbortError', 'SyntaxError'].includes(error.name) || error.httpStatus >= 500 || error.code === 'upstream_error';
    if (trip.resolved && age >= 0 && age < 7 * 86400000 && temporary) {
      (report.mappingWarnings ??= []).push({ tripId: trip.id, reason: '沿用最近一次已核对站台；本次元数据校验失败', resolvedAt: trip.resolved.resolvedAt });
      return trip.resolved;
    }
    throw error;
  }
}

async function refresh({ manual = false, tripId = null } = {}) {
  if (!config || !queryAuthorized) return;
  const requestedTrips = tripId ? config.trips.filter(trip => trip.id === tripId) : config.trips;
  if (!requestedTrips.length || !schedule.begin({ manual })) return;
  window.probeResult = null; window.probeAutoStarted = true;
  $('#button-label').textContent = '正在查询'; $('#test-chelaile').disabled = true;
  for (const button of document.querySelectorAll('.trip-refresh')) button.disabled = true;
  $('#status').textContent = tripId ? '正在单独查询这趟车…' : '正在查询你的早晚两趟车…';
  for (const trip of requestedTrips) {
    const previous = lastGood.get(trip.id);
    results.set(trip.id, previous ? { ...previous, updating: true } : { state: 'loading' });
    render(trip, results.get(trip.id));
  }
  const report = { startedAt: new Date().toISOString(), trigger: tripId ? 'manual_trip' : manual ? 'manual_or_foreground' : 'open_or_automatic', requestedTripId: tripId, origin: location.origin, browser: navigator.userAgent, sourceUpdatedAt: null, requests: [], directions: [] };
  await Promise.all(requestedTrips.map(async trip => {
    try {
      const normalized = await providers.query(trip, {
        primary: async () => {
          await resolve(trip, report);
          return fetchTripArrivals(trip, config.cityId, (path, params, timeout) => request(path, params, report, false, timeout));
        },
        backup: () => requestBackup(trip, report), active: trip.id === activeTripId() || trip.id === tripId
      });
      const stop = trip.resolved;
      const result = { ...normalized, tripId: trip.id, destination: trip.towardsStop, stopName: trip.stopName, targetOrder: stop.targetOrder, physicalStopId: stop.physicalStopId, sourceUpdatedAt: null };
      if (result.state === 'ok') lastGood.set(trip.id, result);
      else result.previous = lastGood.get(trip.id);
      results.set(trip.id, result); report.directions.push(result); render(trip, result);
    } catch (error) {
      const result = { state: 'error', tripId: trip.id, message: friendly(error), error: error.name + ': ' + error.message, httpStatus: error.httpStatus ?? null, connectionFailed: ['TypeError', 'TimeoutError', 'AbortError'].includes(error.name) || error.code === 'primary_cooldown', primaryError: error.primaryError, backupStatus: error.backupStatus, previous: lastGood.get(trip.id) };
      report.directions.push(result); results.set(trip.id, result); render(trip, result);
    }
  }));
  report.finishedAt = new Date().toISOString();
  report.browserCors = report.directions.every(d => d.state !== 'error') ? 'PASS' : 'NOT_CONFIRMED';
  report.realtimeEta = report.directions.some(d => d.state === 'ok') ? 'PASS' : 'NOT_CONFIRMED';
  window.probeResult = report;
  let history = [];
  try { const saved = JSON.parse(localStorage.getItem('mybus.diagnostics.v1') ?? '[]'); if (Array.isArray(saved)) history = saved.slice(-9); } catch {}
  history.push(report);
  try { localStorage.setItem('mybus.diagnostics.v1', JSON.stringify(history)); } catch {}
  $('#result').textContent = JSON.stringify({ current: report, recent: history }, null, 2);
  const failed = report.directions.filter(d => d.state === 'error').length;
  const complete = report.directions.every(d => d.state === 'ok');
  const connectionFailed = report.directions.length > 0 && report.directions.every(d => d.state === 'error' && d.connectionFailed);
  const emergency = report.directions.some(d => d.source === 'apizero');
  $('#status').textContent = emergency ? '已使用应急数据源 · 免费次数有限，结果时间见卡片' : failed ? connectionFailed ? '公交接口暂不可达 · 可手动重试，连续失败时自动重试会放缓' : '公交服务返回错误 · 可查看详情或稍后重试' : complete ? '已更新 · 每分钟自动查询，也可手动刷新' : '来源本次缺少到站预测 · 可手动重查';
  if (!storageAvailable) $('#status').textContent += ' · 当前浏览器无法保存设置';
  schedule.finish({ usable: complete, connectionFailed }); updateButton();
}

function updateButton() {
  if (schedule.busy || !config || !queryAuthorized) return;
  const remaining = Math.ceil(schedule.waitMs() / 1000);
  $('#test-chelaile').disabled = remaining > 0;
  for (const button of document.querySelectorAll('.trip-refresh')) button.disabled = remaining > 0;
  $('#button-label').textContent = remaining ? schedule.limitedUntil > Date.now() ? `限流 · ${remaining} 秒后重试` : `${remaining} 秒后可刷新` : '刷新到站';
}

$('#test-chelaile').addEventListener('click', () => refresh({ manual: true }));
document.addEventListener('visibilitychange', () => { if (!document.hidden) refresh({ manual: true }); });
window.addEventListener('pageshow', event => { if (event.persisted) refresh({ manual: true }); });
window.addEventListener('online', () => refresh({ manual: true }));
setInterval(() => {
  updateButton(); orderCards();
  if (config) for (const trip of config.trips) if (results.has(trip.id)) render(trip, results.get(trip.id));
  if (!document.hidden && config && queryAuthorized && schedule.canStart()) refresh();
}, 1000);

$('#import-config').addEventListener('click', () => $('#config-file').click());
$('#config-file').addEventListener('change', async event => {
  const file = event.target.files[0]; if (!file || schedule.busy) return;
  try {
    if (file.size > 65536) throw new Error('设置文件过大');
    config = validateConfig(JSON.parse(await file.text()));
    for (const trip of config.trips) delete trip.resolved;
    save(); lastActive = ''; schedule.autoAfter = 0; schedule.manualAfter = 0; activateConfig();
  } catch { $('#status').textContent = '设置文件无效，请选择导出的通勤设置 JSON'; }
  event.target.value = '';
});
$('#export-config').addEventListener('click', () => {
  if (!config) return;
  const url = URL.createObjectURL(new Blob([JSON.stringify(config, null, 2)], { type: 'application/json' }));
  const a = document.createElement('a'); a.href = url; a.download = 'mybus-settings.json'; a.click(); setTimeout(() => URL.revokeObjectURL(url), 1000);
});
$('#copy-diagnostics')?.addEventListener('click', async () => {
  try { await navigator.clipboard.writeText($('#result').textContent); $('#copy-status').textContent = '已复制，可发给我排查；记录只保存在本机'; }
  catch { $('#copy-status').textContent = '无法自动复制，可以长按选择下方诊断内容'; }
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
