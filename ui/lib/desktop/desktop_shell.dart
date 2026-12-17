import 'dart:async';

import 'package:hornbill/hornbill.dart';
import 'package:material_symbols_icons/symbols.dart';
import 'package:material_ui/material_ui.dart';

import '../api/app_models.dart';
import '../api/models.dart';
import '../api/stats_stream.dart';
import '../api/storage_models.dart';
import '../platform/platform.dart';
import '../state/alerts_watcher.dart';
import '../widgets/alerts_bell.dart';
import '../screens/apps/apps_screen.dart';
import '../screens/dashboard/dashboard_screen.dart';
import '../screens/folders/folders_screen.dart';
import '../screens/settings/settings_screen.dart';
import '../screens/sharing/sharing_screen.dart';
import '../screens/storage/storage_screen.dart';
import '../screens/users/users_screen.dart';
import '../state/app_state.dart';
import '../state/appearance.dart';
import 'desktop_items.dart';
import 'desktop_widgets.dart';
import 'taskbar.dart';
import 'wallpaper.dart';
import 'web_app_view.dart';
import 'window_frame.dart';
import 'window_manager.dart';

/// The signed-in desktop: wallpaper with icons and widgets, windows, and the taskbar.
class DesktopShell extends StatefulWidget {
  const DesktopShell({super.key, required this.state});

  final AppState state;

  @override
  State<DesktopShell> createState() => _DesktopShellState();
}

class _DesktopShellState extends State<DesktopShell> {
  final _windows = WindowManager();

  StatsStream? _stats;

  /// Open alerts for the tray bell; administrators only.
  AlertsWatcher? _alerts;
  List<StoreApp> _apps = const [];

  /// Bumped to reload an app's page.
  final Map<String, int> _reloads = {};

  /// The saved layout has been read; only then do changes get saved.
  bool _restored = false;
  Timer? _saveTimer;

  bool get _isAdmin => widget.state.user!.isAdmin;
  User get _user => widget.state.user!;

  List<DesktopItem> get _items => desktopItems(isAdmin: _isAdmin, apps: _apps);

  DesktopItem? _item(String id) => _items.where((i) => i.id == id).firstOrNull;

  @override
  void initState() {
    super.initState();
    if (_isAdmin) {
      _stats = StatsStream(widget.state.api)..start();
      _alerts = AlertsWatcher(widget.state.api)..start();
    }
    _windows.addListener(_scheduleSave);
    _restore();
  }

  @override
  void dispose() {
    _saveTimer?.cancel();
    if (_restored) _save();
    _windows.dispose();
    _stats?.close();
    _alerts?.dispose();
    super.dispose();
  }

  // ---- layout -------------------------------------------------------------------

  Future<void> _restore() async {
    // Apps first, so their windows can come back too.
    await _loadApps();
    Map<String, dynamic>? layout;
    try {
      layout = await widget.state.api.prefs('desktop');
    } catch (_) {
      // A desktop without its saved layout still works.
    }
    if (!mounted) return;
    if (layout != null) {
      _windows.restore(layout['windows'], exists: (id) => _item(id) != null);
    } else if (_isAdmin) {
      // First visit: show how the server is doing.
      _windows.open(Tool.overview.id, size: Tool.overview.item.size);
    }
    setState(() => _restored = true);
  }

  void _scheduleSave() {
    if (!_restored) return;
    _saveTimer?.cancel();
    _saveTimer = Timer(const Duration(milliseconds: 800), _save);
  }

  void _save() {
    widget.state.api.savePrefs('desktop', {'version': 1, 'windows': _windows.toJson()}).catchError((_) {});
  }

  Future<void> _loadApps() async {
    if (!_isAdmin) return;
    try {
      final overview = await widget.state.api.apps();
      if (!mounted) return;
      setState(() => _apps = overview.installed);
      // Windows of apps that were removed go away.
      for (final w in _windows.windows) {
        if (_item(w.id) == null) _windows.close(w.id);
      }
    } catch (_) {
      // Keep what we had; the App Store window shows its own errors.
    }
  }

  // ---- opening things -----------------------------------------------------------

  void _open(DesktopItem item) {
    final app = item.app;
    if (app != null && (isNativeApp || !app.webEmbed)) {
      // The desktop app cannot show web pages in a window, and some apps do
      // not work inside one: give it its own browser tab.
      final uri = app.webUri(widget.state.api.baseUri);
      if (uri != null) openInBrowser(uri);
      return;
    }
    _windows.open(item.id, size: item.size);
  }

  void _openTool(Tool tool) => _open(tool.item);

  Future<void> _openApp(StoreApp app) async {
    // It may have just been installed: refresh first so it has a desktop item.
    if (_item(DesktopItem.appId(app.id)) == null) await _loadApps();
    final item = _item(DesktopItem.appId(app.id));
    if (item != null) {
      _open(item);
    } else {
      final uri = app.webUri(widget.state.api.baseUri);
      if (uri != null) openInBrowser(uri);
    }
  }

  /// The wallpaper is part of the appearance (Settings), shared with the right-click menu here.
  void _setWallpaper(int index) => AppearanceScope.of(context).update((a) => a.copyWith(wallpaper: index));

  void _meChanged(UserSummary updated) {
    widget.state.updateUser(
      User(id: updated.id, username: updated.username, displayName: updated.displayName, isAdmin: updated.isAdmin),
    );
  }

  // ---- window content -----------------------------------------------------------

