import 'dart:math' as math;

import 'package:flutter/foundation.dart';
import 'package:flutter/painting.dart';

/// One open window on the desktop. [id] is the id of what it shows (a tool or an app).
class DesktopWindow {
  DesktopWindow({required this.id, required this.rect, this.minimized = false, this.maximized = false});

  final String id;

  /// Where the window sits when it is not maximized.
  Rect rect;
  bool minimized;
  bool maximized;

  Map<String, dynamic> toJson() => {
    'id': id,
    'x': rect.left.round(),
    'y': rect.top.round(),
    'w': rect.width.round(),
    'h': rect.height.round(),
    if (minimized) 'minimized': true,
    if (maximized) 'maximized': true,
  };

  static DesktopWindow? fromJson(Object? json) {
    if (json is! Map) return null;
    final id = json['id'];
    final x = json['x'], y = json['y'], w = json['w'], h = json['h'];
    if (id is! String || x is! num || y is! num || w is! num || h is! num) return null;
    return DesktopWindow(
      id: id,
      rect: Rect.fromLTWH(x.toDouble(), y.toDouble(), w.toDouble(), h.toDouble()),
      minimized: json['minimized'] == true,
      maximized: json['maximized'] == true,
    );
  }
}

/// Which edges a resize handle moves.
class ResizeEdges {
  const ResizeEdges({this.left = false, this.top = false, this.right = false, this.bottom = false});

  final bool left, top, right, bottom;
}

/// The open windows, their order (last is in front) and which one has focus.
///
/// Windows always keep their title bar on screen, so none can be lost.
class WindowManager extends ChangeNotifier {
  WindowManager({this.minSize = const Size(360, 240)});

  /// The smallest a window can be made.
  final Size minSize;

  final List<DesktopWindow> _windows = [];

  /// Back to front.
  List<DesktopWindow> get windows => List.unmodifiable(_windows);

  /// In the order they were opened, for the taskbar (which should not reshuffle on focus).
  final List<String> _openOrder = [];
  List<DesktopWindow> get taskbarOrder => [for (final id in _openOrder) _find(id)].whereType<DesktopWindow>().toList();

  /// The space windows live in (the desktop minus the taskbar).
  Size _area = const Size(1280, 720);
  Size get area => _area;

  /// How much of a window's title bar must stay on screen.
  static const _keepVisible = 120.0;
  static const _titleBarHeight = 44.0;

  DesktopWindow? _find(String id) {
    for (final w in _windows) {
      if (w.id == id) return w;
    }
    return null;
  }

  bool isOpen(String id) => _find(id) != null;

  /// The window in front that is not minimized.
  String? get focusedId {
    for (final w in _windows.reversed) {
      if (!w.minimized) return w.id;
    }
    return null;
  }

  void setArea(Size area) {
    if (area == _area || area.isEmpty) return;
    _area = area;
    for (final w in _windows) {
      w.rect = _clamp(w.rect);
    }
    notifyListeners();
  }

  /// The rectangle a window is drawn in: the whole area when maximized.
  Rect frameOf(DesktopWindow w) => w.maximized ? Offset.zero & _area : w.rect;

  /// Opens [id], or brings it to the front if it is already open.
  void open(String id, {Size size = const Size(960, 640)}) {
    final existing = _find(id);
    if (existing != null) {
      existing.minimized = false;
      _raise(existing);
      notifyListeners();
      return;
    }
    final w = math.min(size.width, _area.width * 0.92);
    final h = math.min(size.height, _area.height * 0.92);
    // Cascade from the top left, starting over when the next one would not fit.
    final step = 32.0 * (_windows.length % 8);
    var left = (_area.width - w) / 2 - 120 + step;
    var top = 24 + step;
    if (left + w > _area.width) left = math.max(0.0, _area.width - w);
    if (top + h > _area.height) top = math.max(0.0, _area.height - h);
    _windows.add(DesktopWindow(id: id, rect: _clamp(Rect.fromLTWH(math.max(0.0, left), top, w, h))));
    _openOrder.add(id);
    notifyListeners();
  }

