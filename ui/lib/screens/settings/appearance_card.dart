import 'package:hornbill/hornbill.dart';
import 'package:material_symbols_icons/symbols.dart';
import 'package:material_ui/material_ui.dart';

import '../../desktop/wallpaper.dart';
import '../../state/appearance.dart';
import '../../widgets/section_card.dart';

/// Light or dark, accent colour, hornbill's style and the wallpaper.
/// Changes show at once and are kept with the account.
class AppearanceCard extends StatelessWidget {
  const AppearanceCard({super.key});

  @override
  Widget build(BuildContext context) {
    final appearance = AppearanceScope.of(context);
    final look = appearance.value;
    void set(AppearanceSettings Function(AppearanceSettings) change) => appearance.update(change);

    return SectionCard(
      title: 'Appearance',
      icon: Symbols.palette_rounded,
      trailing: look == const AppearanceSettings()
          ? null
          : HButton(
              label: const Text('Reset'),
              icon: Symbols.restart_alt_rounded,
              size: HButtonSize.sm,
              variant: HButtonVariant.flat,
              color: HButtonColor.defaultColor,
              onPressed: () => set((_) => const AppearanceSettings()),
            ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        spacing: 20,
        children: [
          _Option(
            label: 'Theme',
            description: 'System follows this device’s light or dark setting.',
            child: _Choice<ThemeMode>(
              values: const [ThemeMode.system, ThemeMode.light, ThemeMode.dark],
              selected: look.theme,
              label: (m) => switch (m) {
                ThemeMode.system => 'System',
                ThemeMode.light => 'Light',
                ThemeMode.dark => 'Dark',
              },
              icon: (m) => switch (m) {
                ThemeMode.system => Symbols.brightness_auto_rounded,
                ThemeMode.light => Symbols.light_mode_rounded,
                ThemeMode.dark => Symbols.dark_mode_rounded,
              },
              onSelected: (m) => set((a) => a.copyWith(theme: m)),
            ),
          ),
          _Option(
            label: 'Accent colour',
            child: _AccentPicker(
              selected: look.accent,
              onSelected: (id) => set((a) => a.copyWith(accent: id)),
            ),
          ),
          _Option(
            label: 'Corners',
            child: _Choice<Corners>(
              values: Corners.values,
              selected: look.corners,
              label: (c) => c.label,
              onSelected: (c) => set((a) => a.copyWith(corners: c)),
            ),
          ),
          _Option(
            label: 'Buttons',
            child: _Choice<ButtonLook>(
              values: ButtonLook.values,
              selected: look.buttons,
              label: (b) => b.label,
              onSelected: (b) => set((a) => a.copyWith(buttons: b)),
            ),
          ),
          _Option(
            label: 'Text fields',
            child: _Choice<FieldLook>(
              values: FieldLook.values,
              selected: look.fields,
              label: (f) => f.label,
              onSelected: (f) => set((a) => a.copyWith(fields: f)),
            ),
          ),
          _Option(
            label: 'Wallpaper',
            description: 'Behind the desktop, on bigger screens.',
            child: _WallpaperPicker(
              selected: look.wallpaper,
              onSelected: (i) => set((a) => a.copyWith(wallpaper: i)),
            ),
          ),
        ],
      ),
    );
  }
}

/// A setting: its name on the left (above, when narrow) and the control.
class _Option extends StatelessWidget {
  const _Option({required this.label, required this.child, this.description});

  final String label;
  final String? description;
  final Widget child;

  @override
  Widget build(BuildContext context) {
    final colors = context.hColors;
    final text = Theme.of(context).textTheme;
    final heading = Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      spacing: 2,
      children: [
        Text(label, style: text.titleSmall),
        if (description != null) Text(description!, style: text.bodySmall?.copyWith(color: colors.mutedForeground)),
      ],
    );
    return LayoutBuilder(
      builder: (context, constraints) => constraints.maxWidth < 560
          ? Column(crossAxisAlignment: CrossAxisAlignment.start, spacing: 10, children: [heading, child])
          : Row(
              crossAxisAlignment: CrossAxisAlignment.start,
              spacing: 16,
              children: [
                SizedBox(width: 180, child: heading),
                Expanded(
                  child: Align(alignment: Alignment.centerLeft, child: child),
                ),
              ],
            ),
    );
  }
}

