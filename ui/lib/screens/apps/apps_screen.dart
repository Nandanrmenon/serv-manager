import 'package:hornbill/hornbill.dart';
import 'package:material_symbols_icons/symbols.dart';
import 'package:material_ui/material_ui.dart';
import 'package:web/web.dart' as web;

import '../../api/api_client.dart';
import '../../api/app_models.dart';
import '../../api/storage_models.dart';
import '../../widgets/feedback.dart';
import '../../widgets/job_progress.dart';
import '../../widgets/section_card.dart';
import 'app_dialogs.dart';
import 'app_icon.dart';

/// Apps: the ones installed on this server, and the App Store to add more.
class AppsScreen extends StatefulWidget {
  const AppsScreen({super.key, required this.api, required this.onOpenStorage, this.onOpenApp, this.onChanged});

  final ApiClient api;
  final VoidCallback onOpenStorage;

  /// Opens an installed app's page (the desktop opens it in a window). Without it, a browser tab.
  final ValueChanged<StoreApp>? onOpenApp;

  /// An app was installed, removed or changed.
  final VoidCallback? onChanged;

  @override
  State<AppsScreen> createState() => _AppsScreenState();
}

class _AppsScreenState extends State<AppsScreen> {
  AppsOverview? _overview;
  List<Folder> _folders = const [];
  Object? _error;

  /// The app change in progress (one at a time), and which app it is for.
  Job? _job;
  StoreApp? _jobApp;
  bool _jobIsInstall = false;
  final Set<String> _switching = {};

  @override
  void initState() {
    super.initState();
    _load();
  }

  Future<void> _load() async {
    try {
      final results = await Future.wait([widget.api.apps(), widget.api.folders()]);
      if (!mounted) return;
      setState(() {
        _overview = results[0] as AppsOverview;
        _folders = (results[1] as FolderList).shared;
        _error = null;
      });
    } catch (e) {
      if (mounted) setState(() => _error = e);
    }
  }

  void _follow(StoreApp app, Job job, {bool install = false}) {
    setState(() {
      _job = job;
      _jobApp = app;
      _jobIsInstall = install;
    });
  }

  Future<void> _jobFinished(Job job) async {
    final app = _jobApp;
    final install = _jobIsInstall;
    await _load();
    widget.onChanged?.call();
    if (!mounted) return;
    if (job.status == JobStatus.succeeded) {
      setState(() => _job = null);
      showSuccess(context, '${job.title}: done');
      if (install && app != null) {
        final installed = _overview?.apps.where((a) => a.id == app.id).firstOrNull;
        if (installed != null) await showHDialog<void>(context, useRootNavigator: false, builder: (_) => InstalledDialog(app: installed, onOpen: _open));
      }
    }
    // A failed job stays on screen with its message until the next action.
  }

  bool get _busy => _job?.running ?? false;

  void _open(StoreApp app) {
    if (widget.onOpenApp != null) return widget.onOpenApp!(app);
    final uri = app.webUri(Uri.base);
    if (uri != null) web.window.open(uri.toString(), '_blank');
  }

  Future<void> _install(StoreApp app) async {
    final job = await showHDialog<Job>(
      context, useRootNavigator: false,
      builder: (_) => AppSettingsDialog(api: widget.api, app: app, folders: _folders),
    );
    if (job != null && mounted) _follow(app, job, install: true);
  }

  Future<void> _settings(StoreApp app) async {
    final job = await showHDialog<Job>(
      context, useRootNavigator: false,
      builder: (_) => AppSettingsDialog(api: widget.api, app: app, folders: _folders),
    );
    if (job != null && mounted) _follow(app, job);
  }

  Future<void> _update(StoreApp app) async {
    final ok = await confirmUpdate(context, app);
    if (!ok || !mounted) return;
    try {
      _follow(app, await widget.api.updateApp(app.id));
    } catch (e) {
      if (mounted) showError(context, e);
    }
  }

  Future<void> _undo(StoreApp app) async {
    final ok = await confirm(
      context,
      title: 'Go back to the previous ${app.name}?',
      message:
          '${app.name} goes back to the version it had before the last update, with its data as it was then. '
          'Anything changed in ${app.name} since the update is lost. Your folders are not affected.',
      confirmLabel: 'Go back',
    );
    if (!ok || !mounted) return;
    try {
      _follow(app, await widget.api.undoAppUpdate(app.id));
    } catch (e) {
      if (mounted) showError(context, e);
    }
  }

  Future<void> _setRunning(StoreApp app, bool running) async {
    setState(() => _switching.add(app.id));
    final ok = await guarded(context, () => widget.api.setAppRunning(app.id, running: running));
    if (!mounted) return;
    setState(() => _switching.remove(app.id));
    if (ok) {
      showSuccess(context, running ? '${app.name} started' : '${app.name} stopped');
      _load();
    }
  }

  Future<void> _remove(StoreApp app) async {
    final deleteData = await confirmRemove(context, app);
    if (deleteData == null || !mounted) return;
    try {
      _follow(app, await widget.api.removeApp(app.id, deleteData: deleteData));
    } catch (e) {
      if (mounted) showError(context, e);
    }
  }

