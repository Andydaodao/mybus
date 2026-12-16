export const STORAGE_KEY = 'mybus.commute.v1';
const name = value => String(value ?? '').replace(/路$/, '').trim();

export function validateConfig(value) {
  if (value?.version !== 1 || value.cityId !== '034' || !Array.isArray(value.trips) || value.trips.length !== 2) throw new Error('需要两组上海通勤设置');
  if (new Set(value.trips.map(t => t.id)).size !== 2) throw new Error('通勤设置重复');
  const trips = value.trips.map(trip => {
    if (!['am-home', 'pm-home'].includes(trip.id) || !['lineName', 'stopName', 'towardsStop'].every(k => typeof trip[k] === 'string' && trip[k].trim() && trip[k].length <= 100)) throw new Error('通勤设置不完整');
    const result = { id: trip.id, label: trip.id === 'am-home' ? '早上 · 去地铁' : '晚上 · 回家', lineName: trip.lineName.trim(), stopName: trip.stopName.trim(), towardsStop: trip.towardsStop.trim() };
    const r = trip.resolved;
    if (r && typeof r.lineId === 'string' && [0, 1].includes(r.direction) && typeof r.sourceDestination === 'string' && typeof r.stationId === 'string' && typeof r.physicalStopId === 'string' && Number.isInteger(r.targetOrder) && r.targetOrder > 0 && Number.isInteger(r.towardsOrder) && r.towardsOrder > r.targetOrder && Number.isFinite(r.lat) && r.lat > 0 && r.lat <= 90 && Number.isFinite(r.lng) && r.lng > 0 && r.lng <= 180 && Number.isFinite(Date.parse(r.resolvedAt))) {
      result.resolved = { lineId: r.lineId, direction: r.direction, sourceDestination: r.sourceDestination, stationId: r.stationId, physicalStopId: r.physicalStopId, targetOrder: r.targetOrder, towardsOrder: r.towardsOrder, lat: r.lat, lng: r.lng, firstTime: r.firstTime, lastTime: r.lastTime, resolvedAt: r.resolvedAt };
    }
    return result;
  });
  return { version: 1, cityId: '034', trips };
}

export function selectStop(trip, details, now = Date.now()) {
  const candidates = [];
  for (const detail of details) {
    if (!detail?.line || name(detail.line.name) !== name(trip.lineName) || !Array.isArray(detail.stations)) continue;
    for (const stop of detail.stations.filter(s => s.sn === trip.stopName)) {
      const towards = detail.stations.find(s => s.sn === trip.towardsStop && Number.isInteger(s.order) && s.order > stop.order);
      if (!towards || !Number.isInteger(stop.order) || !stop.sId || !stop.physicalStId || !Number.isFinite(stop.wgsLat) || !Number.isFinite(stop.wgsLng) || !stop.wgsLat || !stop.wgsLng) continue;
      candidates.push({ lineId: detail.line.lineId, direction: detail.line.direction, sourceDestination: detail.line.endSn,
        stationId: stop.sId, physicalStopId: stop.physicalStId, targetOrder: stop.order, towardsOrder: towards.order,
        lat: stop.wgsLat, lng: stop.wgsLng, firstTime: detail.line.firstTime, lastTime: detail.line.lastTime, resolvedAt: new Date(now).toISOString() });
    }
  }
  if (candidates.length !== 1) throw new Error('无法唯一确认上车站台和行驶方向');
  return candidates[0];
}

export function normalizeArrivals(data, resolved, now = Date.now()) {
  if (data?.line?.lineId !== resolved.lineId || data.line.direction !== resolved.direction || data.line.endSn !== resolved.sourceDestination || data.targetOrder !== resolved.targetOrder || !Array.isArray(data.buses)) throw identityError();
  if (data.realData !== true) return { state: 'unknown', etaSeconds: [], reason: 'realtime_not_confirmed', vehicleCount: data.buses.length };
  return readPredictions(data.buses, resolved, now);
}

function identityError() { const error = new Error('返回的线路或站台不匹配'); error.code = 'identity_mismatch'; return error; }

function readPredictions(buses, resolved, now) {
  if (!buses.length) return { state: 'no_vehicle', etaSeconds: [], reason: 'empty_vehicle_list', vehicleCount: 0 };
  const approaching = buses.filter(bus => Number.isInteger(bus?.order) && bus.order >= 1 && bus.order <= resolved.targetOrder);
  let invalidTimestamps = 0;
  const etaSeconds = approaching.filter(bus => {
    const eta = bus.eta;
    if (!Number.isFinite(eta?.travelTime) || eta.travelTime < 0 || eta.travelTime > 86400) return false;
    if (Number.isFinite(eta.arrivalTime) && eta.arrivalTime > 0 && Math.abs(eta.arrivalTime - now - eta.travelTime * 1000) > 120000) { invalidTimestamps++; return false; }
    return true;
  }).map(bus => bus.eta.travelTime).sort((a, b) => a - b);
  return { state: etaSeconds.length ? 'ok' : 'unknown', etaSeconds,
    reason: etaSeconds.length ? null : invalidTimestamps ? 'timestamp_inconsistent' : 'no_target_prediction',
    vehicleCount: buses.length, approachingVehicleCount: approaching.length, invalidTimestamps };
}

// The documented nearest-bus endpoint is bound by the verified request line ID
// and echoes targetOrder; unlike /realtime it does not expose a realData field.
export function normalizeBusList(data, resolved, now = Date.now()) {
  if (data?.targetOrder !== resolved.targetOrder || !Array.isArray(data.buses)) throw identityError();
  return readPredictions(data.buses, resolved, now);
}

export function activeTripId(now = new Date()) {
  const hour = Number(new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Shanghai', hour: '2-digit', hour12: false }).format(now));
  return hour < 12 ? 'am-home' : 'pm-home';
}

export function etaPresentation(seconds) {
  return seconds < 60 ? { value: '即将到站', unit: '' } : { value: String(Math.ceil(seconds / 60)), unit: '分钟' };
}