  void focus(String id) {
    final w = _find(id);
    if (w == null || (_windows.last == w && !w.minimized)) return;
    w.minimized = false;
    _raise(w);
    notifyListeners();
  }

  /// A taskbar button: show it, bring it forward, or tuck it away if it already is in front.
  void toggleFromTaskbar(String id) {
    final w = _find(id);
    if (w == null) return;
    if (!w.minimized && focusedId == id) {
      w.minimized = true;
    } else {
      w.minimized = false;
      _raise(w);
    }
    notifyListeners();
  }

  void minimize(String id) {
    final w = _find(id);
    if (w == null) return;
    w.minimized = true;
    notifyListeners();
  }

  void toggleMaximize(String id) {
    final w = _find(id);
    if (w == null) return;
    w.maximized = !w.maximized;
    _raise(w);
    notifyListeners();
  }

  void close(String id) {
    _windows.removeWhere((w) => w.id == id);
    _openOrder.remove(id);
    notifyListeners();
  }

  /// Dragging the title bar. Dragging a maximized window puts it back to its size under the pointer.
  void move(String id, Offset delta, {Offset? pointer}) {
    final w = _find(id);
    if (w == null) return;
    if (w.maximized) {
      w.maximized = false;
      if (pointer != null) {
        // Keep the same share of the title bar under the pointer.
        final share = (pointer.dx / _area.width).clamp(0.0, 1.0);
        w.rect = Rect.fromLTWH(pointer.dx - w.rect.width * share, 0, w.rect.width, w.rect.height);
      }
    }
    w.rect = _clamp(w.rect.shift(delta));
    notifyListeners();
  }

  void resize(String id, ResizeEdges edges, Offset delta) {
    final w = _find(id);
    if (w == null || w.maximized) return;
    var r = w.rect;
    var left = r.left, top = r.top, right = r.right, bottom = r.bottom;
    if (edges.left) left = math.min(left + delta.dx, right - minSize.width);
    if (edges.right) right = math.max(right + delta.dx, left + minSize.width);
    if (edges.top) top = math.min(math.max(0.0, top + delta.dy), bottom - minSize.height);
    if (edges.bottom) bottom = math.max(bottom + delta.dy, top + minSize.height);
    right = math.min(right, _area.width + r.width);
    bottom = math.min(bottom, _area.height + r.height);
    r = Rect.fromLTRB(left, top, right, bottom);
    w.rect = _clamp(r);
    notifyListeners();
  }

  void _raise(DesktopWindow w) {
    _windows.remove(w);
    _windows.add(w);
  }

  Rect _clamp(Rect r) {
    final width = math.min(math.max(r.width, minSize.width), math.max(minSize.width, _area.width));
    final height = math.min(math.max(r.height, minSize.height), math.max(minSize.height, _area.height));
    final left = r.left.clamp(_keepVisible - width, math.max(0.0, _area.width - _keepVisible)).toDouble();
    final top = r.top.clamp(0.0, math.max(0.0, _area.height - _titleBarHeight)).toDouble();
    return Rect.fromLTWH(left, top, width, height);
  }

  // ---- saving -----------------------------------------------------------------

  /// Front-most last, so the stacking comes back as it was; "slot" keeps the taskbar's order.
  List<Map<String, dynamic>> toJson() => [
    for (final w in _windows) {...w.toJson(), 'slot': _openOrder.indexOf(w.id)},
  ];

  /// Restores saved windows, skipping any whose content no longer exists.
  void restore(Object? json, {required bool Function(String id) exists}) {
    if (json is! List) return;
    _windows.clear();
    _openOrder.clear();
    final slots = <String, int>{};
    for (final item in json) {
      final w = DesktopWindow.fromJson(item);
      if (w == null || !exists(w.id) || _find(w.id) != null) continue;
      w.rect = _clamp(w.rect);
      _windows.add(w);
      final slot = (item as Map)['slot'];
      slots[w.id] = slot is int ? slot : 1 << 20;
    }
    _openOrder.addAll(_windows.map((w) => w.id).toList()..sort((a, b) => slots[a]!.compareTo(slots[b]!)));
    notifyListeners();
  }
}
