#!/usr/bin/env python3
"""Low-rate, read-only public bus API probes. Python 3.11+ and curl; no packages.

Only public test stops belong in evidence/. Use evidence/private/ for personal stops.
No upstream signatures, decryption, challenge solving, or authentication emulation.
"""
import argparse
import hashlib
import json
import math
from pathlib import Path
import re
import statistics
import subprocess
import tempfile
import time
from datetime import datetime, timezone
from urllib.parse import urlencode

HOSTS = {
    'chelaile': 'https://ts-api.tundrey.com',
    'chelaile-vercel': 'https://chelaile-api-server.vercel.app',
    'code410': 'https://api.code410.com',
    'apizero': 'https://v1.apizero.cn',
    'ark930': 'https://shanghaicity.openservice.kankanews.com',
}
HEADERS = {'content-type', 'access-control-allow-origin', 'access-control-allow-methods',
           'access-control-allow-headers', 'cache-control', 'age', 'date', 'retry-after',
           'cf-mitigated', 'etag', 'last-modified'}
SECRET_KEYS = {'ip', 'licence', 'licence_plate', 'license_plate', 'api_key', 'apikey',
               'authorization', 'token', 'secret'}


def now():
    return datetime.now(timezone.utc).isoformat(timespec='milliseconds')


def finite_number(value):
    return isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(value)


def redact(value):
    if isinstance(value, dict):
        result = {}
        for key, item in value.items():
            if key.lower() in SECRET_KEYS:
                result[key] = '[redacted]'
            elif key.lower() in {'busid', 'vehicleid', 'bus_id'} and item:
                result[key] = item if re.fullmatch(r'vehicle-[a-f0-9]{12}', str(item)) else 'vehicle-' + hashlib.sha256(str(item).encode()).hexdigest()[:12]
            else:
                result[key] = redact(item)
        return result
    if isinstance(value, list):
        return [redact(item) for item in value]
    return value


def parse_headers(text):
    # Curl may include HTTP CONNECT or informational headers. Keep final block.
    blocks = re.split(r'\r?\n\r?\n', text.strip())
    result = {}
    for block in blocks:
        if block.startswith('HTTP/'):
            result = {}
            for line in block.splitlines()[1:]:
                key, sep, value = line.partition(':')
                if sep and key.lower() in HEADERS:
                    result[key.lower()] = value.strip()
    return result


def request(provider, path, params=None, *, origin='http://127.0.0.1:8000', payload=None):
    url = HOSTS[provider] + path
    if params:
        url += '?' + urlencode(params)
    record = {'provider': provider, 'path': path, 'params': params or {},
              'origin': origin, 'startedAt': now(), 'requestBody': payload}
    start = time.monotonic()
    with tempfile.TemporaryDirectory(prefix='mybus-probe-') as tmp:
        header_file, body_file = Path(tmp) / 'headers', Path(tmp) / 'body'
        command = ['curl', '--silent', '--show-error', '--connect-timeout', '8',
                   '--max-time', '20', '--max-filesize', '1048576',
                   '--dump-header', str(header_file), '--output', str(body_file),
                   '--write-out', '%{http_code} %{time_namelookup} %{time_connect} %{time_appconnect} %{time_starttransfer} %{time_total}',
                   '--header', 'Origin: ' + origin]
        if payload is not None:
            command += ['--request', 'POST', '--header', 'Content-Type: application/json',
                        '--data-binary', json.dumps(payload, ensure_ascii=False)]
        command.append(url)
        completed = subprocess.run(command, capture_output=True, text=True, timeout=25)
        record['elapsedMs'] = round((time.monotonic() - start) * 1000)
        record['fetchedAt'] = now()
        record['curlExitCode'] = completed.returncode
        measurements = completed.stdout.split()
        record['httpStatus'] = int(measurements[0]) if measurements and measurements[0].isdigit() else 0
        if len(measurements) == 6:
            record['networkTimingsMs'] = dict(zip(['dns', 'connect', 'tls', 'firstByte', 'total'],
                                                  [round(float(t) * 1000) for t in measurements[1:]]))
        if completed.returncode:
            # Keep classified failure stages, never persist raw curl stderr or URLs.
            message = completed.stderr.lower()
            record['transportError'] = ('dns_failure' if completed.returncode == 6 else
                'dns_timeout' if 'resolving timed out' in message else
                'tls_failure_or_timeout' if 'ssl' in message or 'tls' in message else
                'connection_failure' if completed.returncode == 7 else
                'timeout' if completed.returncode == 28 else 'curl_error')
        record['headers'] = parse_headers(header_file.read_text(errors='replace')) if header_file.exists() else {}
        body = body_file.read_text(errors='replace') if body_file.exists() else ''
    try:
        data = json.loads(body)
        record['body'] = redact(data)
    except ValueError:
        data = None
        record['body'] = None
        title = re.search(r'<title>([^<]{0,160})</title>', body, re.I)
        record['nonJson'] = {'bytes': len(body.encode()), 'title': title.group(1) if title else None}
    allowed = record['headers'].get('access-control-allow-origin')
    record['corsHeaderAllowsOrigin'] = allowed in {'*', origin}
    if completed.returncode:
        record['outcome'] = 'transport_error'
    elif record['httpStatus'] == 429:
        record['outcome'] = 'rate_limited'
    elif not 200 <= record['httpStatus'] < 300:
        record['outcome'] = 'http_error'
    elif data is None:
        record['outcome'] = 'non_json'
    elif isinstance(data, dict) and (data.get('error') or
            (provider == 'code410' and data.get('code') != 200) or
            (provider == 'apizero' and data.get('code') != 0)):
        record['outcome'] = 'business_error'
    else:
        record['outcome'] = 'ok'
    return record, data


