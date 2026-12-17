import 'dart:async';

import 'package:hornbill/hornbill.dart';
import 'package:material_symbols_icons/symbols.dart';
import 'package:material_ui/material_ui.dart';

import '../../api/api_client.dart';
import '../../api/models.dart';
import '../../api/storage_models.dart';
import '../../util/timezone.dart';
import '../../widgets/feedback.dart';
import '../../widgets/section_card.dart';
import 'alerts_card.dart';
import 'appearance_card.dart';
import 'updates_card.dart';

final _hostnamePattern = RegExp(r'^[a-z0-9](?:[a-z0-9-]{0,13}[a-z0-9])?$');

/// Settings: server name and time zone, updates and alerts (administrators),
/// appearance and your password (everyone), and recent activity (administrators).
class SettingsScreen extends StatelessWidget {
  const SettingsScreen({super.key, required this.api, required this.user});

  final ApiClient api;
  final User user;

  @override
  Widget build(BuildContext context) {
    // Forms read better at a comfortable width.
    return Align(
      alignment: Alignment.topLeft,
      child: ConstrainedBox(
        constraints: const BoxConstraints(maxWidth: 760),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          spacing: 16,
          children: [
            if (user.isAdmin) _ServerCard(api: api),
            if (user.isAdmin) UpdatesCard(api: api),
            if (user.isAdmin) AlertsCard(api: api),
            const AppearanceCard(),
            _PasswordCard(api: api),
            if (user.isAdmin) _ActivityCard(api: api),
          ],
        ),
      ),
    );
  }
}

class _ServerCard extends StatefulWidget {
  const _ServerCard({required this.api});

  final ApiClient api;

  @override
  State<_ServerCard> createState() => _ServerCardState();
}

class _ServerCardState extends State<_ServerCard> {
  final _name = TextEditingController();
  ServerSettings? _saved;
  String? _zone;

  // Time zones come from the server as you type; the card does not wait for them.
  List<String> _allZones = const [];
  List<String> _zones = const [];
  bool _searching = false;
  Object? _zoneError;
  Timer? _searchDelay;
  int _searchId = 0;
  String? _nameError;
  Object? _error;
  bool _saving = false;

  @override
  void initState() {
    super.initState();
    _load();
  }

  @override
  void dispose() {
    _name.dispose();
    _searchDelay?.cancel();
    super.dispose();
  }

  Future<void> _load() async {
    try {
      final settings = await widget.api.settings();
      if (!mounted) return;
      setState(() {
        _saved = settings;
        _zone = settings.timezone;
        _name.text = settings.hostname;
      });
      _searchZones('');
    } catch (e) {
      if (mounted) setState(() => _error = e);
    }
  }

  /// Asks the server for zones matching [query]; an empty query lists them all.
  /// Answers to older searches are dropped.
  Future<void> _searchZones(String query) async {
    final id = ++_searchId;
    setState(() {
      _searching = true;
      _zoneError = null;
    });
    try {
      final zones = query.trim().isEmpty && _allZones.isNotEmpty
          ? _allZones
          : await widget.api.timezones(search: query);
      if (mounted && id == _searchId) {
        setState(() {
          _zones = zones;
          if (query.trim().isEmpty) _allZones = zones;
        });
      }
    } catch (e) {
      if (mounted && id == _searchId) setState(() => _zoneError = e);
    } finally {
      if (mounted && id == _searchId) setState(() => _searching = false);
    }
  }

  /// Back to the whole list (kept from the first load) once a search is done.
  void _endZoneSearch() {
    _searchDelay?.cancel();
    if (!identical(_zones, _allZones) && _allZones.isNotEmpty) {
      _searchId++;
      setState(() {
        _zones = _allZones;
        _searching = false;
      });
    }
  }

  void _onZoneTyped(String query) {
    _searchDelay?.cancel();
    _searchDelay = Timer(const Duration(milliseconds: 250), () => _searchZones(query));
  }

