// ============================================================
// SafeNode — Sensor Service
// Reads accelerometer, gyroscope, GPS and sends to backend
// ============================================================

import 'dart:async';
import 'package:flutter/material.dart';
import 'package:sensors_plus/sensors_plus.dart';
import 'package:geolocator/geolocator.dart';
import 'api_service.dart';

class SensorService {
  StreamSubscription<AccelerometerEvent>? _accelSub;
  StreamSubscription<GyroscopeEvent>?     _gyroSub;
  Timer? _sendTimer;
  Timer? _gpsTimer;

  AccelerometerEvent? _latestAccel;
  GyroscopeEvent?     _latestGyro;
  Position?           _latestPosition;

  static const int SEND_INTERVAL_MS  = 1000;  // send every 1 second
  static const int GPS_INTERVAL_MS   = 5000;  // update GPS every 5 seconds

  Function(String, Color)? _onStatusUpdate;
  Function(Map<String, dynamic>)? _onReadingUpdate;

  void startMonitoring({
    required Function(String, Color) onStatusUpdate,
    required Function(Map<String, dynamic>) onReadingUpdate,
  }) {
    _onStatusUpdate  = onStatusUpdate;
    _onReadingUpdate = onReadingUpdate;

    _requestPermissions();

    // Subscribe to accelerometer
    _accelSub = accelerometerEventStream(
      samplingPeriod: const Duration(milliseconds: 100),
    ).listen((event) {
      _latestAccel = event;
    });

    // Subscribe to gyroscope
    _gyroSub = gyroscopeEventStream(
      samplingPeriod: const Duration(milliseconds: 100),
    ).listen((event) {
      _latestGyro = event;
    });

    // GPS updates
    _gpsTimer = Timer.periodic(
      const Duration(milliseconds: GPS_INTERVAL_MS),
      (_) => _updateGPS(),
    );

    // Send data to backend
    _sendTimer = Timer.periodic(
      const Duration(milliseconds: SEND_INTERVAL_MS),
      (_) => _sendReading(),
    );
  }

  Future<void> _requestPermissions() async {
    LocationPermission perm = await Geolocator.checkPermission();
    if (perm == LocationPermission.denied) {
      perm = await Geolocator.requestPermission();
    }
  }

  Future<void> _updateGPS() async {
    try {
      _latestPosition = await Geolocator.getCurrentPosition(
        desiredAccuracy: LocationAccuracy.high,
        timeLimit: const Duration(seconds: 5),
      );
    } catch (_) {}
  }

  Future<void> _sendReading() async {
    if (_latestAccel == null) return;

    final reading = {
      'accel': {
        'x': _latestAccel!.x,
        'y': _latestAccel!.y,
        'z': _latestAccel!.z,
      },
      'gyro': _latestGyro != null ? {
        'x': _latestGyro!.x,
        'y': _latestGyro!.y,
        'z': _latestGyro!.z,
      } : null,
      'gps': _latestPosition != null ? {
        'lat':      _latestPosition!.latitude,
        'lng':      _latestPosition!.longitude,
        'accuracy': _latestPosition!.accuracy,
        'altitude': _latestPosition!.altitude,
      } : null,
      'timestamp': DateTime.now().toIso8601String(),
    };

    _onReadingUpdate?.call(reading);

    try {
      final result = await ApiService.postSensorData(reading);

      if (result['alertTriggered'] == true) {
        final type = result['detection']?['reason'] ?? 'Event detected';
        _onStatusUpdate?.call('⚠️ ALERT: $type', Colors.red);
      } else {
        _onStatusUpdate?.call('Monitoring...', Colors.green);
      }
    } catch (e) {
      _onStatusUpdate?.call('Connection error', Colors.orange);
    }
  }

  Future<void> sendManualSOS() async {
    final gps = _latestPosition != null ? {
      'lat': _latestPosition!.latitude,
      'lng': _latestPosition!.longitude,
    } : null;
    await ApiService.postSOS(gps);
  }

  void stopMonitoring() {
    _accelSub?.cancel();
    _gyroSub?.cancel();
    _sendTimer?.cancel();
    _gpsTimer?.cancel();
  }
}
