import 'package:hornbill/hornbill.dart';
import 'package:material_ui/material_ui.dart';

import '../api/storage_models.dart';

/// One person (or folder) whose access can be chosen.
class AccessRow<K> {
  const AccessRow({required this.key, required this.title, this.subtitle, this.leading});

  final K key;
  final String title;
  final String? subtitle;
  final Widget? leading;
}

String accessLabel(AccessLevel? level) => switch (level) {
  AccessLevel.edit => 'Can edit',
  AccessLevel.view => 'Can view',
  null => 'No access',
};

/// A list of rows, each with a No access / Can view / Can edit choice.
/// Used for "who can open this folder" and "which folders can this person open".
class AccessEditor<K> extends StatelessWidget {
  const AccessEditor({super.key, required this.rows, required this.value, required this.onChanged});

  final List<AccessRow<K>> rows;
  final Map<K, AccessLevel> value;
  final ValueChanged<Map<K, AccessLevel>> onChanged;

  static const _none = 'none';

  @override
  Widget build(BuildContext context) {
    final colors = context.hColors;
    final text = Theme.of(context).textTheme;
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      spacing: 8,
      children: [
        for (final row in rows)
          Row(
            spacing: 12,
            children: [
              ?row.leading,
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(row.title, style: text.bodyMedium, overflow: TextOverflow.ellipsis),
                    if (row.subtitle != null)
                      Text(
                        row.subtitle!,
                        style: text.bodySmall?.copyWith(color: colors.mutedForeground),
                        overflow: TextOverflow.ellipsis,
                      ),
                  ],
                ),
              ),
              SizedBox(
                width: 150,
                child: HSelect<String>(
                  size: HSelectSize.sm,
                  value: value[row.key]?.name ?? _none,
                  items: [
                    for (final level in [null, AccessLevel.view, AccessLevel.edit])
                      HSelectItem(value: level?.name ?? _none, label: accessLabel(level)),
                  ],
                  onChanged: (choice) {
                    final next = Map.of(value);
                    if (choice == _none) {
                      next.remove(row.key);
                    } else {
                      next[row.key] = AccessLevel.values.byName(choice);
                    }
                    onChanged(next);
                  },
                ),
              ),
            ],
          ),
      ],
    );
  }
}