  /// Matches the server's search, so the list narrows at once while it answers.
  static bool _zoneMatches(HSelectItem<String> item, String query) {
    final name = item.value.toLowerCase().replaceAll(RegExp('[_/]+'), ' ');
    return query.toLowerCase().split(RegExp(r'\s+')).where((w) => w.isNotEmpty).every(name.contains);
  }

  bool get _changed =>
      _saved != null && (_name.text.trim().toLowerCase() != _saved!.hostname || _zone != _saved!.timezone);

  Future<void> _save() async {
    final name = _name.text.trim().toLowerCase();
    if (!_hostnamePattern.hasMatch(name)) {
      setState(() => _nameError = 'Use lowercase letters, numbers and hyphens (up to 15).');
      return;
    }
    setState(() {
      _nameError = null;
      _saving = true;
    });
    try {
      final saved = await widget.api.updateSettings(
        hostname: name == _saved!.hostname ? null : name,
        timezone: _zone == _saved!.timezone ? null : _zone,
      );
      if (!mounted) return;
      setState(() {
        _saved = saved;
        _name.text = saved.hostname;
      });
      showSuccess(context, 'Settings saved');
    } catch (e) {
      if (mounted) showError(context, e);
    } finally {
      if (mounted) setState(() => _saving = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    return SectionCard(
      title: 'Server',
      icon: Symbols.dns_rounded,
      child: _error != null
          ? HStatusCard(status: HStatus.error, fullWidth: true, child: Text('Could not load settings: $_error'))
          : _saved == null
          ? const Center(child: HSpinner())
          : Column(
              crossAxisAlignment: CrossAxisAlignment.stretch,
              spacing: 16,
              children: [
                HTextField(
                  label: 'Server name',
                  description: 'How the server appears on your network.',
                  controller: _name,
                  errorText: _nameError,
                  autocorrect: false,
                  maxLength: 15,
                  onChanged: (_) => setState(() {}),
                ),
                Focus(
                  canRequestFocus: false,
                  skipTraversal: true,
                  onFocusChange: (focused) => focused ? null : _endZoneSearch(),
                  child: HComboBox<String>(
                    label: 'Time zone',
                    description: 'Used for schedules and file times.',
                    items: [
                      // The chosen zone stays in the list so its name shows while searching.
                      if (_zone != null && !_zones.contains(_zone))
                        HSelectItem(value: _zone!, label: timezoneLabel(_zone!)),
                      for (final z in _zones) HSelectItem(value: z, label: timezoneLabel(z)),
                    ],
                    value: _zone,
                    isClearable: false,
                    filter: _zoneMatches,
                    onInputChanged: _onZoneTyped,
                    emptyText: _searching
                        ? 'Searching…'
                        : _zoneError != null
                        ? 'Could not load time zones'
                        : 'No time zone matches',
                    onChanged: (z) {
                      setState(() => _zone = z ?? _zone);
                      _endZoneSearch();
                    },
                  ),
                ),
                Align(
                  alignment: Alignment.centerRight,
                  child: HButton(
                    label: const Text('Save'),
                    isLoading: _saving,
                    onPressed: _saving || !_changed ? null : _save,
                  ),
                ),
              ],
            ),
    );
  }
}

class _PasswordCard extends StatefulWidget {
  const _PasswordCard({required this.api});

  final ApiClient api;

  @override
  State<_PasswordCard> createState() => _PasswordCardState();
}

class _PasswordCardState extends State<_PasswordCard> {
  final _current = TextEditingController();
  final _next = TextEditingController();
  final _confirm = TextEditingController();
  Map<String, String> _errors = const {};
  bool _saving = false;

  @override
  void dispose() {
    for (final c in [_current, _next, _confirm]) {
      c.dispose();
    }
    super.dispose();
  }

  Future<void> _save() async {
    final errors = {
      if (_current.text.isEmpty) 'current': 'Enter your current password.',
      if (_next.text.length < 8) 'next': 'Use at least 8 characters.',
      if (_confirm.text != _next.text) 'confirm': 'The passwords do not match.',
    };
    setState(() => _errors = errors);
    if (errors.isNotEmpty) return;
    setState(() => _saving = true);
    try {
      await widget.api.changePassword(_current.text, _next.text);
      if (!mounted) return;
      for (final c in [_current, _next, _confirm]) {
        c.clear();
      }
      showSuccess(context, 'Password changed', description: 'Other devices have been signed out.');
    } on ApiException catch (e) {
      if (!mounted) return;
      if (e.code == 'wrong_password') {
        setState(() => _errors = {'current': e.message});
      } else if (e.code == 'weak_password') {
        setState(() => _errors = {'next': e.message});
      } else {
        showError(context, e);
      }
    } catch (e) {
      if (mounted) showError(context, e);
    } finally {
      if (mounted) setState(() => _saving = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    return SectionCard(
      title: 'Your password',
      icon: Symbols.password_rounded,
      child: AutofillGroup(
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          spacing: 16,
          children: [
            const Text('Used to sign in here and to open shared folders from your devices.'),
            HTextField(
              label: 'Current password',
              controller: _current,
              obscureText: true,
              errorText: _errors['current'],
              autofillHints: const [AutofillHints.password],
            ),
            HTextField(
              label: 'New password',
              controller: _next,
              obscureText: true,
              errorText: _errors['next'],
              autofillHints: const [AutofillHints.newPassword],
            ),
            HTextField(
              label: 'Type the new password again',
              controller: _confirm,
              obscureText: true,
              errorText: _errors['confirm'],
              autofillHints: const [AutofillHints.newPassword],
              onFieldSubmitted: (_) => _save(),
            ),
            Align(
              alignment: Alignment.centerRight,
              child: HButton(
                label: const Text('Change password'),
                isLoading: _saving,
                onPressed: _saving ? null : _save,
              ),
            ),
          ],
        ),
      ),
    );
  }
}

class _ActivityCard extends StatefulWidget {
  const _ActivityCard({required this.api});

  final ApiClient api;

  @override
  State<_ActivityCard> createState() => _ActivityCardState();
}

class _ActivityCardState extends State<_ActivityCard> {
  late final Future<List<ActivityEntry>> _entries = widget.api.activity();

  static String _when(DateTime at) {
    final local = at.toLocal();
    final now = DateTime.now();
    String two(int n) => n.toString().padLeft(2, '0');
    final time = '${two(local.hour)}:${two(local.minute)}';
    final today = DateTime(now.year, now.month, now.day);
    final day = DateTime(local.year, local.month, local.day);
    if (day == today) return 'Today $time';
    if (day == today.subtract(const Duration(days: 1))) return 'Yesterday $time';
    const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    return '${local.day} ${months[local.month - 1]} $time';
  }

  @override
  Widget build(BuildContext context) {
    final colors = context.hColors;
    final text = Theme.of(context).textTheme;
    return SectionCard(
      title: 'Recent activity',
      icon: Symbols.history_rounded,
      child: FutureBuilder(
        future: _entries,
        builder: (context, snapshot) {
          if (snapshot.hasError) {
            return HStatusCard(
              status: HStatus.error,
              fullWidth: true,
              child: Text('Could not load: ${snapshot.error}'),
            );
          }
          final entries = snapshot.data;
          if (entries == null) return const Center(child: HSpinner());
          if (entries.isEmpty) {
            return Text('Nothing yet.', style: text.bodyMedium?.copyWith(color: colors.mutedForeground));
          }
          return Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            spacing: 10,
            children: [
              for (final e in entries.take(50))
                Row(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  spacing: 12,
                  children: [
                    SizedBox(
                      width: 110,
                      child: Text(_when(e.at), style: text.bodySmall?.copyWith(color: colors.mutedForeground)),
                    ),
                    Expanded(
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          Text(e.message, style: text.bodyMedium),
                          Text(
                            e.username == null ? 'HornbillOS' : 'by ${e.username}',
                            style: text.bodySmall?.copyWith(color: colors.mutedForeground),
                          ),
                        ],
                      ),
                    ),
                  ],
                ),
            ],
          );
        },
      ),
    );
  }
}
