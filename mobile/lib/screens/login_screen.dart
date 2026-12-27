// ============================================================
// SafeNode — Login & Registration Screen (Worker & Supervisor)
// ============================================================

import 'package:flutter/material.dart';
import '../services/api_service.dart';
import '../services/auth_service.dart';
import 'dashboard_screen.dart';
import 'supervisor_dashboard_screen.dart';

class LoginScreen extends StatefulWidget {
  final ApiService? apiService;
  const LoginScreen({super.key, this.apiService});

  @override
  State<LoginScreen> createState() => _LoginScreenState();
}

class _LoginScreenState extends State<LoginScreen> {
  final _formKey = GlobalKey<FormState>();
  final _nameCtrl = TextEditingController();
  final _employeeIdCtrl = TextEditingController();
  final _phoneCtrl = TextEditingController();
  final _siteCtrl = TextEditingController();
  final _supervisorIdCtrl = TextEditingController();
  final _emailCtrl = TextEditingController();
  final _passCtrl = TextEditingController();

  String _role = 'worker';
  bool _isRegister = false;
  bool _loading = false;
  String? _error;
  String? _info;

  @override
  void dispose() {
    _nameCtrl.dispose();
    _employeeIdCtrl.dispose();
    _phoneCtrl.dispose();
    _siteCtrl.dispose();
    _supervisorIdCtrl.dispose();
    _emailCtrl.dispose();
    _passCtrl.dispose();
    super.dispose();
  }

