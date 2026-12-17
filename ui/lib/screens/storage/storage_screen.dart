import 'dart:async';

import 'package:hornbill/hornbill.dart';
import 'package:material_symbols_icons/symbols.dart';
import 'package:material_ui/material_ui.dart';

import '../../api/api_client.dart';
import '../../api/storage_models.dart';
import '../../util/format.dart';
import '../../widgets/disk_picker.dart';
import '../../widgets/feedback.dart';
import '../../widgets/job_progress.dart';
import '../../widgets/section_card.dart';
import '../../widgets/usage_meter.dart';
import 'drive_row.dart';
import 'replace_dialog.dart';

/// Storage: the pool (space, protection, health) and the drives connected to the server.
class StorageScreen extends StatefulWidget {
  const StorageScreen({super.key, required this.api});

  final ApiClient api;

  @override
  State<StorageScreen> createState() => _StorageScreenState();
}

class _StorageScreenState extends State<StorageScreen> {
  StorageOverview? _overview;
  Object? _error;
  Job? _job;
  Set<String> _selected = {};
  StorageLayout _layout = StorageLayout.mirror;
  bool _busy = false;
  Timer? _refresh;

  @override
  void initState() {
    super.initState();
    _load();
  }

  @override
  void dispose() {
    _refresh?.cancel();
    super.dispose();
  }

  Future<void> _load({bool refreshHealth = false}) async {
    try {
      final overview = await widget.api.storage(refreshHealth: refreshHealth);
      if (!mounted) return;
      setState(() {
        _overview = overview;
        _job = overview.job ?? (_job?.running == true ? _job : null);
        _error = null;
        _selected.retainWhere((p) => overview.disks.any((d) => d.path == p && d.canUse));
      });
      // Keep the page current while the drives change in the background.
      _refresh?.cancel();
      if (overview.pool.busy || overview.pool.scrubRunning) _refresh = Timer(const Duration(seconds: 5), _load);
    } catch (e) {
      if (mounted) setState(() => _error = e);
    }
  }

  Future<bool> _confirmErase(List<Disk> disks) async {
    final erasing = disks.where((d) => d.role == DiskRole.hasData).toList();
    if (erasing.isEmpty) return true;
    return confirmByTyping(
      context,
      title: 'Erase ${erasing.length == 1 ? 'this drive' : 'these drives'}?',
      message: [
        Text('Everything on ${erasing.map((d) => '${d.model} (${formatBytes(d.size)})').join(' and ')} '
            'will be permanently erased.'),
      ],
      word: 'ERASE',
      confirmLabel: 'Erase and continue',
    );
  }

  Future<void> _setUp() async {
    final disks = _overview!.disks.where((d) => _selected.contains(d.path)).toList();
    if (!await _confirmErase(disks) || !mounted) return;
    final erase = disks.any((d) => d.role == DiskRole.hasData);
    await _startJob(() => widget.api.setupStorage(_selected.toList(), confirmErase: erase, layout: _layout));
  }

  /// Asks before putting files on a drive that is failing or shows wear.
  Future<bool> _confirmUnhealthy(Disk disk) async {
    final health = disk.health;
    if (health == null || (health.status != HealthStatus.failing && health.status != HealthStatus.watch)) return true;
    return confirm(
      context,
      title: health.status == HealthStatus.failing ? '${disk.model} is failing' : '${disk.model} shows signs of wear',
      message: '${health.reasons.first} Use it anyway?',
      confirmLabel: 'Use it anyway',
      danger: health.status == HealthStatus.failing,
    );
  }

  Future<void> _add(Disk disk) async {
    if (!await _confirmUnhealthy(disk) || !mounted) return;
    final pool = _overview!.pool;
    // A mirrored pool stays mirrored; otherwise ask what the new drive is for.
    final layout = pool.mirrored
        ? StorageLayout.mirror
        : await showAppDialog<StorageLayout>(context, builder: (_) => _AddDiskDialog(pool: pool, disk: disk));
    if (layout == null || !mounted) return;
    if (pool.mirrored) {
      final ok = await confirm(
        context,
        title: 'Add ${disk.model}?',
        message: 'The drive will be added to your storage, giving you more space. Files stay kept on two drives.',
        confirmLabel: 'Add drive',
      );
      if (!ok || !mounted) return;
    }
    if (disk.role == DiskRole.hasData && (!await _confirmErase([disk]) || !mounted)) return;
    await _startJob(
      () => widget.api.addDisk(disk.path, confirmErase: disk.role == DiskRole.hasData, layout: layout),
    );
  }

  String _nameOf(PoolDevice device) =>
      _overview!.disks.where((d) => d.path == device.path).firstOrNull?.model ?? 'the missing drive';

