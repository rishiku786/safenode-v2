// ============================================================
// SafeNode — Sensor, Offline Queue & Simulation Service
// Reads accelerometer, gyroscope, GPS; supports offline queueing
// and synthetic simulation scenarios without physical falling.
// ============================================================

import 'dart:async';
import 'package:flutter/material.dart';
import 'package:geolocator/geolocator.dart';
import 'package:sensors_plus/sensors_plus.dart';
import 'api_service.dart';
import 'offline_queue_service.dart';

enum SimulationScenario {
  normalMovement,
  walking,
  stationary,
  suddenMovement,
  fallSequence,
  inactivity,
}

class SosSubmissionResult {
  final bool deliveredToServer;
  final bool queuedOffline;
  final String eventId;
  final String? alertId;
  final String message;

  const SosSubmissionResult({
    required this.deliveredToServer,
    required this.queuedOffline,
    required this.eventId,
    this.alertId,
    required this.message,
  });
}

class SensorService {
  StreamSubscription<AccelerometerEvent>? _accelSub;
  StreamSubscription<GyroscopeEvent>? _gyroSub;
  Timer? _sendTimer;
  Timer? _gpsTimer;

  AccelerometerEvent? _latestAccel;
  GyroscopeEvent? _latestGyro;
  Position? _latestPosition;
  bool _isMonitoring = false;
  bool _simulateOffline = false;
  bool _sensorsAvailable = true;

  static const int sendIntervalMs = 1000;
  static const int gpsIntervalMs = 5000;

  final ApiService _api;
  final OfflineQueueService _queue;

  Function(String, Color)? _onStatusUpdate;
  Function(Map<String, dynamic>)? _onReadingUpdate;
  Function(FlushSummary)? _onQueueUpdate;

  SensorService({
    required ApiService api,
    required OfflineQueueService queue,
  })  : _api = api,
        _queue = queue;

  bool get isMonitoring => _isMonitoring;
  bool get simulateOffline => _simulateOffline;
  bool get sensorsAvailable => _sensorsAvailable;

  set simulateOffline(bool value) {
    _simulateOffline = value;
  }

  void startMonitoring({
    required Function(String, Color) onStatusUpdate,
    required Function(Map<String, dynamic>) onReadingUpdate,
    Function(FlushSummary)? onQueueUpdate,
  }) {
    stopMonitoring();
    _isMonitoring = true;
    _onStatusUpdate = onStatusUpdate;
    _onReadingUpdate = onReadingUpdate;
    _onQueueUpdate = onQueueUpdate;

    _requestPermissions();

    try {
      _accelSub = accelerometerEventStream(
        samplingPeriod: const Duration(milliseconds: 100),
      ).listen(
        (event) {
          _sensorsAvailable = true;
          _latestAccel = event;
        },
        onError: (_) {
          _sensorsAvailable = false;
          _onStatusUpdate?.call(
            'Accelerometer unavailable (use Simulation Mode)',
            Colors.orange,
          );
        },
      );
    } catch (_) {
      _sensorsAvailable = false;
    }

    try {
      _gyroSub = gyroscopeEventStream(
        samplingPeriod: const Duration(milliseconds: 100),
      ).listen(
        (event) => _latestGyro = event,
        onError: (_) {},
      );
    } catch (_) {}

    _gpsTimer = Timer.periodic(
      const Duration(milliseconds: gpsIntervalMs),
      (_) => _updateGPS(),
    );

    _sendTimer = Timer.periodic(
      const Duration(milliseconds: sendIntervalMs),
      (_) => _sendLiveReading(),
    );
  }

  Future<void> _requestPermissions() async {
    try {
      LocationPermission perm = await Geolocator.checkPermission();
      if (perm == LocationPermission.denied) {
        await Geolocator.requestPermission();
      }
    } catch (_) {}
  }

  Future<void> _updateGPS() async {
    try {
      _latestPosition = await Geolocator.getCurrentPosition(
        desiredAccuracy: LocationAccuracy.high,
        timeLimit: const Duration(seconds: 5),
      );
    } catch (_) {}
  }

  Map<String, dynamic>? _currentGpsMap() {
    if (_latestPosition == null) return null;
    return {
      'lat': _latestPosition!.latitude,
      'lng': _latestPosition!.longitude,
      'accuracy': _latestPosition!.accuracy,
      'altitude': _latestPosition!.altitude,
    };
  }

  Future<void> _sendLiveReading() async {
    if (_latestAccel == null) return;
    final reading = buildPayload(
      ax: _latestAccel!.x,
      ay: _latestAccel!.y,
      az: _latestAccel!.z,
      gx: _latestGyro?.x,
      gy: _latestGyro?.y,
      gz: _latestGyro?.z,
      gps: _currentGpsMap(),
    );
    await submitReading(reading, simulated: false);
  }

