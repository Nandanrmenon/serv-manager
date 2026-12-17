import 'package:hornbill/hornbill.dart';
import 'package:material_symbols_icons/symbols.dart';
import 'package:material_ui/material_ui.dart';

import '../../api/api_client.dart';
import '../../api/storage_models.dart';
import '../../state/app_state.dart';
import '../../util/format.dart';
import '../../platform/platform.dart';
import '../../util/timezone.dart';
import '../../widgets/brand.dart';
import '../../widgets/disk_picker.dart';
import '../../widgets/feedback.dart';
import '../../widgets/job_progress.dart';
import 'step_indicator.dart';

/// The rest of first-time setup, after the administrator account exists:
/// server name and time zone, storage, and a summary.
class SetupWizard extends StatefulWidget {
  const SetupWizard({super.key, required this.state});

  final AppState state;

  @override
  State<SetupWizard> createState() => _SetupWizardState();
}

enum _Step { server, storage, done }

class _SetupWizardState extends State<SetupWizard> {
  _Step _step = _Step.server;
  String? _hostname;
  bool _storageReady = false;
  bool _finishing = false;

  Future<void> _finish() async {
    setState(() => _finishing = true);
    final ok = await guarded(context, widget.state.finishSetup);
    if (!ok && mounted) setState(() => _finishing = false);
  }

  @override
  Widget build(BuildContext context) {
    final api = widget.state.api;
    final (title, subtitle) = switch (_step) {
      _Step.server => ('Name your server', 'This is how it will appear on your network.'),
      _Step.storage => ('Choose storage drives', 'Pick the drives that will hold your files.'),
      _Step.done => ('You are all set', 'HornbillOS is ready to use.'),
    };
    return AuthLayout(
      title: title,
      subtitle: subtitle,
      maxWidth: 560,
      header: StepIndicator(current: _step.index + 1),
      child: AnimatedSwitcher(
        duration: const Duration(milliseconds: 200),
        child: switch (_step) {
          _Step.server => _ServerStep(
            key: const ValueKey('server'),
            api: api,
            onDone: (hostname) => setState(() {
              _hostname = hostname;
              _step = _Step.storage;
            }),
          ),
          _Step.storage => _StorageStep(
            key: const ValueKey('storage'),
            api: api,
            onDone: (ready) => setState(() {
              _storageReady = ready;
              _step = _Step.done;
            }),
          ),
          _Step.done => _DoneStep(
            key: const ValueKey('done'),
            hostname: _hostname,
            storageReady: _storageReady,
            busy: _finishing,
            onFinish: _finish,
          ),
        },
      ),
    );
  }
}

// ---- step 2: server name and time zone -------------------------------------

class _ServerStep extends StatefulWidget {
  const _ServerStep({super.key, required this.api, required this.onDone});

  final ApiClient api;
  final ValueChanged<String> onDone;

  @override
  State<_ServerStep> createState() => _ServerStepState();
}

class _ServerStepState extends State<_ServerStep> {
  final _name = TextEditingController();
  List<String> _zones = const [];
  String? _zone;
  bool _loading = true;
  bool _saving = false;
  String? _nameError;
  Object? _loadError;

  static final _hostnamePattern = RegExp(r'^[a-z0-9](?:[a-z0-9-]{0,13}[a-z0-9])?$');

  @override
  void initState() {
    super.initState();
    _load();
  }

  @override
  void dispose() {
    _name.dispose();
    super.dispose();
  }

  Future<void> _load() async {
    try {
      final results = await Future.wait([widget.api.settings(), widget.api.timezones()]);
      final settings = results[0] as ServerSettings;
      final zones = results[1] as List<String>;
      final detected = localTimezone();
      setState(() {
        _name.text = settings.hostname;
        _zones = zones;
        // Suggest the browser's zone if the server is still on the default.
        _zone = settings.timezone == 'Etc/UTC' || settings.timezone == 'UTC'
            ? (detected != null && zones.contains(detected) ? detected : settings.timezone)
            : settings.timezone;
        _loading = false;
      });
    } catch (e) {
      setState(() {
        _loadError = e;
        _loading = false;
      });
    }
  }

