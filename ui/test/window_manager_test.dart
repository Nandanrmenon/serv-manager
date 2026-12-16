import 'package:flutter/painting.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:hornbillos_ui/desktop/window_manager.dart';

WindowManager manager() => WindowManager()..setArea(const Size(1440, 844));

void main() {
  test('opening a window twice brings the first one forward instead', () {
    final m = manager()
      ..open('storage')
      ..open('users')
      ..open('storage');
    expect(m.windows.map((w) => w.id), ['users', 'storage']);
    expect(m.focusedId, 'storage');
  });

  test('the taskbar keeps the order windows were opened in', () {
    final m = manager()
      ..open('a')
      ..open('b')
      ..open('c')
      ..focus('a');
    expect(m.taskbarOrder.map((w) => w.id), ['a', 'b', 'c']);
    expect(m.windows.last.id, 'a');
  });

  test('a taskbar click shows, raises, or minimizes the window in front', () {
    final m = manager()
      ..open('a')
      ..open('b');
    m.toggleFromTaskbar('b'); // already in front: tuck it away
    expect(m.windows.firstWhere((w) => w.id == 'b').minimized, isTrue);
    expect(m.focusedId, 'a');
    m.toggleFromTaskbar('b'); // minimized: show it again
    expect(m.focusedId, 'b');
    m.toggleFromTaskbar('a'); // behind: bring it forward
    expect(m.focusedId, 'a');
  });

  test('windows can never be dragged out of reach', () {
    final m = manager()..open('a', size: const Size(800, 600));
    m.move('a', const Offset(-5000, -5000));
    var r = m.windows.single.rect;
    expect(r.top, 0, reason: 'the title bar stays below the top edge');
    expect(r.right, greaterThanOrEqualTo(100), reason: 'some of it stays on screen');
    m.move('a', const Offset(10000, 10000));
    r = m.windows.single.rect;
    expect(r.left, lessThanOrEqualTo(1440 - 100));
    expect(r.top, lessThanOrEqualTo(844 - 40));
  });

  test('resizing respects the smallest size', () {
    final m = manager()..open('a', size: const Size(800, 600));
    m.resize('a', const ResizeEdges(right: true, bottom: true), const Offset(-2000, -2000));
    final r = m.windows.single.rect;
    expect(r.width, m.minSize.width);
    expect(r.height, m.minSize.height);
  });

  test('maximizing fills the desktop and restoring brings back the old place', () {
    final m = manager()..open('a', size: const Size(800, 600));
    final before = m.windows.single.rect;
    m.toggleMaximize('a');
    expect(m.frameOf(m.windows.single), const Rect.fromLTWH(0, 0, 1440, 844));
    m.toggleMaximize('a');
    expect(m.frameOf(m.windows.single), before);
  });

  test('dragging a maximized window un-maximizes it', () {
    final m = manager()
      ..open('a', size: const Size(800, 600))
      ..toggleMaximize('a');
    m.move('a', const Offset(0, 40), pointer: const Offset(720, 20));
    expect(m.windows.single.maximized, isFalse);
    expect(m.windows.single.rect.width, 800);
  });

  test('the layout comes back after saving, without windows whose content is gone', () {
    final m = manager()
      ..open('storage')
      ..open('app:gone')
      ..open('users')
      ..focus('storage')
      ..minimize('users');
    final saved = m.toJson();

    final restored = manager()..restore(saved, exists: (id) => id != 'app:gone');
    expect(restored.windows.map((w) => w.id), ['users', 'storage']);
    expect(restored.taskbarOrder.map((w) => w.id), ['storage', 'users']);
    expect(restored.windows.first.minimized, isTrue);
    expect(restored.windows.last.rect, m.windows.last.rect);
  });

  test('a damaged saved layout is ignored, not fatal', () {
    final m = manager()..restore([42, 'x', {'id': 'storage'}, null], exists: (_) => true);
    expect(m.windows, isEmpty);
  });

  test('shrinking the browser pulls windows back into view', () {
    final m = manager()..open('a', size: const Size(800, 600));
    m.move('a', const Offset(500, 200));
    m.setArea(const Size(1000, 600));
    final r = m.windows.single.rect;
    expect(r.left, lessThanOrEqualTo(1000 - 100));
    expect(r.top, lessThanOrEqualTo(600 - 40));
  });
}
