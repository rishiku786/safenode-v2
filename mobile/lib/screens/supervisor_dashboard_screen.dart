// ============================================================
// SafeNode — Supervisor Dashboard Screen
// Assigned workers, latest sensor/GPS, live & synced alerts,
// status filtering, acknowledge/resolve, and link approval.
// ============================================================

import 'dart:async';
import 'package:flutter/material.dart';
import '../services/api_service.dart';
import '../services/auth_service.dart';
import '../services/notification_service.dart';
import '../services/socket_service.dart';
import 'login_screen.dart';

class SupervisorDashboardScreen extends StatefulWidget {
  final ApiService? apiService;
  final SocketService? socketService;

  const SupervisorDashboardScreen({
    super.key,
    this.apiService,
    this.socketService,
  });

  @override
  State<SupervisorDashboardScreen> createState() =>
      _SupervisorDashboardScreenState();
}

class _SupervisorDashboardScreenState extends State<SupervisorDashboardScreen> {
  late final ApiService _api;
  late final SocketService _socket;
  final NotificationService _notifications = NotificationService();
  final _approveWorkerCtrl = TextEditingController();

  bool _loading = true;
  String? _error;
  String _statusFilter = 'ALL';
  String? _lastSyncCursor;
  SocketConnectionStatus _socketStatus = SocketConnectionStatus.disconnected;

  List<Map<String, dynamic>> _workers = [];
  List<Map<String, dynamic>> _alerts = [];
  final Map<String, Map<String, dynamic>> _latestReadings = {};

  StreamSubscription<SocketConnectionStatus>? _statusSub;
  StreamSubscription<Map<String, dynamic>>? _alertNewSub;
  StreamSubscription<Map<String, dynamic>>? _alertUpdSub;
  StreamSubscription<Map<String, dynamic>>? _sensorSub;
  StreamSubscription<String>? _revokeSub;
  StreamSubscription<String>? _grantSub;

  @override
  void initState() {
    super.initState();
    _api = widget.apiService ??
        AuthService.createClient(onUnauthorized: _handleSessionExpired);
    _socket = widget.socketService ?? SocketService();
    _initSupervisor();
  }

  Future<void> _initSupervisor() async {
    final token = await AuthService.getToken();
    if (token != null && token.isNotEmpty) {
      _socket.connect(
        token: token,
        onReconnected: _syncMissedAlerts,
      );

      _statusSub = _socket.statusStream.listen((s) {
        if (mounted) setState(() => _socketStatus = s);
      });
      _alertNewSub = _socket.onAlertNew.listen((alert) {
        if (!mounted) return;
        setState(() {
          _alerts = SocketService.mergeAlertsByVersion(_alerts, [alert]);
        });
      });
      _alertUpdSub = _socket.onAlertUpdated.listen((updated) {
        if (!mounted) return;
        setState(() {
          _alerts = SocketService.mergeAlertsByVersion(_alerts, [updated]);
        });
      });
      _sensorSub = _socket.onSensorReading.listen((reading) {
        final workerId = reading['workerId']?.toString();
        if (workerId != null && mounted) {
          setState(() => _latestReadings[workerId] = reading);
        }
      });
      _revokeSub = _socket.onAssignmentRevoked.listen((workerId) {
        if (!mounted) return;
        setState(() {
          _workers.removeWhere((w) => w['_id']?.toString() == workerId);
          _alerts.removeWhere((a) {
            final wid = a['workerId'] is Map
                ? a['workerId']['_id']?.toString()
                : a['workerId']?.toString();
            return wid == workerId;
          });
        });
      });
      _grantSub = _socket.onAssignmentGranted.listen((_) => _loadData());
      unawaited(_notifications.setupPush(role: 'supervisor', api: _api));
    }

    await _loadData();
  }

  Future<void> _loadData() async {
    setState(() {
      _loading = true;
      _error = null;
    });

    try {
      final workers = await _api.getAssignedWorkers();
      final alerts = await _api.getAlerts(
        status: _statusFilter == 'ALL' ? null : _statusFilter,
        limit: 50,
      );

      // Load latest sensor/GPS reading for each assigned worker
      for (final w in workers) {
        final wid = w['_id']?.toString();
        if (wid != null) {
          try {
            final history = await _api.getSensorHistory(wid, limit: 1);
            if (history.isNotEmpty) {
              _latestReadings[wid] = history.first;
            }
          } catch (_) {}
        }
      }

      if (!mounted) return;
      setState(() {
        _workers = workers;
        _alerts = SocketService.mergeAlertsByVersion([], alerts);
        _lastSyncCursor = DateTime.now().toUtc().toIso8601String();
        _loading = false;
      });
    } on ApiException catch (e) {
      if (!mounted) return;
      if (e.isUnauthorized) {
        await _handleSessionExpired();
        return;
      }
      setState(() {
        _loading = false;
        _error = e.message;
      });
    } catch (e) {
      if (!mounted) return;
      setState(() {
        _loading = false;
        _error = e.toString();
      });
    }
  }