  static Map<String, dynamic> buildPayload({
    required double ax,
    required double ay,
    required double az,
    double? gx,
    double? gy,
    double? gz,
    Map<String, dynamic>? gps,
    DateTime? timestamp,
    String? eventId,
  }) {
    final ts = (timestamp ?? DateTime.now().toUtc()).toIso8601String();
    return {
      'eventId': eventId ?? EventIdGenerator.generate('sensor'),
      'accel': {'x': ax, 'y': ay, 'z': az},
      if (gx != null && gy != null && gz != null)
        'gyro': {'x': gx, 'y': gy, 'z': gz},
      if (gps != null) 'gps': gps,
      'timestamp': ts,
    };
  }

  Future<Map<String, dynamic>?> submitReading(
    Map<String, dynamic> reading, {
    bool simulated = false,
  }) async {
    final uiCopy = Map<String, dynamic>.from(reading)..['simulated'] = simulated;
    _onReadingUpdate?.call(uiCopy);

    if (_simulateOffline) {
      await _queue.enqueue(kind: QueuedEventKind.sensor, payload: reading);
      final summary = await _queueSummary();
      _onQueueUpdate?.call(summary);
      _onStatusUpdate?.call(
        'Offline (Simulated): queued ${summary.remainingSensorCount} readings',
        Colors.orange,
      );
      return null;
    }

    try {
      // Flush any previously queued items first so ordering/SOS priority is respected.
      final flushed = await _queue.flush(_api);
      if (flushed.sentSosCount > 0 || flushed.sentSensorCount > 0) {
        _onQueueUpdate?.call(flushed);
      }

      final result = await _api.postSensorData(reading);
      if (result['alertTriggered'] == true) {
        final reason = result['detection']?['reason'] ?? 'Event detected';
        final prefix = simulated ? 'SIMULATED ALERT' : 'ALERT';
        _onStatusUpdate?.call('⚠️ $prefix: $reason', Colors.red);
      } else {
        _onStatusUpdate?.call(
          simulated ? 'Simulation sent (normal)' : 'Monitoring...',
          Colors.green,
        );
      }
      return result;
    } on ApiException catch (e) {
      if (e.isNetworkError || (e.statusCode ?? 500) >= 500) {
        await _queue.enqueue(kind: QueuedEventKind.sensor, payload: reading);
        final summary = await _queueSummary();
        _onQueueUpdate?.call(summary);
        _onStatusUpdate?.call(
          'Offline: queued (${summary.remainingSensorCount} pending)',
          Colors.orange,
        );
      } else {
        _onStatusUpdate?.call('Upload error: ${e.message}', Colors.red);
      }
      return null;
    }
  }

  Future<FlushSummary> flushOfflineQueue() async {
    final summary = await _queue.flush(_api);
    _onQueueUpdate?.call(summary);
    return summary;
  }

  Future<FlushSummary> _queueSummary() async {
    final items = await _queue.loadQueue();
    return FlushSummary(
      sentSosCount: 0,
      sentSensorCount: 0,
      remainingSosCount: items.where((q) => q.kind == QueuedEventKind.sos).length,
      remainingSensorCount: items.where((q) => q.kind == QueuedEventKind.sensor).length,
    );
  }

  Future<SosSubmissionResult> sendManualSOS({
    Map<String, dynamic>? overrideGps,
    bool simulated = false,
  }) async {
    final eventId = EventIdGenerator.generate('sos');
    final gps = overrideGps ??
        _currentGpsMap() ??
        (simulated ? {'lat': 28.6139, 'lng': 77.2090} : null);

    if (_simulateOffline) {
      await _queue.enqueue(
        kind: QueuedEventKind.sos,
        eventId: eventId,
        payload: {if (gps != null) 'gps': gps},
      );
      _onQueueUpdate?.call(await _queueSummary());
      return SosSubmissionResult(
        deliveredToServer: false,
        queuedOffline: true,
        eventId: eventId,
        message: 'Saved locally (offline) — NOT yet delivered to server',
      );
    }

    try {
      final alert = await _api.postSOS(gps: gps, eventId: eventId);
      return SosSubmissionResult(
        deliveredToServer: true,
        queuedOffline: false,
        eventId: eventId,
        alertId: alert['_id']?.toString(),
        message: simulated
            ? 'Simulated SOS confirmed by server'
            : 'SOS confirmed by server — supervisor notified',
      );
    } on ApiException catch (e) {
      if (e.isNetworkError || (e.statusCode ?? 500) >= 500) {
        await _queue.enqueue(
          kind: QueuedEventKind.sos,
          eventId: eventId,
          payload: {if (gps != null) 'gps': gps},
        );
        _onQueueUpdate?.call(await _queueSummary());
        return SosSubmissionResult(
          deliveredToServer: false,
          queuedOffline: true,
          eventId: eventId,
          message: 'Network unavailable: SOS queued locally — NOT yet delivered',
        );
      }
      return SosSubmissionResult(
        deliveredToServer: false,
        queuedOffline: false,
        eventId: eventId,
        message: 'SOS rejected: ${e.message}',
      );
    }
  }