  Future<void> _save() async {
    final name = _name.text.trim().toLowerCase();
    if (!_hostnamePattern.hasMatch(name)) {
      setState(() => _nameError = 'Use lowercase letters, numbers and hyphens (up to 15).');
      return;
    }
    setState(() {
      _nameError = null;
      _saving = true;
    });
    final ok = await guarded(context, () => widget.api.updateSettings(hostname: name, timezone: _zone));
    if (!mounted) return;
    setState(() => _saving = false);
    if (ok) widget.onDone(name);
  }

  @override
  Widget build(BuildContext context) {
    if (_loading) return const Padding(padding: EdgeInsets.all(24), child: Center(child: HSpinner()));
    if (_loadError != null) {
      return HStatusCard(status: HStatus.error, fullWidth: true, child: Text('Could not load settings: $_loadError'));
    }
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      spacing: 16,
      children: [
        HTextField(
          label: 'Server name',
          description: 'On Windows you will find it as \\\\${_name.text.isEmpty ? 'name' : _name.text.trim().toLowerCase()}.local',
          controller: _name,
          startContent: const Icon(Symbols.dns_rounded, size: 20),
          errorText: _nameError,
          autocorrect: false,
          maxLength: 15,
          onChanged: (_) => setState(() {}),
          onFieldSubmitted: (_) => _save(),
        ),
        HComboBox<String>(
          label: 'Time zone',
          description: 'Used for schedules and file times.',
          items: [for (final z in _zones) HSelectItem(value: z, label: timezoneLabel(z))],
          value: _zone,
          isClearable: false,
          onChanged: (z) => setState(() => _zone = z ?? _zone),
        ),
        HButton(
          label: const Text('Continue'),
          icon: Symbols.arrow_forward_rounded,
          iconPosition: HButtonIconPosition.right,
          fullWidth: true,
          isLoading: _saving,
          onPressed: _saving ? null : _save,
        ),
      ],
    );
  }
}

// ---- step 3: storage --------------------------------------------------------

class _StorageStep extends StatefulWidget {
  const _StorageStep({super.key, required this.api, required this.onDone});

  final ApiClient api;

  /// true when storage is ready, false when skipped.
  final ValueChanged<bool> onDone;

  @override
  State<_StorageStep> createState() => _StorageStepState();
}

class _StorageStepState extends State<_StorageStep> {
  StorageOverview? _overview;
  Set<String> _selected = {};
  StorageLayout _layout = StorageLayout.mirror;
  Job? _job;
  bool _starting = false;
  Object? _error;

  @override
  void initState() {
    super.initState();
    _load();
  }

  Future<void> _load() async {
    try {
      final overview = await widget.api.storage();
      setState(() {
        _overview = overview;
        _job = overview.job;
        _error = null;
        // Pre-select every empty drive: the common case is "use them all".
        _selected = {for (final d in overview.disks) if (d.role == DiskRole.empty && !d.inUse) d.path};
      });
    } catch (e) {
      setState(() => _error = e);
    }
  }

