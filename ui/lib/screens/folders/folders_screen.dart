import 'package:hornbill/hornbill.dart';
import 'package:material_symbols_icons/symbols.dart';
import 'package:material_ui/material_ui.dart';

import '../../api/api_client.dart';
import '../../api/models.dart';
import '../../api/storage_models.dart';
import '../../util/format.dart';
import '../../widgets/access_editor.dart';
import '../../widgets/connect_help.dart';
import '../../widgets/feedback.dart';
import '../../widgets/section_card.dart';
import '../../widgets/switch_row.dart';

/// Folders: the places files are kept, and who can open each one.
/// Administrators manage them; members see the folders they can open.
class FoldersScreen extends StatefulWidget {
  const FoldersScreen({super.key, required this.api, required this.user, this.onOpenStorage});

  final ApiClient api;
  final User user;

  /// Shown to administrators when storage is not set up yet.
  final VoidCallback? onOpenStorage;

  @override
  State<FoldersScreen> createState() => _FoldersScreenState();
}

class _FoldersScreenState extends State<FoldersScreen> {
  FolderList? _list;
  List<UserSummary> _users = const [];

  /// How to reach the server from other devices (null if it could not be loaded).
  ConnectInfo? _connect;
  Object? _error;

  bool get _admin => widget.user.isAdmin;

  @override
  void initState() {
    super.initState();
    _load();
  }

  Future<void> _load() async {
    try {
      final list = await widget.api.folders();
      final users = _admin ? await widget.api.users() : const <UserSummary>[];
      final connect = await widget.api.connectInfo().then<ConnectInfo?>((c) => c, onError: (_) => null);
      if (mounted) {
        setState(() {
          _list = list;
          _users = users;
          _connect = connect;
          _error = null;
        });
      }
    } catch (e) {
      if (mounted) setState(() => _error = e);
    }
  }

  Future<void> _create() async {
    final created = await showHDialog<Folder>(
      context, useRootNavigator: false,
      builder: (_) => _FolderDialog(api: widget.api, users: _users, me: widget.user),
    );
    if (created != null && mounted) {
      showSuccess(context, 'Created "${created.name}"');
      _load();
    }
  }

  Future<void> _open(Folder folder) async {
    if (!_admin || folder.isPersonal) {
      await showHDialog<void>(context, useRootNavigator: false, builder: (_) => _FolderInfoDialog(folder: folder, connect: _connect));
      return;
    }
    final changed = await showHDialog<bool>(
      context, useRootNavigator: false,
      builder: (_) => _FolderDialog(api: widget.api, users: _users, me: widget.user, folder: folder),
    );
    if (changed == true && mounted) _load();
  }

  @override
  Widget build(BuildContext context) {
    final list = _list;
    final text = Theme.of(context).textTheme;
    final colors = context.hColors;
    if (_error != null && list == null) {
      return HStatusCard(status: HStatus.error, fullWidth: true, child: Text('Could not load folders: $_error'));
    }
    if (list == null) return const Padding(padding: EdgeInsets.all(48), child: Center(child: HSpinner()));

    if (!list.storageReady) {
      return HStatusCard(
        status: HStatus.info,
        fullWidth: true,
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          spacing: 12,
          children: [
            Text(
              _admin
                  ? 'Folders live on your storage drives. Set up storage first, and the usual folders '
                        '(Documents, Photos, Media and Backups) are created for you.'
                  : 'Storage has not been set up on this server yet. Ask your administrator.',
            ),
            if (_admin && widget.onOpenStorage != null)
              HButton(label: const Text('Set up storage'), size: HButtonSize.sm, onPressed: widget.onOpenStorage),
          ],
        ),
      );
    }

