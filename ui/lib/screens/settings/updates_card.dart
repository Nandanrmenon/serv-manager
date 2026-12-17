import 'dart:async';

import 'package:hornbill/hornbill.dart';
import 'package:material_symbols_icons/symbols.dart';
import 'package:material_ui/material_ui.dart';

import '../../api/alert_models.dart';
import '../../api/api_client.dart';
import '../../platform/platform.dart';
import '../../util/format.dart';
import '../../widgets/feedback.dart';
import '../../widgets/section_card.dart';

/// HornbillOS updates (installed only when an administrator chooses) and the
/// restart Ubuntu sometimes needs after its own security fixes.
class UpdatesCard extends StatefulWidget {
  const UpdatesCard({super.key, required this.api});

  final ApiClient api;

  @override
  State<UpdatesCard> createState() => _UpdatesCardState();
}

class _UpdatesCardState extends State<UpdatesCard> {
  UpdateState? _state;
  String? _loadError;
  bool _checking = false;
  bool _starting = false;

  /// The server did not answer while an update was installing: it is restarting.
  bool _waiting = false;
  bool _restarting = false;

  /// The version this page was loaded with; after an update the page should reload.
  String? _pageVersion;
  Timer? _poll;

  @override
  void initState() {
    super.initState();
    _load();
  }

  @override
  void dispose() {
    _poll?.cancel();
    super.dispose();
  }

  Future<void> _load() async {
    try {
      final state = await widget.api.updates();
      if (!mounted) return;
      setState(() {
        _state = state;
        _pageVersion ??= state.current;
        _waiting = false;
        _loadError = null;
      });
      _follow(state);
    } on ApiException catch (e) {
      if (!mounted) return;
      if (_poll != null) {
        // Mid-update the server restarts; keep asking.
        setState(() => _waiting = true);
      } else {
        setState(() => _loadError = e.message);
      }
    }
  }

  /// Asks every few seconds while an update is on its way.
  void _follow(UpdateState state) {
    if (state.install.busy) {
      _poll ??= Timer.periodic(const Duration(seconds: 3), (_) => _load());
    } else {
      _poll?.cancel();
      _poll = null;
    }
  }

  Future<void> _check() async {
    setState(() => _checking = true);
    try {
      final state = await widget.api.checkForUpdates();
      if (mounted) setState(() => _state = state);
    } catch (e) {
      if (mounted) showError(context, e);
    } finally {
      if (mounted) setState(() => _checking = false);
    }
  }

  Future<void> _install(AvailableUpdate update) async {
    final ok = await confirm(
      context,
      title: 'Update to HornbillOS ${update.version}?',
      message:
          'This takes a few minutes. HornbillOS restarts during the update, so this page will '
          'reconnect; shared folders and apps keep running. The current version is kept, and put '
          'back automatically if the new one does not start.',
      confirmLabel: 'Update now',
    );
    if (!ok || !mounted) return;
    setState(() => _starting = true);
    try {
      final state = await widget.api.installUpdate();
      if (!mounted) return;
      setState(() => _state = state);
      _poll ??= Timer.periodic(const Duration(seconds: 3), (_) => _load());
    } catch (e) {
      if (mounted) showError(context, e);
    } finally {
      if (mounted) setState(() => _starting = false);
    }
  }

  Future<void> _restart() async {
    final ok = await confirm(
      context,
      title: 'Restart the server?',
      message:
          'Shared folders, apps and this page are unavailable for a few minutes while it restarts. '
          'Make sure nobody is copying files.',
      confirmLabel: 'Restart',
      danger: true,
    );
    if (!ok || !mounted) return;
    if (await guarded(context, widget.api.restartServer) && mounted) {
      setState(() => _restarting = true);
    }
  }

  @override
  Widget build(BuildContext context) {
    final state = _state;
    return SectionCard(
      title: 'Updates',
      icon: Symbols.system_update_alt_rounded,
      trailing: state == null || state.install.busy || !state.configured
          ? null
          : HButton(
              label: const Text('Check now'),
              size: HButtonSize.sm,
              variant: HButtonVariant.light,
              color: HButtonColor.defaultColor,
              isLoading: _checking,
              onPressed: _checking ? null : _check,
            ),
      child: _loadError != null
          ? HStatusCard(status: HStatus.error, fullWidth: true, child: Text('Could not load updates: $_loadError'))
          : state == null
          ? const Center(child: HSpinner())
          : Column(crossAxisAlignment: CrossAxisAlignment.stretch, spacing: 16, children: _body(state)),
    );
  }

