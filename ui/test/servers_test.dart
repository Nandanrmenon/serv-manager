import 'package:flutter_test/flutter_test.dart';
import 'package:hornbillos_ui/connect/servers.dart';

void main() {
  test('typed addresses become the server base address', () {
    expect(parseServerAddress('nas'), Uri.parse('http://nas/'));
    expect(parseServerAddress(' hornbill.local '), Uri.parse('http://hornbill.local/'));
    expect(parseServerAddress('192.168.1.20:8080'), Uri.parse('http://192.168.1.20:8080/'));
    expect(parseServerAddress('https://nas.example/some/page?x=1'), Uri.parse('https://nas.example/'));
    expect(parseServerAddress('http://nas:80/'), Uri.parse('http://nas/'));
  });

  test('things that are not addresses are refused', () {
    expect(parseServerAddress(''), isNull);
    expect(parseServerAddress('   '), isNull);
    expect(parseServerAddress('ftp://nas'), isNull);
    expect(parseServerAddress('http://'), isNull);
  });
}
