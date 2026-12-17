import 'dart:async';
import 'dart:ui' show ImageFilter;

import 'package:hornbill/hornbill.dart';
import 'package:material_symbols_icons/symbols.dart';
import 'package:material_ui/material_ui.dart';

import '../api/models.dart';
import '../widgets/brand.dart';
import 'desktop_items.dart';
import 'window_manager.dart';

const double kTaskbarHeight = 56;

/// The bar along the bottom, in two floating halves: the launcher and a button
/// per open window on the left, the tray on the right.
class Taskbar extends StatelessWidget {
  const Taskbar({
    super.key,
    required this.manager,
    required this.items,
    required this.user,
    required this.isMock,
    required this.onOpen,
    required this.onSignOut,
    this.onSwitchServer,
    this.bell,
  });

  final WindowManager manager;
  final List<DesktopItem> items;
  final User user;
  final bool isMock;
  final ValueChanged<DesktopItem> onOpen;
  final VoidCallback onSignOut;

  /// Desktop app only: back to the list of servers.
  final VoidCallback? onSwitchServer;

  /// Alerts, in the tray (administrators only).
  final Widget? bell;

  DesktopItem? _item(String id) => items.where((i) => i.id == id).firstOrNull;

  @override
  Widget build(BuildContext context) {
    final colors = context.hColors;
    return Padding(
      padding: const EdgeInsets.fromLTRB(8, 0, 8, 6),
      child: SizedBox(
        height: kTaskbarHeight - 6,
        child: Row(
          children: [
            // Left: the launcher and a button per open window, as wide as they need.
            Expanded(
              child: Align(
                alignment: Alignment.centerLeft,
                child: _Panel(
                  child: ListenableBuilder(
                    listenable: manager,
                    builder: (context, _) {
                      final focused = manager.focusedId;
                      final open = [
                        for (final w in manager.taskbarOrder)
                          if (_item(w.id) case final item?) (w, item),
                      ];
                      return Row(
                        mainAxisSize: MainAxisSize.min,
                        spacing: 6,
                        children: [
                          _Launcher(items: items, onOpen: onOpen),
                          if (open.isNotEmpty) ...[
                            Container(width: 1, height: 28, color: colors.border),
                            Flexible(
                              child: ListView(
                                scrollDirection: Axis.horizontal,
                                shrinkWrap: true,
                                children: [
                                  for (final (w, item) in open)
                                    _WindowButton(
                                      item: item,
                                      focused: focused == w.id,
                                      minimized: w.minimized,
                                      onPressed: () => manager.toggleFromTaskbar(w.id),
                                      onClose: () => manager.close(w.id),
                                    ),
                                ],
                              ),
                            ),
                          ],
                        ],
                      );
                    },
                  ),
                ),
              ),
            ),
            const SizedBox(width: 16),
            // Right: the tray.
            _Panel(
              child: Row(
                mainAxisSize: MainAxisSize.min,
                spacing: 6,
                children: [
                  if (isMock)
                    const HTooltip(
                      message: 'The server is showing sample data, not a real machine.',
                      child: HChip(
                        label: 'Demo mode',
                        iconData: Symbols.science_rounded,
                        type: ChipType.warningContainer,
                      ),
                    ),
                  ?bell,
                  const _Clock(),
                  _AccountMenu(
                    user: user,
                    onOpenSettings: () => onOpen(Tool.settings.item),
                    onSignOut: onSignOut,
                    onSwitchServer: onSwitchServer,
                  ),
                ],
              ),
            ),
          ],
        ),
      ),
    );
  }
}

/// One half of the taskbar: frosted glass floating over the wallpaper.
class _Panel extends StatelessWidget {
  const _Panel({required this.child});

  final Widget child;

  @override
  Widget build(BuildContext context) {
    final colors = context.hColors;
    final radius = BorderRadius.circular(hRadius(context, 14));
    return DecoratedBox(
      decoration: BoxDecoration(
        borderRadius: radius,
        boxShadow: [BoxShadow(color: colors.shadow.withValues(alpha: 0.18), blurRadius: 16, offset: const Offset(0, 4))],
      ),
      child: ClipRRect(
        borderRadius: radius,
        child: BackdropFilter(
          filter: ImageFilter.blur(sigmaX: 20, sigmaY: 20),
          child: Container(
            padding: const EdgeInsets.symmetric(horizontal: 4),
            decoration: BoxDecoration(
              color: colors.background.withValues(alpha: 0.72),
              borderRadius: radius,
              border: Border.all(color: colors.border),
            ),
            child: child,
          ),
        ),
      ),
    );
  }
}

