"""Offline correctness checks. Synthetic cases here are never UI/live evidence."""
import copy
import importlib.util
from pathlib import Path
import unittest

SPEC = importlib.util.spec_from_file_location('probe', Path(__file__).parents[1] / 'scripts/probe.py')
probe = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(probe)


class ProbeTests(unittest.TestCase):
    def setUp(self):
        self.stop = {'lineId': 'test-line', 'lineName': 'test', 'direction': 0,
                     'destination': 'test-terminal', 'stopName': 'test-stop', 'targetOrder': 5}
        self.data = {'line': {'lineId': 'test-line', 'direction': 0, 'endSn': 'test-terminal'},
                     'targetOrder': 5, 'realData': True, 'buses': [
                         {'busId': 'unit-test-only', 'order': 4, 'eta': {'travelTime': 120}}]}

    def normalize(self, data=None):
        return probe.normalize_realtime(self.data if data is None else data, self.stop, '2026-12-15T13:00:00+00:00')

    def test_seconds_are_preserved(self):
        result = self.normalize()
        self.assertEqual(result['status'], 'ok')
        self.assertEqual(result['arrivals'][0]['etaSeconds'], 120)
        self.assertIsNone(result['sourceUpdatedAt'])
        self.assertIsNone(result['arrivals'][0]['stopsAway'])

    def test_zero_seconds_is_valid(self):
        self.data['buses'][0]['eta']['travelTime'] = 0
        self.assertEqual(self.normalize()['arrivals'][0]['etaSeconds'], 0)

    def test_invalid_etas_never_turn_into_arrivals(self):
        for value in [-1, None, '120', True, float('nan'), float('inf'), 86401]:
            with self.subTest(value=value):
                self.data['buses'][0]['eta']['travelTime'] = value
                self.assertEqual(self.normalize()['status'], 'unknown')

    def test_past_vehicle_is_excluded(self):
        self.data['buses'][0]['order'] = 6
        self.assertEqual(self.normalize()['arrivals'], [])
        self.assertEqual(self.normalize()['status'], 'unknown')

    def test_unknown_order_cannot_produce_a_departure_eta(self):
        for value in [None, 0, True, 1.5, '4']:
            self.data['buses'][0]['order'] = value
            self.assertEqual(self.normalize()['status'], 'unknown')

    def test_real_data_flag_required(self):
        for value in [False, None, 1, 'true']:
            self.data['realData'] = value
            self.assertEqual(self.normalize()['status'], 'unknown')

    def test_wrong_direction_line_stop_or_terminal_rejected(self):
        for field, value in [('direction', 1), ('lineId', 'wrong'), ('endSn', 'wrong')]:
            changed = copy.deepcopy(self.data)
            changed['line'][field] = value
            self.assertEqual(self.normalize(changed)['status'], 'error')
        self.data['targetOrder'] = 6
        self.assertEqual(self.normalize()['status'], 'error')

    def test_no_vehicle_does_not_mean_out_of_service(self):
        self.data['buses'] = []
        self.assertEqual(self.normalize()['status'], 'no_vehicle')

    def test_missing_data_does_not_mean_no_vehicle(self):
        for value in [None, {}, [], {'error': 'upstream error'}]:
            self.assertEqual(probe.normalize_realtime(value, self.stop, '2026-12-15T13:00:00+00:00')['status'], 'error')
        self.data.pop('buses')
        self.assertEqual(self.normalize()['status'], 'error')

    def test_arrival_timestamp_is_not_source_update_time(self):
        self.data['buses'][0]['eta']['arrivalTime'] = 1797339720000
        result = self.normalize()
        self.assertIsNone(result['sourceUpdatedAt'])
        self.assertEqual(result['status'], 'ok')
        self.data['buses'][0]['eta']['arrivalTime'] = 1
        self.assertEqual(self.normalize()['status'], 'unknown')

    def test_sorting_only_uses_valid_eta(self):
        self.data['buses'] += [{'order': 2, 'eta': None}, {'order': 3, 'eta': {'travelTime': 80}}]
        self.assertEqual([a['etaSeconds'] for a in self.normalize()['arrivals']], [80, 120, None])

    def test_header_parser_uses_final_response(self):
        text = 'HTTP/1.1 200 Connection established\r\n\r\nHTTP/2 403\r\nContent-Type: text/html\r\nCF-Mitigated: challenge\r\n\r\n'
        self.assertEqual(probe.parse_headers(text), {'content-type': 'text/html', 'cf-mitigated': 'challenge'})

    def test_redaction_is_stable_and_does_not_mutate_input(self):
        source = {'ip': '192.0.2.1', 'nested': [{'busId': 'original', 'licence': 'plate'}], 'token': 'secret'}
        safe = probe.redact(source)
        self.assertEqual(safe['ip'], '[redacted]')
        self.assertEqual(safe['nested'][0]['licence'], '[redacted]')
        self.assertTrue(safe['nested'][0]['busId'].startswith('vehicle-'))
        self.assertEqual(probe.redact(safe), safe)
        self.assertEqual(source['nested'][0]['busId'], 'original')


if __name__ == '__main__':
    unittest.main()
