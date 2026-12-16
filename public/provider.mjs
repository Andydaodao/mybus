import { normalizeArrivals, normalizeBusList } from './commute.mjs?v=6';

export async function fetchTripArrivals(trip, cityId, get, now = () => Date.now()) {
  const stop = trip.resolved;
  let primary, primaryError;
  try {
    const data = await get('/v1/lines/realtime', { city_id: cityId, line_id: stop.lineId,
      target_order: String(stop.targetOrder), station_id: stop.stationId, lat: String(stop.lat), lng: String(stop.lng) }, 10000);
    primary = { ...normalizeArrivals(data, stop, now()), realData: data.realData === true,
      fetchedAt: new Date(now()).toISOString(), endpoint: '/v1/lines/realtime' };
    if (primary.state === 'ok') return primary;
  } catch (error) {
    // Both endpoints use the same origin. A browser transport/CORS failure
    // cannot be repaired by immediately issuing another request to that host.
    if (error instanceof TypeError || [401, 403, 429].includes(error.httpStatus) || error.code === 'identity_mismatch') throw error;
    primaryError = error;
  }
  try {
    const data = await get('/v1/lines/buses', { city_id: cityId, line_id: stop.lineId,
      target_order: String(stop.targetOrder), station_name: trip.stopName }, 8000);
    const alternative = { ...normalizeBusList(data, stop, now()), realData: null,
      fetchedAt: new Date(now()).toISOString(), endpoint: '/v1/lines/buses',
      fallbackReason: primary?.reason ?? primaryError?.name ?? 'primary_unavailable' };
    if (alternative.state === 'ok' || !primary) return alternative;
    return { ...primary, fallbackState: alternative.state, fallbackReason: alternative.reason };
  } catch (error) {
    if ([401, 403, 429].includes(error.httpStatus) || error.code === 'identity_mismatch') throw error;
    if (primary) return { ...primary, fallbackError: error.name + ': ' + error.message };
    error.primaryError = primaryError?.name + ': ' + primaryError?.message;
    throw error;
  }
}
