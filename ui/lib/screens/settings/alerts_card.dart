import 'package:flutter/services.dart';
import 'package:hornbill/hornbill.dart';
import 'package:material_symbols_icons/symbols.dart';
import 'package:material_ui/material_ui.dart';

import '../../api/alert_models.dart';
import '../../api/api_client.dart';
import '../../widgets/feedback.dart';
import '../../widgets/section_card.dart';
import '../../widgets/switch_row.dart';

/// Where alerts go besides the bell: email and ntfy (phone notifications).
class AlertsCard extends StatefulWidget {
  const AlertsCard({super.key, required this.api});

  final ApiClient api;

  @override
  State<AlertsCard> createState() => _AlertsCardState();
}

class _AlertsCardState extends State<AlertsCard> {
  AlertChannels? _saved;
  String? _loadError;
  bool _saving = false;
  String? _testing;

  AlertLevel _minLevel = AlertLevel.warning;
  bool _emailOn = false;
  bool _ntfyOn = false;
  EmailSecurity _security = EmailSecurity.starttls;

  final _host = TextEditingController();
  final _port = TextEditingController(text: '587');
  final _username = TextEditingController();
  final _password = TextEditingController();
  final _from = TextEditingController();
  final _to = TextEditingController();
  final _ntfyServer = TextEditingController(text: 'https://ntfy.sh');
  final _topic = TextEditingController();
  final _token = TextEditingController();

  /// Something differs from what is saved; tests use the saved settings, so save first.
  bool _dirty = false;

  @override
  void initState() {
    super.initState();
    _load();
  }

  @override
  void dispose() {
    for (final c in [_host, _port, _username, _password, _from, _to, _ntfyServer, _topic, _token]) {
      c.dispose();
    }
    super.dispose();
  }

  Future<void> _load() async {
    try {
      final channels = await widget.api.alertChannels();
      if (!mounted) return;
      setState(() => _show(channels));
    } catch (e) {
      if (mounted) setState(() => _loadError = '$e');
    }
  }

  void _show(AlertChannels c) {
    _saved = c;
    _minLevel = c.minLevel;
    _emailOn = c.email != null;
    _ntfyOn = c.ntfy != null;
    if (c.email case final e?) {
      _host.text = e.host;
      _port.text = '${e.port}';
      _security = e.security;
      _username.text = e.username;
      _from.text = e.from;
      _to.text = e.to;
    }
    if (c.ntfy case final n?) {
      _ntfyServer.text = n.server;
      _topic.text = n.topic;
    }
    _password.clear();
    _token.clear();
    _dirty = false;
  }

  void _changed() => setState(() => _dirty = true);

  /// What a check of the form finds wrong, or null.
  String? _problem() {
    if (_emailOn) {
      if (_host.text.trim().isEmpty) return 'Enter the mail server, like smtp.gmail.com.';
      final port = int.tryParse(_port.text);
      if (port == null || port < 1 || port > 65535) return 'Enter the mail server’s port, like 587.';
      if (!_to.text.contains('@')) return 'Enter the address alerts should go to.';
      if (_security == EmailSecurity.none && _username.text.trim().isNotEmpty) {
        return 'A password cannot be sent without encryption. Choose TLS or STARTTLS.';
      }
    }
    if (_ntfyOn) {
      if (!RegExp(r'^https?://').hasMatch(_ntfyServer.text.trim())) return 'The ntfy server starts with https://';
      if (!RegExp(r'^[A-Za-z0-9_-]{1,64}$').hasMatch(_topic.text.trim())) {
        return 'Topics use letters, numbers, - and _. Pick something hard to guess.';
      }
    }
    return null;
  }

  Future<bool> _save() async {
    final problem = _problem();
    if (problem != null) {
      showError(context, problem, title: 'Check the alert settings');
      return false;
    }
    setState(() => _saving = true);
    try {
      final saved = await widget.api.saveAlertChannels(
        AlertChannels(
          minLevel: _minLevel,
          email: _emailOn
              ? EmailChannel(
                  host: _host.text.trim(),
                  port: int.parse(_port.text),
                  security: _security,
                  username: _username.text.trim(),
                  from: _from.text.trim(),
                  to: _to.text.trim(),
                  password: _password.text.isEmpty ? null : _password.text,
                )
              : null,
          ntfy: _ntfyOn
              ? NtfyChannel(
                  server: _ntfyServer.text.trim(),
                  topic: _topic.text.trim(),
                  token: _token.text.isEmpty ? null : _token.text,
                )
              : null,
        ),
      );
      if (!mounted) return false;
      setState(() => _show(saved));
      return true;
    } catch (e) {
      if (mounted) showError(context, e);
      return false;
    } finally {
      if (mounted) setState(() => _saving = false);
    }
  }

  Future<void> _test(String channel) async {
    if (_dirty && !await _save()) return;
    if (!mounted) return;
    setState(() => _testing = channel);
    try {
      await widget.api.testAlert(channel);
      if (mounted) {
        showSuccess(
          context,
          'Test sent',
          description: channel == 'email' ? 'Check the inbox (and spam folder).' : 'Check your phone.',
        );
      }
    } catch (e) {
      if (mounted) showError(context, e, title: 'The test did not arrive');
    } finally {
      if (mounted) setState(() => _testing = null);
    }
  }

  void _securityChosen(EmailSecurity s) {
    final defaultPorts = {'465', '587', '25'};
    setState(() {
      _security = s;
      // Follow the usual port unless someone typed their own.
      if (defaultPorts.contains(_port.text)) {
        _port.text = switch (s) {
          EmailSecurity.tls => '465',
          EmailSecurity.starttls => '587',
          EmailSecurity.none => '25',
        };
      }
      _dirty = true;
    });
  }