  Future<void> _replace(PoolDevice old) async {
    final disks = _overview!.disks;
    final disk = await showAppDialog<Disk>(
      context,
      builder: (_) => ReplaceDialog(
        oldName: _nameOf(old),
        oldSize: old.missing ? 0 : old.size,
        missing: old.missing,
        disks: disks,
      ),
    );
    if (disk == null || !mounted) return;
    if (!await _confirmUnhealthy(disk) || !mounted) return;
    if (!await _confirmErase([disk]) || !mounted) return;
    await _startJob(() => widget.api.replaceDisk(old.devid, disk.path, confirmErase: disk.role == DiskRole.hasData));
  }

  Future<void> _remove(PoolDevice device) async {
    final pool = _overview!.pool;
    final name = _nameOf(device);
    final toOne = pool.devices.length == 2 && pool.dataProfile != 'single';
    final String message;
    if (device.missing) {
      message = toOne
          ? 'Your storage carries on with the drive that is left. Your files will no longer be kept twice, so if '
                'that drive fails, they are lost. You can add a drive later to keep copies again.'
          : 'The missing drive is taken out of storage. The other drives keep a copy of everything.';
    } else {
      message = toOne
          ? 'Its files are moved onto the other drive first. After that your files are no longer kept twice, so if '
                'that drive fails, they are lost. This can take hours; you can keep using the server.'
          : 'Its files are moved onto the other drives first. This can take hours; you can keep using the server.';
    }
    final ok = await confirm(
      context,
      title: device.missing ? 'Carry on without the missing drive?' : 'Remove $name from storage?',
      message: message,
      confirmLabel: device.missing ? 'Carry on without it' : 'Remove drive',
      danger: toOne,
    );
    if (!ok || !mounted) return;
    await _startJob(() => widget.api.removeDisk(device.devid));
  }

  Future<void> _scrub() async {
    if (await guarded(context, widget.api.scrubStorage)) {
      if (mounted) showSuccess(context, 'Storage check started', description: 'It reads every file; this takes a while.');
      _load();
    }
  }

  Future<void> _startJob(Future<Job> Function() start) async {
    setState(() => _busy = true);
    try {
      final job = await start();
      if (mounted) setState(() => _job = job);
      unawaited(_load());
    } catch (e) {
      if (mounted) showError(context, e);
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  void _jobFinished(Job job) {
    if (job.status == JobStatus.succeeded) {
      showSuccess(context, job.message ?? 'Done');
      setState(() {
        _job = null;
        _selected = {};
      });
    }
    _load();
  }

  @override
  Widget build(BuildContext context) {
    final overview = _overview;
    if (_error != null && overview == null) {
      return HStatusCard(status: HStatus.error, fullWidth: true, child: Text('Could not load storage: $_error'));
    }
    if (overview == null) return const Padding(padding: EdgeInsets.all(48), child: Center(child: HSpinner()));

    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      spacing: 16,
      children: [
        if (_job != null)
          SectionCard(
            title: _job!.title,
            icon: Symbols.pending_rounded,
            child: JobProgress(key: ValueKey(_job!.id), api: widget.api, job: _job!, onFinished: _jobFinished),
          ),
        switch (overview.pool.state) {
          PoolState.ready => _PoolCard(
            pool: overview.pool,
            failing: _failingMember(overview),
            onReplaceFailing: () {
              final disk = _failingMember(overview)!;
              _replace(overview.pool.devices.firstWhere((d) => d.path == disk.path));
            },
            canChange: !overview.pool.busy && _job == null && !_busy,
            onReplaceMissing: overview.pool.missingDevice == null ? null : () => _replace(overview.pool.missingDevice!),
            onMirror: () => _startJob(widget.api.restoreMirror),
            onScrub: _scrub,
          ),
          PoolState.unavailable => SectionCard(
            title: 'Storage',
            icon: Symbols.hard_drive_rounded,
            child: HStatusCard(status: HStatus.error, fullWidth: true, child: Text(overview.pool.problem!)),
          ),
          PoolState.none => _job != null
              ? const SizedBox.shrink()
              : SectionCard(
                  title: 'Set up storage',
                  icon: Symbols.hard_drive_rounded,
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.stretch,
                    spacing: 16,
                    children: [
                      const Text('Choose the drives that will hold your files. Two or more drives keep a copy of everything.'),
                      DiskPicker(
                        disks: overview.disks,
                        selected: _selected,
                        onChanged: (s) => setState(() => _selected = s),
                        layout: _layout,
                        onLayoutChanged: (l) => setState(() => _layout = l),
                      ),
                      Align(
                        alignment: Alignment.centerRight,
                        child: HButton(
                          label: Text(_selected.length >= 2 ? 'Use these ${_selected.length} drives' : 'Use this drive'),
                          isLoading: _busy,
                          onPressed: _selected.isEmpty || _busy ? null : _setUp,
                        ),
                      ),
                    ],
                  ),
                ),
        },
        SectionCard(
          title: 'Drives',
          icon: Symbols.storage_rounded,
          trailing: HButton(
            icon: Symbols.refresh_rounded,
            variant: HButtonVariant.light,
            tooltip: 'Look for drives and check their health again',
            onPressed: () => _load(refreshHealth: true),
          ),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            spacing: 16,
            children: _driveRows(overview),
          ),
        ),
      ],
    );
  }

  /// The worst-off storage drive that is failing, if any.
  Disk? _failingMember(StorageOverview overview) {
    final paths = {for (final d in overview.pool.devices) ?d.path};
    return overview.disks
        .where((d) => paths.contains(d.path) && d.health?.status == HealthStatus.failing)
        .firstOrNull;
  }

  /// Storage drives first (in pool order), then missing ones, then the rest.
  List<Widget> _driveRows(StorageOverview overview) {
    final pool = overview.pool;
    final canChange = pool.ready && !pool.busy && _job == null && !_busy;
    final several = pool.devices.length >= 2;
    final members = {for (final d in pool.devices) ?d.path: d};
    final inPool = [
      for (final d in pool.devices)
        if (d.path != null) ?overview.disks.where((disk) => disk.path == d.path).firstOrNull,
    ];
    final others = overview.disks.where((d) => !members.containsKey(d.path)).toList();
    return [
      for (final disk in inPool)
        DriveRow(
          disk: disk,
          leaving: pool.removing == members[disk.path]!.devid,
          actions: canChange
              ? DriveActions(
                  onReplace: pool.missingDevices ? null : () => _replace(members[disk.path]!),
                  onRemove: several && !pool.missingDevices && !pool.restartNeeded ? () => _remove(members[disk.path]!) : null,
                )
              : const DriveActions(),
        ),
      for (final device in pool.devices.where((d) => d.missing))
        MissingDriveRow(
          device: device,
          actions: canChange
              ? DriveActions(
                  onReplace: () => _replace(device),
                  onRemove: several && pool.dataProfile != 'single' ? () => _remove(device) : null,
                )
              : const DriveActions(),
        ),
      for (final disk in others)
        DriveRow(
          disk: disk,
          actions: DriveActions(
            onAdd: canChange && !pool.missingDevices && !pool.restartNeeded && disk.canUse ? () => _add(disk) : null,
          ),
        ),
    ];
  }
}

