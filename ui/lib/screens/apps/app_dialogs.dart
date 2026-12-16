import 'package:flutter/services.dart';
import 'package:hornbill/hornbill.dart';
import 'package:material_ui/material_ui.dart';

import '../../api/api_client.dart';
import '../../api/app_models.dart';
import '../../api/storage_models.dart';
import '../../widgets/feedback.dart';
import '../../widgets/switch_row.dart';
import 'app_icon.dart';

HButton _cancel(BuildContext context, [Object? result]) => HButton(
  label: const Text('Cancel'),
  variant: HButtonVariant.light,
  color: HButtonColor.defaultColor,
  onPressed: () => Navigator.pop(context, result),
);

/// Installs an app, or changes an installed app's settings. Pops with the job.
class AppSettingsDialog extends StatefulWidget {
  const AppSettingsDialog({super.key, required this.api, required this.app, required this.folders});

  final ApiClient api;
  final StoreApp app;
  final List<Folder> folders;

  @override
  State<AppSettingsDialog> createState() => _AppSettingsDialogState();
}

class _AppSettingsDialogState extends State<AppSettingsDialog> {
  final Map<String, TextEditingController> _ports = {};
  final Map<String, int?> _folders = {};
  bool _busy = false;
  String? _error;

  bool get _installing => widget.app.installed == null;

  @override
  void initState() {
    super.initState();
    final current = widget.app.installed?.settings ?? const {};
    for (final s in widget.app.editableSettings) {
      if (s.type == AppSettingType.port) {
        _ports[s.key] = TextEditingController(text: '${current[s.key] ?? s.defaultPort ?? ''}');
      } else {
        final byDefault = widget.folders
            .where((f) => f.name.toLowerCase() == s.defaultFolder?.toLowerCase())
            .firstOrNull
            ?.id;
        final chosen = current[s.key] ?? byDefault;
        _folders[s.key] = widget.folders.any((f) => f.id == chosen) ? chosen : null;
      }
    }
  }

  @override
  void dispose() {
    for (final c in _ports.values) {
      c.dispose();
    }
    super.dispose();
  }

  Future<void> _save() async {
    final settings = <String, int>{};
    for (final s in widget.app.editableSettings) {
      if (s.type == AppSettingType.port) {
        final port = int.tryParse(_ports[s.key]!.text.trim());
        if (port == null) {
          setState(() => _error = '${s.label}: enter a number.');
          return;
        }
        settings[s.key] = port;
      } else {
        final id = _folders[s.key];
        if (id == null) {
          setState(() => _error = '${s.label}: choose a folder.');
          return;
        }
        settings[s.key] = id;
      }
    }
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      final job = _installing
          ? await widget.api.installApp(widget.app.id, settings)
          : await widget.api.changeAppSettings(widget.app.id, settings);
      if (mounted) Navigator.pop(context, job);
    } on ApiException catch (e) {
      if (mounted) setState(() => _error = e.message);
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
    final app = widget.app;
    return HDialog(
      title: Text(_installing ? 'Install ${app.name}' : '${app.name} settings'),
      maxWidth: 520,
      content: [
        if (_installing) ...[
          Row(
            spacing: 12,
            children: [
              AppIcon(icon: app.icon),
              Expanded(child: Text(app.summary, style: text.bodyMedium)),
            ],
          ),
          const SizedBox(height: 16),
        ],
        if (app.editableSettings.isEmpty)
          Text('${app.name} has nothing to set up here.', style: text.bodyMedium)
        else
          Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            spacing: 16,
            children: [
              for (final s in app.editableSettings)
                if (s.type == AppSettingType.port)
                  HTextField(
                    label: s.label,
                    description: s.description ?? 'The page opens at this number after the server\'s address.',
                    controller: _ports[s.key],
                    keyboardType: TextInputType.number,
                    inputFormatters: [FilteringTextInputFormatter.digitsOnly],
                    maxLength: 5,
                  )
                else
                  HSelect<int>(
                    label: s.label,
                    description:
                        s.description ??
                        (s.editAccess ? '${app.name} can change files in it.' : '${app.name} can view it, not change it.'),
                    placeholder: 'Choose a folder',
                    items: [for (final f in widget.folders) HSelectItem(value: f.id, label: f.name)],
                    value: _folders[s.key],
                    onChanged: (id) => setState(() => _folders[s.key] = id),
                  ),
            ],
          ),
        if (_installing && app.isDocker) ...[
          const SizedBox(height: 16),
          Text(
            'Version ${app.version}. ${app.name} keeps this version until you choose to update it.',
            style: text.bodySmall?.copyWith(color: colors.mutedForeground),
          ),
        ],
        if (!_installing) ...[
          const SizedBox(height: 16),
          Text(
            '${app.name} restarts with the new settings. Its version stays the same.',
            style: text.bodySmall?.copyWith(color: colors.mutedForeground),
          ),
        ],
        if (_error != null) ...[
          const SizedBox(height: 16),
          HStatusCard(status: HStatus.error, fullWidth: true, child: Text(_error!)),
        ],
      ],
      actions: [
        _cancel(context),
        HButton(label: Text(_installing ? 'Install' : 'Save'), isLoading: _busy, onPressed: _busy ? null : _save),
      ],
    );
  }
}