  Future<void> _log(StoreApp app) =>
      showHDialog<void>(context, useRootNavigator: false, builder: (_) => AppLogDialog(api: widget.api, app: app));

  @override
  Widget build(BuildContext context) {
    final overview = _overview;
    if (_error != null && overview == null) {
      return HStatusCard(status: HStatus.error, fullWidth: true, child: Text('Could not load apps: $_error'));
    }
    if (overview == null) return const Padding(padding: EdgeInsets.all(48), child: Center(child: HSpinner()));

    final installed = overview.installed;
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      spacing: 16,
      children: [
        if (_job != null)
          SectionCard(
            title: _job!.title,
            icon: Symbols.downloading_rounded,
            trailing: _job!.running
                ? null
                : HButton(
                    icon: Symbols.close_rounded,
                    tooltip: 'Dismiss',
                    variant: HButtonVariant.light,
                    onPressed: () => setState(() => _job = null),
                  ),
            child: JobProgress(key: ValueKey(_job!.id), api: widget.api, job: _job!, onFinished: _jobFinished),
          ),
        if (installed.isNotEmpty)
          SectionCard(
            title: 'Your apps',
            icon: Symbols.apps_rounded,
            trailing: HButton(
              icon: Symbols.refresh_rounded,
              tooltip: 'Refresh',
              variant: HButtonVariant.light,
              onPressed: _load,
            ),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.stretch,
              spacing: 20,
              children: [
                for (final app in installed)
                  _InstalledRow(
                    app: app,
                    busy: _busy,
                    switching: _switching.contains(app.id),
                    onOpen: () => _open(app),
                    onRunning: (v) => _setRunning(app, v),
                    onSettings: () => _settings(app),
                    onUpdate: () => _update(app),
                    onUndo: () => _undo(app),
                    onLog: () => _log(app),
                    onRemove: () => _remove(app),
                  ),
              ],
            ),
          ),
        if (!overview.storageReady)
          HStatusCard(
            status: HStatus.info,
            fullWidth: true,
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              spacing: 12,
              children: [
                const Text('Most apps keep their data on your storage drives. Set up storage to install them.'),
                HButton(label: const Text('Set up storage'), size: HButtonSize.sm, onPressed: widget.onOpenStorage),
              ],
            ),
          ),
        SectionCard(
          title: 'App Store',
          icon: Symbols.storefront_rounded,
          child: overview.available.isEmpty
              ? Text(
                  'Every app is installed.',
                  style: TextStyle(color: context.hColors.mutedForeground),
                )
              : _StoreGrid(
                  apps: overview.available,
                  storageReady: overview.storageReady,
                  busy: _busy,
                  onInstall: _install,
                ),
        ),
      ],
    );
  }
}

class _InstalledRow extends StatelessWidget {
  const _InstalledRow({
    required this.app,
    required this.busy,
    required this.switching,
    required this.onOpen,
    required this.onRunning,
    required this.onSettings,
    required this.onUpdate,
    required this.onUndo,
    required this.onLog,
    required this.onRemove,
  });

  final StoreApp app;
  final bool busy;
  final bool switching;
  final VoidCallback onOpen;
  final ValueChanged<bool> onRunning;
  final VoidCallback onSettings;
  final VoidCallback onUpdate;
  final VoidCallback onUndo;
  final VoidCallback onLog;
  final VoidCallback onRemove;

