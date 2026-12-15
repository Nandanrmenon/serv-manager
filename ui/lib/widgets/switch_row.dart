import 'package:hornbill/hornbill.dart';
import 'package:material_ui/material_ui.dart';

/// A setting: title and explanation on the left, a switch on the right.
/// A null [onChanged] shows the switch dimmed and unchangeable.
class SwitchRow extends StatelessWidget {
  const SwitchRow({super.key, required this.title, required this.description, required this.value, this.onChanged});

  final String title;
  final String description;
  final bool value;
  final ValueChanged<bool>? onChanged;

  @override
  Widget build(BuildContext context) {
    final colors = context.hColors;
    final text = Theme.of(context).textTheme;
    return Semantics(
      toggled: value,
      enabled: onChanged != null,
      label: title,
      child: Row(
        spacing: 16,
        children: [
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(title, style: text.bodyMedium),
                Text(description, style: text.bodySmall?.copyWith(color: colors.mutedForeground)),
              ],
            ),
          ),
          Opacity(
            opacity: onChanged == null ? 0.5 : 1,
            child: IgnorePointer(
              ignoring: onChanged == null,
              child: HSwitch(value: value, onChanged: onChanged ?? (_) {}),
            ),
          ),
        ],
      ),
    );
  }
}