/// Explains what updating does before it happens.
Future<bool> confirmUpdate(BuildContext context, StoreApp app) async {
  final from = app.installed?.version ?? 'the installed version';
  final result = await showHDialog<bool>(
    context, useRootNavigator: false,
    builder: (context) {
      final text = Theme.of(context).textTheme;
      return HDialog(
        title: Text('Update ${app.name} to ${app.version}?'),
        maxWidth: 500,
        content: [
          if (app.updateNotes != null) ...[
            Text('What changes', style: text.titleSmall),
            const SizedBox(height: 4),
            Text(app.updateNotes!),
            const SizedBox(height: 16),
          ],
          Text(
            '${app.name} stops for a few minutes. Before updating, HornbillOS keeps a copy of its data. '
            'If $from → ${app.version} does not start, ${app.name} goes back to $from by itself. '
            'If you are unhappy with the new version later, use "Undo update".',
          ),
        ],
        actions: [
          _cancel(context, false),
          HButton(label: const Text('Update'), onPressed: () => Navigator.pop(context, true)),
        ],
      );
    },
  );
  return result ?? false;
}

/// Asks how to remove an app. Returns whether to delete its data, or null to cancel.
Future<bool?> confirmRemove(BuildContext context, StoreApp app) async {
  final deleteData = await showHDialog<bool>(context, useRootNavigator: false, builder: (_) => _RemoveDialog(app: app));
  if (deleteData != true || !context.mounted) return deleteData;
  final sure = await confirmByTyping(
    context,
    title: 'Delete ${app.name}\'s data?',
    message: [
      Text(
        'Everything ${app.name} keeps for itself (its accounts, settings and library) is deleted for good. '
        'Your folders and the files in them are not touched.',
      ),
    ],
    word: app.name,
    confirmLabel: 'Remove and delete',
  );
  return sure ? true : null;
}

class _RemoveDialog extends StatefulWidget {
  const _RemoveDialog({required this.app});

  final StoreApp app;

  @override
  State<_RemoveDialog> createState() => _RemoveDialogState();
}

class _RemoveDialogState extends State<_RemoveDialog> {
  bool _deleteData = false;

  @override
  Widget build(BuildContext context) {
    final app = widget.app;
    return HDialog(
      title: Text('Remove ${app.name}?'),
      maxWidth: 480,
      content: [
        Text('${app.name} is stopped and removed. The files in your folders stay where they are.'),
        if (app.isDocker) ...[
          const SizedBox(height: 16),
          SwitchRow(
            title: 'Also delete ${app.name}\'s own data',
            description: _deleteData
                ? 'Its accounts, settings and library are deleted for good.'
                : 'Kept, so installing ${app.name} again picks up where you left off.',
            value: _deleteData,
            onChanged: (v) => setState(() => _deleteData = v),
          ),
        ],
      ],
      actions: [
        _cancel(context),
        HButton(label: const Text('Remove'), color: HButtonColor.danger, onPressed: () => Navigator.pop(context, _deleteData)),
      ],
    );
  }
}