/// The start button and its menu: everything you can open, with a search.
class _Launcher extends StatelessWidget {
  const _Launcher({required this.items, required this.onOpen});

  final List<DesktopItem> items;
  final ValueChanged<DesktopItem> onOpen;

  @override
  Widget build(BuildContext context) {
    return HPopover(
      position: HPopoverPosition.top,
      alignment: HPopoverAlignment.start,
      showArrow: false,
      offset: 10,
      width: 520,
      maxHeight: 560,
      padding: EdgeInsets.zero,
      scrollable: false,
      tooltip: 'All apps and tools',
      builder: (context, close) => _LauncherMenu(
        items: items,
        onOpen: (item) {
          close();
          onOpen(item);
        },
      ),
      child: const Padding(
        padding: EdgeInsets.all(6),
        child: BrandMark(size: 34),
      ),
    );
  }
}

class _LauncherMenu extends StatefulWidget {
  const _LauncherMenu({required this.items, required this.onOpen});

  final List<DesktopItem> items;
  final ValueChanged<DesktopItem> onOpen;

  @override
  State<_LauncherMenu> createState() => _LauncherMenuState();
}

class _LauncherMenuState extends State<_LauncherMenu> {
  String _query = '';

  List<DesktopItem> get _matches {
    final q = _query.trim().toLowerCase();
    if (q.isEmpty) return widget.items;
    return widget.items
        .where(
          (i) =>
              i.title.toLowerCase().contains(q) ||
              i.description.toLowerCase().contains(q),
        )
        .toList();
  }

  @override
  Widget build(BuildContext context) {
    final colors = context.hColors;
    final text = Theme.of(context).textTheme;
    final matches = _matches;
    final tools = matches.where((i) => !i.isApp).toList();
    final apps = matches.where((i) => i.isApp).toList();
    return Padding(
      padding: const EdgeInsets.all(16),
      child: Column(
        mainAxisSize: MainAxisSize.min,
        crossAxisAlignment: CrossAxisAlignment.stretch,
        spacing: 14,
        children: [
          HTextField(
            hintText: 'Search',
            autofocus: true,
            startContent: Icon(
              Symbols.search_rounded,
              size: 18,
              color: colors.mutedForeground,
            ),
            onChanged: (v) => setState(() => _query = v),
            // Enter opens the first match.
            onFieldSubmitted: (_) {
              if (matches.isNotEmpty) widget.onOpen(matches.first);
            },
          ),
          Flexible(
            child: SingleChildScrollView(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.stretch,
                spacing: 10,
                children: [
                  if (tools.isNotEmpty) ...[
                    Text(
                      'HornbillOS',
                      style: text.labelMedium?.copyWith(
                        color: colors.mutedForeground,
                      ),
                    ),
                    _Grid(items: tools, onOpen: widget.onOpen),
                  ],
                  if (apps.isNotEmpty) ...[
                    Text(
                      'Your apps',
                      style: text.labelMedium?.copyWith(
                        color: colors.mutedForeground,
                      ),
                    ),
                    _Grid(items: apps, onOpen: widget.onOpen),
                  ],
                  if (matches.isEmpty)
                    Padding(
                      padding: const EdgeInsets.symmetric(vertical: 24),
                      child: Text(
                        'Nothing called "$_query".',
                        textAlign: TextAlign.center,
                        style: text.bodyMedium?.copyWith(
                          color: colors.mutedForeground,
                        ),
                      ),
                    ),
                ],
              ),
            ),
          ),
        ],
      ),
    );
  }
}

class _Grid extends StatelessWidget {
  const _Grid({required this.items, required this.onOpen});

  final List<DesktopItem> items;
  final ValueChanged<DesktopItem> onOpen;

  @override
  Widget build(BuildContext context) => Wrap(
    spacing: 4,
    runSpacing: 4,
    children: [
      for (final item in items)
        LauncherTile(item: item, onOpen: () => onOpen(item), width: 116),
    ],
  );
}

/// An icon with its name under it: in the launcher and on the desktop.
class LauncherTile extends StatefulWidget {
  const LauncherTile({
    super.key,
    required this.item,
    required this.onOpen,
    this.width = 96,
    this.onWallpaper = false,
  });

