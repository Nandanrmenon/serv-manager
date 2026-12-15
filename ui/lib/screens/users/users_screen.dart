import 'package:hornbill/hornbill.dart';
import 'package:material_symbols_icons/symbols.dart';
import 'package:material_ui/material_ui.dart';

import '../../api/api_client.dart';
import '../../api/models.dart';
import '../../api/storage_models.dart';
import '../../widgets/access_editor.dart';
import '../../widgets/feedback.dart';

final _usernamePattern = RegExp(r'^[a-z_][a-z0-9_-]{0,31}$');

/// Lowercase first name, as a starting point the person can change.
String suggestUsername(String name) {
  final first = name.trim().toLowerCase().split(RegExp(r'\s+')).first;
  final cleaned = first.replaceAll(RegExp(r'[^a-z0-9_-]'), '');
  if (cleaned.isEmpty) return '';
  final candidate = RegExp(r'^[0-9-]').hasMatch(cleaned) ? 'u$cleaned' : cleaned;
  return candidate.length > 32 ? candidate.substring(0, 32) : candidate;
}

/// Users: the people who can sign in and open folders.
class UsersScreen extends StatefulWidget {
  const UsersScreen({super.key, required this.api, required this.me, required this.onMeChanged});

  final ApiClient api;
  final User me;

  /// The signed-in administrator changed their own name or role.
  final ValueChanged<UserSummary> onMeChanged;

  @override
  State<UsersScreen> createState() => _UsersScreenState();
}

class _UsersScreenState extends State<UsersScreen> {
  List<UserSummary>? _users;
  FolderList? _folders;
  Object? _error;

  @override
  void initState() {
    super.initState();
    _load();
  }

  Future<void> _load() async {
    try {
      final users = await widget.api.users();
      final folders = await widget.api.folders();
      if (mounted) {
        setState(() {
          _users = users;
          _folders = folders;
          _error = null;
        });
      }
    } catch (e) {
      if (mounted) setState(() => _error = e);
    }
  }

  Future<void> _add() async {
    final created = await showHDialog<UserSummary>(
      context,
      builder: (_) => _AddUserDialog(
        api: widget.api,
        folders: _folders?.shared ?? const [],
        takenUsernames: {for (final u in _users ?? const <UserSummary>[]) u.username},
      ),
    );
    if (created != null && mounted) {
      showSuccess(
        context,
        'Added ${created.displayName}',
        description: 'They can sign in as "${created.username}" with the password you chose.',
      );
      _load();
    }
  }

  Future<void> _edit(UserSummary user) async {
    final result = await showHDialog<Object>(
      context,
      builder: (_) => _EditUserDialog(api: widget.api, user: user, isMe: user.id == widget.me.id),
    );
    if (!mounted || result == null) return;
    if (result is UserSummary && result.id == widget.me.id) widget.onMeChanged(result);
    _load();
  }

  @override
  Widget build(BuildContext context) {
    final users = _users;
    final colors = context.hColors;
    final text = Theme.of(context).textTheme;
    if (_error != null && users == null) {
      return HStatusCard(status: HStatus.error, fullWidth: true, child: Text('Could not load users: $_error'));
    }
    if (users == null) return const Padding(padding: EdgeInsets.all(48), child: Center(child: HSpinner()));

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
              'Everyone gets their own private folder. Administrators can also manage the server.',
              style: text.bodyMedium?.copyWith(color: colors.mutedForeground),
            ),
            HButton(label: const Text('Add person'), icon: Symbols.person_add_rounded, onPressed: _add),
          ],
        ),
        HCard(
          padding: const EdgeInsets.all(8),
          child: HListView(
            padding: EdgeInsets.zero,
            items: [
              for (final user in users)
                HListTile(
                  leading: HAvatar(child: Text(user.initials)),
                  title: Text(user.id == widget.me.id ? '${user.displayName} (you)' : user.displayName),
                  subtitle: Text(user.username),
                  suffix: Row(
                    mainAxisSize: MainAxisSize.min,
                    spacing: 8,
                    children: [
                      if (user.disabled)
                        const HChip(label: 'Turned off', iconData: Symbols.block_rounded, type: ChipType.dangerContainer),
                      HChip(
                        label: user.isAdmin ? 'Administrator' : 'Member',
                        type: user.isAdmin ? ChipType.primaryContainer : ChipType.secondaryContainer,
                      ),
                      Icon(Symbols.chevron_right_rounded, color: colors.mutedForeground),
                    ],
                  ),
                  onTap: () => _edit(user),
                ),
            ],
          ),
        ),
      ],
    );
  }
}