/// Shown once an app is installed: what to do first.
class InstalledDialog extends StatelessWidget {
  const InstalledDialog({super.key, required this.app, required this.onOpen});

  final StoreApp app;
  final void Function(StoreApp app) onOpen;

  @override
  Widget build(BuildContext context) {
    final canOpen = app.webUri(Uri.base) != null;
    return HDialog(
      title: Text('${app.name} is installed'),
      maxWidth: 480,
      content: [
        Text(app.notes ?? '${app.name} is running.'),
      ],
      actions: [
        HButton(
          label: const Text('Close'),
          variant: HButtonVariant.light,
          color: HButtonColor.defaultColor,
          onPressed: () => Navigator.pop(context),
        ),
        if (canOpen)
          HButton(
            label: Text('Open ${app.name}'),
            onPressed: () {
              onOpen(app);
              Navigator.pop(context);
            },
          ),
      ],
    );
  }
}

class AboutAppDialog extends StatelessWidget {
  const AboutAppDialog({super.key, required this.app});

  final StoreApp app;

  @override
  Widget build(BuildContext context) {
    final colors = context.hColors;
    final text = Theme.of(context).textTheme;
    return HDialog(
      title: Text(app.name),
      maxWidth: 520,
      content: [
        Row(
          spacing: 12,
          children: [
            AppIcon(icon: app.icon),
            Expanded(child: Text(app.summary, style: text.bodyMedium)),
          ],
        ),
        const SizedBox(height: 16),
        Text(app.description),
        const SizedBox(height: 16),
        Text(
          [
            if (app.version != null) 'Version ${app.version}' else 'Installed from Ubuntu and kept up to date by it',
            ?app.website,
          ].join(' · '),
          style: text.bodySmall?.copyWith(color: colors.mutedForeground),
        ),
      ],
      actions: [
        HButton(
          label: const Text('Close'),
          variant: HButtonVariant.light,
          color: HButtonColor.defaultColor,
          onPressed: () => Navigator.pop(context),
        ),
      ],
    );
  }
}

/// The app's recent log, for working out why it is not running.
class AppLogDialog extends StatefulWidget {
  const AppLogDialog({super.key, required this.api, required this.app});

  final ApiClient api;
  final StoreApp app;

  @override
  State<AppLogDialog> createState() => _AppLogDialogState();
}

class _AppLogDialogState extends State<AppLogDialog> {
  String? _text;
  Object? _error;

  @override
  void initState() {
    super.initState();
    _load();
  }

  Future<void> _load() async {
    try {
      final text = await widget.api.appLog(widget.app.id);
      if (mounted) setState(() => _text = text.trim().isEmpty ? '(The log is empty.)' : text);
    } catch (e) {
      if (mounted) setState(() => _error = e);
    }
  }

  @override
  Widget build(BuildContext context) {
    final colors = context.hColors;
    return HDialog(
      title: Text('${widget.app.name} log'),
      maxWidth: 900,
      content: [
        if (_error != null)
          HStatusCard(status: HStatus.error, fullWidth: true, child: Text('$_error'))
        else if (_text == null)
          const Center(child: HSpinner())
        else
          Container(
            height: 420,
            padding: const EdgeInsets.all(12),
            decoration: BoxDecoration(color: colors.mutedForeground.withValues(alpha: 0.08), borderRadius: BorderRadius.circular(8)),
            child: SingleChildScrollView(
              reverse: true,
              child: SelectableText(_text!, style: const TextStyle(fontFamily: 'monospace', fontSize: 12, height: 1.4)),
            ),
          ),
      ],
      actions: [
        HButton(
          label: const Text('Close'),
          variant: HButtonVariant.light,
          color: HButtonColor.defaultColor,
          onPressed: () => Navigator.pop(context),
        ),
      ],
    );
  }
}
