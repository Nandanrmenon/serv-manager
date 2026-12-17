import 'package:hornbill/hornbill.dart';
import 'package:material_symbols_icons/symbols.dart';
import 'package:material_ui/material_ui.dart';

import '../../api/storage_models.dart';
import '../../util/format.dart';
import '../../widgets/disk_picker.dart';

/// What the user can do with a drive from its row.
class DriveActions {
  const DriveActions({this.onAdd, this.onReplace, this.onRemove});

  /// Add it to storage (a free drive).
  final VoidCallback? onAdd;

  /// Swap it for another drive (a storage drive, or a missing one).
  final VoidCallback? onReplace;

  /// Take it out of storage.
  final VoidCallback? onRemove;
}

/// One connected drive: what it is, what it is used for, and how healthy it is.
class DriveRow extends StatelessWidget {
  const DriveRow({super.key, required this.disk, this.actions = const DriveActions(), this.leaving = false});

  final Disk disk;
  final DriveActions actions;

  /// Its files are being moved off it.
  final bool leaving;

  @override
  Widget build(BuildContext context) {
    final colors = context.hColors;
    final health = disk.health;
    final (roleLabel, roleType) = switch (disk.role) {
      DiskRole.system => ('System drive', ChipType.secondaryContainer),
      DiskRole.storage =>
        leaving ? ('Being removed', ChipType.warningContainer) : ('In storage', ChipType.successContainer),
      DiskRole.empty =>
        disk.inUse ? ('In use', ChipType.secondaryContainer) : ('Not in use', ChipType.primaryContainer),
      DiskRole.hasData =>
        disk.inUse ? ('In use', ChipType.secondaryContainer) : ('Has data', ChipType.warningContainer),
    };
    final partitions = disk.partitions
        .map((p) => [p.label ?? p.fsType ?? p.name, ?p.mountPoint].join(' at '))
        .join(', ');
    final facts = [
      diskKindLabel(disk.kind),
      disk.path,
      if (partitions.isNotEmpty) partitions,
      if (health?.temperature != null) '${health!.temperature} °C',
      if (health?.powerOnHours != null) 'used for ${_age(health!.powerOnHours!)}',
      if (health?.wear != null) '${health!.wear}% worn',
      if (health?.asleep == true) 'asleep',
    ];

    final menu = [
      if (actions.onReplace != null)
        HDropDownItem(
          label: 'Replace with another drive…',
          icon: Symbols.swap_horiz_rounded,
          onTap: actions.onReplace!,
        ),
      if (actions.onRemove != null)
        HDropDownItem(
          label: 'Remove from storage…',
          icon: Symbols.remove_circle_outline_rounded,
          isDestructive: true,
          onTap: actions.onRemove!,
        ),
    ];
    final trailing = <Widget>[
      if (health != null) HealthChip(health: health),
      HChip(label: roleLabel, type: roleType),
      if (actions.onAdd != null)
        HButton(
          label: const Text('Add to storage'),
          size: HButtonSize.sm,
          variant: HButtonVariant.bordered,
          onPressed: actions.onAdd,
        ),
      if (menu.isNotEmpty)
        HDropDown(
          icon: Symbols.more_vert_rounded,
          tooltip: 'More',
          variant: HButtonVariant.light,
          size: HButtonSize.sm,
          alignment: HDropDownAlignment.end,
          items: menu,
        ),
    ];

    return _Row(
      icon: Icon(diskIcon(disk.kind), size: 20),
      iconColors: health?.status == HealthStatus.failing
          ? (colors.danger.soft, colors.danger.onSoft)
          : (colors.primary.soft, colors.primary.onSoft),
      title: '${disk.model} · ${formatBytes(disk.size)}',
      subtitle: facts.join(' · '),
      trailing: trailing,
      notes: health != null && (health.status == HealthStatus.watch || health.status == HealthStatus.failing)
          ? _Reasons(health: health)
          : null,
    );
  }
}

/// A storage drive that is no longer connected.
class MissingDriveRow extends StatelessWidget {
  const MissingDriveRow({super.key, required this.device, this.actions = const DriveActions()});

  final PoolDevice device;
  final DriveActions actions;

