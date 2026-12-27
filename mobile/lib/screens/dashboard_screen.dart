// ============================================================
// SafeNode — Dashboard Screen
// Shows monitoring status, GPS, SOS button
// ============================================================

import 'dart:async';
import 'package:flutter/material.dart';
import '../services/sensor_service.dart';
import '../services/auth_service.dart';
import 'login_screen.dart';

class DashboardScreen extends StatefulWidget {
  const DashboardScreen({super.key});
  @override
  State<DashboardScreen> createState() => _DashboardScreenState();
}

class _DashboardScreenState extends State<DashboardScreen> {
  final SensorService _sensorService = SensorService();

  bool _monitoring = false;
  bool _sosLoading = false;
  String _status = 'Idle';
  Color _statusColor = Colors.grey;
  Map<String, dynamic>? _lastReading;
  Timer? _uiTimer;

  @override
  void initState() {
    super.initState();
    _startMonitoring();
  }

  void _startMonitoring() {
    setState(() { _monitoring = true; _status = 'Monitoring...'; _statusColor = Colors.green; });
    _sensorService.startMonitoring(onStatusUpdate: (status, color) {
      if (mounted) setState(() { _status = status; _statusColor = color; });
    }, onReadingUpdate: (reading) {
      if (mounted) setState(() => _lastReading = reading);
    });
  }

  void _stopMonitoring() {
    _sensorService.stopMonitoring();
    setState(() { _monitoring = false; _status = 'Stopped'; _statusColor = Colors.orange; });
  }

  Future<void> _triggerSOS() async {
    setState(() => _sosLoading = true);
    await _sensorService.sendManualSOS();
    setState(() => _sosLoading = false);
    if (!mounted) return;
    ScaffoldMessenger.of(context).showSnackBar(
      const SnackBar(
        content: Text('🆘 SOS Alert sent to your supervisor!'),
        backgroundColor: Colors.red,
        duration: Duration(seconds: 4),
      ),
    );
  }

  Future<void> _logout() async {
    _stopMonitoring();
    await AuthService.logout();
    if (!mounted) return;
    Navigator.pushReplacement(context, MaterialPageRoute(builder: (_) => const LoginScreen()));
  }

  @override
  void dispose() {
    _sensorService.stopMonitoring();
    _uiTimer?.cancel();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      backgroundColor: const Color(0xFFF0F4FF),
      appBar: AppBar(
        backgroundColor: const Color(0xFF1565C0),
        title: const Row(children: [
          Icon(Icons.shield, color: Colors.white),
          SizedBox(width: 8),
          Text('SafeNode', style: TextStyle(color: Colors.white, fontWeight: FontWeight.bold)),
        ]),
        actions: [
          IconButton(
            icon: const Icon(Icons.logout, color: Colors.white),
            onPressed: _logout,
          )
        ],
      ),
      body: SingleChildScrollView(
        padding: const EdgeInsets.all(16),
        child: Column(
          children: [
            // Status Card
            _StatusCard(status: _status, color: _statusColor, monitoring: _monitoring),
            const SizedBox(height: 16),

            // Sensor Readings
            if (_lastReading != null) _SensorCard(reading: _lastReading!),
            const SizedBox(height: 16),

            // GPS Card
            if (_lastReading?['gps'] != null) _GPSCard(gps: _lastReading!['gps']),
            const SizedBox(height: 16),

            // Toggle Monitoring
            SizedBox(
              width: double.infinity,
              height: 50,
              child: ElevatedButton.icon(
                icon: Icon(_monitoring ? Icons.stop : Icons.play_arrow),
                label: Text(_monitoring ? 'Stop Monitoring' : 'Start Monitoring'),
                style: ElevatedButton.styleFrom(
                  backgroundColor: _monitoring ? Colors.orange : Colors.green,
                  foregroundColor: Colors.white,
                  shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(12)),
                ),
                onPressed: _monitoring ? _stopMonitoring : _startMonitoring,
              ),
            ),
            const SizedBox(height: 16),

            // SOS Button
            SizedBox(
              width: double.infinity,
              height: 70,
              child: ElevatedButton.icon(
                icon: _sosLoading
                    ? const SizedBox(width: 24, height: 24,
                        child: CircularProgressIndicator(color: Colors.white, strokeWidth: 2))
                    : const Icon(Icons.sos, size: 32),
                label: const Text('EMERGENCY SOS', style: TextStyle(
                    fontSize: 18, fontWeight: FontWeight.bold, letterSpacing: 1.2)),
                style: ElevatedButton.styleFrom(
                  backgroundColor: const Color(0xFFD32F2F),
                  foregroundColor: Colors.white,
                  shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(12)),
                  elevation: 6,
                ),
                onPressed: _sosLoading ? null : _triggerSOS,
              ),
            ),
          ],
        ),
      ),
    );
  }
}

// ── Widgets ───────────────────────────────────────────────────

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
            width: 16, height: 16,
            decoration: BoxDecoration(
              color: monitoring ? color : Colors.grey,
              shape: BoxShape.circle,
              boxShadow: monitoring ? [BoxShadow(color: color.withOpacity(0.6), blurRadius: 8)] : [],
            ),
          ),
          const SizedBox(width: 12),
          Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
            const Text('Monitoring Status', style: TextStyle(fontWeight: FontWeight.bold, fontSize: 16)),
            Text(status, style: TextStyle(color: color, fontWeight: FontWeight.w500)),
          ])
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
    final gyro  = reading['gyro']  as Map? ?? {};
    return Card(
      shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(16)),
      child: Padding(
        padding: const EdgeInsets.all(16),
        child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
          const Text('Sensor Data', style: TextStyle(fontWeight: FontWeight.bold, fontSize: 16)),
          const Divider(),
          Row(mainAxisAlignment: MainAxisAlignment.spaceBetween, children: [
            _SensorValue('Accel X', accel['x']?.toStringAsFixed(2) ?? '--'),
            _SensorValue('Accel Y', accel['y']?.toStringAsFixed(2) ?? '--'),
            _SensorValue('Accel Z', accel['z']?.toStringAsFixed(2) ?? '--'),
          ]),
          const SizedBox(height: 8),
          Row(mainAxisAlignment: MainAxisAlignment.spaceBetween, children: [
            _SensorValue('Gyro X', gyro['x']?.toStringAsFixed(2) ?? '--'),
            _SensorValue('Gyro Y', gyro['y']?.toStringAsFixed(2) ?? '--'),
            _SensorValue('Gyro Z', gyro['z']?.toStringAsFixed(2) ?? '--'),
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
            Text('Lat: ${(gps['lat'] as double?)?.toStringAsFixed(5) ?? '--'}'),
            Text('Lng: ${(gps['lng'] as double?)?.toStringAsFixed(5) ?? '--'}'),
          ])
        ]),
      ),
    );
  }
}
