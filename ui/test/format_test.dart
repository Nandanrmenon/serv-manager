import 'package:flutter_test/flutter_test.dart';
import 'package:hornbillos_ui/util/format.dart';

void main() {
  test('storage uses decimal units like drive labels', () {
    expect(formatBytes(4000787030016), '4 TB');
    expect(formatBytes(250059350016), '250 GB');
    expect(formatBytes(1370000000000), '1.4 TB');
    expect(formatBytes(512), '512 B');
  });

  test('memory uses binary units like RAM labels', () {
    expect(formatMemory(16 * 1024 * 1024 * 1024), '16 GB');
    expect(formatMemory(3.5 * 1024 * 1024 * 1024), '3.5 GB');
  });

  test('network speed is shown in bits per second', () {
    expect(formatBitRate(125000), '1 Mbps');
    expect(formatBitRate(0), '0 bps');
  });

  test('durations read naturally', () {
    expect(formatDuration(59), 'less than a minute');
    expect(formatDuration(3 * 86400 + 5 * 3600), '3 days, 5 hours');
    expect(formatDuration(3600 + 60), '1 hour, 1 minute');
  });
}
