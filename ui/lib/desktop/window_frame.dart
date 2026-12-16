import 'package:hornbill/hornbill.dart';
import 'package:material_symbols_icons/symbols.dart';
import 'package:material_ui/material_ui.dart';

import 'desktop_items.dart';
import 'window_manager.dart';

/// True while a window is being moved or resized. Embedded app pages stop
/// taking the pointer meanwhile, or they would swallow the drag.
final windowDragging = ValueNotifier<bool>(false);

const double kTitleBarHeight = 44;

/// One window: title bar, resize edges and its content, which has its own
/// navigator so its dialogs stay inside it.
class WindowFrame extends StatefulWidget {
  const WindowFrame({
    super.key,
    required this.manager,
    required this.window,
    required this.item,
    required this.focused,
    required this.child,
    this.titleActions = const [],
  });

  final WindowManager manager;
  final DesktopWindow window;
  final DesktopItem item;
  final bool focused;
  final Widget child;

  /// Extra buttons before minimize/maximize/close (an app window's "open in a tab").
  final List<Widget> titleActions;

  @override
  State<WindowFrame> createState() => _WindowFrameState();
}

class _WindowFrameState extends State<WindowFrame> {
  /// The content, kept in a notifier: the window's navigator builds its page once.
  late final _content = ValueNotifier<Widget>(widget.child);

  @override
  void didUpdateWidget(WindowFrame old) {
    super.didUpdateWidget(old);
    if (old.child != widget.child) _content.value = widget.child;
  }

  @override
  void dispose() {
    _content.dispose();
    super.dispose();
  }

  String get _id => widget.window.id;

  void _dragStart(_) {
    windowDragging.value = true;
    widget.manager.focus(_id);
  }

  void _dragEnd([_]) => windowDragging.value = false;

  @override
  Widget build(BuildContext context) {
    final colors = context.hColors;
    final maximized = widget.window.maximized;
    final radius = maximized ? 0.0 : hRadius(context, 12);
    final frame = Container(
      decoration: BoxDecoration(
        color: colors.background,
        borderRadius: BorderRadius.circular(radius),
        border: maximized
            ? null
            : Border.all(
                color: widget.focused ? colors.borderStrong : colors.border,
              ),
        boxShadow: maximized
            ? null
            : [
                BoxShadow(
                  color: colors.shadow.withValues(
                    alpha: widget.focused ? 0.32 : 0.16,
                  ),
                  blurRadius: widget.focused ? 36 : 18,
                  offset: Offset(0, widget.focused ? 14 : 6),
                ),
              ],
      ),
      child: ClipRRect(
        borderRadius: BorderRadius.circular(radius),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            _TitleBar(
              item: widget.item,
              focused: widget.focused,
              maximized: maximized,
              actions: widget.titleActions,
              onMinimize: () => widget.manager.minimize(_id),
              onMaximize: () => widget.manager.toggleMaximize(_id),
              onClose: () => widget.manager.close(_id),
              onDragStart: _dragStart,
              onDragUpdate: (d) =>
                  widget.manager.move(_id, d.delta, pointer: d.localPosition),
              onDragEnd: _dragEnd,
            ),
            Container(height: 1, color: colors.border),
            Expanded(
              child: LayoutBuilder(
                // Screens size themselves from MediaQuery in places: give them the window's size.
                builder: (context, constraints) => MediaQuery(
                  data: MediaQuery.of(context)
                      .copyWith(size: constraints.biggest),
                  child: HeroControllerScope.none(
                    child: Navigator(
                      onGenerateRoute: (_) => PageRouteBuilder<void>(
                        transitionDuration: Duration.zero,
                        pageBuilder: (_, _, _) =>
                            ValueListenableBuilder<Widget>(
                              valueListenable: _content,
                              builder: (_, child, _) => child,
                            ),
                      ),
                    ),
                  ),
                ),
              ),
            ),
          ],
        ),
      ),
    );

    return Listener(
      // Any click inside brings the window forward.
      onPointerDown: (_) => widget.manager.focus(_id),
      child: _OpenAnimation(
        // Always the same wrapper, so maximizing never rebuilds what is inside the window.
        child: _ResizeEdges(
          manager: widget.manager,
          id: _id,
          enabled: !maximized,
          onStart: _dragStart,
          onEnd: _dragEnd,
          child: frame,
        ),
      ),
    );
  }
}

class _TitleBar extends StatelessWidget {
  const _TitleBar({
    required this.item,
    required this.focused,
    required this.maximized,
    required this.actions,
    required this.onMinimize,
    required this.onMaximize,
    required this.onClose,
    required this.onDragStart,
    required this.onDragUpdate,
    required this.onDragEnd,
  });

  final DesktopItem item;
  final bool focused;
  final bool maximized;
  final List<Widget> actions;
  final VoidCallback onMinimize;
  final VoidCallback onMaximize;
  final VoidCallback onClose;
  final GestureDragStartCallback onDragStart;
  final GestureDragUpdateCallback onDragUpdate;
  final VoidCallback onDragEnd;