  @override
  Widget build(BuildContext context) {
    final text = Theme.of(context).textTheme;
    final colors = context.hColors;
    final saved = _saved;
    return SectionCard(
      title: 'Alerts',
      icon: Symbols.notifications_rounded,
      child: _loadError != null
          ? HStatusCard(
              status: HStatus.error,
              fullWidth: true,
              child: Text('Could not load alert settings: $_loadError'),
            )
          : saved == null
          ? const Center(child: HSpinner())
          : Column(
              crossAxisAlignment: CrossAxisAlignment.stretch,
              spacing: 16,
              children: [
                Text(
                  'Alerts always show under the bell. HornbillOS can also send them to you, '
                  'so you hear about a failing drive even when you are not looking.',
                  style: text.bodyMedium?.copyWith(color: colors.mutedForeground),
                ),
                HSelect<AlertLevel>(
                  label: 'Send',
                  items: [for (final l in AlertLevel.values) HSelectItem(value: l, label: l.sendLabel)],
                  value: _minLevel,
                  onChanged: (l) {
                    setState(() {
                      _minLevel = l;
                      _dirty = true;
                    });
                  },
                ),
                SwitchRow(
                  title: 'Phone notifications (ntfy)',
                  description:
                      'Install the free ntfy app, subscribe to the same topic, and alerts arrive on your phone.',
                  value: _ntfyOn,
                  onChanged: (on) => setState(() {
                    _ntfyOn = on;
                    _dirty = true;
                  }),
                ),
                if (_ntfyOn) ...[
                  HTextField(
                    label: 'Topic',
                    description: 'Anyone who knows the topic can read it on ntfy.sh: make it hard to guess.',
                    controller: _topic,
                    autocorrect: false,
                    onChanged: (_) => _changed(),
                  ),
                  HTextField(
                    label: 'ntfy server',
                    description: 'Keep https://ntfy.sh unless you run your own.',
                    controller: _ntfyServer,
                    autocorrect: false,
                    onChanged: (_) => _changed(),
                  ),
                  HTextField(
                    label: 'Access token (optional)',
                    description: saved.ntfy?.hasToken == true
                        ? 'A token is saved. Type a new one to replace it.'
                        : 'Only for protected topics.',
                    controller: _token,
                    obscureText: true,
                    autocorrect: false,
                    onChanged: (_) => _changed(),
                  ),
                  Align(
                    alignment: Alignment.centerLeft,
                    child: HButton(
                      label: const Text('Send a test notification'),
                      icon: Symbols.send_rounded,
                      variant: HButtonVariant.light,
                      isLoading: _testing == 'ntfy',
                      onPressed: _testing != null || _saving ? null : () => _test('ntfy'),
                    ),
                  ),
                ],
                SwitchRow(
                  title: 'Email',
                  description: 'Through your email provider’s mail server (for Gmail, use an app password).',
                  value: _emailOn,
                  onChanged: (on) => setState(() {
                    _emailOn = on;
                    _dirty = true;
                  }),
                ),
                if (_emailOn) ...[
                  HTextField(
                    label: 'Send alerts to',
                    controller: _to,
                    keyboardType: TextInputType.emailAddress,
                    autocorrect: false,
                    onChanged: (_) => _changed(),
                  ),
                  Row(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    spacing: 12,
                    children: [
                      Expanded(
                        flex: 3,
                        child: HTextField(
                          label: 'Mail server',
                          hintText: 'smtp.gmail.com',
                          controller: _host,
                          autocorrect: false,
                          onChanged: (_) => _changed(),
                        ),
                      ),
                      Expanded(
                        child: HTextField(
                          label: 'Port',
                          controller: _port,
                          keyboardType: TextInputType.number,
                          inputFormatters: [FilteringTextInputFormatter.digitsOnly],
                          maxLength: 5,
                          onChanged: (_) => _changed(),
                        ),
                      ),
                    ],
                  ),
                  HSelect<EmailSecurity>(
                    label: 'Encryption',
                    items: [for (final s in EmailSecurity.values) HSelectItem(value: s, label: s.label)],
                    value: _security,
                    onChanged: _securityChosen,
                  ),
                  HTextField(
                    label: 'Username',
                    description: 'Usually your email address.',
                    controller: _username,
                    autocorrect: false,
                    onChanged: (_) => _changed(),
                  ),
                  HTextField(
                    label: 'Password',
                    description: saved.email?.hasPassword == true
                        ? 'A password is saved. Type a new one to replace it.'
                        : 'For Gmail and Outlook, an app password.',
                    controller: _password,
                    obscureText: true,
                    showVisibilityToggle: true,
                    autocorrect: false,
                    onChanged: (_) => _changed(),
                  ),
                  HTextField(
                    label: 'From (optional)',
                    description: 'The sender address; the username when empty.',
                    controller: _from,
                    autocorrect: false,
                    onChanged: (_) => _changed(),
                  ),
                  Align(
                    alignment: Alignment.centerLeft,
                    child: HButton(
                      label: const Text('Send a test email'),
                      icon: Symbols.send_rounded,
                      variant: HButtonVariant.light,
                      isLoading: _testing == 'email',
                      onPressed: _testing != null || _saving ? null : () => _test('email'),
                    ),
                  ),
                ],
                Align(
                  alignment: Alignment.centerRight,
                  child: HButton(
                    label: const Text('Save'),
                    isLoading: _saving,
                    onPressed: _saving || !_dirty ? null : _save,
                  ),
                ),
              ],
            ),
    );
  }
}
