import 'package:hornbill/hornbill.dart';
import 'package:material_ui/material_ui.dart';

/// Placeholder for sections that arrive in a later milestone.
class ComingSoonScreen extends StatelessWidget {
  const ComingSoonScreen({
    super.key,
    required this.icon,
    required this.title,
    required this.message,
    required this.milestone,
  });

  final IconData icon;
  final String title;
  final String message;
  final int milestone;

  @override
  Widget build(BuildContext context) {
    final colors = context.hColors;
    final text = Theme.of(context).textTheme;
    return Padding(
      padding: const EdgeInsets.only(top: 48),
      child: Center(
        child: ConstrainedBox(
          constraints: const BoxConstraints(maxWidth: 440),
          child: Column(
            spacing: 12,
            children: [
              Container(
                width: 72,
                height: 72,
                decoration: BoxDecoration(
                  color: colors.primary.soft,
                  shape: BoxShape.circle,
                ),
                child: Icon(icon, size: 36, color: colors.primary.onSoft),
              ),
              Text(title, style: text.titleLarge),
              Text(
                message,
                textAlign: TextAlign.center,
                style: text.bodyMedium?.copyWith(color: colors.mutedForeground),
              ),
              HChip(label: 'Coming in milestone $milestone', type: ChipType.secondaryContainer),
            ],
          ),
        ),
      ),
    );
  }
}