  @override
  Widget build(BuildContext context) {
    final colors = context.hColors;
    final text = Theme.of(context).textTheme;
    return GestureDetector(
      behavior: HitTestBehavior.opaque,
      onDoubleTap: onMaximize,
      onPanStart: onDragStart,
      // The pointer's position on the desktop, for un-maximizing under it.
      onPanUpdate: onDragUpdate,
      onPanEnd: (_) => onDragEnd(),
      onPanCancel: onDragEnd,
      child: Container(
        height: kTitleBarHeight,
        color: focused ? colors.backgroundSubtle : colors.background,
        padding: const EdgeInsets.only(left: 12, right: 6),
        child: Row(
          spacing: 10,
          children: [
            Opacity(
              opacity: focused ? 1 : 0.6,
              child: ItemIcon(item: item, size: 22),
            ),
            Expanded(
              child: Text(
                item.title,
                overflow: TextOverflow.ellipsis,
                style: text.titleSmall?.copyWith(
                  fontWeight: FontWeight.w600,
                  color: focused ? colors.foreground : colors.mutedForeground,
                ),
              ),
            ),
            ...actions,
            Row(
              spacing: 2,
              children: [
                _CaptionButton(
                  icon: Symbols.remove_rounded,
                  tooltip: 'Minimize',
                  onPressed: onMinimize,
                ),
                _CaptionButton(
                  icon: maximized
                      ? Symbols.close_fullscreen_rounded
                      : Symbols.open_in_full_rounded,
                  tooltip: maximized ? 'Restore' : 'Maximize',
                  onPressed: onMaximize,
                ),
                _CaptionButton(
                  icon: Symbols.close_rounded,
                  tooltip: 'Close',
                  onPressed: onClose,
                  danger: true,
                ),
              ],
            ),
          ],
        ),
      ),
    );
  }
}

class _CaptionButton extends StatelessWidget {
  const _CaptionButton({
    required this.icon,
    required this.tooltip,
    required this.onPressed,
    this.danger = false,
  });

  final IconData icon;
  final String tooltip;
  final VoidCallback onPressed;
  final bool danger;

  @override
  Widget build(BuildContext context) => HButton(
    icon: icon,
    tooltip: tooltip,
    onPressed: onPressed,
    size: HButtonSize.sm,
    variant: .light,
    color: danger ? HButtonColor.danger : HButtonColor.defaultColor,
  );
}

/// Invisible handles around the window's edges and corners.
class _ResizeEdges extends StatelessWidget {
  const _ResizeEdges({
    required this.manager,
    required this.id,
    required this.onStart,
    required this.onEnd,
    required this.child,
    this.enabled = true,
  });

  final WindowManager manager;
  final String id;

  /// Off while maximized.
  final bool enabled;
  final GestureDragStartCallback onStart;
  final VoidCallback onEnd;
  final Widget child;

  static const _edge = 6.0;
  static const _corner = 14.0;

  Widget _handle(ResizeEdges edges, MouseCursor cursor) => MouseRegion(
    cursor: cursor,
    child: GestureDetector(
      behavior: HitTestBehavior.translucent,
      onPanStart: onStart,
      onPanUpdate: (d) => manager.resize(id, edges, d.delta),
      onPanEnd: (_) => onEnd(),
      onPanCancel: onEnd,
    ),
  );

  @override
  Widget build(BuildContext context) {
    return Stack(
      clipBehavior: Clip.none,
      children: [
        Positioned.fill(child: child),
        // Edges sit half outside the frame so they do not cover its content.
        if (enabled) ...[
          Positioned(
            left: _corner,
            right: _corner,
            top: -_edge / 2,
            height: _edge,
            child: _handle(
              const ResizeEdges(top: true),
              SystemMouseCursors.resizeUpDown,
            ),
          ),
          Positioned(
            left: _corner,
            right: _corner,
            bottom: -_edge / 2,
            height: _edge,
            child: _handle(
              const ResizeEdges(bottom: true),
              SystemMouseCursors.resizeUpDown,
            ),
          ),
          Positioned(
            top: _corner,
            bottom: _corner,
            left: -_edge / 2,
            width: _edge,
            child: _handle(
              const ResizeEdges(left: true),
              SystemMouseCursors.resizeLeftRight,
            ),
          ),
          Positioned(
            top: _corner,
            bottom: _corner,
            right: -_edge / 2,
            width: _edge,
            child: _handle(
              const ResizeEdges(right: true),
              SystemMouseCursors.resizeLeftRight,
            ),
          ),
          Positioned(
            left: -_edge / 2,
            top: -_edge / 2,
            width: _corner,
            height: _corner,
            child: _handle(
              const ResizeEdges(left: true, top: true),
              SystemMouseCursors.resizeUpLeftDownRight,
            ),
          ),
          Positioned(
            right: -_edge / 2,
            top: -_edge / 2,
            width: _corner,
            height: _corner,
            child: _handle(
              const ResizeEdges(right: true, top: true),
              SystemMouseCursors.resizeUpRightDownLeft,
            ),
          ),
          Positioned(
            left: -_edge / 2,
            bottom: -_edge / 2,
            width: _corner,
            height: _corner,
            child: _handle(
              const ResizeEdges(left: true, bottom: true),
              SystemMouseCursors.resizeUpRightDownLeft,
            ),
          ),
          Positioned(
            right: -_edge / 2,
            bottom: -_edge / 2,
            width: _corner,
            height: _corner,
            child: _handle(
              const ResizeEdges(right: true, bottom: true),
              SystemMouseCursors.resizeUpLeftDownRight,
            ),
          ),
        ],
      ],
    );
  }
}

/// A window grows into place when it first opens.
class _OpenAnimation extends StatelessWidget {
  const _OpenAnimation({required this.child});

  final Widget child;

  @override
  Widget build(BuildContext context) => TweenAnimationBuilder<double>(
    tween: Tween(begin: 0, end: 1),
    duration: const Duration(milliseconds: 160),
    curve: Curves.easeOutCubic,
    builder: (context, t, child) => Opacity(
      opacity: t,
      child: Transform.scale(scale: 0.96 + 0.04 * t, child: child),
    ),
    child: child,
  );
}
