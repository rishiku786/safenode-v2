// ============================================================
// SafeNode — Auth & Session Service
// Supports Worker and Supervisor accounts with safe token storage.
// ============================================================

import 'dart:convert';
import 'package:shared_preferences/shared_preferences.dart';
import '../config/app_config.dart';
import 'api_service.dart';

class AuthService {
  static const String _tokenKey = 'token';
  static const String _roleKey = 'role';
  static const String _userKey = 'user';
  static const String _legacyWorkerKey = 'worker';

  static String get baseUrl => AppConfig.apiBaseUrl;

  static ApiService createClient({
    String? baseUrl,
    UnauthorizedCallback? onUnauthorized,
  }) {
    return ApiService(
      baseUrl: baseUrl ?? AppConfig.apiBaseUrl,
      tokenProvider: getToken,
      onUnauthorized: onUnauthorized ?? logout,
    );
  }

  static Future<Map<String, dynamic>> login({
    required String email,
    required String password,
    String role = 'worker',
    ApiService? api,
  }) async {
    final client = api ?? createClient();
    try {
      final data = role == 'supervisor'
          ? await client.loginSupervisor(email: email, password: password)
          : await client.loginWorker(email: email, password: password);

      final token = data['token'] as String?;
      final profile = (role == 'supervisor' ? data['supervisor'] : data['worker'])
          as Map<String, dynamic>?;

      if (token != null && profile != null) {
        final prefs = await SharedPreferences.getInstance();
        await prefs.setString(_tokenKey, token);
        await prefs.setString(_roleKey, role);
        await prefs.setString(_userKey, jsonEncode(profile));
        if (role == 'worker') {
          await prefs.setString(_legacyWorkerKey, jsonEncode(profile));
        }
        return {'success': true, 'role': role, 'user': profile, 'worker': profile};
      }
      return {'success': false, 'error': 'Invalid login response'};
    } on ApiException catch (e) {
      return {'success': false, 'error': e.message};
    } catch (e) {
      return {'success': false, 'error': 'Unexpected error: $e'};
    }
  }

  static Future<Map<String, dynamic>> register({
    required String role,
    required String name,
    required String email,
    required String phone,
    required String password,
    required String site,
    String? employeeId,
    String? supervisorId,
    ApiService? api,
  }) async {
    final client = api ?? createClient();
    try {
      final created = role == 'supervisor'
          ? await client.registerSupervisor(
              name: name,
              email: email,
              phone: phone,
              password: password,
              site: site,
            )
          : await client.registerWorker(
              name: name,
              employeeId: employeeId ?? '',
              email: email,
              phone: phone,
              password: password,
              site: site,
              supervisorId: supervisorId,
            );
      return {'success': true, 'user': created};
    } on ApiException catch (e) {
      return {'success': false, 'error': e.message};
    } catch (e) {
      return {'success': false, 'error': 'Unexpected error: $e'};
    }
  }

  static Future<String?> getToken() async {
    final prefs = await SharedPreferences.getInstance();
    return prefs.getString(_tokenKey);
  }

  static Future<String> getRole() async {
    final prefs = await SharedPreferences.getInstance();
    return prefs.getString(_roleKey) ?? 'worker';
  }

  static Future<Map<String, dynamic>?> getCurrentUser() async {
    final prefs = await SharedPreferences.getInstance();
    final raw = prefs.getString(_userKey) ?? prefs.getString(_legacyWorkerKey);
    if (raw == null || raw.isEmpty) return null;
    try {
      return Map<String, dynamic>.from(jsonDecode(raw) as Map);
    } catch (_) {
      return null;
    }
  }

  static Future<String?> getCurrentUserId() async {
    final user = await getCurrentUser();
    final id = user?['id'] ?? user?['_id'];
    return id?.toString();
  }

  static Future<void> logout() async {
    final prefs = await SharedPreferences.getInstance();
    await prefs.remove(_tokenKey);
    await prefs.remove(_roleKey);
    await prefs.remove(_userKey);
    await prefs.remove(_legacyWorkerKey);
  }
}