  @override
  Widget build(BuildContext context) {
    final colors = context.hColors;
    final text = Theme.of(context).textTheme;
    final i = app.installed!;
    final (chip, chipType) = switch ((i.status, i.run)) {
      (AppStatus.installing, _) => ('Installing', ChipType.warningContainer),
      (AppStatus.broken, _) => ('Needs attention', ChipType.dangerContainer),
      (_, AppRun.running) => ('Running', ChipType.successContainer),
      (_, AppRun.stopped) => ('Stopped', ChipType.secondaryContainer),
      (_, AppRun.partial) => ('Not working', ChipType.dangerContainer),
      (_, AppRun.missing) => ('Not running', ChipType.dangerContainer),
    };
    final ready = i.status != AppStatus.installing;
    final folderText = [
      for (final s in app.settings.where((s) => s.type == AppSettingType.folder))
        i.folders[s.key] == null ? '${s.label}: folder missing' : '${i.folders[s.key]}${s.editAccess ? '' : ' (view only)'}',
    ];

    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      spacing: 10,
      children: [
        Row(
          spacing: 12,
          children: [
            AppIcon(icon: app.icon),
            Expanded(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Wrap(
                    spacing: 8,
                    crossAxisAlignment: WrapCrossAlignment.center,
                    children: [
                      Text(app.name, style: text.titleSmall),
                      HChip(label: chip, type: chipType),
                    ],
                  ),
                  Text(
                    [
                      if (i.version != null) 'Version ${i.version}',
                      if (!app.isDocker) 'Kept up to date by Ubuntu',
                      if (i.webPort != null) 'Port ${i.webPort}',
                      ...folderText,
                    ].join(' · '),
                    style: text.bodySmall?.copyWith(color: colors.mutedForeground),
                  ),
                ],
              ),
            ),
          ],
        ),
        if (i.error != null) HStatusCard(status: HStatus.error, fullWidth: true, child: Text(i.error!)),
        if (i.updateAvailable)
          HStatusCard(
            status: HStatus.info,
            fullWidth: true,
            child: Row(
              spacing: 12,
              children: [
                Expanded(
                  child: Text(
                    'Version ${app.version} is available. ${app.name} stays at ${i.version} until you update it.',
                  ),
                ),
                HButton(
                  label: const Text('Update…'),
                  size: HButtonSize.sm,
                  onPressed: busy ? null : onUpdate,
                ),
              ],
            ),
          ),
        Wrap(
          spacing: 8,
          runSpacing: 8,
          children: [
            if (app.webUri(Uri.base) != null)
              HButton(
                label: const Text('Open'),
                icon: Symbols.open_in_new_rounded,
                size: HButtonSize.sm,
                onPressed: i.running ? onOpen : null,
              ),
            if (switching)
              const Padding(padding: EdgeInsets.all(6), child: HSpinner(size: 20))
            else if (ready)
              HButton(
                label: Text(i.running ? 'Stop' : 'Start'),
                icon: i.running ? Symbols.stop_circle_rounded : Symbols.play_circle_rounded,
                size: HButtonSize.sm,
                variant: HButtonVariant.light,
                color: HButtonColor.defaultColor,
                onPressed: busy ? null : () => onRunning(!i.running),
              ),
            if (app.editableSettings.isNotEmpty && ready)
              HButton(
                label: const Text('Settings'),
                icon: Symbols.tune_rounded,
                size: HButtonSize.sm,
                variant: HButtonVariant.light,
                color: HButtonColor.defaultColor,
                onPressed: busy ? null : onSettings,
              ),
            if (i.canUndo)
              HButton(
                label: const Text('Undo update'),
                icon: Symbols.history_rounded,
                size: HButtonSize.sm,
                variant: HButtonVariant.light,
                color: HButtonColor.defaultColor,
                onPressed: busy ? null : onUndo,
              ),
            if (ready)
              HButton(
                label: const Text('Log'),
                icon: Symbols.article_rounded,
                size: HButtonSize.sm,
                variant: HButtonVariant.light,
                color: HButtonColor.defaultColor,
                onPressed: onLog,
              ),
            HButton(
              label: const Text('Remove…'),
              icon: Symbols.delete_rounded,
              size: HButtonSize.sm,
              variant: HButtonVariant.light,
              color: HButtonColor.danger,
              onPressed: busy ? null : onRemove,
            ),
          ],
        ),
      ],
    );
  }
}

class _StoreGrid extends StatelessWidget {
  const _StoreGrid({required this.apps, required this.storageReady, required this.busy, required this.onInstall});

  final List<StoreApp> apps;
  final bool storageReady;
  final bool busy;
  final ValueChanged<StoreApp> onInstall;

  @override
  Widget build(BuildContext context) {
    final colors = context.hColors;
    final text = Theme.of(context).textTheme;
    return LayoutBuilder(
      builder: (context, constraints) {
        final columns = constraints.maxWidth >= 900 ? 3 : (constraints.maxWidth >= 560 ? 2 : 1);
        final width = (constraints.maxWidth - 16 * (columns - 1)) / columns;
        return Wrap(
          spacing: 16,
          runSpacing: 16,
          children: [
            for (final app in apps)
              SizedBox(
                width: width,
                child: HCard(
                  padding: const EdgeInsets.all(16),
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    spacing: 10,
                    children: [
                      Row(
                        spacing: 12,
                        children: [
                          AppIcon(icon: app.icon, size: 40),
                          Expanded(
                            child: Column(
                              crossAxisAlignment: CrossAxisAlignment.start,
                              children: [
                                Text(app.name, style: text.titleSmall),
                                Text(
                                  app.version != null ? 'Version ${app.version}' : 'From Ubuntu',
                                  style: text.bodySmall?.copyWith(color: colors.mutedForeground),
                                ),
                              ],
                            ),
                          ),
                        ],
                      ),
                      SizedBox(
                        height: 40,
                        child: Text(app.summary, style: text.bodySmall, maxLines: 2, overflow: TextOverflow.ellipsis),
                      ),
                      Row(
                        children: [
                          HButton(
                            label: const Text('Install…'),
                            size: HButtonSize.sm,
                            onPressed: busy || (app.needsStorage && !storageReady) ? null : () => onInstall(app),
                          ),
                          const Spacer(),
                          HButton(
                            icon: Symbols.info_rounded,
                            tooltip: 'About ${app.name}',
                            size: HButtonSize.sm,
                            variant: HButtonVariant.flat,
                            color: HButtonColor.defaultColor,
                            onPressed: () => showHDialog<void>(context, useRootNavigator: false, builder: (_) => AboutAppDialog(app: app)),
                          ),
                        ],
                      ),
                    ],
                  ),
                ),
              ),
          ],
        );
      },
    );
  }
}