  final DesktopItem item;
  final VoidCallback onOpen;
  final double width;

  /// Drawn straight on the wallpaper: light text with a shadow.
  final bool onWallpaper;

  @override
  State<LauncherTile> createState() => _LauncherTileState();
}

class _LauncherTileState extends State<LauncherTile> {
  bool _hover = false;

  @override
  Widget build(BuildContext context) {
    final colors = context.hColors;
    final text = Theme.of(context).textTheme;
    final label = text.bodySmall?.copyWith(
      fontWeight: FontWeight.w500,
      color: widget.onWallpaper ? Colors.white : colors.foreground,
      shadows: widget.onWallpaper
          ? const [
              Shadow(
                color: Color(0x99000000),
                blurRadius: 4,
                offset: Offset(0, 1),
              ),
            ]
          : null,
    );
    final hoverColor = widget.onWallpaper
        ? Colors.white.withValues(alpha: 0.16)
        : colors.backgroundMuted;
    return Semantics(
      button: true,
      label: 'Open ${widget.item.title}',
      child: HTooltip(
        message: widget.item.description,
        child: MouseRegion(
          cursor: SystemMouseCursors.click,
          onEnter: (_) => setState(() => _hover = true),
          onExit: (_) => setState(() => _hover = false),
          child: GestureDetector(
            onTap: widget.onOpen,
            child: AnimatedContainer(
              duration: const Duration(milliseconds: 120),
              width: widget.width,
              padding: const EdgeInsets.symmetric(vertical: 10, horizontal: 6),
              decoration: BoxDecoration(
                color: _hover ? hoverColor : Colors.transparent,
                borderRadius: BorderRadius.circular(hRadius(context, 10)),
              ),
              child: Column(
                mainAxisSize: MainAxisSize.min,
                spacing: 8,
                children: [
                  ItemIcon(item: widget.item, size: 48),
                  Text(
                    widget.item.title,
                    style: label,
                    textAlign: TextAlign.center,
                    maxLines: 2,
                    overflow: TextOverflow.ellipsis,
                  ),
                ],
              ),
            ),
          ),
        ),
      ),
    );
  }
}

class _WindowButton extends StatefulWidget {
  const _WindowButton({
    required this.item,
    required this.focused,
    required this.minimized,
    required this.onPressed,
    required this.onClose,
  });

  final DesktopItem item;
  final bool focused;
  final bool minimized;
  final VoidCallback onPressed;
  final VoidCallback onClose;

  @override
  State<_WindowButton> createState() => _WindowButtonState();
}

class _WindowButtonState extends State<_WindowButton> {
  bool _hover = false;

  @override
  Widget build(BuildContext context) {
    final colors = context.hColors;
    final bg = widget.focused
        ? colors.backgroundStrong
        : (_hover ? colors.backgroundMuted : Colors.transparent);
    return HContextMenu(
      items: [
        HDropDownItem(
          label: widget.minimized ? 'Show' : 'Minimize',
          icon: widget.minimized
              ? Symbols.open_in_full_rounded
              : Symbols.remove_rounded,
          onTap: widget.onPressed,
        ),
        HDropDownItem(
          label: 'Close',
          icon: Symbols.close_rounded,
          onTap: widget.onClose,
        ),
      ],
      child: HTooltip(
        message: widget.item.title,
        position: .top,
        child: Padding(
          padding: const EdgeInsets.symmetric(horizontal: 2, vertical: 6),
          child: MouseRegion(
            cursor: SystemMouseCursors.click,
            onEnter: (_) => setState(() => _hover = true),
            onExit: (_) => setState(() => _hover = false),
            child: GestureDetector(
              onTap: widget.onPressed,
              child: AnimatedContainer(
                duration: const Duration(milliseconds: 120),
                // constraints: const BoxConstraints(maxWidth: 100),
                padding: .symmetric(horizontal: 8),
                decoration: BoxDecoration(
                  color: bg,
                  borderRadius: BorderRadius.circular(hRadius(context, 8)),
                ),
                child: Stack(
                  alignment: Alignment.bottomCenter,
                  children: [
                    Center(
                      child: Opacity(
                        opacity: widget.minimized ? 0.55 : 1,
                        child: ItemIcon(item: widget.item, size: 24),
                      ),
                    ),
                    // A short line under the window in front.
                    AnimatedContainer(
                      duration: const Duration(milliseconds: 160),
                      height: 3,
                      width: widget.focused ? 18 : 6,
                      margin: const EdgeInsets.only(bottom: 1),
                      decoration: BoxDecoration(
                        color: widget.focused
                            ? colors.primary.base
                            : colors.mutedForeground.withValues(alpha: 0.5),
                        borderRadius: BorderRadius.circular(2),
                      ),
                    ),
                  ],
                ),
              ),
            ),
          ),
        ),
      ),
    );
  }
}

