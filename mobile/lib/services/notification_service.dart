// ============================================================
// SafeNode — Push & Local Notification Service
// Gracefully handles missing Firebase config on local/test builds.
// ============================================================

import 'dart:async';
import 'package:firebase_core/firebase_core.dart';
import 'package:firebase_messaging/firebase_messaging.dart';
import 'package:flutter_local_notifications/flutter_local_notifications.dart';
import 'api_service.dart';

abstract class PushAdapter {
  Future<bool> requestPermission();
  Future<String?> getToken();
  Stream<String> get onTokenRefresh;
  Stream<Map<String, dynamic>> get onForegroundMessage;
  Stream<Map<String, dynamic>> get onMessageOpenedApp;
}

class FirebasePushAdapter implements PushAdapter {
  final FirebaseMessaging _messaging;

  FirebasePushAdapter([FirebaseMessaging? messaging])
      : _messaging = messaging ?? FirebaseMessaging.instance;

  @override
  Future<bool> requestPermission() async {
    final settings = await _messaging.requestPermission(
      alert: true,
      badge: true,
      sound: true,
    );
    return settings.authorizationStatus == AuthorizationStatus.authorized ||
        settings.authorizationStatus == AuthorizationStatus.provisional;
  }

  @override
  Future<String?> getToken() => _messaging.getToken();

  @override
  Stream<String> get onTokenRefresh => _messaging.onTokenRefresh;

  @override
  Stream<Map<String, dynamic>> get onForegroundMessage =>
      FirebaseMessaging.onMessage.map((m) => {
            'title': m.notification?.title ?? 'SafeNode Alert',
            'body': m.notification?.body ?? '',
            'data': m.data,
          });

  @override
  Stream<Map<String, dynamic>> get onMessageOpenedApp =>
      FirebaseMessaging.onMessageOpenedApp.map((m) => m.data);
}

class NotificationService {
  static final FlutterLocalNotificationsPlugin _localNotifications =
      FlutterLocalNotificationsPlugin();

  StreamSubscription<String>? _refreshSub;
  StreamSubscription<Map<String, dynamic>>? _fgSub;
  StreamSubscription<Map<String, dynamic>>? _openSub;

  String? _lastError;
  String? get lastError => _lastError;

  static Future<void> initializeLocalNotifications() async {
    const androidInit = AndroidInitializationSettings('@mipmap/ic_launcher');
    await _localNotifications.initialize(
      const InitializationSettings(android: androidInit),
    );
  }

  Future<bool> setupPush({
    required String role,
    required ApiService api,
    PushAdapter? adapter,
    void Function(Map<String, dynamic> data)? onNotificationTap,
  }) async {
    await disposeSubscriptions();
    _lastError = null;

    PushAdapter? resolvedAdapter = adapter;
    if (resolvedAdapter == null) {
      if (Firebase.apps.isEmpty) {
        try {
          await Firebase.initializeApp();
        } catch (_) {
          _lastError = 'Firebase not configured on this device/build';
          return false;
        }
      }
      resolvedAdapter = FirebasePushAdapter();
    }

    try {
      final granted = await resolvedAdapter.requestPermission();
      if (!granted) {
        _lastError = 'Notification permission denied';
        return false;
      }

      final token = await resolvedAdapter.getToken();
      if (token != null && token.isNotEmpty) {
        await _registerToken(role: role, token: token, api: api);
      }

      _refreshSub = resolvedAdapter.onTokenRefresh.listen((newToken) async {
        if (newToken.isNotEmpty) {
          try {
            await _registerToken(role: role, token: newToken, api: api);
          } catch (_) {}
        }
      });

      _fgSub = resolvedAdapter.onForegroundMessage.listen((msg) {
        showLocalAlert(
          title: msg['title']?.toString() ?? 'SafeNode Alert',
          body: msg['body']?.toString() ?? '',
        );
      });

      _openSub = resolvedAdapter.onMessageOpenedApp.listen((data) {
        onNotificationTap?.call(data);
      });

      return true;
    } catch (e) {
      _lastError = e.toString();
      return false;
    }
  }

  Future<void> _registerToken({
    required String role,
    required String token,
    required ApiService api,
  }) async {
    if (role == 'supervisor') {
      await api.updateSupervisorFcmToken(token);
    } else {
      await api.updateWorkerFcmToken(token);
    }
  }

  Future<void> showLocalAlert({
    required String title,
    required String body,
  }) async {
    const details = NotificationDetails(
      android: AndroidNotificationDetails(
        'safenode_alerts',
        'SafeNode Safety Alerts',
        importance: Importance.max,
        priority: Priority.high,
      ),
    );
    await _localNotifications.show(
      DateTime.now().millisecondsSinceEpoch ~/ 1000,
      title,
      body,
      details,
    );
  }

  Future<void> disposeSubscriptions() async {
    await _refreshSub?.cancel();
    _refreshSub = null;
    await _fgSub?.cancel();
    _fgSub = null;
    await _openSub?.cancel();
    _openSub = null;
  }
}