class _RoleSwitch extends StatelessWidget {
  const _RoleSwitch({required this.title, required this.description, required this.value, this.onChanged});

  final String title;
  final String description;
  final bool value;
  final ValueChanged<bool>? onChanged;

  @override
  Widget build(BuildContext context) {
    final colors = context.hColors;
    final text = Theme.of(context).textTheme;
    return Row(
      spacing: 16,
      children: [
        Expanded(
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Text(title, style: text.bodyMedium),
              Text(description, style: text.bodySmall?.copyWith(color: colors.mutedForeground)),
            ],
          ),
        ),
        Opacity(
          opacity: onChanged == null ? 0.5 : 1,
          child: IgnorePointer(
            ignoring: onChanged == null,
            child: HSwitch(value: value, onChanged: onChanged ?? (_) {}),
          ),
        ),
      ],
    );
  }
}

class _AddUserDialog extends StatefulWidget {
  const _AddUserDialog({required this.api, required this.folders, required this.takenUsernames});

  final ApiClient api;
  final List<Folder> folders;
  final Set<String> takenUsernames;

  @override
  State<_AddUserDialog> createState() => _AddUserDialogState();
}

class _AddUserDialogState extends State<_AddUserDialog> {
  final _name = TextEditingController();
  final _username = TextEditingController();
  final _password = TextEditingController();
  final _confirm = TextEditingController();
  bool _usernameEdited = false;
  bool _admin = false;
  // Everyone can edit the shared folders, except Backups, which starts out for administrators.
  late Map<int, AccessLevel> _access = {
    for (final f in widget.folders)
      if (f.name.toLowerCase() != 'backups') f.id: AccessLevel.edit,
  };
  Map<String, String> _errors = const {};
  bool _busy = false;

  @override
  void initState() {
    super.initState();
    _name.addListener(() {
      if (!_usernameEdited) _username.text = suggestUsername(_name.text);
    });
  }

  @override
  void dispose() {
    for (final c in [_name, _username, _password, _confirm]) {
      c.dispose();
    }
    super.dispose();
  }

  Map<String, String> _validate() => {
    if (_name.text.trim().isEmpty) 'name': 'Enter their name.',
    if (!_usernamePattern.hasMatch(_username.text))
      'username': 'Use lowercase letters, numbers, - or _, starting with a letter.'
    else if (widget.takenUsernames.contains(_username.text))
      'username': 'Someone already has this username.',
    if (_password.text.length < 8) 'password': 'Use at least 8 characters.',
    if (_confirm.text != _password.text) 'confirm': 'The passwords do not match.',
  };

