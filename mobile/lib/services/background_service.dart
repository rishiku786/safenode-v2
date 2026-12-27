// ============================================================
// SafeNode — Background Service
// Keeps sensor monitoring alive even when app is minimized
// ============================================================

import 'dart:async';
import 'dart:ui';
import 'package:flutter/material.dart';
import 'package:flutter_background_service/flutter_background_service.dart';
import 'package:flutter_background_service_android/flutter_background_service_android.dart';
import 'package:flutter_local_notifications/flutter_local_notifications.dart';
import 'package:sensors_plus/sensors_plus.dart';
import 'package:geolocator/geolocator.dart';
import 'api_service.dart';

// ── Initialize background service at app start ──────────────
Future<void> initBackgroundService() async {
  final service = FlutterBackgroundService();

  // Create Android notification channel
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
      autoStart: true,
      isForegroundMode: true,                    // keeps alive in background
      notificationChannelId: 'safenode_monitoring',
      initialNotificationTitle: 'SafeNode Active',
      initialNotificationContent: 'Monitoring your safety...',
      foregroundServiceNotificationId: 888,
    ),
    iosConfiguration: IosConfiguration(
      autoStart: true,
      onForeground: onBackgroundServiceStart,
      onBackground: onIosBackground,
    ),
  );

  service.startService();
}

// iOS background handler (must be top-level function)
@pragma('vm:entry-point')
Future<bool> onIosBackground(ServiceInstance service) async {
  WidgetsFlutterBinding.ensureInitialized();
  DartPluginRegistrant.ensureInitialized();
  return true;
}

// Main background service entry point (top-level, required)
@pragma('vm:entry-point')
void onBackgroundServiceStart(ServiceInstance service) async {
  DartPluginRegistrant.ensureInitialized();

  if (service is AndroidServiceInstance) {
    service.on('setAsForeground').listen((event) {
      service.setAsForegroundService();
    });
    service.on('setAsBackground').listen((event) {
      service.setAsBackgroundService();
    });
  }

  service.on('stopService').listen((event) {
    service.stopSelf();
  });

  // ── Sensor state ─────────────────────────────────────────
  AccelerometerEvent? latestAccel;
  GyroscopeEvent?     latestGyro;
  Position?           latestPosition;

  // Subscribe to sensors
  accelerometerEventStream(
    samplingPeriod: const Duration(milliseconds: 200),
  ).listen((event) => latestAccel = event);

  gyroscopeEventStream(
    samplingPeriod: const Duration(milliseconds: 200),
  ).listen((event) => latestGyro = event);

  // GPS update every 10 seconds in background (battery-friendly)
  Timer.periodic(const Duration(seconds: 10), (_) async {
    try {
      latestPosition = await Geolocator.getCurrentPosition(
        desiredAccuracy: LocationAccuracy.balanced,
        timeLimit: const Duration(seconds: 8),
      );
    } catch (_) {}
  });

  // Send sensor data every 2 seconds (slightly relaxed in background)
  Timer.periodic(const Duration(seconds: 2), (_) async {
    if (latestAccel == null) return;

    final reading = {
      'accel': {'x': latestAccel!.x, 'y': latestAccel!.y, 'z': latestAccel!.z},
      'gyro': latestGyro != null
          ? {'x': latestGyro!.x, 'y': latestGyro!.y, 'z': latestGyro!.z}
          : null,
      'gps': latestPosition != null
          ? {
              'lat': latestPosition!.latitude,
              'lng': latestPosition!.longitude,
              'accuracy': latestPosition!.accuracy,
            }
          : null,
      'timestamp': DateTime.now().toIso8601String(),
    };

    try {
      final result = await ApiService.postSensorData(reading);

      // Notify UI layer about updates
      service.invoke('update', {
        'reading': reading,
        'alertTriggered': result['alertTriggered'],
        'detection': result['detection'],
      });

      // Update foreground notification
      if (service is AndroidServiceInstance) {
        final alertTriggered = result['alertTriggered'] == true;
        service.setForegroundNotificationInfo(
          title: alertTriggered ? '⚠️ ALERT TRIGGERED' : 'SafeNode Active',
          content: alertTriggered
              ? 'Emergency detected! Supervisor notified.'
              : 'Monitoring your safety...',
        );
      }
    } catch (_) {}
  });
}
