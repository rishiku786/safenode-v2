// ============================================================
// SafeNode — Worker Dashboard Screen
// Consent-gated sensor monitoring, offline queue status,
// simulation mode, SOS, supervisor link request, & alert cancel.
// ============================================================

import 'dart:async';
import 'package:flutter/material.dart';
import '../services/api_service.dart';
import '../services/auth_service.dart';
import '../services/notification_service.dart';
import '../services/offline_queue_service.dart';
import '../services/sensor_service.dart';
import '../services/socket_service.dart';
import 'login_screen.dart';

class DashboardScreen extends StatefulWidget {
  final ApiService? apiService;
  final SocketService? socketService;

  const DashboardScreen({
    super.key,
    this.apiService,
    this.socketService,
  });

  @override
  State<DashboardScreen> createState() => _DashboardScreenState();
}

class _DashboardScreenState extends State<DashboardScreen> with WidgetsBindingObserver {
  late final ApiService _api;
  late final SocketService _socket;
  final NotificationService _notifications = NotificationService();
  final _supervisorIdCtrl = TextEditingController();

  SensorService? _sensorService;
  OfflineQueueService? _queue;

  bool _consentGranted = false;
  bool _monitoring = false;
  bool _sosLoading = false;
  bool _simulateOffline = false;
  bool _loadingProfile = true;

  String _status = 'Monitoring paused (consent required)';
  Color _statusColor = Colors.grey;
  String? _simulationNote;

  Map<String, dynamic>? _profile;
  Map<String, dynamic>? _lastReading;
  List<Map<String, dynamic>> _alerts = [];
  int _pendingSos = 0;
  int _pendingTelemetry = 0;

