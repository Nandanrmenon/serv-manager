import 'dart:async';

import 'package:hornbill/hornbill.dart';
import 'package:material_symbols_icons/symbols.dart';
import 'package:material_ui/material_ui.dart';

import '../../api/api_client.dart';
import '../../api/storage_models.dart';
import '../../widgets/connect_help.dart';
import '../../widgets/feedback.dart';
import '../../widgets/section_card.dart';

/// Sharing: network sharing on or off, how to connect, which folders are
/// shared, and who is connected right now.
class SharingScreen extends StatefulWidget {
  const SharingScreen({super.key, required this.api, required this.onOpenFolders, required this.onOpenStorage});

  final ApiClient api;
  final VoidCallback onOpenFolders;
  final VoidCallback onOpenStorage;

  @override
  State<SharingScreen> createState() => _SharingScreenState();
}

class _SharingScreenState extends State<SharingScreen> {
  SharingStatus? _status;
  FolderList? _folders;
  Object? _error;
  bool _switching = false;
  final Set<int> _updating = {};
  Timer? _refresh;

  @override
  void initState() {
    super.initState();
    _load();
    // Keep "connected now" current while the page is open.
    _refresh = Timer.periodic(const Duration(seconds: 10), (_) => _load());
  }

  @override
  void dispose() {
    _refresh?.cancel();
    super.dispose();
  }

  Future<void> _load() async {
    try {
      final results = await Future.wait([widget.api.sharing(), widget.api.folders()]);
      if (!mounted) return;
      setState(() {
        _status = results[0] as SharingStatus;
        _folders = results[1] as FolderList;
        _error = null;
      });
    } catch (e) {
      if (mounted) setState(() => _error = e);
    }
  }

  Future<void> _setEnabled(bool enabled) async {
    setState(() => _switching = true);
    try {
      final status = await widget.api.setSharing(enabled: enabled);
      if (!mounted) return;
      setState(() => _status = status);
      showSuccess(context, enabled ? 'Network sharing is on' : 'Network sharing is off');
    } catch (e) {
      if (mounted) showError(context, e);
    } finally {
      if (mounted) setState(() => _switching = false);
    }
  }

  Future<void> _setShared(Folder folder, bool shared) async {
    setState(() => _updating.add(folder.id));
    final ok = await guarded(context, () => widget.api.updateFolder(folder.id, network: shared));
    if (!mounted) return;
    setState(() => _updating.remove(folder.id));
    if (ok) _load();
  }

  @override
  Widget build(BuildContext context) {
    final status = _status;
    final folders = _folders;
    if (_error != null && status == null) {
      return HStatusCard(status: HStatus.error, fullWidth: true, child: Text('Could not load sharing: $_error'));
    }
    if (status == null || folders == null) {
      return const Padding(padding: EdgeInsets.all(48), child: Center(child: HSpinner()));
    }

    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      spacing: 16,
      children: [
        if (status.problem != null) HStatusCard(status: HStatus.error, fullWidth: true, child: Text(status.problem!)),
        _StatusCard(
          status: status,
          storageReady: folders.storageReady,
          switching: _switching,
          onChanged: _setEnabled,
          onOpenStorage: widget.onOpenStorage,
        ),
        if (status.running) ...[
          SectionCard(
            title: 'Open your folders from other devices',
            icon: Symbols.devices_rounded,
            child: ConnectHelp(info: status.connect),
          ),
          _SharedFoldersCard(
            folders: folders,
            updating: _updating,
            onChanged: _setShared,
            onOpenFolders: widget.onOpenFolders,
          ),
          _ConnectionsCard(connections: status.connections, onRefresh: _load),
        ],
      ],
    );
  }
}

class _StatusCard extends StatelessWidget {
  const _StatusCard({
    required this.status,
    required this.storageReady,
    required this.switching,
    required this.onChanged,
    required this.onOpenStorage,
  });

  final SharingStatus status;
  final bool storageReady;
  final bool switching;
  final ValueChanged<bool> onChanged;
  final VoidCallback onOpenStorage;

