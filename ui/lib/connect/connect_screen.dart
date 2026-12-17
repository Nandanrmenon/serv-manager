import 'dart:async';

import 'package:hornbill/hornbill.dart';
import 'package:material_symbols_icons/symbols.dart';
import 'package:material_ui/material_ui.dart';

import '../widgets/brand.dart';
import 'discovery.dart';
import 'servers.dart';

/// The desktop app's first screen: servers found on the network, servers used
/// before, and a field for an address.
class ConnectScreen extends StatefulWidget {
  const ConnectScreen({super.key, required this.onConnect, this.error, this.discover = discoverServers});

  /// Called with a server that answered as HornbillOS.
  final void Function(SavedServer server) onConnect;

  /// Why the app came back here, e.g. the last server could not be reached.
  final String? error;

  /// Searches the network; replaced in tests.
  final Stream<SavedServer> Function() discover;

  @override
  State<ConnectScreen> createState() => _ConnectScreenState();
}

class _ConnectScreenState extends State<ConnectScreen> {
  final _address = TextEditingController();
  List<SavedServer> _recent = loadServers();
  final List<SavedServer> _found = [];
  StreamSubscription<SavedServer>? _search;
  bool _searching = false;

  /// The address being checked, so only that row shows a spinner.
  Uri? _checking;
  String? _error;

  @override
  void initState() {
    super.initState();
    _error = widget.error;
    _discover();
  }

  @override
  void dispose() {
    _search?.cancel();
    _address.dispose();
    super.dispose();
  }

  void _discover() {
    _search?.cancel();
    setState(() {
      _found.clear();
      _searching = true;
    });
    _search = widget.discover().listen(
      (server) => setState(() => _found.add(server)),
      onDone: () => mounted ? setState(() => _searching = false) : null,
    );
  }

  Future<void> _connect(SavedServer server) async {
    if (_checking != null) return;
    setState(() {
      _checking = server.url;
      _error = null;
    });
    final problem = await checkServer(server.url);
    if (!mounted) return;
    setState(() {
      _checking = null;
      _error = problem;
    });
    if (problem == null) widget.onConnect(server);
  }

  void _connectTyped() {
    final url = parseServerAddress(_address.text);
    if (url == null) {
      setState(() => _error = 'Enter the server’s name or address, like hornbill.local or 192.168.1.20.');
      return;
    }
    final known = [..._found, ..._recent].where((s) => s.url == url).firstOrNull;
    _connect(known ?? SavedServer(name: url.host, url: url));
  }

  void _forget(SavedServer server) {
    forgetServer(server.url);
    setState(() => _recent = loadServers());
  }

  @override
  Widget build(BuildContext context) {
    final colors = context.hColors;
    final text = Theme.of(context).textTheme;
    final recentUrls = {for (final s in _recent) s.url};
    final found = _found.where((s) => !recentUrls.contains(s.url)).toList();

    Widget heading(String label, {Widget? trailing}) => Padding(
      padding: const EdgeInsets.only(top: 8),
      child: Row(
        children: [
          Expanded(
            child: Text(label, style: text.labelLarge?.copyWith(color: colors.mutedForeground)),
          ),
          ?trailing,
        ],
      ),
    );

    return AuthLayout(
      title: 'Connect to HornbillOS',
      subtitle: 'Choose your server, or type its address.',
      maxWidth: 460,
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        spacing: 12,
        children: [
          if (_error != null) HStatusCard(status: HStatus.error, fullWidth: true, child: Text(_error!)),
          if (_recent.isNotEmpty) ...[
            heading('Recent'),
            for (final server in _recent)
              _ServerRow(
                server: server,
                icon: Symbols.history_rounded,
                busy: _checking == server.url,
                onTap: () => _connect(server),
                onForget: () => _forget(server),
              ),
          ],
          heading(
            'On your network',
            trailing: _searching
                ? const Padding(padding: EdgeInsets.all(6), child: HSpinner(size: 18))
                : HButton(
                    icon: Symbols.refresh_rounded,
                    tooltip: 'Search again',
                    variant: HButtonVariant.light,
                    color: HButtonColor.defaultColor,
                    size: HButtonSize.sm,
                    onPressed: _discover,
                  ),
          ),
          if (found.isEmpty)
            Text(
              _searching
                  ? 'Looking for servers…'
                  : _found.isEmpty
                  ? 'No servers found. Type the address below instead.'
                  : 'No other servers found.',
              style: text.bodyMedium?.copyWith(color: colors.mutedForeground),
            ),
          for (final server in found)
            _ServerRow(
              server: server,
              icon: Symbols.dns_rounded,
              busy: _checking == server.url,
              onTap: () => _connect(server),
            ),
          heading('Address'),
          Row(
            spacing: 8,
            children: [
              Expanded(
                child: HTextField(
                  label: 'Server address',
                  hintText: 'hornbill.local',
                  controller: _address,
                  autocorrect: false,
                  textInputAction: TextInputAction.go,
                  onFieldSubmitted: (_) => _connectTyped(),
                ),
              ),
              HButton(
                label: const Text('Connect'),
                isLoading: _checking != null && !{...found, ..._recent}.any((s) => s.url == _checking),
                onPressed: _checking == null ? _connectTyped : null,
              ),
            ],
          ),
        ],
      ),
    );
  }
}

class _ServerRow extends StatelessWidget {
  const _ServerRow({required this.server, required this.icon, required this.busy, required this.onTap, this.onForget});

  final SavedServer server;
  final IconData icon;
  final bool busy;
  final VoidCallback onTap;
  final VoidCallback? onForget;

  @override
  Widget build(BuildContext context) {
    final colors = context.hColors;
    final text = Theme.of(context).textTheme;
    return HCard(
      onTap: busy ? null : onTap,
      padding: const EdgeInsets.fromLTRB(16, 12, 12, 12),
      child: Row(
        spacing: 12,
        children: [
          HAvatar(
            radius: HAvatarRadius.rounded,
            backgroundColor: colors.primary.soft,
            foregroundColor: colors.primary.onSoft,
            child: Icon(icon, size: 22),
          ),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(server.name, style: text.titleSmall, overflow: TextOverflow.ellipsis),
                Text(
                  server.url.authority,
                  style: text.bodySmall?.copyWith(color: colors.mutedForeground),
                  overflow: TextOverflow.ellipsis,
                ),
              ],
            ),
          ),
          if (busy)
            const Padding(padding: EdgeInsets.all(6), child: HSpinner(size: 20))
          else ...[
            if (onForget != null)
              HButton(
                icon: Symbols.close_rounded,
                tooltip: 'Forget this server',
                variant: HButtonVariant.light,
                color: HButtonColor.defaultColor,
                size: HButtonSize.sm,
                onPressed: onForget,
              ),
            Icon(Symbols.chevron_right_rounded, color: colors.mutedForeground),
          ],
        ],
      ),
    );
  }
}
