import 'package:hornbill/hornbill.dart';
import 'package:material_symbols_icons/symbols.dart';
import 'package:material_ui/material_ui.dart';

/// The HornbillOS mark: a rounded tile with the product icon.
class BrandMark extends StatelessWidget {
  const BrandMark({super.key, this.size = 40});

  final double size;

  @override
  Widget build(BuildContext context) {
    final colors = context.hColors;
    return Container(
      width: size,
      height: size,
      decoration: BoxDecoration(
        color: colors.primary.base,
        borderRadius: BorderRadius.circular(size * 0.28),
      ),
      child: Icon(Symbols.dns_rounded, color: colors.primary.onBase, size: size * 0.58),
    );
  }
}

/// Centred card used by the sign-in, setup and status screens.
class AuthLayout extends StatelessWidget {
  const AuthLayout({
    super.key,
    required this.title,
    this.subtitle,
    this.header,
    required this.child,
    this.maxWidth = 420,
  });

  final String title;
  final String? subtitle;

  /// Shown above the title, e.g. setup progress.
  final Widget? header;
  final Widget child;
  final double maxWidth;

  @override
  Widget build(BuildContext context) {
    final colors = context.hColors;
    final text = Theme.of(context).textTheme;
    return Scaffold(
      backgroundColor: colors.backgroundSubtle,
      body: Center(
        child: SingleChildScrollView(
          padding: const EdgeInsets.all(24),
          child: ConstrainedBox(
            constraints: BoxConstraints(maxWidth: maxWidth),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                const Center(child: BrandMark(size: 56)),
                const SizedBox(height: 16),
                if (header != null) ...[header!, const SizedBox(height: 24)],
                Text(title, textAlign: TextAlign.center, style: text.headlineSmall),
                if (subtitle != null) ...[
                  const SizedBox(height: 6),
                  Text(
                    subtitle!,
                    textAlign: TextAlign.center,
                    style: text.bodyMedium?.copyWith(color: colors.mutedForeground),
                  ),
                ],
                const SizedBox(height: 24),
                HElevatedCard(
                  padding: const EdgeInsets.all(24),
                  child: child,
                ),
              ],
            ),
          ),
        ),
      ),
    );
  }
}