    final personal = list.folders.where((f) => f.isPersonal).toList();
    final shared = list.shared;
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      spacing: 16,
      children: [
        Wrap(
          alignment: WrapAlignment.spaceBetween,
          crossAxisAlignment: WrapCrossAlignment.center,
          spacing: 12,
          runSpacing: 8,
          children: [
            Text(
              _admin
                  ? 'Choose who can open each folder. "My files" is private to you.'
                  : 'These are the folders you can open.',
              style: text.bodyMedium?.copyWith(color: colors.mutedForeground),
            ),
            if (_admin)
              HButton(label: const Text('New folder'), icon: Symbols.create_new_folder_rounded, onPressed: _create),
          ],
        ),
        _FolderGrid(
          folders: [...personal, ...shared],
          users: _users,
          me: widget.user,
          onOpen: _open,
        ),
        if (shared.isEmpty && !_admin)
          Text(
            'No shared folders have been opened to you yet.',
            style: text.bodyMedium?.copyWith(color: colors.mutedForeground),
          ),
        if (!_admin && _connect != null && _connect!.enabled)
          SectionCard(
            title: 'Open your folders from your computer or phone',
            icon: Symbols.devices_rounded,
            child: ConnectHelp(info: _connect!),
          ),
      ],
    );
  }
}

/// Who can open a folder, in a few words.
String accessSummary(Folder folder, List<UserSummary> users, User me) {
  if (folder.isPersonal) return 'Only you';
  if (folder.access.isEmpty) return 'Nobody yet';
  final everyone = users.isNotEmpty && users.every((u) => folder.access.any((a) => a.userId == u.id));
  if (everyone) {
    return folder.access.every((a) => a.level == AccessLevel.edit) ? 'Everyone can edit' : 'Everyone can open';
  }
  if (folder.access.length == 1 && folder.access.first.userId == me.id) return 'Only you';
  final n = folder.access.length;
  return '$n ${n == 1 ? 'person' : 'people'}';
}

class _FolderGrid extends StatelessWidget {
  const _FolderGrid({required this.folders, required this.users, required this.me, required this.onOpen});

  final List<Folder> folders;
  final List<UserSummary> users;
  final User me;
  final ValueChanged<Folder> onOpen;

  @override
  Widget build(BuildContext context) {
    return LayoutBuilder(
      builder: (context, constraints) {
        final columns = constraints.maxWidth >= 900
            ? 3
            : constraints.maxWidth >= 560
            ? 2
            : 1;
        const gap = 12.0;
        final width = (constraints.maxWidth - gap * (columns - 1)) / columns;
        return Wrap(
          spacing: gap,
          runSpacing: gap,
          children: [
            for (final folder in folders)
              SizedBox(
                width: width,
                child: _FolderCard(
                  folder: folder,
                  subtitle: me.isAdmin
                      ? [
                          accessSummary(folder, users, me),
                          if (!folder.network) 'Not on the network',
                          if (folder.guest) 'Guests can view',
                          if (folder.timeMachine) 'Mac backups',
                        ].join(' · ')
                      : folder.isPersonal
                      ? 'Only you'
                      : accessLabel(folder.myAccess),
                  onTap: () => onOpen(folder),
                ),
              ),
          ],
        );
      },
    );
  }
}

class _FolderCard extends StatelessWidget {
  const _FolderCard({required this.folder, required this.subtitle, required this.onTap});

  final Folder folder;
  final String subtitle;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final colors = context.hColors;
    final text = Theme.of(context).textTheme;
    return HCard(
      onTap: onTap,
      padding: const EdgeInsets.all(16),
      child: Row(
        spacing: 12,
        children: [
          HAvatar(
            radius: HAvatarRadius.rounded,
            backgroundColor: colors.primary.soft,
            foregroundColor: colors.primary.onSoft,
            child: Icon(folder.isPersonal ? Symbols.folder_special_rounded : Symbols.folder_rounded, size: 22),
          ),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(folder.title, style: text.titleSmall, overflow: TextOverflow.ellipsis),
                Row(
                  spacing: 4,
                  children: [
                    Icon(
                      folder.isPersonal ? Symbols.lock_rounded : Symbols.group_rounded,
                      size: 14,
                      color: colors.mutedForeground,
                    ),
                    Flexible(
                      child: Text(
                        subtitle,
                        style: text.bodySmall?.copyWith(color: colors.mutedForeground),
                        overflow: TextOverflow.ellipsis,
                      ),
                    ),
                  ],
                ),
              ],
            ),
          ),
          Icon(Symbols.chevron_right_rounded, color: colors.mutedForeground),
        ],
      ),
    );
  }
}

