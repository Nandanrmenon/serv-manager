import 'package:hornbill/hornbill.dart';
import 'package:material_symbols_icons/symbols.dart';
import 'package:material_ui/material_ui.dart';

import '../api/alert_models.dart';
import '../state/alerts_watcher.dart';
import '../util/format.dart';

/// A bell with the number of open alerts; tap for the list.
class AlertsBell extends StatelessWidget {
  const AlertsBell({
    super.key,
    required this.watcher,
    required this.onOpen,
    this.position = HPopoverPosition.top,
    this.small = false,
  });

  final AlertsWatcher watcher;

  /// Opens the part of HornbillOS that deals with an alert (its tool: storage, apps, ...).
  final ValueChanged<String> onOpen;
  final HPopoverPosition position;

  /// Taskbar size.
  final bool small;

  @override
  Widget build(BuildContext context) {
    final colors = context.hColors;
    return ListenableBuilder(
      listenable: watcher,
      builder: (context, _) {
        final shown = watcher.shown;
        final worst = watcher.worst;
        final badgeColor = switch (worst) {
          AlertLevel.critical => colors.danger.base,
          AlertLevel.warning => colors.warning.base,
          _ => colors.primary.base,
        };
        final icon = Icon(
          shown.isEmpty ? Symbols.notifications_rounded : Symbols.notifications_active_rounded,
          size: small ? 20 : 22,
          color: worst == AlertLevel.critical ? colors.danger.base : null,
        );
        return HPopover(
          position: position,
          alignment: HPopoverAlignment.end,
          showArrow: false,
          offset: 10,
          width: 380,
          tooltip: shown.isEmpty
              ? 'No alerts'
              : shown.length == 1
              ? '1 alert'
              : '${shown.length} alerts',
          builder: (context, close) => _AlertList(
            watcher: watcher,
            onOpen: (tool) {
              close();
              onOpen(tool);
            },
          ),
          child: Padding(
            padding: const EdgeInsets.all(8),
            child: Badge(
              isLabelVisible: shown.isNotEmpty,
              backgroundColor: badgeColor,
              label: Text('${shown.length}'),
              child: icon,
            ),
          ),
        );
      },
    );
  }
}

class _AlertList extends StatelessWidget {
  const _AlertList({required this.watcher, required this.onOpen});

  final AlertsWatcher watcher;
  final ValueChanged<String> onOpen;

  @override
  Widget build(BuildContext context) {
    final colors = context.hColors;
    final text = Theme.of(context).textTheme;
    return ListenableBuilder(
      listenable: watcher,
      builder: (context, _) {
        final alerts = watcher.active;
        final shown = watcher.shown;
        final hidden = alerts.length - shown.length;
        return ConstrainedBox(
          constraints: BoxConstraints(maxHeight: MediaQuery.sizeOf(context).height * 0.6),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              Padding(
                padding: const EdgeInsets.only(bottom: 8),
                child: Text('Alerts', style: text.titleSmall?.copyWith(fontWeight: FontWeight.w600)),
              ),
              if (shown.isEmpty)
                Padding(
                  padding: const EdgeInsets.symmetric(vertical: 16),
                  child: Row(
                    spacing: 10,
                    children: [
                      Icon(Symbols.check_circle_rounded, color: colors.success.base),
                      Expanded(
                        child: Text(
                          hidden == 0
                              ? 'Everything is fine.'
                              : 'Nothing new. Dismissed alerts come back if they get worse.',
                          style: text.bodyMedium,
                        ),
                      ),
                    ],
                  ),
                )
              else
                Flexible(
                  child: ListView.separated(
                    shrinkWrap: true,
                    itemCount: shown.length,
                    separatorBuilder: (_, _) => Divider(height: 1, color: colors.border),
                    itemBuilder: (context, i) =>
                        _AlertTile(alert: shown[i], onOpen: onOpen, onDismiss: () => watcher.dismiss(shown[i])),
                  ),
                ),
            ],
          ),
        );
      },
    );
  }
}

class _AlertTile extends StatelessWidget {
  const _AlertTile({required this.alert, required this.onOpen, required this.onDismiss});

  final Alert alert;
  final ValueChanged<String> onOpen;
  final VoidCallback onDismiss;

  @override
  Widget build(BuildContext context) {
    final colors = context.hColors;
    final text = Theme.of(context).textTheme;
    final (icon, color) = switch (alert.level) {
      AlertLevel.critical => (Symbols.error_rounded, colors.danger.base),
      AlertLevel.warning => (Symbols.warning_rounded, colors.warning.base),
      AlertLevel.info => (Symbols.info_rounded, colors.primary.base),
    };
    final tool = alert.tool;
    return Padding(
      padding: const EdgeInsets.symmetric(vertical: 10),
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.start,
        spacing: 10,
        children: [
          Padding(
            padding: const EdgeInsets.only(top: 2),
            child: Icon(icon, color: color, size: 20),
          ),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              spacing: 2,
              children: [
                Text(alert.title, style: text.bodyMedium?.copyWith(fontWeight: FontWeight.w600)),
                Text(alert.message, style: text.bodySmall),
                const SizedBox(height: 4),
                Row(
                  spacing: 8,
                  children: [
                    Text(formatAgo(alert.updatedAt), style: text.bodySmall?.copyWith(color: colors.mutedForeground)),
                    const Spacer(),
                    if (tool != null)
                      HButton(
                        label: const Text('Open'),
                        size: HButtonSize.sm,
                        variant: HButtonVariant.light,
                        onPressed: () => onOpen(tool),
                      ),
                  ],
                ),
              ],
            ),
          ),
          HButton(
            icon: Symbols.close_rounded,
            tooltip: 'Dismiss',
            size: HButtonSize.sm,
            variant: HButtonVariant.flat,
            color: HButtonColor.defaultColor,
            onPressed: onDismiss,
          ),
        ],
      ),
    );
  }
}