  Future<void> _start() async {
    final chosen = _overview!.disks.where((d) => _selected.contains(d.path)).toList();
    final erasing = chosen.where((d) => d.role == DiskRole.hasData).toList();
    if (erasing.isNotEmpty) {
      final ok = await confirmByTyping(
        context,
        title: 'Erase ${erasing.length == 1 ? 'this drive' : 'these drives'}?',
        message: [
          Text('Everything on ${erasing.map((d) => '${d.model} (${formatBytes(d.size)})').join(' and ')} '
              'will be permanently erased.'),
        ],
        word: 'ERASE',
        confirmLabel: 'Erase and continue',
      );
      if (!ok || !mounted) return;
    }
    setState(() => _starting = true);
    try {
      final job = await widget.api.setupStorage(
        _selected.toList(),
        confirmErase: erasing.isNotEmpty,
        layout: _layout,
      );
      setState(() => _job = job);
    } catch (e) {
      if (mounted) showError(context, e, title: 'Could not set up storage');
    } finally {
      if (mounted) setState(() => _starting = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final overview = _overview;
    if (_error != null) {
      return Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        spacing: 12,
        children: [
          HStatusCard(status: HStatus.error, fullWidth: true, child: Text('Could not look for drives: $_error')),
          HButton(label: const Text('Try again'), onPressed: _load),
        ],
      );
    }
    if (overview == null) return const Padding(padding: EdgeInsets.all(24), child: Center(child: HSpinner()));

    if (_job != null) {
      return Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        spacing: 16,
        children: [
          JobProgress(
            api: widget.api,
            job: _job!,
            onFinished: (job) {
              if (job.status == JobStatus.succeeded) {
                widget.onDone(true);
              } else {
                setState(() {}); // show the error and the retry button
              }
            },
          ),
          if (_job!.status == JobStatus.failed)
            HButton(
              label: const Text('Try again'),
              onPressed: () {
                setState(() => _job = null);
                _load();
              },
            ),
        ],
      );
    }

    if (overview.pool.ready) {
      return Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        spacing: 16,
        children: [
          HStatusCard(
            status: HStatus.success,
            fullWidth: true,
            child: Text('Storage is already set up: ${formatBytes(overview.pool.total)} for your files.'),
          ),
          HButton(label: const Text('Continue'), fullWidth: true, onPressed: () => widget.onDone(true)),
        ],
      );
    }

    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      spacing: 16,
      children: [
        DiskPicker(
          disks: overview.disks,
          selected: _selected,
          onChanged: (s) => setState(() => _selected = s),
          layout: _layout,
          onLayoutChanged: (l) => setState(() => _layout = l),
        ),
        HButton(
          label: Text(_selected.length >= 2 ? 'Use these ${_selected.length} drives' : 'Use this drive'),
          fullWidth: true,
          isLoading: _starting,
          onPressed: _selected.isEmpty || _starting ? null : _start,
        ),
        HButton(
          label: const Text('Skip for now'),
          variant: HButtonVariant.flat,
          color: HButtonColor.defaultColor,
          fullWidth: true,
          onPressed: () => widget.onDone(false),
        ),
      ],
    );
  }
}

// ---- step 4: done -----------------------------------------------------------

class _DoneStep extends StatelessWidget {
  const _DoneStep({
    super.key,
    required this.hostname,
    required this.storageReady,
    required this.busy,
    required this.onFinish,
  });

  final String? hostname;
  final bool storageReady;
  final bool busy;
  final VoidCallback onFinish;

  @override
  Widget build(BuildContext context) {
    final colors = context.hColors;
    Widget line(IconData icon, String text) => Row(
      spacing: 12,
      children: [
        Icon(icon, size: 20, color: colors.success.base),
        Expanded(child: Text(text)),
      ],
    );
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      spacing: 14,
      children: [
        line(Symbols.check_circle_rounded, 'Your administrator account is ready.'),
        if (hostname != null) line(Symbols.check_circle_rounded, 'Your server is called "$hostname".'),
        if (storageReady)
          line(Symbols.check_circle_rounded, 'Storage is ready, with folders for Documents, Photos, Media and Backups.')
        else
          const HStatusCard(
            status: HStatus.info,
            fullWidth: true,
            child: Text('You skipped storage. Add drives any time from the Storage page.'),
          ),
        const SizedBox(height: 4),
        HButton(
          label: const Text('Go to the dashboard'),
          fullWidth: true,
          isLoading: busy,
          onPressed: busy ? null : onFinish,
        ),
      ],
    );
  }
}