  Future<void> _submit() async {
    if (!(_formKey.currentState?.validate() ?? false)) return;

    setState(() {
      _loading = true;
      _error = null;
      _info = null;
    });

    if (_isRegister) {
      final reg = await AuthService.register(
        role: _role,
        name: _nameCtrl.text.trim(),
        employeeId: _employeeIdCtrl.text.trim(),
        email: _emailCtrl.text.trim(),
        phone: _phoneCtrl.text.trim(),
        password: _passCtrl.text,
        site: _siteCtrl.text.trim(),
        supervisorId: _supervisorIdCtrl.text.trim().isEmpty
            ? null
            : _supervisorIdCtrl.text.trim(),
        api: widget.apiService,
      );
      if (!mounted) return;
      if (reg['success'] != true) {
        setState(() {
          _loading = false;
          _error = reg['error']?.toString() ?? 'Registration failed';
        });
        return;
      }
      setState(() {
        _isRegister = false;
        _loading = false;
        _info = 'Account created. Please log in.';
      });
      return;
    }

    final result = await AuthService.login(
      email: _emailCtrl.text.trim(),
      password: _passCtrl.text,
      role: _role,
      api: widget.apiService,
    );

    if (!mounted) return;
    setState(() => _loading = false);

    if (result['success'] == true) {
      final target = _role == 'supervisor'
          ? const SupervisorDashboardScreen()
          : const DashboardScreen();
      Navigator.pushReplacement(
        context,
        MaterialPageRoute(builder: (_) => target),
      );
    } else {
      setState(() => _error = result['error']?.toString() ?? 'Login failed');
    }
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      backgroundColor: const Color(0xFF1565C0),
      body: SafeArea(
        child: Center(
          child: SingleChildScrollView(
            padding: const EdgeInsets.all(24),
            child: Column(
              mainAxisAlignment: MainAxisAlignment.center,
              children: [
                Container(
                  width: 84,
                  height: 84,
                  decoration: BoxDecoration(
                    color: Colors.white,
                    borderRadius: BorderRadius.circular(20),
                  ),
                  child: const Icon(Icons.shield, size: 52, color: Color(0xFF1565C0)),
                ),
                const SizedBox(height: 16),
                const Text(
                  'SafeNode',
                  style: TextStyle(
                    color: Colors.white,
                    fontSize: 30,
                    fontWeight: FontWeight.bold,
                  ),
                ),
                const Text(
                  'Smart Worker Safety Monitoring',
                  style: TextStyle(color: Colors.white70, fontSize: 15),
                ),
                const SizedBox(height: 24),
                Card(
                  shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(16)),
                  child: Padding(
                    padding: const EdgeInsets.all(20),
                    child: Form(
                      key: _formKey,
                      child: Column(
                        children: [
                          SegmentedButton<String>(
                            segments: const [
                              ButtonSegment(value: 'worker', label: Text('Worker')),
                              ButtonSegment(value: 'supervisor', label: Text('Supervisor')),
                            ],
                            selected: {_role},
                            onSelectionChanged: (next) {
                              setState(() {
                                _role = next.first;
                                _error = null;
                              });
                            },
                          ),
                          const SizedBox(height: 16),
                          if (_isRegister) ...[
                            TextFormField(
                              controller: _nameCtrl,
                              decoration: const InputDecoration(
                                labelText: 'Full Name',
                                prefixIcon: Icon(Icons.person),
                                border: OutlineInputBorder(),
                              ),
                              validator: (v) =>
                                  (v == null || v.trim().isEmpty) ? 'Name required' : null,
                            ),
                            const SizedBox(height: 12),
                            if (_role == 'worker') ...[
                              TextFormField(
                                controller: _employeeIdCtrl,
                                decoration: const InputDecoration(
                                  labelText: 'Employee ID',
                                  prefixIcon: Icon(Icons.badge),
                                  border: OutlineInputBorder(),
                                ),
                                validator: (v) => (v == null || v.trim().isEmpty)
                                    ? 'Employee ID required'
                                    : null,
                              ),
                              const SizedBox(height: 12),
                            ],
                            TextFormField(
                              controller: _phoneCtrl,
                              keyboardType: TextInputType.phone,
                              decoration: const InputDecoration(
                                labelText: 'Phone',
                                prefixIcon: Icon(Icons.phone),
                                border: OutlineInputBorder(),
                              ),
                              validator: (v) =>
                                  (v == null || v.trim().isEmpty) ? 'Phone required' : null,
                            ),
                            const SizedBox(height: 12),
                            TextFormField(
                              controller: _siteCtrl,
                              decoration: const InputDecoration(
                                labelText: 'Work Site',
                                prefixIcon: Icon(Icons.factory),
                                border: OutlineInputBorder(),
                              ),
                              validator: (v) =>
                                  (v == null || v.trim().isEmpty) ? 'Site required' : null,
                            ),
                            const SizedBox(height: 12),
                            if (_role == 'worker') ...[
                              TextFormField(
                                controller: _supervisorIdCtrl,
                                decoration: const InputDecoration(
                                  labelText: 'Supervisor ID (Optional)',
                                  prefixIcon: Icon(Icons.supervisor_account),
                                  border: OutlineInputBorder(),
                                ),
                              ),
                              const SizedBox(height: 12),
                            ],
                          ],
                          TextFormField(
                            controller: _emailCtrl,
                            keyboardType: TextInputType.emailAddress,
                            decoration: const InputDecoration(
                              labelText: 'Email',
                              prefixIcon: Icon(Icons.email),
                              border: OutlineInputBorder(),
                            ),
                            validator: (v) {
                              if (v == null || v.trim().isEmpty || !v.contains('@')) {
                                return 'Valid email required';
                              }
                              return null;
                            },
                          ),
                          const SizedBox(height: 12),
                          TextFormField(
                            controller: _passCtrl,
                            obscureText: true,
                            decoration: const InputDecoration(
                              labelText: 'Password',
                              prefixIcon: Icon(Icons.lock),
                              border: OutlineInputBorder(),
                            ),
                            validator: (v) =>
                                (v == null || v.isEmpty) ? 'Password required' : null,
                          ),
                          if (_info != null) ...[
                            const SizedBox(height: 12),
                            Text(_info!, style: const TextStyle(color: Colors.green)),
                          ],
                          if (_error != null) ...[
                            const SizedBox(height: 12),
                            Text(_error!, style: const TextStyle(color: Colors.red)),
                          ],
                          const SizedBox(height: 20),
                          SizedBox(
                            width: double.infinity,
                            height: 48,
                            child: ElevatedButton(
                              onPressed: _loading ? null : _submit,
                              style: ElevatedButton.styleFrom(
                                backgroundColor: const Color(0xFF1565C0),
                                foregroundColor: Colors.white,
                                shape: RoundedRectangleBorder(
                                  borderRadius: BorderRadius.circular(10),
                                ),
                              ),
                              child: _loading
                                  ? const SizedBox(
                                      width: 22,
                                      height: 22,
                                      child: CircularProgressIndicator(
                                        color: Colors.white,
                                        strokeWidth: 2,
                                      ),
                                    )
                                  : Text(_isRegister ? 'Create Account' : 'Login'),
                            ),
                          ),
                          const SizedBox(height: 8),
                          TextButton(
                            onPressed: _loading
                                ? null
                                : () {
                                    setState(() {
                                      _isRegister = !_isRegister;
                                      _error = null;
                                      _info = null;
                                    });
                                  },
                            child: Text(_isRegister
                                ? 'Already have an account? Login'
                                : 'New here? Register account'),
                          ),
                        ],
                      ),
                    ),
                  ),
                ),
              ],
            ),
          ),
        ),
      ),
    );
  }
}
