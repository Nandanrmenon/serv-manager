import 'package:hornbill/hornbill.dart';
import 'package:material_symbols_icons/symbols.dart';
import 'package:material_ui/material_ui.dart';

import '../../api/api_client.dart';
import '../../state/app_state.dart';
import '../../widgets/brand.dart';

class SignInScreen extends StatefulWidget {
  const SignInScreen({super.key, required this.state});

  final AppState state;

  @override
  State<SignInScreen> createState() => _SignInScreenState();
}

class _SignInScreenState extends State<SignInScreen> {
  final _username = TextEditingController();
  final _password = TextEditingController();
  bool _busy = false;
  String? _error;

  @override
  void dispose() {
    _username.dispose();
    _password.dispose();
    super.dispose();
  }

  Future<void> _submit() async {
    if (_busy) return;
    if (_username.text.trim().isEmpty || _password.text.isEmpty) {
      setState(() => _error = 'Enter your username and password.');
      return;
    }
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      await widget.state.signIn(_username.text.trim(), _password.text);
    } on ApiException catch (e) {
      if (mounted) setState(() => _error = e.message);
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final hostname = widget.state.api.baseUri.host;
    final notice = widget.state.notice;
    return AuthLayout(
      title: 'Sign in',
      subtitle: 'to HornbillOS on $hostname',
      child: AutofillGroup(
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          spacing: 16,
          children: [
            if (notice != null)
              HStatusCard(status: HStatus.info, fullWidth: true, child: Text(notice)),
            HTextField(
              label: 'Username',
              controller: _username,
              startContent: const Icon(Symbols.person_rounded, size: 20),
              autofocus: true,
              autocorrect: false,
              autofillHints: const [AutofillHints.username],
              textInputAction: TextInputAction.next,
            ),
            HTextField(
              label: 'Password',
              controller: _password,
              startContent: const Icon(Symbols.lock_rounded, size: 20),
              obscureText: true,
              showVisibilityToggle: true,
              autofillHints: const [AutofillHints.password],
              textInputAction: TextInputAction.done,
              onFieldSubmitted: (_) => _submit(),
            ),
            if (_error != null)
              HStatusCard(status: HStatus.error, fullWidth: true, child: Text(_error!)),
            HButton(
              label: const Text('Sign in'),
              fullWidth: true,
              isLoading: _busy,
              onPressed: _busy ? null : _submit,
            ),
            if (widget.state.onSwitchServer case final switchServer?)
              HButton(
                label: const Text('Connect to a different server'),
                variant: HButtonVariant.light,
                color: HButtonColor.defaultColor,
                fullWidth: true,
                onPressed: _busy ? null : switchServer,
              ),
          ],
        ),
      ),
    );
  }
}