  @override
  Widget build(BuildContext context) {
    final colors = context.hColors;
    final text = Theme.of(context).textTheme;
    final (chip, chipType, message) = !status.installed
        ? ('Not available', ChipType.dangerContainer, 'Samba is not installed on this server. Reinstall HornbillOS to add it.')
        : !status.enabled
        ? ('Off', ChipType.secondaryContainer, 'Your folders can only be reached through this web page.')
        : !storageReady
        ? ('Waiting for storage', ChipType.warningContainer, 'Sharing starts once storage is set up.')
        : status.running
        ? (
            'On',
            ChipType.successContainer,
            'Everyone can open the folders they have access to from their computers and phones, '
                'signing in with their HornbillOS username and password.',
          )
        : ('Not running', ChipType.dangerContainer, 'Sharing is on but not running. Check the message above.');

    return SectionCard(
      title: 'Network sharing',
      icon: Symbols.folder_shared_rounded,
      trailing: HChip(label: chip, type: chipType),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        spacing: 12,
        children: [
          Row(
            spacing: 16,
            children: [
              Expanded(child: Text(message, style: text.bodyMedium)),
              if (switching)
                const HSpinner(size: 20)
              else
                Semantics(
                  label: 'Network sharing',
                  toggled: status.enabled,
                  child: HSwitch(value: status.enabled, onChanged: status.installed ? onChanged : (_) {}),
                ),
            ],
          ),
          if (status.enabled && !storageReady)
            Align(
              alignment: Alignment.centerLeft,
              child: HButton(label: const Text('Set up storage'), size: HButtonSize.sm, onPressed: onOpenStorage),
            ),
          if (status.enabled && status.running)
            Text(
              'Files deleted from another device go to a "Recently deleted" folder inside each shared folder, '
              'and are removed for good after 30 days.',
              style: text.bodySmall?.copyWith(color: colors.mutedForeground),
            ),
        ],
      ),
    );
  }
}

class _SharedFoldersCard extends StatelessWidget {
  const _SharedFoldersCard({
    required this.folders,
    required this.updating,
    required this.onChanged,
    required this.onOpenFolders,
  });

  final FolderList folders;
  final Set<int> updating;
  final void Function(Folder folder, bool shared) onChanged;
  final VoidCallback onOpenFolders;

  @override
  Widget build(BuildContext context) {
    final colors = context.hColors;
    final text = Theme.of(context).textTheme;
    return SectionCard(
      title: 'Shared folders',
      icon: Symbols.folder_rounded,
      trailing: HButton(
        label: const Text('Folders'),
        size: HButtonSize.sm,
        variant: HButtonVariant.light,
        onPressed: onOpenFolders,
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        spacing: 12,
        children: [
          Text(
            'Who can open each folder, guest access and Mac backups are set on the Folders page.',
            style: text.bodySmall?.copyWith(color: colors.mutedForeground),
          ),
          for (final folder in folders.shared)
            Row(
              spacing: 12,
              children: [
                Icon(Symbols.folder_rounded, color: colors.mutedForeground),
                Expanded(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Text(folder.name, style: text.bodyMedium),
                      Text(
                        !folder.network
                            ? 'Only in this web page'
                            : [
                                'Shared',
                                if (folder.guest) 'anyone on the network can view',
                                if (folder.timeMachine) 'Mac backups',
                              ].join(' · '),
                        style: text.bodySmall?.copyWith(color: colors.mutedForeground),
                      ),
                    ],
                  ),
                ),
                if (updating.contains(folder.id))
                  const HSpinner(size: 20)
                else
                  Semantics(
                    label: 'Share ${folder.name} on the network',
                    toggled: folder.network,
                    child: HSwitch(value: folder.network, onChanged: (v) => onChanged(folder, v)),
                  ),
              ],
            ),
          Row(
            spacing: 12,
            children: [
              Icon(Symbols.folder_special_rounded, color: colors.mutedForeground),
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text('My files', style: text.bodyMedium),
                    Text(
                      "Everyone's private folder; each person only sees their own",
                      style: text.bodySmall?.copyWith(color: colors.mutedForeground),
                    ),
                  ],
                ),
              ),
            ],
          ),
        ],
      ),
    );
  }
}

class _ConnectionsCard extends StatelessWidget {
  const _ConnectionsCard({required this.connections, required this.onRefresh});

  final List<Connection> connections;
  final VoidCallback onRefresh;

  @override
  Widget build(BuildContext context) {
    final colors = context.hColors;
    final text = Theme.of(context).textTheme;
    return SectionCard(
      title: 'Connected now',
      icon: Symbols.lan_rounded,
      trailing: HButton(
        icon: Symbols.refresh_rounded,
        tooltip: 'Refresh',
        variant: HButtonVariant.light,
        onPressed: onRefresh,
      ),
      child: connections.isEmpty
          ? Text('Nobody is connected right now.', style: text.bodyMedium?.copyWith(color: colors.mutedForeground))
          : Column(
              crossAxisAlignment: CrossAxisAlignment.stretch,
              spacing: 12,
              children: [
                for (final c in connections)
                  Row(
                    spacing: 12,
                    children: [
                      HAvatar(
                        size: HAvatarSize.sm,
                        child: Text(c.username.isEmpty ? '?' : c.username[0].toUpperCase()),
                      ),
                      Expanded(
                        child: Column(
                          crossAxisAlignment: CrossAxisAlignment.start,
                          children: [
                            Text(c.username == 'hornbill-guest' ? 'Guest' : c.username, style: text.bodyMedium),
                            Text(
                              [
                                'from ${c.machine}',
                                if (c.shares.isNotEmpty) 'using ${c.shares.join(', ')}',
                              ].join(' · '),
                              style: text.bodySmall?.copyWith(color: colors.mutedForeground),
                            ),
                          ],
                        ),
                      ),
                    ],
                  ),
              ],
            ),
    );
  }
}
