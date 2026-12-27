// ============================================================
// SafeNode — Background Service
// Keeps sensor monitoring alive with offline queueing & eventId.
// ============================================================

import 'dart:async';
import 'dart:ui';
import 'package:flutter/material.dart';
import 'package:flutter_background_service/flutter_background_service.dart';
import 'package:flutter_background_service_android/flutter_background_service_android.dart';
import 'package:flutter_local_notifications/flutter_local_notifications.dart';
import 'package:geolocator/geolocator.dart';
import 'package:sensors_plus/sensors_plus.dart';
import 'api_service.dart';
import 'auth_service.dart';
import 'offline_queue_service.dart';

Future<void> initBackgroundService() async {
  final service = FlutterBackgroundService();

  const AndroidNotificationChannel channel = AndroidNotificationChannel(
    'safenode_monitoring',
    'SafeNode Monitoring',
    description: 'Worker safety monitoring is active',
    importance: Importance.low,
  );

  final FlutterLocalNotificationsPlugin flutterLocalNotificationsPlugin =
      FlutterLocalNotificationsPlugin();

  await flutterLocalNotificationsPlugin
      .resolvePlatformSpecificImplementation<
          AndroidFlutterLocalNotificationsPlugin>()
      ?.createNotificationChannel(channel);

  await service.configure(
    androidConfiguration: AndroidConfiguration(
      onStart: onBackgroundServiceStart,
      autoStart: false,
      isForegroundMode: true,
      notificationChannelId: 'safenode_monitoring',
      initialNotificationTitle: 'SafeNode Active',
      initialNotificationContent: 'Monitoring your safety...',
      foregroundServiceNotificationId: 888,
    ),
    iosConfiguration: IosConfiguration(
      autoStart: false,
      onForeground: onBackgroundServiceStart,
      onBackground: onIosBackground,
    ),
  );

  service.startService();
}

@pragma('vm:entry-point')
Future<bool> onIosBackground(ServiceInstance service) async {
  WidgetsFlutterBinding.ensureInitialized();
  DartPluginRegistrant.ensureInitialized();
  return true;
}

@pragma('vm:entry-point')
void onBackgroundServiceStart(ServiceInstance service) async {
  DartPluginRegistrant.ensureInitialized();

  if (service is AndroidServiceInstance) {
    service.on('setAsForeground').listen((_) {
      service.setAsForegroundService();
    });
    service.on('setAsBackground').listen((_) {
      service.setAsBackgroundService();
    });
  }

  AccelerometerEvent? latestAccel;
  GyroscopeEvent? latestGyro;
  Position? latestPosition;

  StreamSubscription<AccelerometerEvent>? accelSub;
  StreamSubscription<GyroscopeEvent>? gyroSub;
  Timer? gpsTimer;
  Timer? sendTimer;

  accelSub = accelerometerEventStream(
    samplingPeriod: const Duration(milliseconds: 200),
  ).listen((event) => latestAccel = event, onError: (_) {});

  gyroSub = gyroscopeEventStream(
    samplingPeriod: const Duration(milliseconds: 200),
  ).listen((event) => latestGyro = event, onError: (_) {});

  gpsTimer = Timer.periodic(const Duration(seconds: 10), (_) async {
    try {
      latestPosition = await Geolocator.getCurrentPosition(
        desiredAccuracy: LocationAccuracy.balanced,
        timeLimit: const Duration(seconds: 8),
      );
    } catch (_) {}
  });

  final api = AuthService.createClient();

  sendTimer = Timer.periodic(const Duration(seconds: 2), (_) async {
    if (latestAccel == null) return;
    final token = await AuthService.getToken();
    final userId = await AuthService.getCurrentUserId();
    if (token == null || userId == null) return;

    final queue = OfflineQueueService(accountId: userId);
    final reading = {
      'eventId': EventIdGenerator.generate('bg'),
      'accel': {'x': latestAccel!.x, 'y': latestAccel!.y, 'z': latestAccel!.z},
      if (latestGyro != null)
        'gyro': {'x': latestGyro!.x, 'y': latestGyro!.y, 'z': latestGyro!.z},
      if (latestPosition != null)
        'gps': {
          'lat': latestPosition!.latitude,
          'lng': latestPosition!.longitude,
          'accuracy': latestPosition!.accuracy,
        },
      'timestamp': DateTime.now().toUtc().toIso8601String(),
    };

    try {
      await queue.flush(api);
      final result = await api.postSensorData(reading);
      service.invoke('update', {
        'reading': reading,
        'alertTriggered': result['alertTriggered'],
        'detection': result['detection'],
      });

      if (service is AndroidServiceInstance) {
        final alertTriggered = result['alertTriggered'] == true;
        service.setForegroundNotificationInfo(
          title: alertTriggered ? '⚠️ ALERT TRIGGERED' : 'SafeNode Active',
          content: alertTriggered
              ? 'Emergency detected! Supervisor notified.'
              : 'Monitoring your safety...',
        );
      }
    } on ApiException catch (e) {
      if (e.isNetworkError || (e.statusCode ?? 500) >= 500) {
        await queue.enqueue(kind: QueuedEventKind.sensor, payload: reading);
      }
    } catch (_) {}
  });

  service.on('stopService').listen((_) {
    accelSub?.cancel();
    gyroSub?.cancel();
    gpsTimer?.cancel();
    sendTimer?.cancel();
    api.dispose();
    service.stopSelf();
  });
}