  List<Widget> _body(UpdateState state) {
    final text = Theme.of(context).textTheme;
    final colors = context.hColors;
    final muted = text.bodySmall?.copyWith(color: colors.mutedForeground);
    final install = state.install;
    final available = state.available;
    final updatedHere = install.state == InstallState.done && _pageVersion != null && state.current != _pageVersion;

    return [
      Row(
        spacing: 12,
        children: [
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text('HornbillOS ${state.current}', style: text.titleSmall),
                Text(
                  !state.configured
                      ? 'This server cannot check for updates (it has no release key).'
                      : state.lastCheck == null
                      ? 'Not checked yet.'
                      : available == null
                      ? 'Up to date. Checked ${formatAgo(state.lastCheck!)}.'
                      : 'Checked ${formatAgo(state.lastCheck!)}.',
                  style: muted,
                ),
              ],
            ),
          ),
        ],
      ),
      if (state.checkError != null && !install.busy)
        HStatusCard(status: HStatus.warning, fullWidth: true, child: Text(state.checkError!)),

      // ---- an update on its way, or how the last one went ----
      if (install.busy || _waiting)
        HStatusCard(
          status: HStatus.info,
          fullWidth: true,
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            spacing: 8,
            children: [
              Text(
                _waiting
                    ? 'HornbillOS is restarting with the new version…'
                    : install.state == InstallState.downloading
                    ? 'Downloading HornbillOS ${install.to}${install.percent == null ? '' : ' (${install.percent}%)'}…'
                    : 'Installing HornbillOS ${install.to}. This page reconnects by itself.',
              ),
              LinearProgressIndicator(
                value: install.state == InstallState.downloading && install.percent != null && !_waiting
                    ? install.percent! / 100
                    : null,
              ),
            ],
          ),
        )
      else if (updatedHere)
        HStatusCard(
          status: HStatus.success,
          fullWidth: true,
          child: Row(
            spacing: 12,
            children: [
              Expanded(child: Text('Updated to HornbillOS ${state.current}.')),
              if (canReloadPage) HButton(label: const Text('Reload page'), size: HButtonSize.sm, onPressed: reloadPage),
            ],
          ),
        )
      else if (install.state == InstallState.failed && install.message != null)
        HStatusCard(status: HStatus.error, fullWidth: true, child: Text(install.message!)),

      // ---- what is on offer ----
      if (available != null && !install.busy && !_waiting) ...[
        Container(
          padding: const EdgeInsets.all(16),
          decoration: BoxDecoration(
            color: colors.primary.soft,
            borderRadius: BorderRadius.circular(hRadius(context, 12)),
          ),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            spacing: 8,
            children: [
              Text(
                'HornbillOS ${available.version} is available',
                style: text.titleSmall?.copyWith(color: colors.primary.onSoft, fontWeight: FontWeight.w600),
              ),
              if (available.notes.isNotEmpty) Text(available.notes, style: text.bodyMedium),
              Text(
                '${formatBytes(available.size)} download'
                '${available.published == null ? '' : ' · released ${formatAgo(available.published!)}'}',
                style: muted,
              ),
              const SizedBox(height: 4),
              HButton(
                label: const Text('Update now'),
                icon: Symbols.download_rounded,
                isLoading: _starting,
                onPressed: _starting ? null : () => _install(available),
              ),
            ],
          ),
        ),
      ],

      // ---- Ubuntu's own updates ----
      if (_restarting)
        const HStatusCard(
          status: HStatus.info,
          fullWidth: true,
          child: Text('The server is restarting. It will be back in a few minutes; then reload this page.'),
        )
      else if (state.restartNeeded)
        HStatusCard(
          status: HStatus.warning,
          fullWidth: true,
          child: Row(
            spacing: 12,
            children: [
              Expanded(
                child: Text(
                  'Ubuntu installed security fixes that take effect after a restart'
                  '${state.restartPackages.any((p) => p.startsWith('linux-')) ? ' (including a new Linux kernel)' : ''}.',
                ),
              ),
              HButton(
                label: const Text('Restart now'),
                size: HButtonSize.sm,
                color: HButtonColor.warning,
                onPressed: _restart,
              ),
            ],
          ),
        )
      else
        Text(
          'Ubuntu installs its own security fixes by itself. HornbillOS updates only install when you choose.',
          style: muted,
        ),
    ];
  }
}