  /// Run synthetic test scenarios using exact backend thresholds (never requires real falls).
  Future<List<Map<String, dynamic>?>> runSimulation(
    SimulationScenario scenario, {
    void Function(String stepMessage)? onProgress,
  }) async {
    final gps = _currentGpsMap() ??
        const {'lat': 28.6139, 'lng': 77.2090, 'accuracy': 5.0, 'altitude': 220.0};
    final now = DateTime.now().toUtc();
    final results = <Map<String, dynamic>?>[];

    switch (scenario) {
      case SimulationScenario.normalMovement:
        onProgress?.call('Simulating normal posture (9.8 m/s²)...');
        results.add(await submitReading(
          buildPayload(ax: 0.4, ay: 9.7, az: 1.1, gx: 0.02, gy: 0.01, gz: 0.01, gps: gps, timestamp: now),
          simulated: true,
        ));
        break;

      case SimulationScenario.walking:
        onProgress?.call('Simulating walking cadence (3 samples)...');
        for (var i = 0; i < 3; i += 1) {
          results.add(await submitReading(
            buildPayload(
              ax: 1.2 + (i * 0.3),
              ay: 9.5 + (i % 2 == 0 ? 0.8 : -0.5),
              az: 1.8,
              gx: 0.15,
              gy: 0.2,
              gz: 0.1,
              gps: gps,
              timestamp: now.add(Duration(seconds: i)),
            ),
            simulated: true,
          ));
        }
        break;

      case SimulationScenario.stationary:
        onProgress?.call('Simulating stationary resting readings...');
        results.add(await submitReading(
          buildPayload(ax: 0.1, ay: 0.2, az: 0.1, gx: 0.0, gy: 0.0, gz: 0.0, gps: gps, timestamp: now),
          simulated: true,
        ));
        break;

      case SimulationScenario.suddenMovement:
        onProgress?.call('Simulating sudden jolt without preceding free-fall...');
        results.add(await submitReading(
          buildPayload(ax: 15.0, ay: 20.0, az: 5.0, gx: 3.0, gy: 2.0, gz: 1.0, gps: gps, timestamp: now),
          simulated: true,
        ));
        break;

      case SimulationScenario.fallSequence:
        onProgress?.call('Stage 1/3: Free-fall (< 3.0 m/s²)...');
        results.add(await submitReading(
          buildPayload(ax: 0.5, ay: 1.0, az: 1.5, gx: 2.0, gy: 1.5, gz: 0.8, gps: gps, timestamp: now),
          simulated: true,
        ));
        onProgress?.call('Stage 2/3: Impact spike (> 25.0 m/s² within 500ms)...');
        results.add(await submitReading(
          buildPayload(
            ax: 15.0,
            ay: 20.0,
            az: 5.0,
            gx: 5.0,
            gy: 4.0,
            gz: 2.0,
            gps: gps,
            timestamp: now.add(const Duration(milliseconds: 300)),
          ),
          simulated: true,
        ));
        onProgress?.call('Stage 3/3: Post-fall stillness (>= 3000ms)...');
        results.add(await submitReading(
          buildPayload(
            ax: 0.2,
            ay: 0.2,
            az: 0.3,
            gx: 0.01,
            gy: 0.01,
            gz: 0.01,
            gps: gps,
            timestamp: now.add(const Duration(milliseconds: 3500)),
          ),
          simulated: true,
        ));
        break;

      case SimulationScenario.inactivity:
        onProgress?.call('Simulating 35s low-variance stillness batch...');
        final start = now.subtract(const Duration(seconds: 35));
        final batch = List.generate(35, (i) {
          return buildPayload(
            ax: 0.1,
            ay: 0.05,
            az: 0.08,
            gx: 0.0,
            gy: 0.0,
            gz: 0.0,
            gps: gps,
            timestamp: start.add(Duration(seconds: i)),
          );
        });
        if (_simulateOffline) {
          for (final r in batch) {
            await _queue.enqueue(kind: QueuedEventKind.sensor, payload: r);
          }
          _onQueueUpdate?.call(await _queueSummary());
        } else {
          final res = await _api.postSensorBatch(batch);
          results.add(res);
          _onStatusUpdate?.call(
            'SIMULATED INACTIVITY batch: ${res['alertsTriggered']} alerts triggered',
            (res['alertsTriggered'] as num? ?? 0) > 0 ? Colors.red : Colors.orange,
          );
        }
        break;
    }

    return results;
  }

  void stopMonitoring() {
    _isMonitoring = false;
    _accelSub?.cancel();
    _accelSub = null;
    _gyroSub?.cancel();
    _gyroSub = null;
    _sendTimer?.cancel();
    _sendTimer = null;
    _gpsTimer?.cancel();
    _gpsTimer = null;
  }
}
