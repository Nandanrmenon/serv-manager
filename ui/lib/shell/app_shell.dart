import 'package:hornbill/hornbill.dart';
import 'package:material_symbols_icons/symbols.dart';
import 'package:material_ui/material_ui.dart';

import '../api/models.dart';
import '../api/stats_stream.dart';
import '../api/storage_models.dart';
import '../screens/apps/apps_screen.dart';
import '../screens/dashboard/dashboard_screen.dart';
import '../screens/folders/folders_screen.dart';
import '../screens/settings/settings_screen.dart';
import '../screens/sharing/sharing_screen.dart';
import '../screens/storage/storage_screen.dart';
import '../screens/users/users_screen.dart';
import '../state/alerts_watcher.dart';
import '../state/app_state.dart';
import '../widgets/alerts_bell.dart';
import '../widgets/brand.dart';
import 'sections.dart';

/// Signed-in layout: sidebar (or drawer on phones), app bar and the page.
class AppShell extends StatefulWidget {
  const AppShell({super.key, required this.state});

  final AppState state;

  @override
  State<AppShell> createState() => _AppShellState();
}

class _AppShellState extends State<AppShell> {
  final _scaffoldKey = GlobalKey<HScaffoldState>();

  /// Live server figures; only administrators see the dashboard.
  StatsStream? _stats;

  /// Open alerts for the bell; administrators only.
  AlertsWatcher? _alerts;
  late Section _section = _isAdmin ? Section.dashboard : Section.folders;

  bool get _isAdmin => widget.state.user!.isAdmin;
  List<Section> get _sections => Section.visibleTo(isAdmin: _isAdmin);

  @override
  void initState() {
    super.initState();
    if (_isAdmin) {
      _stats = StatsStream(widget.state.api)..start();
      _alerts = AlertsWatcher(widget.state.api)..start();
    }
  }

  @override
  void dispose() {
    _stats?.close();
    _alerts?.dispose();
    super.dispose();
  }

  void _select(Section section) {
    setState(() => _section = section);
    _scaffoldKey.currentState?.closeDrawer();
  }

  void _meChanged(UserSummary updated) {
    widget.state.updateUser(
      User(id: updated.id, username: updated.username, displayName: updated.displayName, isAdmin: updated.isAdmin),
    );
  }

  Widget _page() {
    final api = widget.state.api;
    final user = widget.state.user!;
    return switch (_section) {
      Section.dashboard => DashboardScreen(api: api, stats: _stats!, onOpenStorage: () => _select(Section.storage)),
      Section.storage => StorageScreen(api: api),
      Section.folders => FoldersScreen(api: api, user: user, onOpenStorage: () => _select(Section.storage)),
      Section.shares => SharingScreen(
        api: api,
        onOpenFolders: () => _select(Section.folders),
        onOpenStorage: () => _select(Section.storage),
      ),
      Section.apps => AppsScreen(api: api, onOpenStorage: () => _select(Section.storage)),
      Section.users => UsersScreen(api: api, me: user, onMeChanged: _meChanged),
      Section.settings => SettingsScreen(api: api, user: user),
    };
  }

  HSideBar _sidebar({bool collapsible = true}) {
    final user = widget.state.user!;
    return HSideBar(
      collapsible: collapsible,
      header: const Padding(
        padding: EdgeInsets.symmetric(horizontal: 16, vertical: 12),
        child: Row(
          spacing: 10,
          children: [BrandMark(size: 28), Text('HornbillOS')],
        ),
      ),
      selectedIndex: _sections.indexOf(_section),
      onItemSelected: (index) => _select(_sections[index]),
      items: [
        for (final section in _sections)
          HSideBarItem(
            icon: section.icon,
            label: section.label,
            selected: _section == section,
            onTap: () => _select(section),
          ),
      ],
      footer: HSideBarAccountTile(
        title: user.displayName,
        subtitle: user.isAdmin ? 'Administrator' : user.username,
        avatar: HAvatar(child: Text(user.initials)),
        onLogout: widget.state.signOut,
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    final sidebar = _sidebar();
    final drawer = _sidebar(collapsible: false);
    // HScaffold shows the sidebar from 600px up; below that it lives in a drawer.
    final narrow = MediaQuery.sizeOf(context).width < 600;
    return HScaffold(
      key: _scaffoldKey,
      sidebar: sidebar,
      drawer: drawer,
      appBar: HAppBar(
        title: Text(_section.label),
        actions: [
          if (_alerts case final alerts?)
            Padding(
              padding: const EdgeInsets.only(right: 8),
              child: AlertsBell(
                watcher: alerts,
                position: HPopoverPosition.bottom,
                onOpen: (tool) => _select(switch (tool) {
                  'storage' => Section.storage,
                  'apps' => Section.apps,
                  'dashboard' => Section.dashboard,
                  _ => Section.settings,
                }),
              ),
            ),
        ],
        leading: narrow
            ? Padding(
                padding: const EdgeInsets.only(left: 8, right: 4),
                child: HButton(
                  icon: Symbols.menu_rounded,
                  variant: HButtonVariant.flat,
                  color: HButtonColor.defaultColor,
                  tooltip: 'Menu',
                  onPressed: () => _scaffoldKey.currentState?.openDrawer(),
                ),
              )
            : null,
      ),
      slivers: [
        if (widget.state.isMock)
          const SliverToBoxAdapter(child: _MockBanner()),
        SliverPadding(
          padding: const EdgeInsets.fromLTRB(16, 8, 16, 24),
          sliver: SliverToBoxAdapter(
            child: Center(
              child: ConstrainedBox(
                constraints: const BoxConstraints(maxWidth: 1200),
                child: KeyedSubtree(key: ValueKey(_section), child: _page()),
              ),
            ),
          ),
        ),
      ],
    );
  }
}

/// Reminds developers that the numbers are made up.
class _MockBanner extends StatelessWidget {
  const _MockBanner();

  @override
  Widget build(BuildContext context) {
    return const Padding(
      padding: EdgeInsets.fromLTRB(16, 8, 16, 0),
      child: HStatusCard(
        status: HStatus.warning,
        fullWidth: true,
        child: Text('Demo mode: the server is showing sample data, not a real machine.'),
      ),
    );
  }
}
