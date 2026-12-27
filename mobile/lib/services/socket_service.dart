// ============================================================
// SafeNode — Socket.IO Client Service
// Authenticated connections, deduplicated listeners,
// reconnect sync, and version-aware alert merging.
// ============================================================

import 'dart:async';
import 'package:socket_io_client/socket_io_client.dart' as io;
import '../config/app_config.dart';

enum SocketConnectionStatus {
  disconnected,
  connecting,
  connected,
  reconnecting,
  authError,
}

class SocketService {
  io.Socket? _socket;
  SocketConnectionStatus _status = SocketConnectionStatus.disconnected;
  final _statusCtrl = StreamController<SocketConnectionStatus>.broadcast();
  final _alertNewCtrl = StreamController<Map<String, dynamic>>.broadcast();
  final _alertUpdatedCtrl = StreamController<Map<String, dynamic>>.broadcast();
  final _sensorReadingCtrl = StreamController<Map<String, dynamic>>.broadcast();
  final _assignmentRevokedCtrl = StreamController<String>.broadcast();
  final _assignmentGrantedCtrl = StreamController<String>.broadcast();

  SocketConnectionStatus get status => _status;
  Stream<SocketConnectionStatus> get statusStream => _statusCtrl.stream;
  Stream<Map<String, dynamic>> get onAlertNew => _alertNewCtrl.stream;
  Stream<Map<String, dynamic>> get onAlertUpdated => _alertUpdatedCtrl.stream;
  Stream<Map<String, dynamic>> get onSensorReading => _sensorReadingCtrl.stream;
  Stream<String> get onAssignmentRevoked => _assignmentRevokedCtrl.stream;
  Stream<String> get onAssignmentGranted => _assignmentGrantedCtrl.stream;

  void _setStatus(SocketConnectionStatus next) {
    _status = next;
    if (!_statusCtrl.isClosed) {
      _statusCtrl.add(next);
    }
  }

  void connect({
    required String token,
    String? baseUrl,
    void Function()? onReconnected,
  }) {
    disconnect();
    _setStatus(SocketConnectionStatus.connecting);

    final url = baseUrl ?? AppConfig.socketBaseUrl;
    final socket = io.io(
      url,
      io.OptionBuilder()
          .setTransports(['websocket'])
          .setAuth({'token': token})
          .enableAutoConnect()
          .enableReconnection()
          .setReconnectionDelay(1000)
          .setReconnectionDelayMax(10000)
          .build(),
    );

    _socket = socket;
    bool hasConnectedOnce = false;

    // Clear any prior handlers before registering to prevent duplicate listeners on rebuilds.
    socket.clearListeners();

    socket.onConnect((_) {
      final isReconnect = hasConnectedOnce;
      hasConnectedOnce = true;
      _setStatus(SocketConnectionStatus.connected);
      if (isReconnect && onReconnected != null) {
        onReconnected();
      }
    });

    socket.onDisconnect((_) {
      if (_status != SocketConnectionStatus.disconnected) {
        _setStatus(SocketConnectionStatus.reconnecting);
      }
    });

    socket.onConnectError((err) {
      final msg = err?.toString() ?? '';
      if (msg.contains('Authentication error')) {
        _setStatus(SocketConnectionStatus.authError);
      } else {
        _setStatus(SocketConnectionStatus.reconnecting);
      }
    });

    socket.on('alert:new', (data) {
      if (data is Map && !_alertNewCtrl.isClosed) {
        _alertNewCtrl.add(Map<String, dynamic>.from(data));
      }
    });

    socket.on('alert:updated', (data) {
      if (data is Map && !_alertUpdatedCtrl.isClosed) {
        _alertUpdatedCtrl.add(Map<String, dynamic>.from(data));
      }
    });

    socket.on('sensor:reading', (data) {
      if (data is Map && !_sensorReadingCtrl.isClosed) {
        _sensorReadingCtrl.add(Map<String, dynamic>.from(data));
      }
    });

    socket.on('assignment:revoked', (data) {
      if (data is Map && data['workerId'] != null && !_assignmentRevokedCtrl.isClosed) {
        _assignmentRevokedCtrl.add(data['workerId'].toString());
      }
    });

    socket.on('assignment:granted', (data) {
      if (data is Map && data['workerId'] != null && !_assignmentGrantedCtrl.isClosed) {
        _assignmentGrantedCtrl.add(data['workerId'].toString());
      }
    });
  }

  Future<List<Map<String, dynamic>>> syncMissedAlerts({
    String? since,
    String? afterId,
    int limit = 100,
  }) async {
    final socket = _socket;
    if (socket == null || !socket.connected) return [];

    final completer = Completer<List<Map<String, dynamic>>>();
    socket.emitWithAck(
      'alerts:sync',
      {
        if (since != null) 'since': since,
        if (afterId != null) 'afterId': afterId,
        'limit': limit,
      },
      ack: (res) {
        if (res is Map && res['ok'] == true && res['alerts'] is List) {
          completer.complete(
            (res['alerts'] as List)
                .map((e) => Map<String, dynamic>.from(e as Map))
                .toList(),
          );
        } else {
          completer.complete([]);
        }
      },
    );
    return completer.future.timeout(
      const Duration(seconds: 5),
      onTimeout: () => [],
    );
  }

  Future<void> markAlertViewed(String alertId) async {
    final socket = _socket;
    if (socket == null || !socket.connected) return;
    socket.emitWithAck('alert:viewed', {'alertId': alertId}, ack: (_) {});
  }

  /// Merge live & replayed alerts deterministically by monotonic `version`
  /// so CANCELLED / RESOLVED states never revert to active.
  static List<Map<String, dynamic>> mergeAlertsByVersion(
    List<Map<String, dynamic>> existing,
    List<Map<String, dynamic>> incoming,
  ) {
    final byId = <String, Map<String, dynamic>>{};

    for (final alert in existing) {
      final id = (alert['_id'] ?? alert['alertId'])?.toString();
      if (id == null) continue;
      byId[id] = Map<String, dynamic>.from(alert)..['_id'] = id;
    }

    for (final update in incoming) {
      final id = (update['_id'] ?? update['alertId'])?.toString();
      if (id == null) continue;
      final normalized = Map<String, dynamic>.from(update)..['_id'] = id;
      final current = byId[id];
      if (current == null) {
        byId[id] = normalized;
        continue;
      }

      final currVersion = (current['version'] as num?)?.toInt() ?? 0;
      final nextVersion = (normalized['version'] as num?)?.toInt() ?? 0;
      final currStatus = current['status']?.toString();
      final isTerminal = currStatus == 'CANCELLED' || currStatus == 'RESOLVED';

      if (nextVersion > currVersion || (nextVersion == currVersion && !isTerminal)) {
        byId[id] = {...current, ...normalized};
      }
    }

    final merged = byId.values.toList();
    merged.sort((a, b) {
      final ta = DateTime.tryParse(a['timestamp']?.toString() ?? '') ?? DateTime(1970);
      final tb = DateTime.tryParse(b['timestamp']?.toString() ?? '') ?? DateTime(1970);
      return tb.compareTo(ta);
    });
    return merged;
  }

  void disconnect() {
    _setStatus(SocketConnectionStatus.disconnected);
    _socket?.clearListeners();
    _socket?.disconnect();
    _socket?.dispose();
    _socket = null;
  }

  void dispose() {
    disconnect();
    _statusCtrl.close();
    _alertNewCtrl.close();
    _alertUpdatedCtrl.close();
    _sensorReadingCtrl.close();
    _assignmentRevokedCtrl.close();
    _assignmentGrantedCtrl.close();
  }
}
