// ============================================================
// SafeNode — Runtime Configuration
// Override via --dart-define=API_BASE_URL=http://10.0.2.2:5000/api
// ============================================================

class AppConfig {
  static const String apiBaseUrl = String.fromEnvironment(
    'API_BASE_URL',
    defaultValue: 'http://10.0.2.2:5000/api',
  );

  static String get socketBaseUrl {
    final trimmed = apiBaseUrl.endsWith('/')
        ? apiBaseUrl.substring(0, apiBaseUrl.length - 1)
        : apiBaseUrl;
    if (trimmed.endsWith('/api')) {
      return trimmed.substring(0, trimmed.length - 4);
    }
    return trimmed;
  }

  static const Duration defaultTimeout = Duration(seconds: 10);
  static const Duration sensorTimeout = Duration(seconds: 5);
}