class _Clock extends StatefulWidget {
  const _Clock();

  @override
  State<_Clock> createState() => _ClockState();
}

class _ClockState extends State<_Clock> {
  late Timer _timer;
  DateTime _now = DateTime.now();

  @override
  void initState() {
    super.initState();
    _timer = Timer.periodic(
      const Duration(seconds: 10),
      (_) => setState(() => _now = DateTime.now()),
    );
  }

  @override
  void dispose() {
    _timer.cancel();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final colors = context.hColors;
    final text = Theme.of(context).textTheme;
    final date = MaterialLocalizations.of(context).formatMediumDate(_now);
    return Padding(
      padding: const EdgeInsets.symmetric(horizontal: 8),
      child: Column(
        mainAxisAlignment: MainAxisAlignment.center,
        crossAxisAlignment: CrossAxisAlignment.end,
        children: [
          Text(
            MaterialLocalizations.of(context).formatTimeOfDay(
              TimeOfDay.fromDateTime(_now),
              alwaysUse24HourFormat: MediaQuery.alwaysUse24HourFormatOf(
                context,
              ),
            ),
            style: text.labelLarge?.copyWith(fontWeight: FontWeight.w600),
          ),
          Text(
            date,
            style: text.labelSmall?.copyWith(color: colors.mutedForeground),
          ),
        ],
      ),
    );
  }
}

class _AccountMenu extends StatelessWidget {
  const _AccountMenu({
    required this.user,
    required this.onOpenSettings,
    required this.onSignOut,
    this.onSwitchServer,
  });

  final User user;
  final VoidCallback onOpenSettings;
  final VoidCallback onSignOut;

  /// Desktop app only: back to the list of servers.
  final VoidCallback? onSwitchServer;

  @override
  Widget build(BuildContext context) {
    final colors = context.hColors;
    final text = Theme.of(context).textTheme;
    return HPopover(
      position: HPopoverPosition.top,
      alignment: HPopoverAlignment.end,
      showArrow: false,
      offset: 10,
      width: 260,
      tooltip: user.displayName,
      builder: (context, close) => Column(
        mainAxisSize: MainAxisSize.min,
        crossAxisAlignment: CrossAxisAlignment.stretch,
        spacing: 12,
        children: [
          Row(
            spacing: 12,
            children: [
              HAvatar(name: user.displayName, child: Text(user.initials)),
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(
                      user.displayName,
                      style: text.titleSmall?.copyWith(
                        fontWeight: FontWeight.w600,
                      ),
                    ),
                    Text(
                      user.isAdmin ? 'Administrator' : user.username,
                      style: text.bodySmall?.copyWith(
                        color: colors.mutedForeground,
                      ),
                    ),
                  ],
                ),
              ),
            ],
          ),
          HButton(
            label: const Text('Settings'),
            icon: Symbols.settings_rounded,
            variant: HButtonVariant.light,
            color: HButtonColor.defaultColor,
            fullWidth: true,
            onPressed: () {
              close();
              onOpenSettings();
            },
          ),
          if (onSwitchServer case final switchServer?)
            HButton(
              label: const Text('Switch server'),
              icon: Symbols.dns_rounded,
              variant: HButtonVariant.light,
              color: HButtonColor.defaultColor,
              fullWidth: true,
              onPressed: () {
                close();
                switchServer();
              },
            ),
          HButton(
            label: const Text('Sign out'),
            icon: Symbols.logout_rounded,
            variant: HButtonVariant.light,
            color: HButtonColor.danger,
            fullWidth: true,
            onPressed: () {
              close();
              onSignOut();
            },
          ),
        ],
      ),
      child: Padding(
        padding: const EdgeInsets.fromLTRB(4, 4, 8, 4),
        child: HAvatar(
          name: user.displayName,
          size: HAvatarSize.sm,
          child: Text(user.initials),
        ),
      ),
    );
  }
}
