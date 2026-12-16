import 'package:hornbill/hornbill.dart';
import 'package:material_symbols_icons/symbols.dart';
import 'package:material_ui/material_ui.dart';

import '../api/models.dart';
import '../api/stats_stream.dart';
import '../util/format.dart';
import '../widgets/sparkline.dart';
import '../widgets/usage_meter.dart';

/// The live figures that sit on the desktop: processor, memory, network and storage.
class StatsWidget extends StatelessWidget {
  const StatsWidget({super.key, required this.stats, required this.onOpen});

  final StatsStream stats;

  /// Opens the full Server overview.
  final VoidCallback onOpen;

  @override
  Widget build(BuildContext context) {
    return StreamBuilder<List<SystemStats>>(
      stream: stats.history,
      initialData: stats.current,
      builder: (context, snapshot) {
        final history = snapshot.data ?? const <SystemStats>[];
        return DesktopPanel(
          title: 'Server',
          icon: Symbols.monitoring_rounded,
          onOpen: onOpen,
          openLabel: 'Open Server overview',
          child: history.isEmpty
              ? const Padding(
                  padding: EdgeInsets.all(24),
                  child: Center(child: HSpinner()),
                )
              : _Figures(history: history),
        );
      },
    );
  }
}

class _Figures extends StatelessWidget {
  const _Figures({required this.history});

  final List<SystemStats> history;

  List<TrendPoint> _trend(double Function(SystemStats) value) => [
    for (final s in history) TrendPoint(s.timestamp, value(s)),
  ];

  @override
  Widget build(BuildContext context) {
    final latest = history.last;
    final storage = latest.volumes.where((v) => v.mountPoint == '/srv/storage').firstOrNull;
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      spacing: 14,
      children: [
        _Metric(
          label: 'Processor',
          value: '${latest.cpuPercent.round()}%',
          trend: Sparkline(
            points: _trend((s) => s.cpuPercent),
            maxValue: 100,
            height: 28,
            formatValue: (v) => '${v.round()}%',
            formatTime: formatClock,
            semanticLabel: 'Processor use, last minute',
          ),
        ),
        _Metric(
          label: 'Memory',
          value: formatPercent(latest.memoryFraction),
          trend: Sparkline(
            points: _trend((s) => s.memoryFraction * 100),
            maxValue: 100,
            height: 28,
            formatValue: (v) => '${v.round()}%',
            formatTime: formatClock,
            semanticLabel: 'Memory use, last minute',
          ),
        ),
        _Metric(
          label: 'Network',
          value: '↓ ${formatBitRate(latest.rxPerSecond)}   ↑ ${formatBitRate(latest.txPerSecond)}',
        ),
        if (storage != null) UsageMeter(label: 'Storage', used: storage.used, total: storage.total),
      ],
    );
  }
}

class _Metric extends StatelessWidget {
  const _Metric({required this.label, required this.value, this.trend});

  final String label;
  final String value;
  final Widget? trend;

  @override
  Widget build(BuildContext context) {
    final colors = context.hColors;
    final text = Theme.of(context).textTheme;
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      spacing: 4,
      children: [
        Row(
          children: [
            Expanded(
              child: Text(label, style: text.labelLarge?.copyWith(color: colors.mutedForeground)),
            ),
            Text(value, style: text.titleSmall?.copyWith(fontWeight: FontWeight.w600)),
          ],
        ),
        ?trend,
      ],
    );
  }
}

/// A translucent card that sits on the wallpaper.
class DesktopPanel extends StatelessWidget {
  const DesktopPanel({
    super.key,
    required this.title,
    required this.icon,
    required this.child,
    this.onOpen,
    this.openLabel,
  });

  final String title;
  final IconData icon;
  final Widget child;
  final VoidCallback? onOpen;
  final String? openLabel;

  @override
  Widget build(BuildContext context) {
    final colors = context.hColors;
    final text = Theme.of(context).textTheme;
    return Container(
      decoration: BoxDecoration(
        color: colors.background.withValues(alpha: 0.86),
        borderRadius: BorderRadius.circular(hRadius(context, 14)),
        border: Border.all(color: colors.border.withValues(alpha: 0.6)),
        boxShadow: [
          BoxShadow(color: colors.shadow.withValues(alpha: 0.12), blurRadius: 24, offset: const Offset(0, 8)),
        ],
      ),
      padding: const EdgeInsets.fromLTRB(16, 10, 10, 16),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        spacing: 10,
        children: [
          Row(
            spacing: 8,
            children: [
              Icon(icon, size: 18, color: colors.mutedForeground),
              Expanded(
                child: Text(title, style: text.titleSmall?.copyWith(fontWeight: FontWeight.w600)),
              ),
              if (onOpen != null)
                HButton(
                  icon: Symbols.open_in_new_rounded,
                  tooltip: openLabel,
                  onPressed: onOpen,
                  size: HButtonSize.sm,
                  variant: HButtonVariant.flat,
                  color: HButtonColor.defaultColor,
                ),
            ],
          ),
          Padding(padding: const EdgeInsets.only(right: 6), child: child),
        ],
      ),
    );
  }
}