  Future<void> _submit() async {
    final errors = _validate();
    setState(() => _errors = errors);
    if (errors.isNotEmpty) return;
    setState(() => _busy = true);
    try {
      final user = await widget.api.createUser(
        username: _username.text,
        displayName: _name.text.trim(),
        password: _password.text,
        isAdmin: _admin,
        access: _access,
      );
      if (mounted) Navigator.pop(context, user);
    } on ApiException catch (e) {
      if (!mounted) return;
      if (e.code.contains('username') || e.code == 'exists' || e.code == 'reserved') {
        setState(() => _errors = {'username': e.message});
      } else {
        showError(context, e);
      }
    } catch (e) {
      if (mounted) showError(context, e);
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final colors = context.hColors;
    final text = Theme.of(context).textTheme;
    return HDialog(
      title: const Text('Add person'),
      maxWidth: 560,
      content: [
        HTextField(
          label: 'Name',
          hintText: 'e.g. Sam Morgan',
          controller: _name,
          autofocus: true,
          errorText: _errors['name'],
          textCapitalization: TextCapitalization.words,
        ),
        const SizedBox(height: 16),
        HTextField(
          label: 'Username',
          description: 'Used to sign in and to open shared folders.',
          controller: _username,
          autocorrect: false,
          errorText: _errors['username'],
          onChanged: (_) => _usernameEdited = true,
        ),
        const SizedBox(height: 16),
        HTextField(
          label: 'Password',
          controller: _password,
          obscureText: true,
          errorText: _errors['password'],
        ),
        const SizedBox(height: 16),
        HTextField(
          label: 'Type the password again',
          controller: _confirm,
          obscureText: true,
          errorText: _errors['confirm'],
          onFieldSubmitted: (_) => _submit(),
        ),
        const SizedBox(height: 20),
        _RoleSwitch(
          title: 'Administrator',
          description: 'Can add people, change folders and storage, and install apps.',
          value: _admin,
          onChanged: (v) => setState(() => _admin = v),
        ),
        if (widget.folders.isNotEmpty) ...[
          const SizedBox(height: 24),
          Text('Folders they can open', style: text.titleSmall),
          Text(
            'They also get their own private folder.',
            style: text.bodySmall?.copyWith(color: colors.mutedForeground),
          ),
          const SizedBox(height: 12),
          AccessEditor<int>(
            rows: [
              for (final f in widget.folders)
                AccessRow(key: f.id, title: f.name, leading: Icon(Symbols.folder_rounded, color: colors.mutedForeground)),
            ],
            value: _access,
            onChanged: (next) => setState(() => _access = next),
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
        HButton(label: const Text('Add person'), isLoading: _busy, onPressed: _busy ? null : _submit),
      ],
    );
  }
}

/// Returns the updated [UserSummary], `true` if the user was removed, or null.
class _EditUserDialog extends StatefulWidget {
  const _EditUserDialog({required this.api, required this.user, required this.isMe});

  final ApiClient api;
  final UserSummary user;
  final bool isMe;

  @override
  State<_EditUserDialog> createState() => _EditUserDialogState();
}

class _EditUserDialogState extends State<_EditUserDialog> {
  late final _name = TextEditingController(text: widget.user.displayName);
  late final _username = TextEditingController(text: widget.user.username);
  late bool _admin = widget.user.isAdmin;
  late bool _disabled = widget.user.disabled;
  String? _nameError;
  bool _busy = false;

  @override
  void dispose() {
    _name.dispose();
    _username.dispose();
    super.dispose();
  }

  Future<void> _save() async {
    final name = _name.text.trim();
    if (name.isEmpty) {
      setState(() => _nameError = 'Enter their name.');
      return;
    }
    final u = widget.user;
    setState(() {
      _busy = true;
      _nameError = null;
    });
    try {
      final updated = await widget.api.updateUser(
        u.id,
        displayName: name == u.displayName ? null : name,
        isAdmin: _admin == u.isAdmin ? null : _admin,
        disabled: _disabled == u.disabled ? null : _disabled,
      );
      if (mounted) {
        showSuccess(context, 'Saved ${updated.displayName}');
        Navigator.pop(context, updated);
      }
    } catch (e) {
      if (mounted) showError(context, e);
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _resetPassword() async {
    final password = await showHDialog<String>(context, builder: (_) => _NewPasswordDialog(name: widget.user.displayName));
    if (password == null || !mounted) return;
    final ok = await guarded(context, () => widget.api.resetPassword(widget.user.id, password));
    if (ok && mounted) {
      showSuccess(
        context,
        'Password changed',
        description: '${widget.user.displayName} can now sign in with the new password.',
      );
    }
  }

  Future<void> _remove() async {
    final keepFiles = await showHDialog<bool>(context, builder: (_) => _RemoveUserDialog(user: widget.user));
    if (keepFiles == null || !mounted) return;
    setState(() => _busy = true);
    try {
      final keptAs = await widget.api.deleteUser(widget.user.id, keepFiles: keepFiles);
      if (!mounted) return;
      showSuccess(
        context,
        'Removed ${widget.user.displayName}',
        description: keptAs == null ? null : 'Their files are now in the folder "$keptAs".',
      );
      Navigator.pop(context, true);
    } catch (e) {
      if (mounted) {
        showError(context, e);
        setState(() => _busy = false);
      }
    }
  }

  @override
  Widget build(BuildContext context) {
    final u = widget.user;
    return HDialog(
      title: Text(u.displayName),
      maxWidth: 520,
      content: [
        HTextField(label: 'Name', controller: _name, errorText: _nameError, textCapitalization: TextCapitalization.words),
        const SizedBox(height: 8),
        HTextField(
          label: 'Username',
          controller: _username,
          readOnly: true,
          description: 'Usernames cannot be changed.',
        ),
        const SizedBox(height: 20),
        _RoleSwitch(
          title: 'Administrator',
          description: widget.isMe
              ? 'You cannot remove your own administrator role.'
              : 'Can add people, change folders and storage, and install apps.',
          value: _admin,
          onChanged: widget.isMe ? null : (v) => setState(() => _admin = v),
        ),
        const SizedBox(height: 16),
        _RoleSwitch(
          title: 'Turned off',
          description: widget.isMe
              ? 'You cannot turn off your own account.'
              : 'They cannot sign in or open folders. Their files are kept.',
          value: _disabled,
          onChanged: widget.isMe ? null : (v) => setState(() => _disabled = v),
        ),
        const SizedBox(height: 24),
        Wrap(
          spacing: 8,
          runSpacing: 8,
          children: [
            if (!widget.isMe)
              HButton(
                label: const Text('Set a new password…'),
                icon: Symbols.password_rounded,
                variant: HButtonVariant.bordered,
                color: HButtonColor.defaultColor,
                size: HButtonSize.sm,
                onPressed: _busy ? null : _resetPassword,
              ),
            if (!widget.isMe)
              HButton(
                label: const Text('Remove…'),
                icon: Symbols.person_remove_rounded,
                variant: HButtonVariant.light,
                color: HButtonColor.danger,
                size: HButtonSize.sm,
                onPressed: _busy ? null : _remove,
              ),
          ],
        ),
        if (widget.isMe)
          const Text('To change your own password, go to Settings.'),
      ],
      actions: [
        HButton(
          label: const Text('Cancel'),
          variant: HButtonVariant.light,
          color: HButtonColor.defaultColor,
          onPressed: () => Navigator.pop(context),
        ),
        HButton(label: const Text('Save'), isLoading: _busy, onPressed: _busy ? null : _save),
      ],
    );
  }
}

class _NewPasswordDialog extends StatefulWidget {
  const _NewPasswordDialog({required this.name});

  final String name;

  @override
  State<_NewPasswordDialog> createState() => _NewPasswordDialogState();
}

class _NewPasswordDialogState extends State<_NewPasswordDialog> {
  final _password = TextEditingController();
  final _confirm = TextEditingController();
  Map<String, String> _errors = const {};

  @override
  void dispose() {
    _password.dispose();
    _confirm.dispose();
    super.dispose();
  }

  void _submit() {
    final errors = {
      if (_password.text.length < 8) 'password': 'Use at least 8 characters.',
      if (_confirm.text != _password.text) 'confirm': 'The passwords do not match.',
    };
    setState(() => _errors = errors);
    if (errors.isEmpty) Navigator.pop(context, _password.text);
  }

  @override
  Widget build(BuildContext context) {
    return HDialog(
      title: Text('New password for ${widget.name}'),
      maxWidth: 440,
      content: [
        Text('They will be signed out everywhere and will need the new password.'),
        const SizedBox(height: 16),
        HTextField(
          label: 'New password',
          controller: _password,
          obscureText: true,
          autofocus: true,
          errorText: _errors['password'],
        ),
        const SizedBox(height: 16),
        HTextField(
          label: 'Type it again',
          controller: _confirm,
          obscureText: true,
          errorText: _errors['confirm'],
          onFieldSubmitted: (_) => _submit(),
        ),
      ],
      actions: [
        HButton(
          label: const Text('Cancel'),
          variant: HButtonVariant.light,
          color: HButtonColor.defaultColor,
          onPressed: () => Navigator.pop(context),
        ),
        HButton(label: const Text('Set password'), onPressed: _submit),
      ],
    );
  }
}

/// Returns whether to keep the person's files, or null if cancelled.
class _RemoveUserDialog extends StatefulWidget {
  const _RemoveUserDialog({required this.user});

  final UserSummary user;

  @override
  State<_RemoveUserDialog> createState() => _RemoveUserDialogState();
}

class _RemoveUserDialogState extends State<_RemoveUserDialog> {
  bool _keep = true;

  @override
  Widget build(BuildContext context) {
    final name = widget.user.displayName;
    return HDialog(
      title: Text('Remove $name?'),
      maxWidth: 480,
      content: [
        Text('$name will no longer be able to sign in or open any folder.'),
        const SizedBox(height: 16),
        HCheckBox(
          value: _keep,
          onChanged: (v) => setState(() => _keep = v),
          label: Text("Keep $name's private files (moved to a folder that administrators can open)"),
        ),
        if (!_keep) ...[
          const SizedBox(height: 12),
          const HStatusCard(
            status: HStatus.warning,
            fullWidth: true,
            child: Text('Their private files will be permanently deleted.'),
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
          label: Text('Remove $name'),
          color: HButtonColor.danger,
          onPressed: () => Navigator.pop(context, _keep),
        ),
      ],
    );
  }
}