/// A row of segments, one of them selected.
class _Choice<T> extends StatelessWidget {
  const _Choice({
    required this.values,
    required this.selected,
    required this.label,
    required this.onSelected,
    this.icon,
  });

  final List<T> values;
  final T selected;
  final String Function(T) label;
  final IconData Function(T)? icon;
  final ValueChanged<T> onSelected;

  @override
  Widget build(BuildContext context) => HButtonGroup(
    // Not the theme's button style: the choice must stay readable whatever is chosen.
    variant: HButtonVariant.bordered,
    size: HButtonSize.sm,
    selectedIndex: values.indexOf(selected),
    onSelected: (i) => onSelected(values[i]),
    items: [for (final v in values) HButtonGroupItem(label: Text(label(v)), icon: icon?.call(v))],
  );
}

class _AccentPicker extends StatelessWidget {
  const _AccentPicker({required this.selected, required this.onSelected});

  final String selected;
  final ValueChanged<String> onSelected;

  @override
  Widget build(BuildContext context) {
    final colors = context.hColors;
    return Wrap(
      spacing: 8,
      runSpacing: 8,
      children: [
        for (final MapEntry(key: id, value: accent) in accents.entries)
          HTooltip(
            message: accent.label,
            child: Semantics(
              button: true,
              selected: id == selected,
              label: '${accent.label} accent',
              child: MouseRegion(
                cursor: SystemMouseCursors.click,
                child: GestureDetector(
                  onTap: () => onSelected(id),
                  child: AnimatedContainer(
                    duration: const Duration(milliseconds: 150),
                    width: 32,
                    height: 32,
                    padding: const EdgeInsets.all(3),
                    decoration: BoxDecoration(
                      shape: BoxShape.circle,
                      border: Border.all(color: id == selected ? colors.foreground : Colors.transparent, width: 2),
                    ),
                    child: DecoratedBox(
                      decoration: BoxDecoration(shape: BoxShape.circle, color: accent.scheme.seedColor),
                      child: id == selected
                          ? const Icon(Symbols.check_rounded, size: 16, color: Colors.white, weight: 700)
                          : null,
                    ),
                  ),
                ),
              ),
            ),
          ),
      ],
    );
  }
}

class _WallpaperPicker extends StatelessWidget {
  const _WallpaperPicker({required this.selected, required this.onSelected});

  final int selected;
  final ValueChanged<int> onSelected;

  @override
  Widget build(BuildContext context) {
    final colors = context.hColors;
    final text = Theme.of(context).textTheme;
    final radius = BorderRadius.circular(hRadius(context, 8));
    return Wrap(
      spacing: 10,
      runSpacing: 10,
      children: [
        for (final (i, w) in wallpapers.indexed)
          Semantics(
            button: true,
            selected: i == selected,
            label: '${w.name} wallpaper',
            child: MouseRegion(
              cursor: SystemMouseCursors.click,
              child: GestureDetector(
                onTap: () => onSelected(i),
                child: Column(
                  spacing: 4,
                  children: [
                    AnimatedContainer(
                      duration: const Duration(milliseconds: 150),
                      width: 88,
                      height: 56,
                      padding: const EdgeInsets.all(2),
                      decoration: BoxDecoration(
                        borderRadius: radius,
                        border: Border.all(color: i == selected ? colors.primary.base : colors.border, width: 2),
                      ),
                      child: ClipRRect(
                        borderRadius: radius,
                        child: Wallpaper(wallpaper: w),
                      ),
                    ),
                    Text(
                      w.name,
                      style: text.labelSmall?.copyWith(
                        color: i == selected ? colors.foreground : colors.mutedForeground,
                        fontWeight: i == selected ? FontWeight.w600 : null,
                      ),
                    ),
                  ],
                ),
              ),
            ),
          ),
      ],
    );
  }
}
