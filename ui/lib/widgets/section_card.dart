import 'package:hornbill/hornbill.dart';
import 'package:material_ui/material_ui.dart';

/// A titled card that groups related content on a page.
class SectionCard extends StatelessWidget {
  const SectionCard({
    super.key,
    required this.title,
    required this.child,
    this.icon,
    this.trailing,
  });

  final String title;
  final IconData? icon;
  final Widget? trailing;
  final Widget child;

  @override
  Widget build(BuildContext context) {
    final colors = context.hColors;
    final text = Theme.of(context).textTheme;
    return HCard(
      padding: const EdgeInsets.all(20),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        spacing: 16,
        children: [
          Row(
            spacing: 8,
            children: [
              if (icon != null) Icon(icon, size: 20, color: colors.mutedForeground),
              Expanded(child: Text(title, style: text.titleMedium)),
              ?trailing,
            ],
          ),
          child,
        ],
      ),
    );
  }
}

/// Label / value pairs, laid out in two columns on wide screens.
class InfoTable extends StatelessWidget {
  const InfoTable({super.key, required this.rows});

  final List<(String, String)> rows;

  @override
  Widget build(BuildContext context) {
    final colors = context.hColors;
    final text = Theme.of(context).textTheme;
    return LayoutBuilder(
      builder: (context, constraints) {
        final columns = constraints.maxWidth >= 720 ? 2 : 1;
        final width = (constraints.maxWidth - 24 * (columns - 1)) / columns;
        return Wrap(
          spacing: 24,
          runSpacing: 12,
          children: [
            for (final (label, value) in rows)
              SizedBox(
                width: width,
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(label, style: text.labelMedium?.copyWith(color: colors.mutedForeground)),
                    SelectableText(value, style: text.bodyMedium),
                  ],
                ),
              ),
          ],
        );
      },
    );
  }
}
