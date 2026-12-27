// ============================================================
// SafeNode — Backend REST API Service
// Implements all verified SafeNode V2 HTTP endpoints.
// ============================================================

import 'dart:async';
import 'dart:convert';
import 'dart:io';
import 'package:http/http.dart' as http;
import '../config/app_config.dart';

class ApiException implements Exception {
  final int? statusCode;
  final String message;
  final bool isNetworkError;

  const ApiException(
    this.message, {
    this.statusCode,
    this.isNetworkError = false,
  });

  bool get isUnauthorized => statusCode == 401;
  bool get isForbidden => statusCode == 403;
  bool get isConflict => statusCode == 409;

  @override
  String toString() =>
      statusCode != null ? 'ApiException($statusCode): $message' : 'ApiException: $message';
}

typedef TokenProvider = Future<String?> Function();
typedef UnauthorizedCallback = Future<void> Function();

class ApiService {
  final String baseUrl;
  final http.Client _client;
  final TokenProvider? _tokenProvider;
  final UnauthorizedCallback? _onUnauthorized;

  ApiService({
    String? baseUrl,
    http.Client? client,
    TokenProvider? tokenProvider,
    UnauthorizedCallback? onUnauthorized,
  })  : baseUrl = _normalizeBase(baseUrl ?? AppConfig.apiBaseUrl),
        _client = client ?? http.Client(),
        _tokenProvider = tokenProvider,
        _onUnauthorized = onUnauthorized;

  static String _normalizeBase(String url) =>
      url.endsWith('/') ? url.substring(0, url.length - 1) : url;

  Future<Map<String, String>> _headers({bool auth = true}) async {
    final headers = <String, String>{'Content-Type': 'application/json'};
    final tokenProvider = _tokenProvider;
    if (auth && tokenProvider != null) {
      final token = await tokenProvider();
      if (token != null && token.isNotEmpty) {
        headers['Authorization'] = 'Bearer $token';
      }
    }
    return headers;
  }

  Future<dynamic> _request(
    String method,
    String path, {
    Map<String, dynamic>? body,
    bool auth = true,
    Duration timeout = AppConfig.defaultTimeout,
  }) async {
    final uri = Uri.parse('$baseUrl$path');
    final headers = await _headers(auth: auth);
    http.Response response;

    try {
      switch (method) {
        case 'GET':
          response = await _client.get(uri, headers: headers).timeout(timeout);
          break;
        case 'POST':
          response = await _client
              .post(uri, headers: headers, body: jsonEncode(body ?? {}))
              .timeout(timeout);
          break;
        case 'PUT':
          response = await _client
              .put(uri, headers: headers, body: jsonEncode(body ?? {}))
              .timeout(timeout);
          break;
        case 'PATCH':
          response = await _client
              .patch(uri, headers: headers, body: jsonEncode(body ?? {}))
              .timeout(timeout);
          break;
        case 'DELETE':
          response = await _client.delete(uri, headers: headers).timeout(timeout);
          break;
        default:
          throw ApiException('Unsupported HTTP method: $method');
      }
    } on TimeoutException {
      throw const ApiException('Request timed out', isNetworkError: true);
    } on SocketException catch (e) {
      throw ApiException('Network unreachable: ${e.message}', isNetworkError: true);
    } on http.ClientException catch (e) {
      throw ApiException('Network error: ${e.message}', isNetworkError: true);
    }

    dynamic decoded;
    if (response.body.isNotEmpty) {
      try {
        decoded = jsonDecode(response.body);
      } catch (_) {
        decoded = {'error': response.body};
      }
    }

    final onUnauthorized = _onUnauthorized;
    if (response.statusCode == 401 && auth && onUnauthorized != null) {
      await onUnauthorized();
    }

    if (response.statusCode >= 200 && response.statusCode < 300) {
      return decoded;
    }

    final errorMessage = (decoded is Map && decoded['error'] != null)
        ? decoded['error'].toString()
        : 'HTTP ${response.statusCode}';
    throw ApiException(errorMessage, statusCode: response.statusCode);
  }

  // ── Authentication ──────────────────────────────────────────

  Future<Map<String, dynamic>> loginWorker({
    required String email,
    required String password,
  }) async {
    final res = await _request(
      'POST',
      '/auth/worker/login',
      body: {'email': email, 'password': password},
      auth: false,
    );
    return Map<String, dynamic>.from(res as Map);
  }

  Future<Map<String, dynamic>> registerWorker({
    required String name,
    required String employeeId,
    required String email,
    required String phone,
    required String password,
    required String site,
    String? supervisorId,
  }) async {
    final payload = <String, dynamic>{
      'name': name,
      'employeeId': employeeId,
      'email': email,
      'phone': phone,
      'password': password,
      'site': site,
    };
    if (supervisorId != null && supervisorId.trim().isNotEmpty) {
      payload['supervisorId'] = supervisorId.trim();
    }
    final res = await _request('POST', '/auth/worker/register', body: payload, auth: false);
    return Map<String, dynamic>.from(res as Map);
  }

  Future<Map<String, dynamic>> loginSupervisor({
    required String email,
    required String password,
  }) async {
    final res = await _request(
      'POST',
      '/auth/supervisor/login',
      body: {'email': email, 'password': password},
      auth: false,
    );
    return Map<String, dynamic>.from(res as Map);
  }

  Future<Map<String, dynamic>> registerSupervisor({
    required String name,
    required String email,
    required String phone,
    required String password,
    required String site,
  }) async {
    final res = await _request(
      'POST',
      '/auth/supervisor/register',
      body: {
        'name': name,
        'email': email,
        'phone': phone,
        'password': password,
        'site': site,
      },
      auth: false,
    );
    return Map<String, dynamic>.from(res as Map);
  }

