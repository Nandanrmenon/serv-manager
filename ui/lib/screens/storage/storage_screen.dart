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

  Future<void> _load() async {
    try {
      final overview = await widget.api.storage();
      if (!mounted) return;
      setState(() {
        _overview = overview;
        _job = overview.job ?? (_job?.running == true ? _job : null);
        _error = null;
        _selected.retainWhere((p) => overview.disks.any((d) => d.path == p && d.canUse));
      });
      // Keep the page current while the pool reorganises in the background.
      _refresh?.cancel();
      if (overview.pool.balancing) _refresh = Timer(const Duration(seconds: 5), _load);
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

  Future<void> _add(Disk disk) async {
    final pool = _overview!.pool;
    // A mirrored pool stays mirrored; otherwise ask what the new drive is for.
    final layout = pool.mirrored
        ? StorageLayout.mirror
        : await showHDialog<StorageLayout>(context, useRootNavigator: false, builder: (_) => _AddDiskDialog(pool: pool, disk: disk));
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

  Future<void> _startJob(Future<Job> Function() start) async {
    setState(() => _busy = true);
    try {
      final job = await start();
      if (mounted) setState(() => _job = job);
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
          PoolState.ready => _PoolCard(pool: overview.pool),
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
            tooltip: 'Look for drives again',
            onPressed: _load,
          ),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            spacing: 16,
            children: [
              for (final disk in overview.disks)
                _diskRow(
                  context,
                  disk,
                  canAdd: overview.pool.ready && !overview.pool.balancing && _job == null && disk.canUse,
                ),
            ],
          ),
        ),
      ],
    );
  }

  Widget _diskRow(BuildContext context, Disk disk, {required bool canAdd}) {
    final colors = context.hColors;
    final text = Theme.of(context).textTheme;
    final (label, type) = switch (disk.role) {
      DiskRole.system => ('System drive', ChipType.secondaryContainer),
      DiskRole.storage => ('In storage', ChipType.successContainer),
      DiskRole.empty => disk.inUse ? ('In use', ChipType.secondaryContainer) : ('Not in use', ChipType.primaryContainer),
      DiskRole.hasData => disk.inUse ? ('In use', ChipType.secondaryContainer) : ('Has data', ChipType.warningContainer),
    };
    final details = disk.partitions
        .map((p) => [p.label ?? p.fsType ?? p.name, ?p.mountPoint].join(' at '))
        .join(', ');
    final add = canAdd
        ? HButton(
            label: const Text('Add to storage'),
            size: HButtonSize.sm,
            variant: HButtonVariant.bordered,
            onPressed: _busy ? null : () => _add(disk),
          )
        : null;
    return LayoutBuilder(
      builder: (context, constraints) {
        final wide = constraints.maxWidth >= 560;
        return Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          spacing: 8,
          children: [
            Row(
              spacing: 12,
              children: [
                HAvatar(
                  backgroundColor: colors.primary.soft,
                  foregroundColor: colors.primary.onSoft,
                  child: Icon(diskIcon(disk.kind), size: 20),
                ),
                Expanded(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Text('${disk.model} · ${formatBytes(disk.size)}', style: text.bodyLarge),
                      Text(
                        [diskKindLabel(disk.kind), disk.path, if (details.isNotEmpty) details].join(' · '),
                        style: text.bodySmall?.copyWith(color: colors.mutedForeground),
                      ),
                    ],
                  ),
                ),
                HChip(label: label, type: type),
                if (wide) ?add,
              ],
            ),
            if (!wide && add != null) Padding(padding: const EdgeInsets.only(left: 52), child: add),
          ],
        );
      },
    );
  }
}

class _PoolCard extends StatelessWidget {
  const _PoolCard({required this.pool});

  final Pool pool;

  @override
  Widget build(BuildContext context) {
    final problem = pool.problem;
    final count = pool.devices.length;
    final (protectionStatus, protection) = pool.balancing && pool.converting
        ? (
            HStatus.info,
            'Copying your files onto the new drive so each is kept twice… ${pool.balancePercent ?? 0}% done. '
                'You can keep using the server.',
          )
        : pool.balancing
        ? (HStatus.info, 'Getting the new drive ready… You can keep using the server.')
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
          if (problem != null) HStatusCard(status: HStatus.error, fullWidth: true, child: Text(problem)),
          HStatusCard(status: protectionStatus, fullWidth: true, child: Text(protection)),
        ],
      ),
    );
  }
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