  Widget _content(DesktopItem item, {required bool focused}) {
    final app = item.app;
    if (app != null) {
      final uri = app.webUri(widget.state.api.baseUri);
      if (uri == null) return const Center(child: Text('This app has no web page.'));
      return WebAppView(
        key: ValueKey('${item.id}#${_reloads[item.id] ?? 0}'),
        url: uri,
        title: app.name,
        active: focused,
      );
    }
    final api = widget.state.api;
    final page = switch (Tool.byId(item.id)!) {
      Tool.overview => DashboardScreen(api: api, stats: _stats!, onOpenStorage: () => _openTool(Tool.storage)),
      Tool.storage => StorageScreen(api: api),
      Tool.folders => FoldersScreen(api: api, user: _user, onOpenStorage: () => _openTool(Tool.storage)),
      Tool.sharing => SharingScreen(
        api: api,
        onOpenFolders: () => _openTool(Tool.folders),
        onOpenStorage: () => _openTool(Tool.storage),
      ),
      Tool.appStore => AppsScreen(
        api: api,
        onOpenStorage: () => _openTool(Tool.storage),
        onOpenApp: _openApp,
        onChanged: _loadApps,
      ),
      Tool.users => UsersScreen(api: api, me: _user, onMeChanged: _meChanged),
      Tool.settings => SettingsScreen(api: api, user: _user),
    };
    return _ToolPage(child: page);
  }

  List<Widget> _titleActions(BuildContext context, DesktopItem item) {
    final uri = item.app?.webUri(widget.state.api.baseUri);
    if (uri == null) return const [];
    return webAppActions(context, uri, () => setState(() => _reloads[item.id] = (_reloads[item.id] ?? 0) + 1));
  }

  // ---- layout of the screen -----------------------------------------------------

  @override
  Widget build(BuildContext context) {
    return LayoutBuilder(
      builder: (context, constraints) {
        final area = Size(constraints.maxWidth, constraints.maxHeight - kTaskbarHeight);
        if (area != _windows.area) {
          // Tell the window manager after this frame (it notifies listeners).
          WidgetsBinding.instance.addPostFrameCallback((_) => _windows.setArea(area));
        }
        final items = _items;
        final wallpaper = AppearanceScope.of(context).value.wallpaper.clamp(0, wallpapers.length - 1);
        // Material gives everything on the desktop the theme's text style and ink.
        return Material(
          type: MaterialType.transparency,
          child: Stack(
            children: [
              Positioned.fill(
                child: HContextMenu(
                  items: [
                    HDropDownSubMenu(
                      label: 'Wallpaper',
                      icon: Symbols.wallpaper_rounded,
                      items: [
                        for (final (i, w) in wallpapers.indexed)
                          HDropDownItem(label: w.name, selected: i == wallpaper, onTap: () => _setWallpaper(i)),
                      ],
                    ),
                    if (_isAdmin)
                      HDropDownItem(
                        label: 'Server overview',
                        icon: Symbols.monitoring_rounded,
                        onTap: () => _openTool(Tool.overview),
                      ),
                  ],
                  child: Wallpaper(wallpaper: wallpapers[wallpaper]),
                ),
              ),
              // Icons down the left, in columns.
              Positioned(
                left: 12,
                top: 12,
                bottom: kTaskbarHeight + 12,
                right: _stats != null ? 340 : 12,
                child: Wrap(
                  direction: Axis.vertical,
                  spacing: 4,
                  runSpacing: 4,
                  children: [
                    for (final item in items) LauncherTile(item: item, onOpen: () => _open(item), onWallpaper: true),
                  ],
                ),
              ),
              if (_stats != null)
                Positioned(
                  top: 16,
                  right: 16,
                  width: 300,
                  child: StatsWidget(stats: _stats!, onOpen: () => _openTool(Tool.overview)),
                ),
              Positioned(
                left: 0,
                top: 0,
                right: 0,
                bottom: kTaskbarHeight,
                child: ListenableBuilder(
                  listenable: _windows,
                  builder: (context, _) {
                    final focused = _windows.focusedId;
                    return Stack(
                      children: [
                        for (final w in _windows.windows)
                          if (_item(w.id) case final item?)
                            Positioned.fromRect(
                              key: ValueKey(w.id),
                              rect: _windows.frameOf(w),
                              // Minimized windows stay built, so nothing in them is lost.
                              child: Offstage(
                                offstage: w.minimized,
                                child: TickerMode(
                                  enabled: !w.minimized,
                                  child: WindowFrame(
                                    manager: _windows,
                                    window: w,
                                    item: item,
                                    focused: focused == w.id,
                                    titleActions: _titleActions(context, item),
                                    child: _content(item, focused: focused == w.id),
                                  ),
                                ),
                              ),
                            ),
                      ],
                    );
                  },
                ),
              ),
              Positioned(
                left: 0,
                right: 0,
                bottom: 0,
                child: Taskbar(
                  manager: _windows,
                  items: items,
                  user: _user,
                  isMock: widget.state.isMock,
                  onOpen: _open,
                  onSignOut: widget.state.signOut,
                  onSwitchServer: widget.state.onSwitchServer,
                  bell: _alerts == null
                      ? null
                      : AlertsBell(watcher: _alerts!, small: true, onOpen: (tool) => _openTool(toolForAlert(tool))),
                ),
              ),
            ],
          ),
        );
      },
    );
  }
}

/// A tool's page inside its window: scrolls, with comfortable margins.
class _ToolPage extends StatelessWidget {
  const _ToolPage({required this.child});

  final Widget child;

  @override
  Widget build(BuildContext context) {
    return ColoredBox(
      color: context.hColors.background,
      child: SingleChildScrollView(
        padding: const EdgeInsets.fromLTRB(24, 20, 24, 32),
        child: Center(
          child: ConstrainedBox(constraints: const BoxConstraints(maxWidth: 1200), child: child),
        ),
      ),
    );
  }
}
