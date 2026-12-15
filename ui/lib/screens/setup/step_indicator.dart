import 'package:hornbill/hornbill.dart';
import 'package:material_symbols_icons/symbols.dart';
import 'package:material_ui/material_ui.dart';

const setupSteps = ['Account', 'Server', 'Storage', 'Done'];

/// "1 Account — 2 Server — 3 Storage — 4 Done", with finished steps ticked.
class StepIndicator extends StatelessWidget {
  const StepIndicator({super.key, required this.current});

  /// Index into [setupSteps].
  final int current;

  @override
  Widget build(BuildContext context) {
    final colors = context.hColors;
    final text = Theme.of(context).textTheme;
    return Semantics(
      label: 'Step ${current + 1} of ${setupSteps.length}: ${setupSteps[current]}',
      child: ExcludeSemantics(
        child: Row(
          children: [
            for (var i = 0; i < setupSteps.length; i++) ...[
              if (i > 0)
                Expanded(
                  child: Container(
                    height: 2,
                    margin: const EdgeInsets.symmetric(horizontal: 6),
                    color: i <= current ? colors.primary.base : colors.border,
                  ),
                ),
              Column(
                spacing: 4,
                children: [
                  Container(
                    width: 28,
                    height: 28,
                    alignment: Alignment.center,
                    decoration: BoxDecoration(
                      shape: BoxShape.circle,
                      color: i <= current ? colors.primary.base : colors.backgroundMuted,
                    ),
                    child: i < current
                        ? Icon(Symbols.check_rounded, size: 16, color: colors.primary.onBase)
                        : Text(
                            '${i + 1}',
                            style: text.labelMedium?.copyWith(
                              color: i == current ? colors.primary.onBase : colors.mutedForeground,
                            ),
                          ),
                  ),
                  Text(
                    setupSteps[i],
                    style: text.labelSmall?.copyWith(
                      color: i == current ? colors.foreground : colors.mutedForeground,
                      fontWeight: i == current ? FontWeight.w600 : null,
                    ),
                  ),
                ],
              ),
            ],
          ],
        ),
      ),
    );
  }
}
