// ============================================================
// SafeNode — Persistent Account-Isolated Offline Event Queue
// Prioritizes pending SOS alerts over routine sensor telemetry.
// Preserves eventId & timestamp across retries and restarts.
// ============================================================

import 'dart:convert';
import 'dart:math';
import 'package:shared_preferences/shared_preferences.dart';
import 'api_service.dart';

enum QueuedEventKind { sos, sensor }

class QueuedEvent {
  final String eventId;
  final QueuedEventKind kind;
  final Map<String, dynamic> payload;
  final DateTime createdAt;
  final int attempts;
  final DateTime? nextRetryAt;

  const QueuedEvent({
    required this.eventId,
    required this.kind,
    required this.payload,
    required this.createdAt,
    this.attempts = 0,
    this.nextRetryAt,
  });

  QueuedEvent copyWith({
    int? attempts,
    DateTime? nextRetryAt,
  }) {
    return QueuedEvent(
      eventId: eventId,
      kind: kind,
      payload: payload,
      createdAt: createdAt,
      attempts: attempts ?? this.attempts,
      nextRetryAt: nextRetryAt,
    );
  }

  Map<String, dynamic> toJson() => {
        'eventId': eventId,
        'kind': kind.name,
        'payload': payload,
        'createdAt': createdAt.toIso8601String(),
        'attempts': attempts,
        'nextRetryAt': nextRetryAt?.toIso8601String(),
      };

  factory QueuedEvent.fromJson(Map<String, dynamic> json) {
    final kindStr = json['kind']?.toString() ?? 'sensor';
    return QueuedEvent(
      eventId: json['eventId'] as String,
      kind: kindStr == 'sos' ? QueuedEventKind.sos : QueuedEventKind.sensor,
      payload: Map<String, dynamic>.from(json['payload'] as Map),
      createdAt: DateTime.parse(json['createdAt'] as String),
      attempts: (json['attempts'] as num?)?.toInt() ?? 0,
      nextRetryAt: json['nextRetryAt'] != null
          ? DateTime.parse(json['nextRetryAt'] as String)
          : null,
    );
  }
}

class FlushSummary {
  final int sentSosCount;
  final int sentSensorCount;
  final int remainingSosCount;
  final int remainingSensorCount;
  final bool pausedOnAuthError;
  final String? lastError;

  const FlushSummary({
    required this.sentSosCount,
    required this.sentSensorCount,
    required this.remainingSosCount,
    required this.remainingSensorCount,
    this.pausedOnAuthError = false,
    this.lastError,
  });
}

class EventIdGenerator {
  static int _seq = 0;
  static final Random _random = Random();

  static String generate(String prefix) {
    _seq = (_seq + 1) % 1000000;
    final ts = DateTime.now().toUtc().millisecondsSinceEpoch;
    final r = _random.nextInt(999999).toString().padLeft(6, '0');
    return 'evt-$prefix-$ts-$_seq-$r';
  }
}

class OfflineQueueService {
  static const int defaultMaxQueueSize = 200;
  static const int defaultMaxAttempts = 10;
  static const Duration defaultRetention = Duration(hours: 24);
  static const Duration maxBackoff = Duration(seconds: 60);

  final String accountId;
  final int maxQueueSize;
  final int maxAttempts;
  final Duration retention;
  final DateTime Function() _now;

  OfflineQueueService({
    required this.accountId,
    this.maxQueueSize = defaultMaxQueueSize,
    this.maxAttempts = defaultMaxAttempts,
    this.retention = defaultRetention,
    DateTime Function()? now,
  }) : _now = now ?? DateTime.now;

  String get _storageKey => 'safenode_offline_queue_$accountId';

  static Duration computeBackoff(int attempts) {
    final expSeconds = 2 * (1 << (attempts - 1).clamp(0, 5));
    final capped = expSeconds > maxBackoff.inSeconds ? maxBackoff.inSeconds : expSeconds;
    return Duration(seconds: capped);
  }

  Future<List<QueuedEvent>> loadQueue() async {
    final prefs = await SharedPreferences.getInstance();
    final raw = prefs.getString(_storageKey);
    if (raw == null || raw.isEmpty) return [];

    try {
      final decoded = jsonDecode(raw) as List;
      final now = _now();
      return decoded
          .map((e) => QueuedEvent.fromJson(Map<String, dynamic>.from(e as Map)))
          .where((item) =>
              now.difference(item.createdAt) <= retention &&
              item.attempts < maxAttempts)
          .toList();
    } catch (_) {
      return [];
    }
  }

  Future<void> _saveQueue(List<QueuedEvent> items) async {
    final prefs = await SharedPreferences.getInstance();
    await prefs.setString(
      _storageKey,
      jsonEncode(items.map((e) => e.toJson()).toList()),
    );
  }

  Future<QueuedEvent> enqueue({
    required QueuedEventKind kind,
    required Map<String, dynamic> payload,
    String? eventId,
  }) async {
    final id = (eventId != null && eventId.isNotEmpty)
        ? eventId
        : EventIdGenerator.generate(kind.name);

    final enrichedPayload = Map<String, dynamic>.from(payload);
    enrichedPayload['eventId'] = id;
    enrichedPayload.putIfAbsent('timestamp', () => _now().toUtc().toIso8601String());

    final item = QueuedEvent(
      eventId: id,
      kind: kind,
      payload: enrichedPayload,
      createdAt: _now(),
    );

    final queue = await loadQueue();
    if (!queue.any((q) => q.eventId == id)) {
      queue.add(item);
      _enforceBounds(queue);
      await _saveQueue(queue);
    }
    return item;
  }

