// ============================================================
// SafeNode — Auth Service
// ============================================================

import 'dart:convert';
import 'package:http/http.dart' as http;
import 'package:shared_preferences/shared_preferences.dart';

class AuthService {
  static const String BASE_URL = 'https://safenode-api.onrender.com/api';
  // ↑ Replace with your deployed backend URL

  static Future<Map<String, dynamic>> login({
    required String email,
    required String password,
  }) async {
    try {
      final response = await http.post(
        Uri.parse('$BASE_URL/auth/worker/login'),
        headers: {'Content-Type': 'application/json'},
        body: jsonEncode({'email': email, 'password': password}),
      ).timeout(const Duration(seconds: 10));

      final data = jsonDecode(response.body);

      if (response.statusCode == 200 && data['token'] != null) {
        final prefs = await SharedPreferences.getInstance();
        await prefs.setString('token',  data['token']);
        await prefs.setString('worker', jsonEncode(data['worker']));
        return {'success': true, 'worker': data['worker']};
      }

      return {'success': false, 'error': data['error'] ?? 'Login failed'};
    } catch (e) {
      return {'success': false, 'error': 'Network error: $e'};
    }
  }

  static Future<String?> getToken() async {
    final prefs = await SharedPreferences.getInstance();
    return prefs.getString('token');
  }

  static Future<void> logout() async {
    final prefs = await SharedPreferences.getInstance();
    await prefs.remove('token');
    await prefs.remove('worker');
  }
}

// ============================================================
// SafeNode — API Service
// ============================================================

class ApiService {
  static const String BASE_URL = 'https://safenode-api.onrender.com/api';

  static Future<Map<String, dynamic>> postSensorData(
      Map<String, dynamic> data) async {
    final token = await AuthService.getToken();
    final response = await http.post(
      Uri.parse('$BASE_URL/sensors/data'),
      headers: {
        'Content-Type': 'application/json',
        'Authorization': 'Bearer $token',
      },
      body: jsonEncode(data),
    ).timeout(const Duration(seconds: 5));

    return jsonDecode(response.body);
  }

  static Future<void> postSOS(Map<String, dynamic>? gps) async {
    final token = await AuthService.getToken();
    await http.post(
      Uri.parse('$BASE_URL/alerts/sos'),
      headers: {
        'Content-Type': 'application/json',
        'Authorization': 'Bearer $token',
      },
      body: jsonEncode({'gps': gps}),
    ).timeout(const Duration(seconds: 5));
  }
}
