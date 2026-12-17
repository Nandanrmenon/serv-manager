import 'package:hornbill/hornbill.dart';
import 'package:material_symbols_icons/symbols.dart';
import 'package:material_ui/material_ui.dart';

import '../../api/storage_models.dart';
import '../../util/format.dart';
import '../../widgets/disk_picker.dart';

/// Picks the drive that takes the place of a missing or failing one.
/// Returns the chosen drive.
class ReplaceDialog extends StatefulWidget {
  const ReplaceDialog({
    super.key,
    required this.oldName,
    required this.oldSize,
    required this.disks,
    this.missing = false,
  });

  /// "WDC WD40EFZX-68AWUN0", or "the missing drive".
  final String oldName;

  /// Size of the drive being replaced; 0 when unknown (a missing drive).
  final int oldSize;

  /// Every connected drive; the dialog offers those that can be used.
  final List<Disk> disks;

  /// The drive being replaced is no longer connected.
  final bool missing;

  @override
  State<ReplaceDialog> createState() => _ReplaceDialogState();
}

class _ReplaceDialogState extends State<ReplaceDialog> {
  String? _chosen;

  @override
  Widget build(BuildContext context) {
    final colors = context.hColors;
    final text = Theme.of(context).textTheme;
    final usable = widget.disks.where((d) => d.canUse).toList()..sort((a, b) => b.size.compareTo(a.size));
    bool bigEnough(Disk d) => d.size >= widget.oldSize;
    final chosen = usable.where((d) => d.path == _chosen).firstOrNull;

    return HDialog(
      title: Text('Replace ${widget.oldName}'),
      maxWidth: 560,
      content: [
        Text(
          widget.missing
              ? 'Choose the new drive. HornbillOS copies your files onto it from the drive that is left. It takes '
                    'a while (hours for a lot of files); you can keep using the server.'
              : 'Choose the new drive. HornbillOS copies your files onto it, then the old drive can be taken out. '
                    'It takes a while (hours for a lot of files); you can keep using the server.',
        ),
        const SizedBox(height: 16),
        if (usable.isEmpty)
          const HStatusCard(
            status: HStatus.info,
            fullWidth: true,
            child: Text(
              'Connect the new drive to the server first. It shows up here a few seconds after it is plugged in.',
            ),
          )
        else
          Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            spacing: 10,
            children: [
              for (final disk in usable)
                Opacity(
                  opacity: bigEnough(disk) ? 1 : 0.55,
                  child: HCard(
                    onTap: bigEnough(disk) ? () => setState(() => _chosen = disk.path) : null,
                    padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 10),
                    child: Row(
                      spacing: 12,
                      children: [
                        Icon(
                          _chosen == disk.path
                              ? Symbols.radio_button_checked_rounded
                              : Symbols.radio_button_unchecked_rounded,
                          color: _chosen == disk.path ? colors.primary.base : colors.mutedForeground,
                        ),
                        Icon(diskIcon(disk.kind), color: colors.mutedForeground),
                        Expanded(
                          child: Column(
                            crossAxisAlignment: CrossAxisAlignment.start,
                            children: [
                              Text('${disk.model} · ${formatBytes(disk.size)}', style: text.titleSmall),
                              Text(
                                !bigEnough(disk)
                                    ? 'Too small: it needs at least ${formatBytes(widget.oldSize)}'
                                    : disk.health?.status == HealthStatus.failing
                                    ? '${diskKindLabel(disk.kind)} · this drive is failing'
                                    : disk.role == DiskRole.hasData
                                    ? '${diskKindLabel(disk.kind)} · has data on it, which will be erased'
                                    : '${diskKindLabel(disk.kind)} · empty',
                                style: text.bodySmall?.copyWith(
                                  color:
                                      bigEnough(disk) &&
                                          (disk.role == DiskRole.hasData || disk.health?.status == HealthStatus.failing)
                                      ? colors.warning.text
                                      : colors.mutedForeground,
                                ),
                              ),
                            ],
                          ),
                        ),
                      ],
                    ),
                  ),
                ),
            ],
          ),
        if (chosen != null && widget.oldSize > 0 && chosen.size > widget.oldSize) ...[
          const SizedBox(height: 12),
          Text(
            'The new drive is bigger. The extra space is used when the other drives have room to mirror it.',
            style: text.bodySmall?.copyWith(color: colors.mutedForeground),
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
        HButton(label: const Text('Replace'), onPressed: chosen == null ? null : () => Navigator.pop(context, chosen)),
      ],
    );
  }
}
