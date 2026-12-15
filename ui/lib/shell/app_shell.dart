import 'package:hornbill/hornbill.dart';
import 'package:material_symbols_icons/symbols.dart';
import 'package:material_ui/material_ui.dart';

import '../api/stats_stream.dart';
import '../screens/coming_soon_screen.dart';
import '../screens/dashboard/dashboard_screen.dart';
import '../screens/storage/storage_screen.dart';
import '../state/app_state.dart';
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
  late final StatsStream _stats = StatsStream(widget.state.api)..start();
  Section _section = Section.dashboard;

  @override
  void dispose() {
    _stats.close();
    super.dispose();
  }

  void _select(Section section) {
    setState(() => _section = section);
    _scaffoldKey.currentState?.closeDrawer();
  }

  Widget _page() => switch (_section) {
    Section.dashboard => DashboardScreen(api: widget.state.api, stats: _stats),
    Section.storage => StorageScreen(api: widget.state.api),
    Section.folders => const ComingSoonScreen(
      icon: Symbols.folder_rounded,
      title: 'Folders',
      message: 'Create folders for photos, documents and backups, and choose who can open them.',
      milestone: 2,
    ),
    Section.shares => const ComingSoonScreen(
      icon: Symbols.folder_shared_rounded,
      title: 'Sharing',
      message: 'Open your folders from Windows, Mac and phones on your network.',
      milestone: 3,
    ),
    Section.apps => const ComingSoonScreen(
      icon: Symbols.apps_rounded,
      title: 'Apps',
      message: 'Install media servers, photo backup, ad blockers and more with one click.',
      milestone: 4,
    ),
    Section.users => const ComingSoonScreen(
      icon: Symbols.group_rounded,
      title: 'Users',
      message: 'Add family members and give each one their own space.',
      milestone: 2,
    ),
    Section.settings => const ComingSoonScreen(
      icon: Symbols.settings_rounded,
      title: 'Settings',
      message: 'Server name, time zone, network and updates.',
      milestone: 2,
    ),
  };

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
      selectedIndex: _section.index,
      onItemSelected: (index) => _select(Section.values[index]),
      items: [
        for (final section in Section.values)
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
