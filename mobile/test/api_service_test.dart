import 'dart:convert';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:safenode/services/api_service.dart';
import 'package:safenode/services/sensor_service.dart';

void main() {
  group('ApiService REST contract tests', () {
    test('loginWorker sends credentials and parses token + worker profile', () async {
      final mockClient = MockClient((req) async {
        expect(req.method, 'POST');
        expect(req.url.path, '/api/auth/worker/login');
        final body = jsonDecode(req.body) as Map<String, dynamic>;
        expect(body['email'], 'u1@example.test');
        return http.Response(
          jsonEncode({
            'token': 'jwt-token-123',
            'worker': {'id': 'w1', 'name': 'Worker One', 'site': 'Block-1'},
          }),
          200,
        );
      });

      final api = ApiService(baseUrl: 'http://localhost:5000/api', client: mockClient);
      final res = await api.loginWorker(email: 'u1@example.test', password: 'pw');
      expect(res['token'], 'jwt-token-123');
      expect((res['worker'] as Map)['name'], 'Worker One');
    });

    test('postSOS attaches JWT header and eventId and handles 401 expiry callback', () async {
      var unauthorizedCalled = false;
      final mockClient = MockClient((req) async {
        if (req.url.path == '/api/alerts/sos') {
          expect(req.headers['Authorization'], 'Bearer jwt-123');
          final body = jsonDecode(req.body) as Map<String, dynamic>;
          expect(body['eventId'], 'evt-sos-1');
          return http.Response(
            jsonEncode({'_id': 'a1', 'type': 'MANUAL_SOS', 'status': 'SENT'}),
            201,
          );
        }
        return http.Response(jsonEncode({'error': 'Invalid or expired token'}), 401);
      });

      final api = ApiService(
        baseUrl: 'http://localhost:5000/api',
        client: mockClient,
        tokenProvider: () async => 'jwt-123',
        onUnauthorized: () async => unauthorizedCalled = true,
      );

      final sos = await api.postSOS(gps: {'lat': 28.61, 'lng': 77.20}, eventId: 'evt-sos-1');
      expect(sos['_id'], 'a1');

      await expectLater(
        () => api.getWorkerProfile(),
        throwsA(isA<ApiException>().having((e) => e.isUnauthorized, '401', true)),
      );
      expect(unauthorizedCalled, true);
    });

    test('SensorService.buildPayload produces backend-compatible structure', () {
      final payload = SensorService.buildPayload(
        ax: 1.2,
        ay: 9.5,
        az: 1.8,
        gx: 0.1,
        gy: 0.2,
        gz: 0.05,
        gps: {'lat': 28.6139, 'lng': 77.2090},
        eventId: 'evt-sensor-01',
      );
      expect(payload['eventId'], 'evt-sensor-01');
      expect((payload['accel'] as Map)['y'], 9.5);
      expect((payload['gyro'] as Map)['x'], 0.1);
      expect((payload['gps'] as Map)['lat'], 28.6139);
      expect(DateTime.tryParse(payload['timestamp'] as String), isNotNull);
    });
  });
}