  StreamSubscription<Map<String, dynamic>>? _alertNewSub;
  StreamSubscription<Map<String, dynamic>>? _alertUpdSub;

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    _api = widget.apiService ??
        AuthService.createClient(onUnauthorized: _handleSessionExpired);
    _socket = widget.socketService ?? SocketService();
    _initSession();
  }

  Future<void> _initSession() async {
    final userId = await AuthService.getCurrentUserId() ?? 'unknown_worker';
    final token = await AuthService.getToken();

    _queue = OfflineQueueService(accountId: userId);
    _sensorService = SensorService(api: _api, queue: _queue!);
    await _refreshQueueCounts();

    if (token != null && token.isNotEmpty) {
      _socket.connect(
        token: token,
        onReconnected: _loadProfileAndAlerts,
      );
      _alertNewSub = _socket.onAlertNew.listen((incoming) {
        if (!mounted) return;
        setState(() {
          _alerts = SocketService.mergeAlertsByVersion(_alerts, [incoming]);
        });
      });
      _alertUpdSub = _socket.onAlertUpdated.listen((updated) {
        if (!mounted) return;
        setState(() {
          _alerts = SocketService.mergeAlertsByVersion(_alerts, [updated]);
        });
      });
      unawaited(_notifications.setupPush(role: 'worker', api: _api));
    }

    await _loadProfileAndAlerts();
  }

  Future<void> _loadProfileAndAlerts() async {
    try {
      final profile = await _api.getWorkerProfile();
      final alerts = await _api.getAlerts(limit: 20);
      if (!mounted) return;
      setState(() {
        _profile = profile;
        _alerts = SocketService.mergeAlertsByVersion([], alerts);
        _loadingProfile = false;
      });
    } on ApiException catch (e) {
      if (!mounted) return;
      setState(() => _loadingProfile = false);
      if (e.isUnauthorized) {
        await _handleSessionExpired();
      }
    } catch (_) {
      if (mounted) setState(() => _loadingProfile = false);
    }
  }

  Future<void> _refreshQueueCounts() async {
    if (_queue == null) return;
    final items = await _queue!.loadQueue();
    if (!mounted) return;
    setState(() {
      _pendingSos = items.where((q) => q.kind == QueuedEventKind.sos).length;
      _pendingTelemetry = items.where((q) => q.kind == QueuedEventKind.sensor).length;
    });
  }

  Future<void> _handleSessionExpired() async {
    _sensorService?.stopMonitoring();
    _socket.disconnect();
    await AuthService.logout();
    if (!mounted) return;
    Navigator.pushReplacement(
      context,
      MaterialPageRoute(builder: (_) => const LoginScreen()),
    );
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (state == AppLifecycleState.resumed && !_simulateOffline) {
      _flushQueue();
      _loadProfileAndAlerts();
    }
  }

  Future<void> _toggleMonitoringWithConsent() async {
    if (_monitoring) {
      _sensorService?.stopMonitoring();
      setState(() {
        _monitoring = false;
        _status = 'Stopped';
        _statusColor = Colors.orange;
      });
      return;
    }

    if (!_consentGranted) {
      final agreed = await showDialog<bool>(
        context: context,
        builder: (ctx) => AlertDialog(
          title: const Text('Safety Monitoring Consent'),
          content: const Text(
            'SafeNode will collect accelerometer, gyroscope, and GPS readings '
            'and send them to your assigned supervisor while monitoring is active.',
          ),
          actions: [
            TextButton(
              onPressed: () => Navigator.pop(ctx, false),
              child: const Text('Decline'),
            ),
            ElevatedButton(
              onPressed: () => Navigator.pop(ctx, true),
              child: const Text('I Consent & Start'),
            ),
          ],
        ),
      );
      if (agreed != true || !mounted) return;
      _consentGranted = true;
    }

    setState(() {
      _monitoring = true;
      _status = 'Monitoring...';
      _statusColor = Colors.green;
    });

    _sensorService?.startMonitoring(
      onStatusUpdate: (status, color) {
        if (mounted) setState(() { _status = status; _statusColor = color; });
      },
      onReadingUpdate: (reading) {
        if (mounted) setState(() => _lastReading = reading);
      },
      onQueueUpdate: (summary) {
        if (mounted) {
          setState(() {
            _pendingSos = summary.remainingSosCount;
            _pendingTelemetry = summary.remainingSensorCount;
          });
        }
      },
    );
  }

  Future<void> _triggerSOS() async {
    if (_sensorService == null) return;
    setState(() => _sosLoading = true);
    final result = await _sensorService!.sendManualSOS(simulated: false);
    await _refreshQueueCounts();
    if (result.deliveredToServer) {
      await _loadProfileAndAlerts();
    }
    if (!mounted) return;
    setState(() => _sosLoading = false);

    ScaffoldMessenger.of(context).showSnackBar(
      SnackBar(
        content: Text(result.message),
        backgroundColor: result.deliveredToServer ? Colors.red : Colors.orange,
        duration: const Duration(seconds: 4),
      ),
    );
  }

  Future<void> _runScenario(SimulationScenario scenario) async {
    if (_sensorService == null) return;
    await _sensorService!.runSimulation(
      scenario,
      onProgress: (msg) {
        if (mounted) setState(() => _simulationNote = msg);
      },
    );
    await _refreshQueueCounts();
    await _loadProfileAndAlerts();
  }

  Future<void> _flushQueue() async {
    if (_sensorService == null) return;
    final summary = await _sensorService!.flushOfflineQueue();
    if (!mounted) return;
    setState(() {
      _pendingSos = summary.remainingSosCount;
      _pendingTelemetry = summary.remainingSensorCount;
    });
    if (summary.pausedOnAuthError) {
      await _handleSessionExpired();
    } else if (summary.sentSosCount > 0 || summary.sentSensorCount > 0) {
      await _loadProfileAndAlerts();
    }
  }

  Future<void> _requestSupervisorLink() async {
    final supId = _supervisorIdCtrl.text.trim();
    if (supId.isEmpty) return;
    try {
      await _api.requestSupervisorLink(supId);
      await _loadProfileAndAlerts();
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(content: Text('Link request submitted for supervisor approval')),
      );
    } on ApiException catch (e) {
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(content: Text('Link error: ${e.message}'), backgroundColor: Colors.red),
      );
    }
  }

  Future<void> _cancelFalseAlert(String alertId) async {
    try {
      final cancelled = await _api.cancelAlert(alertId, reason: 'False alert cancelled by worker');
      if (!mounted) return;
      setState(() {
        _alerts = SocketService.mergeAlertsByVersion(_alerts, [cancelled]);
      });
      ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(content: Text('Alert cancelled successfully')),
      );
    } on ApiException catch (e) {
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(content: Text('Cannot cancel: ${e.message}'), backgroundColor: Colors.orange),
      );
    }
  }

  Future<void> _logout() async {
    _sensorService?.stopMonitoring();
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
    WidgetsBinding.instance.removeObserver(this);
    _sensorService?.stopMonitoring();
    _alertNewSub?.cancel();
    _alertUpdSub?.cancel();
    _socket.dispose();
    _notifications.disposeSubscriptions();
    _supervisorIdCtrl.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final supervisor = _profile?['supervisorId'] as Map?;
    final linkStatus = _profile?['linkStatus']?.toString() ?? 'UNLINKED';

    return Scaffold(
      backgroundColor: const Color(0xFFF0F4FF),
      appBar: AppBar(
        backgroundColor: const Color(0xFF1565C0),
        title: const Row(children: [
          Icon(Icons.shield, color: Colors.white),
          SizedBox(width: 8),
          Text('SafeNode Worker', style: TextStyle(color: Colors.white, fontWeight: FontWeight.bold)),
        ]),
        actions: [
          IconButton(
            icon: const Icon(Icons.refresh, color: Colors.white),
            onPressed: _loadProfileAndAlerts,
          ),
          IconButton(
            icon: const Icon(Icons.logout, color: Colors.white),
            onPressed: _logout,
          ),
        ],
      ),
      body: SingleChildScrollView(
        padding: const EdgeInsets.all(16),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            _StatusCard(status: _status, color: _statusColor, monitoring: _monitoring),
            const SizedBox(height: 12),
            if (_pendingSos > 0 || _pendingTelemetry > 0 || _simulateOffline)
              Card(
                color: _pendingSos > 0 ? Colors.red.shade50 : Colors.orange.shade50,
                child: Padding(
                  padding: const EdgeInsets.all(12),
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Text(
                        _pendingSos > 0
                            ? '⚠️ $_pendingSos SOS saved offline (NOT yet delivered to server)'
                            : 'Offline Queue: $_pendingTelemetry telemetry items pending',
                        style: TextStyle(
                          fontWeight: FontWeight.bold,
                          color: _pendingSos > 0 ? Colors.red.shade900 : Colors.orange.shade900,
                        ),
                      ),
                      const SizedBox(height: 8),
                      Row(
                        children: [
                          ElevatedButton(
                            onPressed: _simulateOffline ? null : _flushQueue,
                            child: const Text('Sync Pending Now'),
                          ),
                          const SizedBox(width: 12),
                          FilterChip(
                            label: const Text('Offline Sim'),
                            selected: _simulateOffline,
                            onSelected: (val) {
                              setState(() => _simulateOffline = val);
                              if (_sensorService != null) {
                                _sensorService!.simulateOffline = val;
                              }
                            },
                          ),
                        ],
                      ),
                    ],
                  ),
                ),
              ),
            const SizedBox(height: 12),
            if (_lastReading != null) _SensorCard(reading: _lastReading!),
            if (_lastReading?['gps'] != null) ...[
              const SizedBox(height: 12),
              _GPSCard(gps: _lastReading!['gps'] as Map),
            ],
            const SizedBox(height: 12),
            SizedBox(
              height: 48,
              child: ElevatedButton.icon(
                icon: Icon(_monitoring ? Icons.stop : Icons.play_arrow),
                label: Text(_monitoring ? 'Stop Monitoring' : 'Start Monitoring (Consent)'),
                style: ElevatedButton.styleFrom(
                  backgroundColor: _monitoring ? Colors.orange : Colors.green,
                  foregroundColor: Colors.white,
                  shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(12)),
                ),
                onPressed: _toggleMonitoringWithConsent,
              ),
            ),
            const SizedBox(height: 12),
            SizedBox(
              height: 66,
              child: ElevatedButton.icon(
                icon: _sosLoading
                    ? const SizedBox(
                        width: 24,
                        height: 24,
                        child: CircularProgressIndicator(color: Colors.white, strokeWidth: 2),
                      )
                    : const Icon(Icons.sos, size: 32),
                label: const Text(
                  'EMERGENCY SOS',
                  style: TextStyle(fontSize: 18, fontWeight: FontWeight.bold, letterSpacing: 1.2),
                ),
                style: ElevatedButton.styleFrom(
                  backgroundColor: const Color(0xFFD32F2F),
                  foregroundColor: Colors.white,
                  shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(12)),
                ),
                onPressed: _sosLoading ? null : _triggerSOS,
              ),
            ),
            const SizedBox(height: 16),
            // Simulation Mode Card (Synthetic Fixtures)
            Card(
              shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(16)),
              child: Padding(
                padding: const EdgeInsets.all(16),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Row(
                      mainAxisAlignment: MainAxisAlignment.spaceBetween,
                      children: [
                        const Text(
                          'Simulation Mode (Synthetic)',
                          style: TextStyle(fontWeight: FontWeight.bold, fontSize: 16),
                        ),
                        Switch(
                          value: _simulateOffline,
                          onChanged: (val) {
                            setState(() => _simulateOffline = val);
                            if (_sensorService != null) {
                              _sensorService!.simulateOffline = val;
                            }
                          },
                        ),
                      ],
                    ),
                    const Text(
                      'Simulates readings safely without physical falling. Toggle switch to test offline queue.',
                      style: TextStyle(fontSize: 12, color: Colors.grey),
                    ),
                    if (_simulationNote != null) ...[
                      const SizedBox(height: 8),
                      Text(_simulationNote!, style: const TextStyle(color: Color(0xFF1565C0))),
                    ],
                    const SizedBox(height: 12),
                    Wrap(
                      spacing: 8,
                      runSpacing: 8,
                      children: [
                        OutlinedButton(
                          onPressed: () => _runScenario(SimulationScenario.normalMovement),
                          child: const Text('Normal'),
                        ),
                        OutlinedButton(
                          onPressed: () => _runScenario(SimulationScenario.walking),
                          child: const Text('Walking'),
                        ),
                        OutlinedButton(
                          onPressed: () => _runScenario(SimulationScenario.stationary),
                          child: const Text('Stationary'),
                        ),
                        OutlinedButton(
                          onPressed: () => _runScenario(SimulationScenario.suddenMovement),
                          child: const Text('Sudden Jolt'),
                        ),
                        ElevatedButton(
                          onPressed: () => _runScenario(SimulationScenario.fallSequence),
                          style: ElevatedButton.styleFrom(backgroundColor: Colors.deepOrange, foregroundColor: Colors.white),
                          child: const Text('Simulate Fall'),
                        ),
                        ElevatedButton(
                          onPressed: () => _runScenario(SimulationScenario.inactivity),
                          style: ElevatedButton.styleFrom(backgroundColor: Colors.amber.shade800, foregroundColor: Colors.white),
                          child: const Text('Simulate Inactivity'),
                        ),
                      ],
                    ),
                  ],
                ),
              ),
            ),
            const SizedBox(height: 16),
            // Supervisor Link Card
            Card(
              shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(16)),
              child: Padding(
                padding: const EdgeInsets.all(16),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    const Text('Assigned Supervisor', style: TextStyle(fontWeight: FontWeight.bold, fontSize: 16)),
                    const SizedBox(height: 6),
                    if (_loadingProfile)
                      const LinearProgressIndicator()
                    else
                      Text(
                        supervisor != null
                            ? '${supervisor['name']} (${supervisor['email']}) — $linkStatus'
                            : 'Unlinked ($linkStatus)',
                      ),
                    const SizedBox(height: 10),
                    Row(
                      children: [
                        Expanded(
                          child: TextField(
                            controller: _supervisorIdCtrl,
                            decoration: const InputDecoration(
                              labelText: 'Target Supervisor ID',
                              border: OutlineInputBorder(),
                              isDense: true,
                            ),
                          ),
                        ),
                        const SizedBox(width: 8),
                        ElevatedButton(
                          onPressed: _requestSupervisorLink,
                          child: const Text('Request Link'),
                        ),
                      ],
                    ),
                  ],
                ),
              ),
            ),
            const SizedBox(height: 16),
            // Worker Alert History + False Alert Cancel
            Card(
              shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(16)),
              child: Padding(
                padding: const EdgeInsets.all(16),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    const Text('My Recent Alerts', style: TextStyle(fontWeight: FontWeight.bold, fontSize: 16)),
                    const SizedBox(height: 8),
                    if (_alerts.isEmpty)
                      const Text('No alerts recorded yet.', style: TextStyle(color: Colors.grey))
                    else
                      ..._alerts.map((alert) {
                        final status = alert['status']?.toString() ?? 'SENT';
                        final alertId = alert['_id']?.toString() ?? '';
                        return ListTile(
                          contentPadding: EdgeInsets.zero,
                          title: Text('${alert['type']} — $status'),
                          subtitle: Text('v${alert['version'] ?? 1} • ${alert['timestamp'] ?? ''}'),
                          trailing: status == 'SENT'
                              ? TextButton(
                                  onPressed: () => _cancelFalseAlert(alertId),
                                  child: const Text('Cancel False Alert', style: TextStyle(color: Colors.red)),
                                )
                              : null,
                        );
                      }),
                  ],
                ),
              ),
            ),
          ],
        ),
      ),
    );
  }
}

