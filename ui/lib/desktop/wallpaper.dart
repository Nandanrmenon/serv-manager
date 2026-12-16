import 'package:material_ui/material_ui.dart';

/// A wallpaper: a soft gradient with two glows, drawn (no image to download).
class WallpaperStyle {
  const WallpaperStyle(this.name, this.colors, this.glow, this.glow2);

  final String name;

  /// Top-left to bottom-right.
  final List<Color> colors;
  final Color glow;
  final Color glow2;
}

const wallpapers = [
  WallpaperStyle(
    'Ember',
    [Color(0xFF2B1A3A), Color(0xFF6B2A3F), Color(0xFFD9692E)],
    Color(0xFFFFB067),
    Color(0xFF8E4EC6),
  ),
  WallpaperStyle(
    'Dusk',
    [Color(0xFF0F1B3D), Color(0xFF2E2A6B), Color(0xFF6A4BA8)],
    Color(0xFF7FA7FF),
    Color(0xFFE38BC0),
  ),
  WallpaperStyle(
    'Forest',
    [Color(0xFF0C2420), Color(0xFF14463B), Color(0xFF3E7D5A)],
    Color(0xFF9BD8A6),
    Color(0xFF2F9C95),
  ),
  WallpaperStyle(
    'Sand',
    [Color(0xFFF3E7D3), Color(0xFFE8CBA7), Color(0xFFD49A6A)],
    Color(0xFFFFF4E0),
    Color(0xFFE07A5F),
  ),
  WallpaperStyle(
    'Slate',
    [Color(0xFF1C1F26), Color(0xFF2C313B), Color(0xFF454C59)],
    Color(0xFF8A94A6),
    Color(0xFF5B6475),
  ),
];

class Wallpaper extends StatelessWidget {
  const Wallpaper({super.key, required this.wallpaper});

  final WallpaperStyle wallpaper;

  @override
  Widget build(BuildContext context) {
    return AnimatedContainer(
      duration: const Duration(milliseconds: 400),
      decoration: BoxDecoration(
        gradient: LinearGradient(begin: Alignment.topLeft, end: Alignment.bottomRight, colors: wallpaper.colors),
      ),
      child: Stack(
        fit: StackFit.expand,
        children: [
          _Glow(color: wallpaper.glow, alignment: const Alignment(0.75, -0.6), radius: 0.9),
          _Glow(color: wallpaper.glow2, alignment: const Alignment(-0.8, 0.9), radius: 0.8),
        ],
      ),
    );
  }
}

class _Glow extends StatelessWidget {
  const _Glow({required this.color, required this.alignment, required this.radius});

  final Color color;
  final Alignment alignment;
  final double radius;

  @override
  Widget build(BuildContext context) => DecoratedBox(
    decoration: BoxDecoration(
      gradient: RadialGradient(
        center: alignment,
        radius: radius,
        colors: [color.withValues(alpha: 0.45), color.withValues(alpha: 0)],
      ),
    ),
  );
}
