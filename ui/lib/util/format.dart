/// Human-friendly formatting. Storage uses decimal units (TB, GB), like drive
/// labels do, so a "4 TB" drive shows as 4 TB rather than 3.64 TiB.
String formatBytes(num bytes, {int decimals = 1}) {
  const units = ['B', 'KB', 'MB', 'GB', 'TB', 'PB'];
  var value = bytes.toDouble();
  var unit = 0;
  while (value >= 1000 && unit < units.length - 1) {
    value /= 1000;
    unit++;
  }
  final digits = unit == 0 || value >= 100 ? 0 : decimals;
  return '${_trim(value.toStringAsFixed(digits))} ${units[unit]}';
}

/// Network speed in bits per second, the way internet plans are sold.
String formatBitRate(num bytesPerSecond) {
  const units = ['bps', 'Kbps', 'Mbps', 'Gbps'];
  var value = bytesPerSecond * 8.0;
  var unit = 0;
  while (value >= 1000 && unit < units.length - 1) {
    value /= 1000;
    unit++;
  }
  final digits = unit == 0 || value >= 100 ? 0 : 1;
  return '${_trim(value.toStringAsFixed(digits))} ${units[unit]}';
}

String formatPercent(double fraction) => '${(fraction * 100).round()}%';

/// "3 days, 5 hours", "2 hours, 10 minutes", "4 minutes".
String formatDuration(int seconds) {
  final d = seconds ~/ 86400;
  final h = (seconds % 86400) ~/ 3600;
  final m = (seconds % 3600) ~/ 60;
  String plural(int n, String word) => '$n $word${n == 1 ? '' : 's'}';
  if (d > 0) return '${plural(d, 'day')}, ${plural(h, 'hour')}';
  if (h > 0) return '${plural(h, 'hour')}, ${plural(m, 'minute')}';
  if (m == 0) return 'less than a minute';
  return plural(m, 'minute');
}

String formatClock(DateTime time) {
  final local = time.toLocal();
  String two(int n) => n.toString().padLeft(2, '0');
  return '${two(local.hour)}:${two(local.minute)}:${two(local.second)}';
}

String _trim(String number) =>
    number.contains('.') ? number.replaceFirst(RegExp(r'\.?0+$'), '') : number;

/// Memory in binary units, the way RAM is sold: 16 GiB shows as "16 GB".
String formatMemory(num bytes) {
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  var value = bytes.toDouble();
  var unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit++;
  }
  final digits = unit == 0 || value >= 100 ? 0 : 1;
  return '${_trim(value.toStringAsFixed(digits))} ${units[unit]}';
}

/// "just now", "5 minutes ago", "3 hours ago", "2 days ago".
String formatAgo(DateTime time, {DateTime? now}) {
  final d = (now ?? DateTime.now()).difference(time);
  if (d.inMinutes < 1) return 'just now';
  if (d.inMinutes < 60) return d.inMinutes == 1 ? '1 minute ago' : '${d.inMinutes} minutes ago';
  if (d.inHours < 24) return d.inHours == 1 ? '1 hour ago' : '${d.inHours} hours ago';
  return d.inDays == 1 ? 'yesterday' : '${d.inDays} days ago';
}
