import 'dart:convert';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:safenode/screens/login_screen.dart';
import 'package:safenode/screens/supervisor_dashboard_screen.dart';
import 'package:safenode/services/api_service.dart';

void main() {
  setUp(() {
    SharedPreferences.setMockInitialValues({});
  });

  testWidgets('LoginScreen validates empty fields and toggles Worker/Supervisor & Register mode', (tester) async {
    await tester.pumpWidget(const MaterialApp(home: LoginScreen()));

    expect(find.text('SafeNode'), findsOneWidget);
    expect(find.text('Worker'), findsOneWidget);
    expect(find.text('Supervisor'), findsOneWidget);

    await tester.tap(find.text('Login'));
    await tester.pump();
    expect(find.text('Valid email required'), findsOneWidget);
    expect(find.text('Password required'), findsOneWidget);

    await tester.tap(find.text('New here? Register account'));
    await tester.pump();
    expect(find.text('Employee ID'), findsOneWidget);

    await tester.tap(find.text('Supervisor'));
    await tester.pump();
    expect(find.text('Employee ID'), findsNothing);
  });

  testWidgets('SupervisorDashboardScreen renders assigned workers and filters alerts by status', (tester) async {
    final mockClient = MockClient((req) async {
      if (req.url.path == '/api/workers') {
        return http.Response(
          jsonEncode([
            {
              '_id': 'w1',
              'name': 'Worker One',
              'employeeId': 'EMP-001',
              'site': 'Block-1',
              'lastSeen': '2026-01-01T10:00:00.000Z',
            }
          ]),
          200,
        );
      }
      if (req.url.path.startsWith('/api/sensors/history/')) {
        return http.Response(
          jsonEncode([
            {
              'timestamp': '2026-01-01T10:00:00.000Z',
              'accel': {'magnitude': 9.81},
              'gps': {'lat': 28.61, 'lng': 77.20},
            }
          ]),
          200,
        );
      }
      if (req.url.path == '/api/alerts') {
        return http.Response(
          jsonEncode([
            {
              '_id': 'a1',
              'type': 'MANUAL_SOS',
              'status': 'SENT',
              'version': 1,
              'workerId': {'_id': 'w1', 'name': 'Worker One'},
              'timestamp': '2026-01-01T10:01:00.000Z',
            },
            {
              '_id': 'a2',
              'type': 'FALL_DETECTED',
              'status': 'RESOLVED',
              'version': 2,
              'workerId': {'_id': 'w1', 'name': 'Worker One'},
              'timestamp': '2026-01-01T09:00:00.000Z',
            },
          ]),
          200,
        );
      }
      return http.Response('{}', 200);
    });

    final api = ApiService(baseUrl: 'http://localhost:5000/api', client: mockClient);

    await tester.pumpWidget(MaterialApp(
      home: SupervisorDashboardScreen(apiService: api),
    ));
    await tester.pumpAndSettle();

    expect(find.text('Supervisor Console'), findsOneWidget);
    expect(find.text('Worker One (EMP-001) — Block-1'), findsOneWidget);
    expect(find.text('MANUAL_SOS — Worker One'), findsOneWidget);

    // Scroll down to verify older alert in the outer vertical ListView
    final verticalScrollable = find.byType(Scrollable).first;
    await tester.scrollUntilVisible(
      find.text('FALL_DETECTED — Worker One'),
      200,
      scrollable: verticalScrollable,
    );
    expect(find.text('FALL_DETECTED — Worker One'), findsOneWidget);

    // Scroll back up to filter chips and filter to SENT only
    await tester.scrollUntilVisible(
      find.widgetWithText(ChoiceChip, 'SENT').last,
      -200,
      scrollable: verticalScrollable,
    );
    await tester.tap(find.widgetWithText(ChoiceChip, 'SENT').last);
    await tester.pumpAndSettle();
    expect(find.text('MANUAL_SOS — Worker One'), findsOneWidget);
    expect(find.text('FALL_DETECTED — Worker One'), findsNothing);
  });
}
