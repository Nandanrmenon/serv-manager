import 'dart:math' as math;

import 'package:hornbill/hornbill.dart';
import 'package:material_ui/material_ui.dart';

/// One point of a trend line.
class TrendPoint {
  const TrendPoint(this.time, this.value);

  final DateTime time;
  final double value;
}

/// A small single-series trend line for stat tiles.
///
/// The history is drawn in a muted ink and the latest point in the accent, so
/// "now" stands out. Hovering shows a crosshair and the value at that moment.
class Sparkline extends StatefulWidget {
  const Sparkline({
    super.key,
    required this.points,
    required this.formatValue,
    required this.formatTime,
    this.maxValue,
    this.height = 44,
    this.semanticLabel,
  });

  final List<TrendPoint> points;
  final String Function(double value) formatValue;
  final String Function(DateTime time) formatTime;

  /// Fixed top of the scale (e.g. 100 for percentages). Null = fit the data.
  final double? maxValue;
  final double height;
  final String? semanticLabel;

  @override
  State<Sparkline> createState() => _SparklineState();
}

class _SparklineState extends State<Sparkline> {
  int? _hover;

  int? _indexAt(double dx, double width) {
    final n = widget.points.length;
    if (n < 2 || width <= 0) return null;
    return (dx / width * (n - 1)).round().clamp(0, n - 1);
  }

  @override
  Widget build(BuildContext context) {
    final colors = context.hColors;
    final points = widget.points;
    final last = points.isEmpty ? null : points.last;

    return Semantics(
      label: widget.semanticLabel,
      value: last == null ? null : widget.formatValue(last.value),
      child: SizedBox(
        height: widget.height,
        child: LayoutBuilder(
          builder: (context, constraints) {
            final width = constraints.maxWidth;
            final top = _scaleTop();
            final hover = _hover;
            return MouseRegion(
              onHover: (e) => setState(() => _hover = _indexAt(e.localPosition.dx, width)),
              onExit: (_) => setState(() => _hover = null),
              child: Stack(
                clipBehavior: Clip.none,
                children: [
                  Positioned.fill(
                    child: CustomPaint(
                      painter: _SparklinePainter(
                        values: [for (final p in points) p.value],
                        top: top,
                        lineColor: colors.mutedForeground.withValues(alpha: 0.55),
                        accent: colors.primary.base,
                        ring: colors.background,
                        crosshair: colors.borderStrong,
                        hoverIndex: hover,
                      ),
                    ),
                  ),
                  if (hover != null && hover < points.length)
                    _tooltip(context, points[hover], hover, width, top),
                ],
              ),
            );
          },
        ),
      ),
    );
  }

  double _scaleTop() {
    if (widget.maxValue != null) return widget.maxValue!;
    final peak = widget.points.fold<double>(0, (m, p) => math.max(m, p.value));
    return peak <= 0 ? 1 : peak * 1.15;
  }

  Widget _tooltip(BuildContext context, TrendPoint point, int index, double width, double top) {
    final colors = context.hColors;
    final n = widget.points.length;
    final x = n < 2 ? 0.0 : index / (n - 1) * width;
    const tooltipWidth = 112.0;
    final left = (x - tooltipWidth / 2).clamp(0.0, math.max(0.0, width - tooltipWidth)).toDouble();
    return Positioned(
      left: left,
      bottom: widget.height + 6,
      width: tooltipWidth,
      child: IgnorePointer(
        child: Container(
          padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 6),
          decoration: BoxDecoration(
            color: colors.backgroundStrong,
            borderRadius: BorderRadius.circular(6),
            border: Border.all(color: colors.border),
          ),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              Text(
                widget.formatValue(point.value),
                style: TextStyle(fontWeight: FontWeight.w600, color: colors.foreground, fontSize: 13),
              ),
              Text(
                widget.formatTime(point.time),
                style: TextStyle(color: colors.mutedForeground, fontSize: 11),
              ),
            ],
          ),
        ),
      ),
    );
  }
}

class _SparklinePainter extends CustomPainter {
  _SparklinePainter({
    required this.values,
    required this.top,
    required this.lineColor,
    required this.accent,
    required this.ring,
    required this.crosshair,
    required this.hoverIndex,
  });

  final List<double> values;
  final double top;
  final Color lineColor;
  final Color accent;
  final Color ring;
  final Color crosshair;
  final int? hoverIndex;

  static const _markerRadius = 4.0; // 8px marker
  static const _inset = _markerRadius + 2; // room for the marker and its ring

  Offset _at(int i, Size size) {
    final n = values.length;
    final x = n < 2 ? size.width : i / (n - 1) * size.width;
    final usable = size.height - _inset * 2;
    final y = _inset + usable * (1 - (values[i] / top).clamp(0.0, 1.0));
    return Offset(x, y);
  }

  @override
  void paint(Canvas canvas, Size size) {
    if (values.isEmpty) return;

    if (values.length >= 2) {
      final path = Path()..moveTo(_at(0, size).dx, _at(0, size).dy);
      for (var i = 1; i < values.length; i++) {
        final p = _at(i, size);
        path.lineTo(p.dx, p.dy);
      }
      canvas.drawPath(
        path,
        Paint()
          ..color = lineColor
          ..style = PaintingStyle.stroke
          ..strokeWidth = 2
          ..strokeJoin = StrokeJoin.round
          ..strokeCap = StrokeCap.round,
      );
    }

    final hover = hoverIndex;
    if (hover != null && hover < values.length) {
      final p = _at(hover, size);
      canvas.drawLine(
        Offset(p.dx, 0),
        Offset(p.dx, size.height),
        Paint()
          ..color = crosshair
          ..strokeWidth = 1,
      );
      _marker(canvas, p);
    }

    // The newest sample, in the accent colour.
    _marker(canvas, _at(values.length - 1, size));
  }

  void _marker(Canvas canvas, Offset p) {
    canvas.drawCircle(p, _markerRadius + 2, Paint()..color = ring);
    canvas.drawCircle(p, _markerRadius, Paint()..color = accent);
  }

  @override
  bool shouldRepaint(_SparklinePainter old) =>
      old.values != values ||
      old.top != top ||
      old.hoverIndex != hoverIndex ||
      old.lineColor != lineColor ||
      old.accent != accent;
}
