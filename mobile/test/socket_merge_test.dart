import 'package:flutter_test/flutter_test.dart';
import 'package:safenode/services/socket_service.dart';

void main() {
  group('SocketService alert version reconciliation', () {
    test('cancelled or resolved alerts never revert to active when stale replays arrive', () {
      final initial = [
        {
          '_id': 'a1',
          'type': 'MANUAL_SOS',
          'status': 'CANCELLED',
          'version': 2,
          'timestamp': '2026-01-01T10:00:00.000Z',
        },
        {
          '_id': 'a2',
          'type': 'FALL_DETECTED',
          'status': 'SENT',
          'version': 1,
          'timestamp': '2026-01-01T10:05:00.000Z',
        },
      ];

      final staleAndNew = [
        // Stale v1 SENT for a1 must be ignored because a1 is already v2 CANCELLED
        {
          'alertId': 'a1',
          'type': 'MANUAL_SOS',
          'status': 'SENT',
          'version': 1,
          'timestamp': '2026-01-01T10:00:00.000Z',
        },
        // Newer v2 RESOLVED for a2 must apply
        {
          'alertId': 'a2',
          'type': 'FALL_DETECTED',
          'status': 'RESOLVED',
          'version': 2,
          'timestamp': '2026-01-01T10:05:00.000Z',
        },
      ];

      final merged = SocketService.mergeAlertsByVersion(initial, staleAndNew);
      final a1 = merged.firstWhere((e) => e['_id'] == 'a1');
      final a2 = merged.firstWhere((e) => e['_id'] == 'a2');

      expect(a1['status'], 'CANCELLED');
      expect(a1['version'], 2);
      expect(a2['status'], 'RESOLVED');
      expect(a2['version'], 2);
    });
  });
}