/// Read-only details: for members, and for an administrator's own "My files".
class _FolderInfoDialog extends StatelessWidget {
  const _FolderInfoDialog({required this.folder, required this.connect});

  final Folder folder;
  final ConnectInfo? connect;

  @override
  Widget build(BuildContext context) {
    final message = folder.isPersonal
        ? 'Your private folder. Nobody else can open it, not even administrators.'
        : folder.myAccess == AccessLevel.edit
        ? 'You can open, add, change and delete files in this folder.'
        : 'You can open and copy files in this folder, but not change them.';
    final connect = this.connect;
    return HDialog(
      title: Text(folder.title),
      maxWidth: 520,
      content: [
        Text(message),
        const SizedBox(height: 16),
        if (connect == null || !connect.enabled || !folder.network)
          const HStatusCard(
            status: HStatus.info,
            fullWidth: true,
            child: Text('This folder cannot be opened from other devices right now: network sharing is turned off.'),
          )
        else ...[
          Text('Open it from your computer or phone', style: Theme.of(context).textTheme.titleSmall),
          const SizedBox(height: 12),
          ConnectHelp(info: connect, share: folder.shareName),
        ],
      ],
      actions: [HButton(label: const Text('Close'), onPressed: () => Navigator.pop(context))],
    );
  }
}

/// Create a folder, or change a shared folder's name, access, or delete it.
class _FolderDialog extends StatefulWidget {
  const _FolderDialog({required this.api, required this.users, required this.me, this.folder});

  final ApiClient api;
  final List<UserSummary> users;
  final User me;
  final Folder? folder;

  @override
  State<_FolderDialog> createState() => _FolderDialogState();
}

class _FolderDialogState extends State<_FolderDialog> {
  late final _name = TextEditingController(text: widget.folder?.name ?? '');
  late Map<int, AccessLevel> _access = widget.folder == null
      // New folders: everyone can edit, like a shared family drive.
      ? {for (final u in widget.users) u.id: AccessLevel.edit}
      : {for (final a in widget.folder!.access) a.userId: a.level};
  late bool _network = widget.folder?.network ?? true;
  late bool _guest = widget.folder?.guest ?? false;
  late bool _timeMachine = widget.folder?.timeMachine ?? false;
  bool _busy = false;
  String? _nameError;

  bool get _editing => widget.folder != null;

  @override
  void dispose() {
    _name.dispose();
    super.dispose();
  }

  List<AccessEntry> get _entries => [for (final e in _access.entries) AccessEntry(e.key, e.value)];

