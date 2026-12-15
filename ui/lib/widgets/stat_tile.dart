import 'package:hornbill/hornbill.dart';
import 'package:material_ui/material_ui.dart';

/// Dashboard tile: label, headline value, a short caption and an optional trend.
class StatTile extends StatelessWidget {
  const StatTile({
    super.key,
    required this.label,
    required this.icon,
    required this.value,
    this.caption,
    this.trend,
  });

  final String label;
  final IconData icon;
  final String value;
  final String? caption;
  final Widget? trend;

  @override
  Widget build(BuildContext context) {
    final colors = context.hColors;
    final text = Theme.of(context).textTheme;
    return HFilledCard(
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            children: [
              Expanded(
                child: Text(label, style: text.labelLarge?.copyWith(color: colors.mutedForeground)),
              ),
              Icon(icon, size: 20, color: colors.mutedForeground),
            ],
          ),
          const SizedBox(height: 8),
          Text(
            value,
            style: text.headlineSmall?.copyWith(fontWeight: FontWeight.w600),
            maxLines: 1,
            overflow: TextOverflow.ellipsis,
          ),
          if (caption != null) ...[
            const SizedBox(height: 2),
            Text(
              caption!,
              style: text.bodySmall?.copyWith(color: colors.mutedForeground),
              maxLines: 1,
              overflow: TextOverflow.ellipsis,
            ),
          ],
          if (trend != null) ...[const SizedBox(height: 12), trend!],
        ],
      ),
    );
  }
}
