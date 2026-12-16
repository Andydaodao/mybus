// Independent HTTP service fallback. Its underlying transit feed may still be
// shared with the primary; this is service redundancy, not a second bus sensor.
const DAY = 86400000;
const QUOTA_KEY = 'mybus.backup-quota.v1';
const cleanLine = value => String(value ?? '').replace(/路$/, '').trim();
const failure = (code, message) => Object.assign(new Error(message), { code });

export function normalizeApiZero(body, trip, now = Date.now()) {
  if (body?.code !== 0) throw Object.assign(failure('backup_business_error', '备用服务未返回成功结果'), { businessCode: body?.code });
  const data = body.data, stop = trip.resolved;
  if (!stop || data?.city !== '上海' || data.station !== trip.stopName ||
      data.station_id !== stop.physicalStopId || data.direction !== 1 || data.coord_type !== 'WGS-84' ||
      !Number.isFinite(data.lat) || !Number.isFinite(data.lng) ||
      Math.abs(data.lat - stop.lat) > 0.005 || Math.abs(data.lng - stop.lng) > 0.005 || !Array.isArray(data.lines)) {
    throw failure('identity_mismatch', '备用服务返回的站台不匹配');
  }
  const lines = data.lines.filter(line => cleanLine(line.line) === cleanLine(trip.lineName) && line.terminal === stop.sourceDestination);
  if (lines.length !== 1 || !Array.isArray(lines[0].buses)) throw failure('identity_mismatch', '备用服务返回的线路方向不唯一');
  // This is response generation time, never the vehicle's source update time.
  const generated = /^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/.test(data.updated_at ?? '')
    ? Date.parse(data.updated_at.replace(' ', 'T') + '+08:00') : NaN;
  if (!Number.isFinite(generated) || now - generated > 120000 || generated - now > 60000) {
    throw failure('stale_response', '备用服务返回的数据时间过期或异常');
  }
  const buses = lines[0].buses;
  const etaSeconds = buses.filter(bus => {
    if (!Number.isFinite(bus?.travel_minutes) || bus.travel_minutes < 0 || bus.travel_minutes > 1440 ||
        /已过站|暂无实时/.test(bus.status ?? '')) return false;
    if (Number.isFinite(bus.stops_remaining) && bus.stops_remaining < 0) return false;
    return !Number.isFinite(bus.arrival_timestamp) || bus.arrival_timestamp <= 0 ||
      Math.abs(bus.arrival_timestamp - generated - bus.travel_minutes * 60000) <= 120000;
  }).map(bus => bus.travel_minutes * 60).sort((a, b) => a - b);
  return { state: etaSeconds.length ? 'ok' : buses.length ? 'unknown' : 'no_vehicle', etaSeconds,
    reason: etaSeconds.length ? null : buses.length ? 'no_target_prediction' : 'empty_vehicle_list',
    vehicleCount: buses.length, fetchedAt: new Date(now).toISOString(), sourceUpdatedAt: null,
    responseGeneratedAt: new Date(generated).toISOString(), precision: 'minute',
    source: 'apizero', sourceLabel: '极数本源 · 应急查询', endpoint: '/api/bus-realtime' };
}

// At most five attempts per rolling 24h on this browser, including failures.
// Reserve two for the evening. The provider enforces its own IP/account quota;
// this local guard is only an additional safeguard, never a quota guarantee.
export class BackupQuota {
  constructor(storage, now = () => Date.now(), lock = task => task()) {
    this.storage = storage; this.now = now; this.lock = lock;
  }
  read() {
    let saved;
    try { saved = JSON.parse(this.storage.getItem(QUOTA_KEY) ?? '{"attempts":[]}'); }
    catch { throw failure('backup_storage_unavailable', '无法保存备用查询次数，已暂停应急查询'); }
    if (!Array.isArray(saved.attempts)) throw failure('backup_storage_unavailable', '备用次数记录异常');
    return { blockedUntil: Number(saved.blockedUntil) || 0,
      attempts: saved.attempts.filter(a => Number.isFinite(a.at) && a.at > this.now() - DAY) };
  }
  reserve(tripId) {
    return this.lock(() => {
      const saved = this.read();
      const limit = tripId === 'am-home' ? 3 : 2;
      if (saved.blockedUntil > this.now() || saved.attempts.length >= 5 ||
          saved.attempts.filter(a => a.tripId === tripId).length >= limit) {
        throw failure('backup_budget_exhausted', '本时段备用免费次数已用完');
      }
      saved.attempts.push({ at: this.now(), tripId });
      try { this.storage.setItem(QUOTA_KEY, JSON.stringify(saved)); }
      catch { throw failure('backup_storage_unavailable', '无法保存备用查询次数，已暂停应急查询'); }
    });
  }
  block() {
    const saved = this.read(); saved.blockedUntil = this.now() + DAY;
    this.storage.setItem(QUOTA_KEY, JSON.stringify(saved));
  }
}

export class ArrivalFailover {
  constructor(quota, now = () => Date.now()) {
    this.quota = quota; this.now = now; this.primaryUntil = 0; this.primaryStatus = null;
    this.cache = new Map(); this.backupAfter = new Map();
  }
  blockPrimary(retryAfter) {
    const delay = retryAfter && /^\d+$/.test(retryAfter) ? Number(retryAfter) * 1000
      : retryAfter ? Date.parse(retryAfter) - this.now() : 60000;
    this.primaryUntil = Math.max(this.primaryUntil, this.now() + (Number.isFinite(delay) ? Math.max(0, delay) : 60000));
    this.primaryStatus = 429;
  }
  async query(trip, { primary, backup, active }) {
    let result, error;
    if (this.primaryUntil > this.now()) {
      error = Object.assign(failure('primary_cooldown', '主服务暂不可用，正在冷却'), { httpStatus: this.primaryStatus });
    } else {
      try {
        result = { ...await primary(), source: 'chelaile', sourceLabel: '车来了公共服务' };
        if (result.state === 'ok') return result;
      } catch (caught) {
        if (caught.code === 'identity_mismatch') throw caught;
        error = caught;
        if (caught.httpStatus === 429) this.blockPrimary(caught.retryAfter);
        else if (caught instanceof TypeError || ['TimeoutError', 'AbortError'].includes(caught.name) || caught.httpStatus >= 500 || [401, 403].includes(caught.httpStatus)) {
          this.primaryUntil = Math.max(this.primaryUntil, this.now() + 60000);
          this.primaryStatus = caught.httpStatus ?? null;
        }
      }
    }
    const unavailable = code => {
      if (result) return { ...result, backupStatus: code };
      error.backupStatus = code; throw error;
    };
    if (!active) return unavailable('inactive_trip');
    if (!trip.resolved?.physicalStopId) return unavailable('backup_mapping_unavailable');
    const key = [trip.id, trip.lineName, trip.stopName, trip.resolved?.physicalStopId].join('|');
    const cached = this.cache.get(key);
    if (cached && this.now() - Date.parse(cached.fetchedAt) < 60000) return { ...cached, reused: true };
    if (this.backupAfter.get(key) > this.now()) return unavailable('backup_cooldown');
    try {
      await this.quota.reserve(trip.id);
      this.backupAfter.set(key, this.now() + 60000);
      const alternate = normalizeApiZero(await backup(), trip, this.now());
      this.cache.set(key, alternate);
      return { ...alternate, primaryState: result?.state ?? 'error' };
    } catch (caught) {
      if (caught.businessCode === 4030 || [401, 403].includes(caught.httpStatus)) {
        try { this.quota.block(); } catch {}
      }
      return unavailable(caught.code ?? 'backup_unavailable');
    }
  }
}