def normalize_realtime(data, resolved, fetched_at):
    """Strictly validate identity; do not infer ETA from order or coordinates."""
    result = {'provider': 'chelaile', 'status': 'unknown', 'line': resolved['lineName'],
              'stopName': resolved['stopName'], 'destination': resolved['destination'],
              'fetchedAt': fetched_at, 'sourceUpdatedAt': None, 'arrivals': [], 'issues': []}
    if not isinstance(data, dict):
        result.update(status='error', issues=['missing_object'])
        return result
    line = data.get('line')
    if not isinstance(line, dict) or any([
            str(line.get('lineId')) != resolved['lineId'],
            line.get('direction') != resolved['direction'],
            line.get('endSn') != resolved['destination'],
            data.get('targetOrder') != resolved['targetOrder']]):
        result.update(status='error', issues=['line_direction_or_stop_mismatch'])
        return result
    if data.get('realData') is not True:
        result['issues'].append('upstream_does_not_confirm_real_data')
        return result
    buses = data.get('buses')
    if not isinstance(buses, list):
        result.update(status='error', issues=['missing_bus_array'])
        return result
    if not buses:
        # A vehicle-less line is not evidence that service has ended.
        result['status'] = 'no_vehicle'
        return result
    for bus in buses:
        if not isinstance(bus, dict):
            result['issues'].append('malformed_bus')
            continue
        order = bus.get('order')
        # Vehicles already past this station must never become "next arrival".
        if finite_number(order) and order > resolved['targetOrder']:
            continue
        eta = bus.get('eta')
        seconds = eta.get('travelTime') if isinstance(eta, dict) else None
        if not finite_number(seconds) or not 0 <= seconds <= 86400:
            seconds = None
        elif not finite_number(order) or order < 1 or int(order) != order:
            seconds = None
            result['issues'].append('vehicle_order_unknown')
        arrival_timestamp = eta.get('arrivalTime') if isinstance(eta, dict) else None
        if seconds is not None and finite_number(arrival_timestamp) and arrival_timestamp > 0:
            fetched_ms = datetime.fromisoformat(fetched_at).timestamp() * 1000
            if abs(arrival_timestamp - fetched_ms - seconds * 1000) > 120000:
                result['issues'].append('arrival_time_inconsistent')
                seconds = None
        result['arrivals'].append({'etaSeconds': seconds, 'stopsAway': None,
                                   'distanceMeters': None, 'vehicleId': bus.get('busId')})
    result['arrivals'].sort(key=lambda arrival: (arrival['etaSeconds'] is None, arrival['etaSeconds'] or 0))
    result['status'] = 'ok' if any(a['etaSeconds'] is not None for a in result['arrivals']) else 'unknown'
    # bus.order is a next-station order, not a validated "stops away" field.
    return result