  // ── Worker & Supervisor Profiles / Linking ──────────────────

  Future<Map<String, dynamic>> getWorkerProfile() async {
    final res = await _request('GET', '/workers/me');
    return Map<String, dynamic>.from(res as Map);
  }

  Future<Map<String, dynamic>> getSupervisorProfile() async {
    final res = await _request('GET', '/supervisors/me');
    return Map<String, dynamic>.from(res as Map);
  }

  Future<void> updateWorkerFcmToken(String token) async {
    await _request('PUT', '/workers/fcm-token', body: {'token': token});
  }

  Future<void> updateSupervisorFcmToken(String token) async {
    await _request('PUT', '/supervisors/fcm-token', body: {'token': token});
  }

  Future<Map<String, dynamic>> requestSupervisorLink(String supervisorId) async {
    final res = await _request(
      'POST',
      '/workers/link-request',
      body: {'supervisorId': supervisorId},
    );
    return Map<String, dynamic>.from(res as Map);
  }

  Future<List<Map<String, dynamic>>> getAssignedWorkers() async {
    final res = await _request('GET', '/workers');
    return (res as List).map((e) => Map<String, dynamic>.from(e as Map)).toList();
  }

  Future<Map<String, dynamic>> approveWorkerLink(String workerId) async {
    final res = await _request('PATCH', '/supervisors/workers/$workerId/approve-link');
    return Map<String, dynamic>.from(res as Map);
  }

  Future<Map<String, dynamic>> unlinkWorker(String workerId) async {
    final res = await _request('DELETE', '/supervisors/workers/$workerId');
    return Map<String, dynamic>.from(res as Map);
  }

  // ── Sensors ─────────────────────────────────────────────────

  Future<Map<String, dynamic>> postSensorData(Map<String, dynamic> data) async {
    final res = await _request(
      'POST',
      '/sensors/data',
      body: data,
      timeout: AppConfig.sensorTimeout,
    );
    return Map<String, dynamic>.from(res as Map);
  }

  Future<Map<String, dynamic>> postSensorBatch(
    List<Map<String, dynamic>> readings,
  ) async {
    final res = await _request(
      'POST',
      '/sensors/batch',
      body: {'readings': readings},
    );
    return Map<String, dynamic>.from(res as Map);
  }

  Future<List<Map<String, dynamic>>> getSensorHistory(
    String workerId, {
    int limit = 50,
    String? before,
  }) async {
    final query = <String>['limit=$limit'];
    if (before != null && before.isNotEmpty) {
      query.add('before=${Uri.encodeQueryComponent(before)}');
    }
    final res = await _request('GET', '/sensors/history/$workerId?${query.join('&')}');
    return (res as List).map((e) => Map<String, dynamic>.from(e as Map)).toList();
  }

  // ── Alerts & Offline Synchronization ──────────────────────────

  Future<Map<String, dynamic>> postSOS({
    Map<String, dynamic>? gps,
    String? eventId,
  }) async {
    final body = <String, dynamic>{};
    if (gps != null) body['gps'] = gps;
    if (eventId != null && eventId.isNotEmpty) body['eventId'] = eventId;
    final res = await _request(
      'POST',
      '/alerts/sos',
      body: body,
      timeout: AppConfig.sensorTimeout,
    );
    return Map<String, dynamic>.from(res as Map);
  }

  Future<List<Map<String, dynamic>>> getAlerts({
    String? status,
    int limit = 50,
  }) async {
    final query = <String>['limit=$limit'];
    if (status != null && status.isNotEmpty && status != 'ALL') {
      query.add('status=${Uri.encodeQueryComponent(status)}');
    }
    final res = await _request('GET', '/alerts?${query.join('&')}');
    return (res as List).map((e) => Map<String, dynamic>.from(e as Map)).toList();
  }

  Future<Map<String, dynamic>> syncAlerts({
    String? since,
    String? afterId,
    int limit = 100,
  }) async {
    final query = <String>['limit=$limit'];
    if (since != null && since.isNotEmpty) {
      query.add('since=${Uri.encodeQueryComponent(since)}');
    }
    if (afterId != null && afterId.isNotEmpty) {
      query.add('afterId=${Uri.encodeQueryComponent(afterId)}');
    }
    final res = await _request('GET', '/alerts/sync?${query.join('&')}');
    return Map<String, dynamic>.from(res as Map);
  }

  Future<Map<String, dynamic>> acknowledgeAlert(String alertId) async {
    final res = await _request('PATCH', '/alerts/$alertId/acknowledge');
    return Map<String, dynamic>.from(res as Map);
  }

  Future<Map<String, dynamic>> markAlertViewed(String alertId) async {
    final res = await _request('PATCH', '/alerts/$alertId/view');
    return Map<String, dynamic>.from(res as Map);
  }

  Future<Map<String, dynamic>> resolveAlert(
    String alertId, {
    String? notes,
  }) async {
    final body = <String, dynamic>{};
    if (notes != null && notes.trim().isNotEmpty) body['notes'] = notes.trim();
    final res = await _request('PATCH', '/alerts/$alertId/resolve', body: body);
    return Map<String, dynamic>.from(res as Map);
  }

  Future<Map<String, dynamic>> cancelAlert(
    String alertId, {
    String? reason,
  }) async {
    final body = <String, dynamic>{};
    if (reason != null && reason.trim().isNotEmpty) body['reason'] = reason.trim();
    final res = await _request('PATCH', '/alerts/$alertId/cancel', body: body);
    return Map<String, dynamic>.from(res as Map);
  }

  void dispose() {
    _client.close();
  }
}
