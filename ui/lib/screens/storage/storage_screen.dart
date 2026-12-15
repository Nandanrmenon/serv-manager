import 'package:hornbill/hornbill.dart';
import 'package:material_symbols_icons/symbols.dart';
import 'package:material_ui/material_ui.dart';

import '../../api/api_client.dart';
import '../../api/models.dart';
import '../../util/format.dart';
import '../../widgets/section_card.dart';

/// Drives connected to the server. Milestone 2 adds "Use for storage".
class StorageScreen extends StatefulWidget {
  const StorageScreen({super.key, required this.api});

  final ApiClient api;

  @override
  State<StorageScreen> createState() => _StorageScreenState();
}

class _StorageScreenState extends State<StorageScreen> {
  late Future<List<Disk>> _disks = widget.api.disks();

  void _refresh() => setState(() => _disks = widget.api.disks());

  @override
  Widget build(BuildContext context) {
    return FutureBuilder<List<Disk>>(
      future: _disks,
      builder: (context, snapshot) {
        final refresh = HButton(
          icon: Symbols.refresh_rounded,
          variant: HButtonVariant.light,
          tooltip: 'Look for drives again',
          onPressed: snapshot.connectionState == ConnectionState.waiting ? null : _refresh,
        );

        final Widget content;
        if (snapshot.connectionState == ConnectionState.waiting) {
          content = const Padding(padding: EdgeInsets.all(32), child: Center(child: HSpinner()));
        } else if (snapshot.hasError) {
          content = HStatusCard(
            status: HStatus.error,
            fullWidth: true,
            child: Text('Could not list drives: ${snapshot.error}'),
          );
        } else {
          final disks = snapshot.data!;
          content = disks.isEmpty
              ? const Text('No drives found.')
              : HListView(
                  padding: EdgeInsets.zero,
                  items: [for (final disk in disks) _diskTile(context, disk)],
                );
        }

        return Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          spacing: 16,
          children: [
            SectionCard(
              title: 'Drives',
              icon: Symbols.hard_drive_rounded,
              trailing: refresh,
              child: content,
            ),
            const HStatusCard(
              status: HStatus.info,
              fullWidth: true,
              child: Text(
                'Soon you will be able to add an empty drive to your storage with one click. '
                'HornbillOS will prepare it for you.',
              ),
            ),
          ],
        );
      },
    );
  }

  HListTile _diskTile(BuildContext context, Disk disk) {
    final colors = context.hColors;
    final (statusLabel, statusType) = disk.isSystem
        ? ('System drive', ChipType.secondaryContainer)
        : disk.isEmpty
        ? ('Not in use', ChipType.primaryContainer)
        : ('Has data', ChipType.warningContainer);

    final partitions = disk.partitions
        .map((p) => [p.label ?? p.fsType ?? p.name, if (p.mountPoint != null) p.mountPoint].join(' · '))
        .join(', ');

    return HListTile(
      leading: HAvatar(
        backgroundColor: colors.primary.soft,
        foregroundColor: colors.primary.onSoft,
        child: Icon(_kindIcon(disk.kind), size: 20),
      ),
      title: Text('${disk.model} · ${formatBytes(disk.size)}'),
      subtitle: Text(
        [_kindLabel(disk.kind), disk.path, if (partitions.isNotEmpty) partitions].join(' · '),
        maxLines: 2,
        overflow: TextOverflow.ellipsis,
      ),
      suffix: HChip(label: statusLabel, type: statusType),
    );
  }

  static IconData _kindIcon(DiskKind kind) => switch (kind) {
    DiskKind.nvme || DiskKind.ssd => Symbols.memory_rounded,
    DiskKind.usb => Symbols.usb_rounded,
    _ => Symbols.hard_drive_rounded,
  };

  static String _kindLabel(DiskKind kind) => switch (kind) {
    DiskKind.hdd => 'Hard drive',
    DiskKind.ssd => 'SSD',
    DiskKind.nvme => 'NVMe SSD',
    DiskKind.usb => 'USB drive',
    DiskKind.virtual => 'Virtual drive',
    DiskKind.unknown => 'Drive',
  };
}