def summarize(records):
    rows = [r for r in records if r.get('kind') == 'realtime']
    good = [r for r in rows if r.get('normalized', {}).get('status') == 'ok']
    elapsed = sorted(r['elapsedMs'] for r in rows)
    fingerprints = {json.dumps(r.get('body'), sort_keys=True, ensure_ascii=False) for r in rows if r['outcome'] == 'ok'}
    directions = {}
    for row in rows:
        key = str(row.get('resolvedStop', {}).get('direction', 'unknown'))
        directions.setdefault(key, []).append(row)
    observations = {}
    for direction, samples in directions.items():
        successful = [r for r in samples if r['outcome'] == 'ok']
        positions = [json.dumps([(b.get('busId'), b.get('order'), b.get('lat'), b.get('lng'))
                                for b in (r.get('body') or {}).get('buses', [])], sort_keys=True)
                     for r in successful]
        etas = [json.dumps([a['etaSeconds'] for a in r.get('normalized', {}).get('arrivals', [])]) for r in successful]
        observations[direction] = {'requests': len(samples), 'successfulHttpRequests': len(successful),
                                   'distinctVehiclePositions': len(set(positions)),
                                   'distinctEtaLists': len(set(etas))}
    return {'realtimeRequests': len(rows), 'http2xx': sum(200 <= r['httpStatus'] < 300 for r in rows),
            'validEtaResponses': len(good), 'unknownResponses': sum(r.get('normalized', {}).get('status') == 'unknown' for r in rows),
            'noVehicleResponses': sum(r.get('normalized', {}).get('status') == 'no_vehicle' for r in rows),
            'medianLatencyMs': round(statistics.median(elapsed)) if elapsed else None,
            'p95LatencyMs': elapsed[max(0, math.ceil(len(elapsed) * .95) - 1)] if elapsed else None,
            'distinctRealtimeBodies': len(fingerprints),
            'directionObservations': observations,
            'longTermStabilityVerified': False, 'physicalArrivalAccuracyVerified': False,
            'mainlandMobileNetworkVerified': False, 'userCommuteVerified': False}


