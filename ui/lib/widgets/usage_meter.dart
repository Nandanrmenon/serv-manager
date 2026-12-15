import 'package:hornbill/hornbill.dart';
import 'package:material_symbols_icons/symbols.dart';
import 'package:material_ui/material_ui.dart';

import '../util/format.dart';

/// How full something is, as a status that never relies on colour alone.
enum UsageLevel {
  normal,
  high,
  critical;

  static UsageLevel of(double fraction) => fraction >= 0.9
      ? critical
      : fraction >= 0.8
      ? high
      : normal;
}

/// One row of a meter list: name, bar and figures. The fill colour carries
/// severity; the track is a lighter step of the same colour.
class UsageMeter extends StatelessWidget {
  const UsageMeter({
    super.key,
    required this.label,
    required this.used,
    required this.total,
    this.detail,
  });

  final String label;
  final int used;
  final int total;
  final String? detail;

  @override
  Widget build(BuildContext context) {
    final colors = context.hColors;
    final text = Theme.of(context).textTheme;
    final fraction = total == 0 ? 0.0 : (used / total).clamp(0.0, 1.0);
    final level = UsageLevel.of(fraction);
    final role = switch (level) {
      UsageLevel.normal => colors.primary,
      UsageLevel.high => colors.warning,
      UsageLevel.critical => colors.danger,
    };

    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      spacing: 8,
      children: [
        Row(
          crossAxisAlignment: CrossAxisAlignment.end,
          spacing: 12,
          children: [
            Expanded(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(label, style: text.titleSmall),
                  if (detail != null)
                    Text(detail!, style: text.bodySmall?.copyWith(color: colors.mutedForeground)),
                ],
              ),
            ),
            if (level != UsageLevel.normal)
              Row(
                mainAxisSize: MainAxisSize.min,
                spacing: 4,
                children: [
                  Icon(Symbols.warning_rounded, size: 16, color: role.text),
                  Text(
                    level == UsageLevel.critical ? 'Almost full' : 'Getting full',
                    style: text.labelMedium?.copyWith(color: role.text),
                  ),
                ],
              ),
            Text(
              '${formatBytes(used)} of ${formatBytes(total)}',
              style: text.bodyMedium?.copyWith(fontWeight: FontWeight.w600),
            ),
          ],
        ),
        Semantics(
          label: '$label usage',
          value: formatPercent(fraction),
          child: HProgressIndicator(
            value: fraction,
            height: 8,
            backgroundColor: role.soft,
            progressColor: role.base,
            showLabel: false,
          ),
        ),
      ],
    );
  }
}
