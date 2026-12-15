import 'package:hornbill/hornbill.dart';
import 'package:material_symbols_icons/symbols.dart';
import 'package:material_ui/material_ui.dart';

import '../../api/api_client.dart';
import '../../api/models.dart';
import '../../api/stats_stream.dart';
import '../../util/format.dart';
import '../../widgets/section_card.dart';
import '../../widgets/sparkline.dart';
import '../../widgets/stat_tile.dart';
import '../../widgets/usage_meter.dart';

class DashboardScreen extends StatefulWidget {
  const DashboardScreen({super.key, required this.api, required this.stats});

  final ApiClient api;
  final StatsStream stats;

  @override
  State<DashboardScreen> createState() => _DashboardScreenState();
}

class _DashboardScreenState extends State<DashboardScreen> {
  late final Future<SystemInfo> _info = widget.api.systemInfo();

  @override
  Widget build(BuildContext context) {
    return StreamBuilder<List<SystemStats>>(
      stream: widget.stats.history,
      initialData: widget.stats.current,
      builder: (context, snapshot) {
        final history = snapshot.data ?? const <SystemStats>[];
        return FutureBuilder<SystemInfo>(
          future: _info,
          builder: (context, info) => Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            spacing: 20,
            children: [
              _Header(info: info.data, latest: history.isEmpty ? null : history.last),
              if (history.isEmpty)
                const Padding(
                  padding: EdgeInsets.all(48),
                  child: Center(child: HSpinner()),
                )
              else ...[
                _KpiRow(history: history),
                _StorageCard(volumes: history.last.volumes),
              ],
              if (info.hasData) _AboutCard(info: info.data!),
              if (info.hasError)
                HStatusCard(
                  status: HStatus.error,
                  fullWidth: true,
                  child: Text('Could not load server details: ${info.error}'),
                ),
            ],
          ),
        );
      },
    );
  }
}

class _Header extends StatelessWidget {
  const _Header({required this.info, required this.latest});

  final SystemInfo? info;
  final SystemStats? latest;

  @override
  Widget build(BuildContext context) {
    final colors = context.hColors;
    final text = Theme.of(context).textTheme;
    return Wrap(
      spacing: 12,
      runSpacing: 8,
      crossAxisAlignment: WrapCrossAlignment.center,
      alignment: WrapAlignment.spaceBetween,
      children: [
        Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          spacing: 2,
          children: [
            Text(info?.hostname ?? 'Your server', style: text.headlineSmall),
            Text(
              latest == null
                  ? 'Connecting…'
                  : 'Up for ${formatDuration(latest!.uptimeSeconds)}',
              style: text.bodyMedium?.copyWith(color: colors.mutedForeground),
            ),
          ],
        ),
        HChip(
          label: latest == null ? 'Connecting' : 'Running normally',
          iconData: latest == null ? Symbols.sync_rounded : Symbols.check_circle_rounded,
          type: latest == null ? ChipType.secondaryContainer : ChipType.successContainer,
        ),
      ],
    );
  }
}

class _KpiRow extends StatelessWidget {
  const _KpiRow({required this.history});

  final List<SystemStats> history;

  @override
  Widget build(BuildContext context) {
    final now = history.last;
    List<TrendPoint> trend(double Function(SystemStats s) pick) =>
        [for (final s in history) TrendPoint(s.timestamp, pick(s))];

    final tiles = <Widget>[
      StatTile(
        label: 'Processor',
        icon: Symbols.memory_rounded,
        value: '${now.cpuPercent.round()}%',
        caption: 'Load ${now.loadAverage.first.toStringAsFixed(2)}',
        trend: Sparkline(
          points: trend((s) => s.cpuPercent),
          maxValue: 100,
          formatValue: (v) => '${v.round()}%',
          formatTime: formatClock,
          semanticLabel: 'Processor use, last minute',
        ),
      ),
      StatTile(
        label: 'Memory',
        icon: Symbols.memory_alt_rounded,
        value: formatPercent(now.memoryFraction),
        caption: '${formatMemory(now.memoryUsed)} of ${formatMemory(now.memoryTotal)}',
        trend: Sparkline(
          points: trend((s) => s.memoryFraction * 100),
          maxValue: 100,
          formatValue: (v) => '${v.round()}%',
          formatTime: formatClock,
          semanticLabel: 'Memory use, last minute',
        ),
      ),
      StatTile(
        label: 'Download',
        icon: Symbols.download_rounded,
        value: formatBitRate(now.rxPerSecond),
        caption: 'Data coming in',
        trend: Sparkline(
          points: trend((s) => s.rxPerSecond.toDouble()),
          formatValue: formatBitRate,
          formatTime: formatClock,
          semanticLabel: 'Download speed, last minute',
        ),
      ),
      StatTile(
        label: 'Upload',
        icon: Symbols.upload_rounded,
        value: formatBitRate(now.txPerSecond),
        caption: 'Data going out',
        trend: Sparkline(
          points: trend((s) => s.txPerSecond.toDouble()),
          formatValue: formatBitRate,
          formatTime: formatClock,
          semanticLabel: 'Upload speed, last minute',
        ),
      ),
    ];

    return LayoutBuilder(
      builder: (context, constraints) {
        final columns = constraints.maxWidth >= 1000
            ? 4
            : constraints.maxWidth >= 560
            ? 2
            : 1;
        const gap = 12.0;
        final width = (constraints.maxWidth - gap * (columns - 1)) / columns;
        return Wrap(
          spacing: gap,
          runSpacing: gap,
          children: [for (final tile in tiles) SizedBox(width: width, child: tile)],
        );
      },
    );
  }
}

class _StorageCard extends StatelessWidget {
  const _StorageCard({required this.volumes});

  final List<VolumeUsage> volumes;

  @override
  Widget build(BuildContext context) {
    return SectionCard(
      title: 'Storage',
      icon: Symbols.hard_drive_rounded,
      child: volumes.length <= 1
          ? Column(
              crossAxisAlignment: CrossAxisAlignment.stretch,
              spacing: 16,
              children: [
                for (final v in volumes)
                  UsageMeter(label: v.label, used: v.used, total: v.total, detail: 'HornbillOS and apps'),
                const HStatusCard(
                  status: HStatus.info,
                  fullWidth: true,
                  child: Text('No storage drives are set up yet. Storage setup arrives in the next update.'),
                ),
              ],
            )
          : Column(
              crossAxisAlignment: CrossAxisAlignment.stretch,
              spacing: 20,
              children: [
                for (final v in volumes)
                  UsageMeter(
                    label: v.label,
                    used: v.used,
                    total: v.total,
                    detail: v.mountPoint == '/' ? 'HornbillOS and apps' : 'Your files',
                  ),
              ],
            ),
    );
  }
}

class _AboutCard extends StatelessWidget {
  const _AboutCard({required this.info});

  final SystemInfo info;

  @override
  Widget build(BuildContext context) {
    final rows = <(String, String)>[
      ('Server name', info.hostname),
      ('HornbillOS version', info.productVersion),
      ('System', info.os),
      ('Processor', '${info.cpuModel} · ${info.cpuCores} cores'),
      ('Memory', formatMemory(info.memoryTotal)),
      ('Kernel', info.kernel),
    ];
    return SectionCard(
      title: 'About this server',
      icon: Symbols.info_rounded,
      child: InfoTable(rows: rows),
    );
  }
}