class _PoolCard extends StatelessWidget {
  const _PoolCard({
    required this.pool,
    required this.failing,
    required this.onReplaceFailing,
    required this.canChange,
    required this.onReplaceMissing,
    required this.onMirror,
    required this.onScrub,
  });

  final Pool pool;

  /// A storage drive that is failing.
  final Disk? failing;
  final VoidCallback onReplaceFailing;

  /// Nothing else is changing the drives right now.
  final bool canChange;
  final VoidCallback? onReplaceMissing;
  final VoidCallback onMirror;
  final VoidCallback onScrub;

  @override
  Widget build(BuildContext context) {
    final colors = context.hColors;
    final text = Theme.of(context).textTheme;
    final count = pool.devices.length;
    final problem = failing != null && !pool.missingDevices
        ? '${failing!.model} is failing. Replace it soon. '
              '${pool.mirrored ? 'Your files are still safe: each one is also on another drive.' : 'Copy anything important elsewhere first.'}'
        : pool.problem;
    final (protectionStatus, protection) = pool.replacing
        ? (
            HStatus.info,
            'Copying your files onto the new drive… ${pool.replacePercent ?? 0}% done. You can keep using the server.',
          )
        : pool.removing != null
        ? (HStatus.info, 'Moving files off the drive being removed… You can keep using the server.')
        : pool.balancing
        ? (
            HStatus.info,
            'Reorganising your files across the drives… ${pool.balancePercent ?? 0}% done. '
                'You can keep using the server.',
          )
        : pool.missingDevices
        ? (HStatus.warning, 'Not protected until the missing drive is replaced.')
        : pool.converting
        ? (HStatus.warning, 'Partly protected: some files are kept on one drive only.')
        : pool.mirrored
        ? (HStatus.success, 'Protected: every file is kept on two drives. If one drive fails, nothing is lost.')
        : pool.spread
        ? (
            HStatus.warning,
            'Not protected: your files are spread over $count drives without copies. '
                'If any drive fails, files on it are lost.',
          )
        : (
            HStatus.warning,
            'Not protected: your files are on one drive. Add another drive to keep a copy of everything.',
          );
    return SectionCard(
      title: 'Storage',
      icon: Symbols.hard_drive_rounded,
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        spacing: 16,
        children: [
          UsageMeter(
            label: 'Space used',
            used: pool.used,
            total: pool.total,
            detail: '${formatBytes(pool.free)} free · on $count drive${count == 1 ? '' : 's'}',
          ),
          // While a drive is being replaced, the progress below says all there is to say.
          if (problem != null && !pool.replacing)
            HStatusCard(
              status: HStatus.error,
              fullWidth: true,
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                spacing: 10,
                children: [
                  Text(problem),
                  if (failing != null && !pool.missingDevices && canChange && count >= 1)
                    HButton(
                      label: const Text('Replace it…'),
                      icon: Symbols.swap_horiz_rounded,
                      size: HButtonSize.sm,
                      onPressed: onReplaceFailing,
                    ),
                  if (pool.missingDevices && pool.dataProfile != 'single' && onReplaceMissing != null && canChange)
                    HButton(
                      label: const Text('Replace the missing drive…'),
                      icon: Symbols.swap_horiz_rounded,
                      size: HButtonSize.sm,
                      onPressed: onReplaceMissing,
                    ),
                ],
              ),
            ),
          if (pool.restartNeeded && !pool.busy)
            const HStatusCard(
              status: HStatus.info,
              fullWidth: true,
              child: Text(
                'Restart the server to finish the repair. Until then, drives can be replaced but not added or removed.',
              ),
            ),
          // With a drive missing, the problem above already explains the lack of protection.
          if (!pool.missingDevices || pool.busy)
          HStatusCard(
            status: protectionStatus,
            fullWidth: true,
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              spacing: 10,
              children: [
                Text(protection),
                if (pool.converting && !pool.busy && !pool.missingDevices && count >= 2 && canChange)
                  HButton(
                    label: const Text('Keep copies of everything'),
                    icon: Symbols.content_copy_rounded,
                    size: HButtonSize.sm,
                    onPressed: onMirror,
                  ),
              ],
            ),
          ),
          Row(
            spacing: 12,
            children: [
              Icon(
                pool.scrubErrors ? Symbols.error_rounded : Symbols.fact_check_rounded,
                size: 20,
                color: pool.scrubErrors ? colors.danger.text : colors.mutedForeground,
              ),
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text('Storage check', style: text.titleSmall),
                    Text(
                      pool.scrubRunning
                          ? 'Checking every file now… This takes a while; you can keep using the server.'
                          : pool.lastScrub == null
                          ? 'Every file is read once a month and repaired from its copy if damaged.'
                          : '${pool.scrubErrors ? 'Problems found' : 'No problems found'} on '
                                '${_date(context, pool.lastScrub!)}. Runs once a month.',
                      style: text.bodySmall?.copyWith(
                        color: pool.scrubErrors ? colors.danger.text : colors.mutedForeground,
                      ),
                    ),
                  ],
                ),
              ),
              HButton(
                label: const Text('Check now'),
                size: HButtonSize.sm,
                variant: HButtonVariant.bordered,
                isLoading: pool.scrubRunning,
                onPressed: pool.scrubRunning || pool.busy ? null : onScrub,
              ),
            ],
          ),
        ],
      ),
    );
  }

  static String _date(BuildContext context, DateTime at) =>
      MaterialLocalizations.of(context).formatMediumDate(at.toLocal());
}

/// Adding a drive to storage that has no copies: start keeping copies, or just add space.
class _AddDiskDialog extends StatefulWidget {
  const _AddDiskDialog({required this.pool, required this.disk});

  final Pool pool;
  final Disk disk;

  @override
  State<_AddDiskDialog> createState() => _AddDiskDialogState();
}

class _AddDiskDialogState extends State<_AddDiskDialog> {
  StorageLayout _layout = StorageLayout.mirror;

  @override
  Widget build(BuildContext context) {
    final sizes = [for (final d in widget.pool.devices) d.size, widget.disk.size];
    return HDialog(
      title: Text('Add ${widget.disk.model}?'),
      maxWidth: 560,
      content: [
        LayoutChoice(
          sizes: sizes,
          value: _layout,
          onChanged: (l) => setState(() => _layout = l),
          mirrorNote: 'Copying takes a while (hours for a lot of files); you can keep using the server.',
        ),
      ],
      actions: [
        HButton(
          label: const Text('Cancel'),
          variant: HButtonVariant.light,
          color: HButtonColor.defaultColor,
          onPressed: () => Navigator.pop(context),
        ),
        HButton(label: const Text('Add drive'), onPressed: () => Navigator.pop(context, _layout)),
      ],
    );
  }
}
