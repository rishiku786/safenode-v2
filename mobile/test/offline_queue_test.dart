import 'dart:convert';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:safenode/services/api_service.dart';
import 'package:safenode/services/offline_queue_service.dart';

void main() {
  setUp(() {
    SharedPreferences.setMockInitialValues({});
  });

  group('OfflineQueueService tests', () {
    test('generates unique eventIds and persists across restart', () async {
      final id1 = EventIdGenerator.generate('sos');
      final id2 = EventIdGenerator.generate('sos');
      expect(id1, isNot(equals(id2)));

      final q1 = OfflineQueueService(accountId: 'worker_u1');
      await q1.enqueue(
        kind: QueuedEventKind.sos,
        eventId: id1,
        payload: {'gps': {'lat': 28.6, 'lng': 77.2}},
      );

      // Simulate restart by instantiating a new OfflineQueueService
      final qRestarted = OfflineQueueService(accountId: 'worker_u1');
      final items = await qRestarted.loadQueue();
      expect(items.length, 1);
      expect(items.first.eventId, id1);
    });

    test('prioritizes SOS before sensor telemetry and removes only after backend acceptance', () async {
      final callOrder = <String>[];
      var allowServer = false;

      final mockClient = MockClient((req) async {
        if (!allowServer) {
          return http.Response(jsonEncode({'error': 'Server unavailable'}), 503);
        }
        callOrder.add(req.url.path);
        if (req.url.path == '/api/alerts/sos') {
          return http.Response(jsonEncode({'_id': 'alert1', 'status': 'SENT'}), 201);
        }
        return http.Response(jsonEncode({'processed': 1, 'alertsTriggered': 0}), 200);
      });

      final api = ApiService(
        baseUrl: 'http://localhost:5000/api',
        client: mockClient,
        tokenProvider: () async => 'jwt',
      );

      var clock = DateTime.utc(2026, 1, 1, 12, 0, 0);
      final queue = OfflineQueueService(accountId: 'u1', now: () => clock);

      await queue.enqueue(
        kind: QueuedEventKind.sensor,
        eventId: 'evt-sensor-1',
        payload: {'accel': {'x': 1, 'y': 9.8, 'z': 0.5}},
      );
      await queue.enqueue(
        kind: QueuedEventKind.sos,
        eventId: 'evt-sos-1',
        payload: {'gps': {'lat': 28.6, 'lng': 77.2}},
      );

      // First flush fails (503) -> nothing deleted, backoff applied
      final failedFlush = await queue.flush(api);
      expect(failedFlush.remainingSosCount, 1);
      expect(failedFlush.remainingSensorCount, 1);

      // Advance past backoff and bring server back
      clock = clock.add(const Duration(seconds: 5));
      allowServer = true;

      final okFlush = await queue.flush(api);
      expect(okFlush.sentSosCount, 1);
      expect(okFlush.sentSensorCount, 1);
      expect(okFlush.remainingSosCount, 0);
      expect(okFlush.remainingSensorCount, 0);
      expect(callOrder, ['/api/alerts/sos', '/api/sensors/batch']);
    });

    test('isolates queues per account, respects 401 pause, and enforces bounded capacity', () async {
      final qA = OfflineQueueService(accountId: 'worker_A', maxQueueSize: 3);
      final qB = OfflineQueueService(accountId: 'worker_B', maxQueueSize: 3);

      await qA.enqueue(kind: QueuedEventKind.sos, eventId: 'sos-A', payload: {});
      await qA.enqueue(kind: QueuedEventKind.sensor, eventId: 's-1', payload: {'accel': {'x': 1, 'y': 9, 'z': 1}});
      await qA.enqueue(kind: QueuedEventKind.sensor, eventId: 's-2', payload: {'accel': {'x': 1, 'y': 9, 'z': 1}});
      await qA.enqueue(kind: QueuedEventKind.sensor, eventId: 's-3', payload: {'accel': {'x': 1, 'y': 9, 'z': 1}});

      final itemsA = await qA.loadQueue();
      expect(itemsA.length, 3);
      // Oldest telemetry dropped, SOS preserved
      expect(itemsA.any((i) => i.eventId == 'sos-A'), true);
      expect(itemsA.any((i) => i.eventId == 's-1'), false);
      expect((await qB.loadQueue()).length, 0);

      // Expired auth pauses flush without deleting queued items
      final mock401 = MockClient((_) async => http.Response(jsonEncode({'error': 'expired'}), 401));
      final api401 = ApiService(baseUrl: 'http://localhost:5000/api', client: mock401);
      final authFlush = await qA.flush(api401);
      expect(authFlush.pausedOnAuthError, true);
      expect((await qA.loadQueue()).length, 3);
    });
  });
}
