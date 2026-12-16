import 'package:hornbill/hornbill.dart';
import 'package:material_symbols_icons/symbols.dart';
import 'package:material_ui/material_ui.dart';

import '../../api/api_client.dart';
import '../../state/app_state.dart';
import '../../widgets/brand.dart';
import '../setup/step_indicator.dart';

/// First run: create the administrator account.
///
/// Milestone 2 turns this into the full setup wizard (server name, time zone,
/// storage). The account step stays first.
class SetupScreen extends StatefulWidget {
  const SetupScreen({super.key, required this.state});

  final AppState state;

  @override
  State<SetupScreen> createState() => _SetupScreenState();
}

class _SetupScreenState extends State<SetupScreen> {
  final _name = TextEditingController();
  final _username = TextEditingController();
  final _password = TextEditingController();
  final _confirm = TextEditingController();

  /// Until the user edits the username, it follows the name they type.
  bool _usernameEdited = false;
  bool _busy = false;
  String? _error;
  Map<String, String> _fieldErrors = const {};

  static final _usernamePattern = RegExp(r'^[a-z_][a-z0-9_-]{0,31}$');

  @override
  void initState() {
    super.initState();
    _name.addListener(() {
      if (!_usernameEdited) _username.text = _suggestUsername(_name.text);
    });
  }

  @override
  void dispose() {
    for (final c in [_name, _username, _password, _confirm]) {
      c.dispose();
    }
    super.dispose();
  }

  static String _suggestUsername(String name) {
    final first = name.trim().toLowerCase().split(RegExp(r'\s+')).first;
    final cleaned = first.replaceAll(RegExp(r'[^a-z0-9_-]'), '');
    if (cleaned.isEmpty) return '';
    final candidate = RegExp(r'^[0-9-]').hasMatch(cleaned) ? 'u$cleaned' : cleaned;
    return candidate.length > 32 ? candidate.substring(0, 32) : candidate;
  }

  Map<String, String> _validate() {
    final errors = <String, String>{};
    if (_name.text.trim().isEmpty) errors['name'] = 'Enter your name.';
    if (!_usernamePattern.hasMatch(_username.text)) {
      errors['username'] =
          'Use lowercase letters, numbers, - or _, starting with a letter.';
    }
    if (_password.text.length < 8) {
      errors['password'] = 'Use at least 8 characters.';
    }
    if (_confirm.text != _password.text) {
      errors['confirm'] = 'The passwords do not match.';
    }
    return errors;
  }

  Future<void> _submit() async {
    if (_busy) return;
    final errors = _validate();
    setState(() {
      _fieldErrors = errors;
      _error = null;
    });
    if (errors.isNotEmpty) return;

    setState(() => _busy = true);
    try {
      await widget.state.createFirstAdmin(
        username: _username.text,
        displayName: _name.text.trim(),
        password: _password.text,
      );
    } on ApiException catch (e) {
      if (!mounted) return;
      if (e.code == 'already_set_up') {
        await widget.state.bootstrap();
        return;
      }
      setState(() => _error = e.message);
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    return AuthLayout(
      title: 'Welcome to HornbillOS',
      subtitle: 'Create the account you will use to manage this server.',
      maxWidth: 560,
      header: const StepIndicator(current: 0),
      child: AutofillGroup(
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          spacing: 16,
          children: [
            HTextField(
              label: 'Your name',
              hintText: 'Alex Morgan',
              controller: _name,
              startContent: const Icon(Symbols.badge_rounded, size: 20),
              autofocus: true,
              errorText: _fieldErrors['name'],
              autofillHints: const [AutofillHints.name],
              textInputAction: TextInputAction.next,
              textCapitalization: TextCapitalization.words,
            ),
            HTextField(
              label: 'Username',
              description: 'You will use this to sign in and to open shared folders.',
              controller: _username,
              startContent: const Icon(Symbols.person_rounded, size: 20),
              autocorrect: false,
              errorText: _fieldErrors['username'],
              autofillHints: const [AutofillHints.newUsername],
              textInputAction: TextInputAction.next,
              onChanged: (_) => _usernameEdited = true,
            ),
            HTextField(
              label: 'Password',
              controller: _password,
              startContent: const Icon(Symbols.lock_rounded, size: 20),
              obscureText: true,
              showVisibilityToggle: true,
              errorText: _fieldErrors['password'],
              autofillHints: const [AutofillHints.newPassword],
              textInputAction: TextInputAction.next,
            ),
            HTextField(
              label: 'Confirm password',
              controller: _confirm,
              startContent: const Icon(Symbols.lock_rounded, size: 20),
              obscureText: true,
              errorText: _fieldErrors['confirm'],
              autofillHints: const [AutofillHints.newPassword],
              textInputAction: TextInputAction.done,
              onFieldSubmitted: (_) => _submit(),
            ),
            Text(
              'This account also signs in to the server itself (its screen and SSH), as its administrator.',
              style: Theme.of(context).textTheme.bodySmall?.copyWith(color: context.hColors.mutedForeground),
            ),
            if (_error != null)
              HStatusCard(status: HStatus.error, fullWidth: true, child: Text(_error!)),
            HButton(
              label: const Text('Create account'),
              icon: Symbols.arrow_forward_rounded,
              iconPosition: HButtonIconPosition.right,
              fullWidth: true,
              isLoading: _busy,
              onPressed: _busy ? null : _submit,
            ),
          ],
        ),
      ),
    );
  }
}