  @override
  Widget build(BuildContext context) {
    final colors = context.hColors;
    return _Row(
      icon: const Icon(Symbols.link_off_rounded, size: 20),
      iconColors: (colors.danger.soft, colors.danger.onSoft),
      title: 'Missing drive',
      subtitle: 'This storage drive is not connected. It may have failed, or its cable may be loose.',
      trailing: [
        const HChip(label: 'Missing', type: ChipType.dangerContainer),
        if (actions.onReplace != null)
          HButton(label: const Text('Replace…'), size: HButtonSize.sm, onPressed: actions.onReplace),
        if (actions.onRemove != null)
          HDropDown(
            icon: Symbols.more_vert_rounded,
            tooltip: 'More',
            variant: HButtonVariant.light,
            size: HButtonSize.sm,
            alignment: HDropDownAlignment.end,
            items: [
              HDropDownItem(
                label: 'Carry on without it…',
                icon: Symbols.remove_circle_outline_rounded,
                isDestructive: true,
                onTap: actions.onRemove!,
              ),
            ],
          ),
      ],
    );
  }
}

/// Healthy / Keep an eye on it / Failing / Health unknown, with the reasons as a tooltip.
class HealthChip extends StatelessWidget {
  const HealthChip({super.key, required this.health});

  final DriveHealth health;

  @override
  Widget build(BuildContext context) {
    final (label, type, icon) = switch (health.status) {
      HealthStatus.good => ('Healthy', ChipType.successContainer, Symbols.favorite_rounded),
      HealthStatus.watch => ('Keep an eye on it', ChipType.warningContainer, Symbols.visibility_rounded),
      HealthStatus.failing => ('Failing', ChipType.dangerContainer, Symbols.heart_broken_rounded),
      HealthStatus.unknown => ('Health unknown', ChipType.secondaryContainer, Symbols.help_rounded),
    };
    final chip = HChip(label: label, type: type, iconData: icon);
    final tip = health.reasons.join('\n');
    return tip.isEmpty ? chip : HTooltip(message: tip, maxWidth: 360, child: chip);
  }
}

class _Reasons extends StatelessWidget {
  const _Reasons({required this.health});

  final DriveHealth health;

  @override
  Widget build(BuildContext context) {
    final colors = context.hColors;
    final text = Theme.of(context).textTheme;
    final color = health.status == HealthStatus.failing ? colors.danger.text : colors.warning.text;
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      spacing: 2,
      children: [
        for (final reason in health.reasons)
          Row(
            crossAxisAlignment: CrossAxisAlignment.start,
            spacing: 6,
            children: [
              Padding(
                padding: const EdgeInsets.only(top: 2),
                child: Icon(Symbols.error_rounded, size: 14, color: color),
              ),
              Expanded(
                child: Text(reason, style: text.bodySmall?.copyWith(color: color)),
              ),
            ],
          ),
      ],
    );
  }
}

/// Icon, two lines of text and controls on the right; the controls move under
/// the text when the row is narrow.
class _Row extends StatelessWidget {
  const _Row({
    required this.icon,
    required this.iconColors,
    required this.title,
    required this.subtitle,
    required this.trailing,
    this.notes,
  });

  final Widget icon;
  final (Color, Color) iconColors;
  final String title;
  final String subtitle;
  final List<Widget> trailing;
  final Widget? notes;

  @override
  Widget build(BuildContext context) {
    final colors = context.hColors;
    final text = Theme.of(context).textTheme;
    return LayoutBuilder(
      builder: (context, constraints) {
        final wide = constraints.maxWidth >= 640;
        final controls = Wrap(
          spacing: 8,
          runSpacing: 8,
          crossAxisAlignment: WrapCrossAlignment.center,
          children: trailing,
        );
        return Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          spacing: 8,
          children: [
            Row(
              spacing: 12,
              children: [
                HAvatar(backgroundColor: iconColors.$1, foregroundColor: iconColors.$2, child: icon),
                Expanded(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Text(title, style: text.bodyLarge),
                      Text(subtitle, style: text.bodySmall?.copyWith(color: colors.mutedForeground)),
                    ],
                  ),
                ),
                if (wide) controls,
              ],
            ),
            if (notes != null) Padding(padding: const EdgeInsets.only(left: 52), child: notes),
            if (!wide && trailing.isNotEmpty) Padding(padding: const EdgeInsets.only(left: 52), child: controls),
          ],
        );
      },
    );
  }
}

/// "3 years", "8 months", "5 days".
String _age(int hours) {
  final days = hours / 24;
  if (days >= 365) {
    final years = days / 365;
    return years >= 10 ? '${years.round()} years' : '${years.toStringAsFixed(1).replaceAll('.0', '')} years';
  }
  if (days >= 60) return '${(days / 30).round()} months';
  final d = days.round();
  return d == 1 ? '1 day' : '$d days';
}