  void _enforceBounds(List<QueuedEvent> queue) {
    while (queue.length > maxQueueSize) {
      // Evict oldest routine sensor telemetry first; preserve pending SOS alerts.
      final sensorIdx = queue.indexWhere((q) => q.kind == QueuedEventKind.sensor);
      if (sensorIdx >= 0) {
        queue.removeAt(sensorIdx);
      } else {
        queue.removeAt(0);
      }
    }
  }

  Future<void> clear() async {
    final prefs = await SharedPreferences.getInstance();
    await prefs.remove(_storageKey);
  }

  Future<FlushSummary> flush(ApiService api) async {
    final queue = await loadQueue();
    if (queue.isEmpty) {
      return const FlushSummary(
        sentSosCount: 0,
        sentSensorCount: 0,
        remainingSosCount: 0,
        remainingSensorCount: 0,
      );
    }

    final now = _now();
    int sentSos = 0;
    int sentSensor = 0;
    bool pausedAuth = false;
    String? lastError;

    // 1. Prioritize pending SOS emergencies before routine sensor readings.
    final sosItems = queue.where((q) => q.kind == QueuedEventKind.sos).toList();
    final remaining = <QueuedEvent>[];

    for (var i = 0; i < sosItems.length; i += 1) {
      final item = sosItems[i];
      if (pausedAuth || (item.nextRetryAt != null && item.nextRetryAt!.isAfter(now))) {
        remaining.add(item);
        continue;
      }

      try {
        await api.postSOS(
          gps: item.payload['gps'] as Map<String, dynamic>?,
          eventId: item.eventId,
        );
        sentSos += 1;
      } on ApiException catch (e) {
        lastError = e.message;
        if (e.isUnauthorized) {
          pausedAuth = true;
          remaining.add(item);
        } else if (e.statusCode != null && e.statusCode! >= 400 && e.statusCode! < 500) {
          // Non-retryable client error (400/403/404): drop malformed item so queue isn't wedged.
        } else {
          final nextAttempts = item.attempts + 1;
          if (nextAttempts < maxAttempts) {
            remaining.add(item.copyWith(
              attempts: nextAttempts,
              nextRetryAt: now.add(computeBackoff(nextAttempts)),
            ));
          }
        }
      }
    }

    // 2. Batch-flush eligible routine sensor readings.
    final sensorItems = queue.where((q) => q.kind == QueuedEventKind.sensor).toList();
    final dueSensors = <QueuedEvent>[];
    for (final item in sensorItems) {
      if (pausedAuth || (item.nextRetryAt != null && item.nextRetryAt!.isAfter(now))) {
        remaining.add(item);
      } else {
        dueSensors.add(item);
      }
    }

    if (dueSensors.isNotEmpty && !pausedAuth) {
      const chunkSize = 50;
      for (var start = 0; start < dueSensors.length; start += chunkSize) {
        final end = (start + chunkSize > dueSensors.length)
            ? dueSensors.length
            : start + chunkSize;
        final chunk = dueSensors.sublist(start, end);

        if (pausedAuth) {
          remaining.addAll(chunk);
          continue;
        }

        try {
          await api.postSensorBatch(chunk.map((c) => c.payload).toList());
          sentSensor += chunk.length;
        } on ApiException catch (e) {
          lastError = e.message;
          if (e.isUnauthorized) {
            pausedAuth = true;
            remaining.addAll(chunk);
          } else if (e.statusCode != null && e.statusCode! >= 400 && e.statusCode! < 500) {
            // Fall back item-by-item on 4xx so one bad reading doesn't block valid ones.
            for (final single in chunk) {
              try {
                await api.postSensorData(single.payload);
                sentSensor += 1;
              } on ApiException catch (singleErr) {
                lastError = singleErr.message;
                if (singleErr.isUnauthorized) {
                  pausedAuth = true;
                  remaining.add(single);
                } else if (singleErr.isNetworkError || (singleErr.statusCode ?? 500) >= 500) {
                  final nextAttempts = single.attempts + 1;
                  if (nextAttempts < maxAttempts) {
                    remaining.add(single.copyWith(
                      attempts: nextAttempts,
                      nextRetryAt: now.add(computeBackoff(nextAttempts)),
                    ));
                  }
                }
              }
            }
          } else {
            for (final item in chunk) {
              final nextAttempts = item.attempts + 1;
              if (nextAttempts < maxAttempts) {
                remaining.add(item.copyWith(
                  attempts: nextAttempts,
                  nextRetryAt: now.add(computeBackoff(nextAttempts)),
                ));
              }
            }
          }
        }
      }
    }

    await _saveQueue(remaining);

    return FlushSummary(
      sentSosCount: sentSos,
      sentSensorCount: sentSensor,
      remainingSosCount: remaining.where((q) => q.kind == QueuedEventKind.sos).length,
      remainingSensorCount: remaining.where((q) => q.kind == QueuedEventKind.sensor).length,
      pausedOnAuthError: pausedAuth,
      lastError: lastError,
    );
  }
}