  Future<void> _syncMissedAlerts() async {
    try {
      final socketAlerts = await _socket.syncMissedAlerts(since: _lastSyncCursor);
      final syncRes = await _api.syncAlerts(since: _lastSyncCursor);
      final httpAlerts = (syncRes['alerts'] as List? ?? [])
          .map((e) => Map<String, dynamic>.from(e as Map))
          .toList();
      if (!mounted) return;
      setState(() {
        _alerts = SocketService.mergeAlertsByVersion(_alerts, [...socketAlerts, ...httpAlerts]);
        _lastSyncCursor = syncRes['serverTime']?.toString() ?? DateTime.now().toUtc().toIso8601String();
      });
    } catch (_) {}
  }

  Future<void> _acknowledge(String alertId) async {
    try {
      final updated = await _api.acknowledgeAlert(alertId);
      if (!mounted) return;
      setState(() {
        _alerts = SocketService.mergeAlertsByVersion(_alerts, [updated]);
      });
    } on ApiException catch (e) {
      _showSnack('Acknowledge failed: ${e.message}', Colors.red);
    }
  }

  Future<void> _resolve(String alertId) async {
    final notesCtrl = TextEditingController();
    final confirm = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: const Text('Resolve Safety Alert'),
        content: TextField(
          controller: notesCtrl,
          decoration: const InputDecoration(
            labelText: 'Resolution Notes (optional)',
            border: OutlineInputBorder(),
          ),
        ),
        actions: [
          TextButton(onPressed: () => Navigator.pop(ctx, false), child: const Text('Cancel')),
          ElevatedButton(onPressed: () => Navigator.pop(ctx, true), child: const Text('Resolve')),
        ],
      ),
    );
    if (confirm != true) {
      notesCtrl.dispose();
      return;
    }

    try {
      final updated = await _api.resolveAlert(alertId, notes: notesCtrl.text);
      if (!mounted) return;
      setState(() {
        _alerts = SocketService.mergeAlertsByVersion(_alerts, [updated]);
      });
    } on ApiException catch (e) {
      _showSnack('Resolve failed: ${e.message}', Colors.red);
    } finally {
      notesCtrl.dispose();
    }
  }

  Future<void> _approveWorkerLink() async {
    final workerId = _approveWorkerCtrl.text.trim();
    if (workerId.isEmpty) return;
    try {
      await _api.approveWorkerLink(workerId);
      _approveWorkerCtrl.clear();
      await _loadData();
      _showSnack('Worker link approved', Colors.green);
    } on ApiException catch (e) {
      _showSnack('Approve failed: ${e.message}', Colors.red);
    }
  }

  void _showSnack(String msg, Color color) {
    if (!mounted) return;
    ScaffoldMessenger.of(context).showSnackBar(
      SnackBar(content: Text(msg), backgroundColor: color),
    );
  }

  Future<void> _handleSessionExpired() async {
    _socket.disconnect();
    await AuthService.logout();
    if (!mounted) return;
    Navigator.pushReplacement(
      context,
      MaterialPageRoute(builder: (_) => const LoginScreen()),
    );
  }

  Future<void> _logout() async {
    _socket.disconnect();
    await _notifications.disposeSubscriptions();
    await AuthService.logout();
    if (!mounted) return;
    Navigator.pushReplacement(
      context,
      MaterialPageRoute(builder: (_) => const LoginScreen()),
    );
  }

  @override
  void dispose() {
    _statusSub?.cancel();
    _alertNewSub?.cancel();
    _alertUpdSub?.cancel();
    _sensorSub?.cancel();
    _revokeSub?.cancel();
    _grantSub?.cancel();
    _socket.dispose();
    _notifications.disposeSubscriptions();
    _approveWorkerCtrl.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final filteredAlerts = _statusFilter == 'ALL'
        ? _alerts
        : _statusFilter == 'unresolved'
            ? _alerts.where((a) => a['status'] == 'SENT' || a['status'] == 'ACKNOWLEDGED').toList()
            : _alerts.where((a) => a['status'] == _statusFilter).toList();

    return Scaffold(
      backgroundColor: const Color(0xFFF0F4FF),
      appBar: AppBar(
        backgroundColor: const Color(0xFF1565C0),
        title: const Text('Supervisor Console', style: TextStyle(color: Colors.white, fontWeight: FontWeight.bold)),
        actions: [
          IconButton(
            icon: const Icon(Icons.sync, color: Colors.white),
            tooltip: 'Sync Missed Alerts',
            onPressed: _syncMissedAlerts,
          ),
          IconButton(
            icon: const Icon(Icons.refresh, color: Colors.white),
            onPressed: _loadData,
          ),
          IconButton(
            icon: const Icon(Icons.logout, color: Colors.white),
            onPressed: _logout,
          ),
        ],
      ),
      body: RefreshIndicator(
        onRefresh: _loadData,
        child: ListView(
          padding: const EdgeInsets.all(16),
          children: [
            Card(
              child: Padding(
                padding: const EdgeInsets.all(12),
                child: Row(
                  mainAxisAlignment: MainAxisAlignment.spaceBetween,
                  children: [
                    Text('Live Socket: ${_socketStatus.name}'),
                    Text('Assigned Workers: ${_workers.length}'),
                  ],
                ),
              ),
            ),
            if (_error != null) ...[
              const SizedBox(height: 8),
              Text(_error!, style: const TextStyle(color: Colors.red)),
            ],
            if (_loading) const LinearProgressIndicator(),
            const SizedBox(height: 12),
            // Approve worker link
            Card(
              child: Padding(
                padding: const EdgeInsets.all(12),
                child: Row(
                  children: [
                    Expanded(
                      child: TextField(
                        controller: _approveWorkerCtrl,
                        decoration: const InputDecoration(
                          labelText: 'Approve Worker ID Link Request',
                          border: OutlineInputBorder(),
                          isDense: true,
                        ),
                      ),
                    ),
                    const SizedBox(width: 8),
                    ElevatedButton(onPressed: _approveWorkerLink, child: const Text('Approve')),
                  ],
                ),
              ),
            ),
            const SizedBox(height: 12),
            // Assigned Workers
            Card(
              child: Padding(
                padding: const EdgeInsets.all(12),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    const Text('Assigned Workers', style: TextStyle(fontWeight: FontWeight.bold, fontSize: 16)),
                    const Divider(),
                    if (_workers.isEmpty)
                      const Text('No workers assigned yet.', style: TextStyle(color: Colors.grey))
                    else
                      ..._workers.map((w) {
                        final wid = w['_id']?.toString() ?? '';
                        final latest = _latestReadings[wid];
                        final gps = latest?['gps'] as Map?;
                        final mag = (latest?['accelMagnitude'] ?? latest?['accel']?['magnitude']) as num?;
                        return ListTile(
                          contentPadding: EdgeInsets.zero,
                          title: Text('${w['name']} (${w['employeeId']}) — ${w['site']}'),
                          subtitle: Text(
                            'Last seen: ${w['lastSeen'] ?? '--'}'
                            '${mag != null ? ' • Accel: ${mag.toStringAsFixed(2)} m/s²' : ''}'
                            '${gps != null ? ' • GPS: ${gps['lat']}, ${gps['lng']}' : ''}',
                          ),
                        );
                      }),
                  ],
                ),
              ),
            ),
            const SizedBox(height: 12),
            // Status Filter
            SingleChildScrollView(
              scrollDirection: Axis.horizontal,
              child: Row(
                children: ['ALL', 'unresolved', 'SENT', 'ACKNOWLEDGED', 'RESOLVED', 'CANCELLED']
                    .map((status) => Padding(
                          padding: const EdgeInsets.only(right: 8),
                          child: ChoiceChip(
                            label: Text(status),
                            selected: _statusFilter == status,
                            onSelected: (_) => setState(() => _statusFilter = status),
                          ),
                        ))
                    .toList(),
              ),
            ),
            const SizedBox(height: 12),
            // Alerts Feed
            const Text('Safety Alerts', style: TextStyle(fontWeight: FontWeight.bold, fontSize: 16)),
            const SizedBox(height: 8),
            if (filteredAlerts.isEmpty)
              const Card(
                child: Padding(
                  padding: EdgeInsets.all(16),
                  child: Text('No alerts matching filter.'),
                ),
              )
            else
              ...filteredAlerts.map((alert) {
                final alertId = alert['_id']?.toString() ?? '';
                final status = alert['status']?.toString() ?? 'SENT';
                final workerObj = alert['workerId'] is Map ? alert['workerId'] as Map : null;
                final workerLabel = workerObj?['name']?.toString() ??
                    alert['workerName']?.toString() ??
                    alert['workerId']?.toString() ??
                    'Worker';
                final gps = alert['gps'] as Map?;
                return Card(
                  child: Padding(
                    padding: const EdgeInsets.all(12),
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Row(
                          mainAxisAlignment: MainAxisAlignment.spaceBetween,
                          children: [
                            Text(
                              '${alert['type']} — $workerLabel',
                              style: const TextStyle(fontWeight: FontWeight.bold),
                            ),
                            Chip(label: Text(status)),
                          ],
                        ),
                        if (gps != null)
                          Text('GPS: ${gps['lat']}, ${gps['lng']}'),
                        Text('v${alert['version'] ?? 1} • ${alert['timestamp'] ?? ''}'),
                        const SizedBox(height: 8),
                        Row(
                          children: [
                            if (status == 'SENT')
                              OutlinedButton(
                                onPressed: () => _acknowledge(alertId),
                                child: const Text('Acknowledge'),
                              ),
                            if (status == 'SENT' || status == 'ACKNOWLEDGED') ...[
                              const SizedBox(width: 8),
                              ElevatedButton(
                                onPressed: () => _resolve(alertId),
                                child: const Text('Resolve'),
                              ),
                            ],
                          ],
                        ),
                      ],
                    ),
                  ),
                );
              }),
          ],
        ),
      ),
    );
  }
}
