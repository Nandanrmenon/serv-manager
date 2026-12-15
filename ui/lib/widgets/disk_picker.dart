import 'dart:math' as math;

import 'package:hornbill/hornbill.dart';
import 'package:material_symbols_icons/symbols.dart';
import 'package:material_ui/material_ui.dart';

import '../api/storage_models.dart';
import '../util/format.dart';

IconData diskIcon(DiskKind kind) => switch (kind) {
  DiskKind.nvme || DiskKind.ssd => Symbols.memory_rounded,
  DiskKind.usb => Symbols.usb_rounded,
  _ => Symbols.hard_drive_rounded,
};

String diskKindLabel(DiskKind kind) => switch (kind) {
  DiskKind.hdd => 'Hard drive',
  DiskKind.ssd => 'SSD',
  DiskKind.nvme => 'NVMe SSD',
  DiskKind.usb => 'USB drive',
  DiskKind.virtual => 'Virtual drive',
  DiskKind.unknown => 'Drive',
};

/// Space the user gets from drives of these sizes. Mirrored, every file is
/// stored twice, so roughly half the total (limited by the largest drive).
int usableSpaceOf(List<int> sizes, StorageLayout layout) {
  if (sizes.isEmpty) return 0;
  final total = sizes.fold(0, (a, b) => a + b);
  if (sizes.length == 1 || layout == StorageLayout.all) return total;
  final largest = sizes.reduce(math.max);
  return math.min(total ~/ 2, total - largest);
}

/// Choose drives for storage. Drives that cannot be used are listed with the reason.
class DiskPicker extends StatelessWidget {
  const DiskPicker({
    super.key,
    required this.disks,
    required this.selected,
    required this.onChanged,
    required this.layout,
    required this.onLayoutChanged,
  });

  final List<Disk> disks;
  final Set<String> selected;
  final ValueChanged<Set<String>> onChanged;

  /// Only asked when two or more drives are chosen.
  final StorageLayout layout;
  final ValueChanged<StorageLayout> onLayoutChanged;

  @override
  Widget build(BuildContext context) {
    final colors = context.hColors;
    final text = Theme.of(context).textTheme;
    final usable = disks.where((d) => d.canUse).toList();
    final chosen = usable.where((d) => selected.contains(d.path)).toList();

    if (usable.isEmpty) {
      return const HStatusCard(
        status: HStatus.info,
        fullWidth: true,
        child: Text(
          'No spare drives were found. Connect a drive to the server (inside it, or by USB), '
          'then look again.',
        ),
      );
    }

    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      spacing: 12,
      children: [
        for (final disk in usable)
          HCard(
            onTap: () => onChanged(_toggle(disk.path)),
            padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 10),
            child: Row(
              spacing: 12,
              children: [
                HCheckBox(value: selected.contains(disk.path), onChanged: (_) => onChanged(_toggle(disk.path))),
                Icon(diskIcon(disk.kind), color: colors.mutedForeground),
                Expanded(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Text('${disk.model} · ${formatBytes(disk.size)}', style: text.titleSmall),
                      Text(
                        disk.role == DiskRole.hasData
                            ? '${diskKindLabel(disk.kind)} · has data on it, which will be erased'
                            : '${diskKindLabel(disk.kind)} · empty',
                        style: text.bodySmall?.copyWith(
                          color: disk.role == DiskRole.hasData ? colors.warning.text : colors.mutedForeground,
                        ),
                      ),
                    ],
                  ),
                ),
                if (disk.role == DiskRole.hasData) Icon(Symbols.warning_rounded, color: colors.warning.text, size: 20),
              ],
            ),
          ),
        if (chosen.length == 1) const _OneDriveNote(),
        if (chosen.length == 1) Text('Space for your files: about ${formatBytes(chosen.single.size)}.'),
        if (chosen.length >= 2)
          LayoutChoice(
            sizes: [for (final d in chosen) d.size],
            value: layout,
            onChanged: onLayoutChanged,
          ),
      ],
    );
  }

  Set<String> _toggle(String path) =>
      selected.contains(path) ? (Set.of(selected)..remove(path)) : (Set.of(selected)..add(path));
}

class _OneDriveNote extends StatelessWidget {
  const _OneDriveNote();

  @override
  Widget build(BuildContext context) => const HStatusCard(
    status: HStatus.warning,
    fullWidth: true,
    child: Text(
      'With one drive, a drive failure would lose your files. '
      'You can add a second drive later to keep a copy of everything.',
    ),
  );
}

/// The choice for two or more drives: keep a copy of everything, or use all the space.
class LayoutChoice extends StatelessWidget {
  const LayoutChoice({
    super.key,
    required this.sizes,
    required this.value,
    required this.onChanged,
    this.mirrorNote,
  });

  /// Sizes of all the drives the storage will have.
  final List<int> sizes;
  final StorageLayout value;
  final ValueChanged<StorageLayout> onChanged;

  /// Extra words under the mirror option (e.g. how long copying takes).
  final String? mirrorNote;

  @override
  Widget build(BuildContext context) {
    final text = Theme.of(context).textTheme;
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      spacing: 8,
      children: [
        Text('How should your files be kept?', style: text.titleSmall),
        _LayoutOption(
          selected: value == StorageLayout.mirror,
          onTap: () => onChanged(StorageLayout.mirror),
          icon: Symbols.content_copy_rounded,
          title: 'Keep a copy of everything (recommended)',
          description: [
            'Every file is stored on two drives. If a drive fails, nothing is lost.',
            ?mirrorNote,
          ].join(' '),
          space: usableSpaceOf(sizes, StorageLayout.mirror),
        ),
        _LayoutOption(
          selected: value == StorageLayout.all,
          onTap: () => onChanged(StorageLayout.all),
          icon: Symbols.storage_rounded,
          title: 'Use all the space',
          description: 'More room, but no copies. If any drive fails, files on it are lost.',
          space: usableSpaceOf(sizes, StorageLayout.all),
          warning: true,
        ),
      ],
    );
  }
}

class _LayoutOption extends StatelessWidget {
  const _LayoutOption({
    required this.selected,
    required this.onTap,
    required this.icon,
    required this.title,
    required this.description,
    required this.space,
    this.warning = false,
  });

  final bool selected;
  final VoidCallback onTap;
  final IconData icon;
  final String title;
  final String description;
  final int space;
  final bool warning;

  @override
  Widget build(BuildContext context) {
    final colors = context.hColors;
    final text = Theme.of(context).textTheme;
    return Semantics(
      selected: selected,
      inMutuallyExclusiveGroup: true,
      button: true,
      child: HCard(
        onTap: onTap,
        padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 12),
        child: Row(
          crossAxisAlignment: CrossAxisAlignment.start,
          spacing: 12,
          children: [
            Icon(
              selected ? Symbols.radio_button_checked_rounded : Symbols.radio_button_unchecked_rounded,
              color: selected ? colors.primary.base : colors.mutedForeground,
            ),
            Expanded(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                spacing: 2,
                children: [
                  Text(title, style: text.titleSmall),
                  Text(
                    description,
                    style: text.bodySmall?.copyWith(
                      color: warning && selected ? colors.warning.text : colors.mutedForeground,
                    ),
                  ),
                ],
              ),
            ),
            Text('${formatBytes(space)} for files', style: text.labelLarge),
          ],
        ),
      ),
    );
  }
}
