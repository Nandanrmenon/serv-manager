import 'package:flutter_test/flutter_test.dart';
import 'package:hornbillos_ui/platform/browsers.dart';

void main() {
  test('Chrome and Edge get the desktop; Firefox, Zen and Safari do not', () {
    const chrome =
        'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36';
    const edge =
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36 Edg/143.0.0.0';
    const firefox = 'Mozilla/5.0 (X11; Linux x86_64; rv:146.0) Gecko/20100101 Firefox/146.0';
    const zen = 'Mozilla/5.0 (X11; Linux x86_64; rv:146.0) Gecko/20100101 Firefox/146.0 Zen/1.17';
    const safari =
        'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/19.0 Safari/605.1.15';
    expect(isChromium(chrome), isTrue);
    expect(isChromium(edge), isTrue);
    expect(isChromium(firefox), isFalse);
    expect(isChromium(zen), isFalse);
    expect(isChromium(safari), isFalse);
  });
}