def resolve_stops(args, add):
    search, data = request(args.provider, '/v1/search', {'city_id': '034', 'keyword': args.line}, origin=args.origin)
    add(search, kind='discovery')
    if search['outcome'] != 'ok' or not isinstance(data, dict):
        raise ValueError('line_search_failed')
    def line_name(value):
        return re.sub(r'路$', '', str(value)).strip()
    matches = [line for line in data.get('lines', []) if not line.get('isSubway') and line_name(line.get('name')) == line_name(args.line)]
    if len(matches) != 1:
        raise ValueError('line_name_ambiguous_or_missing')
    directions = matches[0].get('directions', [])
    if args.direction != 'both':
        directions = [d for d in directions if str(d.get('direction')) == args.direction]
    if not directions:
        raise ValueError('direction_missing')
    resolved = []
    for direction in directions:
        time.sleep(1)
        record, detail = request(args.provider, '/v1/lines/detail', {'city_id': '034', 'line_id': direction['lineId']}, origin=args.origin)
        add(record, kind='discovery')
        if record['outcome'] != 'ok' or not isinstance(detail, dict):
            raise ValueError('line_detail_failed')
        line = detail.get('line', {})
        if line.get('lineId') != direction['lineId'] or line.get('direction') != direction['direction'] or line.get('endSn') != direction['endSn']:
            raise ValueError('line_detail_identity_mismatch')
        stops = [s for s in detail.get('stations', []) if s.get('sn') == args.stop]
        if len(stops) != 1:
            raise ValueError('stop_name_ambiguous_or_missing')
        stop = stops[0]
        if not isinstance(stop.get('sId'), str) or not stop['sId'] or type(stop.get('order')) is not int or stop['order'] < 1:
            raise ValueError('stop_identity_or_order_invalid')
        lat, lng = stop.get('wgsLat'), stop.get('wgsLng')
        if not finite_number(lat) or not finite_number(lng) or not -90 <= lat <= 90 or not -180 <= lng <= 180 or lat == 0 or lng == 0:
            raise ValueError('stop_coordinates_missing')
        resolved.append({'lineId': line['lineId'], 'lineName': line['name'], 'direction': line['direction'],
                         'destination': line['endSn'], 'stopName': stop['sn'], 'stationId': stop['sId'],
                         'physicalStopId': stop.get('physicalStId'), 'namesakeStopId': stop.get('namesakeStId'),
                         'targetOrder': stop['order'], 'lat': lat, 'lng': lng})
    return resolved


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--provider', choices=HOSTS, default='chelaile')
    parser.add_argument('--line', default='71')
    parser.add_argument('--stop', default='凯旋路', help='Exact public stop name; never a home address')
    parser.add_argument('--direction', choices=['both', '0', '1'], default='both')
    parser.add_argument('--apizero-type', choices=['cities', 'stations', 'query'], default='cities')
    parser.add_argument('--platform', type=int, default=1, help='ApiZero platform index; not a line direction')
    parser.add_argument('--samples', type=int, default=5)
    parser.add_argument('--interval', type=float, default=60, help='Minimum gap per direction; at least 60 seconds')
    parser.add_argument('--origin', default='http://127.0.0.1:8000')
    parser.add_argument('--output', type=Path, default=Path('evidence/private/probe.json'))
    args = parser.parse_args(argv)
    if not 1 <= args.samples <= 30 or args.interval < 60 or not 1 <= args.platform <= 8:
        parser.error('samples must be 1..30 and interval must be >=60 seconds')
    if not re.fullmatch(r'https?://[A-Za-z0-9.:-]+', args.origin):
        parser.error('origin must be an HTTP(S) origin with no path')
    report = {'schemaVersion': 1, 'startedAt': now(), 'provider': args.provider,
              'testScope': 'public_test_stop_only; not user commute', 'records': []}
    args.output.parent.mkdir(parents=True, exist_ok=True)

    def save():
        report['summary'] = summarize(report['records'])
        temp = args.output.with_suffix('.tmp')
        temp.write_text(json.dumps(redact(report), ensure_ascii=False, indent=2) + '\n')
        temp.replace(args.output)

    def add(record, **fields):
        record.update(fields)
        report['records'].append(record)
        save()
        status = record.get('normalized', {}).get('status', '-')
        etas = [a['etaSeconds'] for a in record.get('normalized', {}).get('arrivals', []) if a['etaSeconds'] is not None]
        print(f"{record['fetchedAt']} {record['path']} HTTP {record['httpStatus']} {record['elapsedMs']}ms {record['outcome']} status={status} eta={etas}", flush=True)

    try:
        if args.provider.startswith('chelaile'):
            resolved = resolve_stops(args, add)
            report['resolvedStops'] = resolved
            for index in range(args.samples):
                round_started = time.monotonic()
                for stop in resolved:
                    record, data = request(args.provider, '/v1/lines/realtime', {
                        'city_id': '034', 'line_id': stop['lineId'], 'target_order': stop['targetOrder'],
                        'station_id': stop['stationId'], 'lat': stop['lat'], 'lng': stop['lng']}, origin=args.origin)
                    normalized = normalize_realtime(data, stop, record['fetchedAt']) if record['outcome'] == 'ok' else {
                        'status': 'error', 'arrivals': [], 'issues': [record['outcome']]}
                    add(record, kind='realtime', sampleIndex=index + 1, resolvedStop=stop, normalized=redact(normalized))
                    if record['httpStatus'] in {401, 403, 429}:
                        report['stoppedBecause'] = 'access_restricted_or_rate_limited; no retries'
                        return 2
                    time.sleep(1)
                if index + 1 < args.samples:
                    time.sleep(max(0, args.interval - (time.monotonic() - round_started)))
        elif args.provider == 'code410':
            for direction in [None, 1]:
                params = {'city': '上海', 'site': args.stop}
                if direction is not None:
                    params['backward'] = direction
                record, _ = request(args.provider, '/api/traffic/bus', params, origin=args.origin)
                add(record, kind='availability')
                if record['httpStatus'] in {401, 403, 429}:
                    report['stoppedBecause'] = 'access_restricted_or_rate_limited; no challenge bypass'
                    return 2
                time.sleep(1)
        elif args.provider == 'apizero':
            # One anonymous discovery call only; no key handling or automatic polling.
            payload = {'type': args.apizero_type}
            if args.apizero_type != 'cities':
                payload.update(city='上海', station=args.stop)
            if args.apizero_type == 'query':
                payload['direction'] = args.platform
            record, _ = request('apizero', '/api/bus-realtime', origin=args.origin, payload=payload)
            add(record, kind='availability')
        else:
            # Only check the old public landing page. No WeChat UA/Referer emulation.
            record, _ = request('ark930', '/public/bus', origin=args.origin)
            add(record, kind='public_page_availability')
    except (ValueError, KeyError, TypeError, subprocess.TimeoutExpired) as exc:
        report['stoppedBecause'] = type(exc).__name__ + ': ' + str(exc)
        return 2
    except KeyboardInterrupt:
        report['stoppedBecause'] = 'interrupted; partial evidence retained'
        return 130
    finally:
        report['finishedAt'] = now()
        save()
        print(json.dumps(report['summary'], ensure_ascii=False), flush=True)
    if args.provider.startswith('chelaile'):
        stats = report['summary']
        return 0 if stats['realtimeRequests'] and stats['validEtaResponses'] == stats['realtimeRequests'] else 2
    return 0 if all(r['outcome'] == 'ok' for r in report['records']) else 2


if __name__ == '__main__':
    raise SystemExit(main())