  Future<void> _save() async {
    final name = _name.text.trim();
    if (name.isEmpty) {
      setState(() => _nameError = 'Enter a name.');
      return;
    }
    setState(() {
      _busy = true;
      _nameError = null;
    });
    try {
      if (_editing) {
        final f = widget.folder!;
        await widget.api.updateFolder(
          f.id,
          name: name == f.name ? null : name,
          access: _entries,
          network: _network == f.network ? null : _network,
          guest: _guest == f.guest ? null : _guest,
          timeMachine: _timeMachine == f.timeMachine ? null : _timeMachine,
        );
        if (mounted) {
          showSuccess(context, 'Saved "$name"');
          Navigator.pop(context, true);
        }
      } else {
        final folder = await widget.api.createFolder(name, _entries);
        if (mounted) Navigator.pop(context, folder);
      }
    } on ApiException catch (e) {
      if (!mounted) return;
      if (e.code == 'invalid_name' || e.code == 'exists') {
        setState(() => _nameError = e.message);
      } else {
        showError(context, e);
      }
    } catch (e) {
      if (mounted) showError(context, e);
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _delete() async {
    final folder = widget.folder!;
    setState(() => _busy = true);
    int? size;
    try {
      size = await widget.api.folderSize(folder.id);
    } catch (_) {
      // Size is only informative.
    }
    if (!mounted) return;
    setState(() => _busy = false);
    final ok = await confirmByTyping(
      context,
      title: 'Delete "${folder.name}"?',
      message: [
        Text(
          size == null
              ? 'The folder and every file in it will be permanently deleted.'
              : size == 0
              ? 'The folder is empty. It will be removed.'
              : 'The folder and the ${formatBytes(size)} of files in it will be permanently deleted. '
                    'This cannot be undone.',
        ),
      ],
      word: folder.name,
      confirmLabel: 'Delete folder',
    );
    if (!ok || !mounted) return;
    setState(() => _busy = true);
    try {
      await widget.api.deleteFolder(folder.id, folder.name);
      if (mounted) {
        showSuccess(context, 'Deleted "${folder.name}"');
        Navigator.pop(context, true);
      }
    } catch (e) {
      if (mounted) {
        showError(context, e);
        setState(() => _busy = false);
      }
    }
  }

  @override
  Widget build(BuildContext context) {
    final colors = context.hColors;
    final text = Theme.of(context).textTheme;
    return HDialog(
      title: Text(_editing ? widget.folder!.name : 'New folder'),
      maxWidth: 560,
      content: [
        HTextField(
          label: 'Name',
          hintText: 'Recipes',
          controller: _name,
          autofocus: !_editing,
          errorText: _nameError,
          maxLength: 64,
          textCapitalization: TextCapitalization.sentences,
        ),
        const SizedBox(height: 20),
        Text('Who can open it', style: text.titleSmall),
        Text(
          'People with "Can view" can open and copy files; "Can edit" can also add, change and delete them.',
          style: text.bodySmall?.copyWith(color: colors.mutedForeground),
        ),
        const SizedBox(height: 12),
        AccessEditor<int>(
          rows: [
            for (final u in widget.users)
              AccessRow(
                key: u.id,
                title: u.id == widget.me.id ? '${u.displayName} (you)' : u.displayName,
                subtitle: [if (u.isAdmin) 'Administrator', if (u.disabled) 'Turned off'].join(' · ').ifEmpty(null),
                leading: HAvatar(size: HAvatarSize.sm, child: Text(u.initials)),
              ),
          ],
          value: _access,
          onChanged: (next) => setState(() => _access = next),
        ),
        if (_editing) ...[
          const SizedBox(height: 24),
          Text('On the network', style: text.titleSmall),
          const SizedBox(height: 12),
          SwitchRow(
            title: 'Shared on the network',
            description: 'People above can open it from their computers and phones.',
            value: _network,
            onChanged: (v) => setState(() => _network = v),
          ),
          const SizedBox(height: 12),
          SwitchRow(
            title: 'Anyone on my network can view',
            description: _guest
                ? 'Anyone connected to your network can open and copy these files without a password.'
                : 'Handy for smart TVs and media players that cannot sign in. Files can be viewed, not changed.',
            value: _guest && _network,
            onChanged: _network ? (v) => setState(() => _guest = v) : null,
          ),
          const SizedBox(height: 12),
          SwitchRow(
            title: 'Mac backups (Time Machine)',
            description: 'Macs of people who can edit this folder can back up to it automatically.',
            value: _timeMachine && _network,
            onChanged: _network ? (v) => setState(() => _timeMachine = v) : null,
          ),
          const SizedBox(height: 24),
          Align(
            alignment: Alignment.centerLeft,
            child: HButton(
              label: const Text('Delete folder…'),
              icon: Symbols.delete_rounded,
              variant: HButtonVariant.light,
              color: HButtonColor.danger,
              size: HButtonSize.sm,
              onPressed: _busy ? null : _delete,
            ),
          ),
        ],
      ],
      actions: [
        HButton(
          label: const Text('Cancel'),
          variant: HButtonVariant.light,
          color: HButtonColor.defaultColor,
          onPressed: () => Navigator.pop(context),
        ),
        HButton(
          label: Text(_editing ? 'Save' : 'Create folder'),
          isLoading: _busy,
          onPressed: _busy ? null : _save,
        ),
      ],
    );
  }
}

extension on String {
  String? ifEmpty(String? fallback) => isEmpty ? fallback : this;
}