class _StatusCard extends StatelessWidget {
  final String status;
  final Color color;
  final bool monitoring;
  const _StatusCard({required this.status, required this.color, required this.monitoring});

  @override
  Widget build(BuildContext context) {
    return Card(
      shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(16)),
      child: Padding(
        padding: const EdgeInsets.all(20),
        child: Row(children: [
          Container(
            width: 16,
            height: 16,
            decoration: BoxDecoration(
              color: monitoring ? color : Colors.grey,
              shape: BoxShape.circle,
            ),
          ),
          const SizedBox(width: 12),
          Expanded(
            child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
              const Text('Monitoring Status', style: TextStyle(fontWeight: FontWeight.bold, fontSize: 16)),
              Text(status, style: TextStyle(color: color, fontWeight: FontWeight.w500)),
            ]),
          ),
        ]),
      ),
    );
  }
}

class _SensorCard extends StatelessWidget {
  final Map<String, dynamic> reading;
  const _SensorCard({required this.reading});

  @override
  Widget build(BuildContext context) {
    final accel = reading['accel'] as Map? ?? {};
    final gyro = reading['gyro'] as Map? ?? {};
    final isSim = reading['simulated'] == true;
    return Card(
      shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(16)),
      child: Padding(
        padding: const EdgeInsets.all(16),
        child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
          Text(
            isSim ? 'Sensor Data (SIMULATED)' : 'Sensor Data (Live)',
            style: const TextStyle(fontWeight: FontWeight.bold, fontSize: 16),
          ),
          const Divider(),
          Row(mainAxisAlignment: MainAxisAlignment.spaceBetween, children: [
            _SensorValue('Accel X', (accel['x'] as num?)?.toStringAsFixed(2) ?? '--'),
            _SensorValue('Accel Y', (accel['y'] as num?)?.toStringAsFixed(2) ?? '--'),
            _SensorValue('Accel Z', (accel['z'] as num?)?.toStringAsFixed(2) ?? '--'),
          ]),
          const SizedBox(height: 8),
          Row(mainAxisAlignment: MainAxisAlignment.spaceBetween, children: [
            _SensorValue('Gyro X', (gyro['x'] as num?)?.toStringAsFixed(2) ?? '--'),
            _SensorValue('Gyro Y', (gyro['y'] as num?)?.toStringAsFixed(2) ?? '--'),
            _SensorValue('Gyro Z', (gyro['z'] as num?)?.toStringAsFixed(2) ?? '--'),
          ]),
        ]),
      ),
    );
  }
}

class _SensorValue extends StatelessWidget {
  final String label, value;
  const _SensorValue(this.label, this.value);
  @override
  Widget build(BuildContext context) {
    return Column(children: [
      Text(value, style: const TextStyle(fontSize: 18, fontWeight: FontWeight.bold, color: Color(0xFF1565C0))),
      Text(label, style: const TextStyle(fontSize: 12, color: Colors.grey)),
    ]);
  }
}

class _GPSCard extends StatelessWidget {
  final Map gps;
  const _GPSCard({required this.gps});
  @override
  Widget build(BuildContext context) {
    return Card(
      shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(16)),
      child: Padding(
        padding: const EdgeInsets.all(16),
        child: Row(children: [
          const Icon(Icons.location_on, color: Colors.red, size: 32),
          const SizedBox(width: 12),
          Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
            const Text('GPS Location', style: TextStyle(fontWeight: FontWeight.bold)),
            Text('Lat: ${(gps['lat'] as num?)?.toStringAsFixed(5) ?? '--'}'),
            Text('Lng: ${(gps['lng'] as num?)?.toStringAsFixed(5) ?? '--'}'),
          ]),
        ]),
      ),
    );
  }
}
