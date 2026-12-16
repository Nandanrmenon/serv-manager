import 'package:hornbill/hornbill.dart';
import 'package:material_ui/material_ui.dart';

import '../api/api_client.dart';

void showSuccess(BuildContext context, String title, {String? description}) {
  HToast.show(context, title: title, description: description, type: HToastType.success);
}

void showError(BuildContext context, Object error, {String title = 'That did not work'}) {
  HToast.show(
    context,
    title: title,
    description: error is ApiException ? error.message : 'Something went wrong. Please try again.',
    type: HToastType.error,
    duration: const Duration(seconds: 6),
  );
}

/// Runs [action], showing an error toast if it fails. Returns true on success.
Future<bool> guarded(BuildContext context, Future<void> Function() action, {String? errorTitle}) async {
  try {
    await action();
    return true;
  } catch (e) {
    if (context.mounted) showError(context, e, title: errorTitle ?? 'That did not work');
    return false;
  }
}

/// A plain yes/no question. Returns true if confirmed.
Future<bool> confirm(
  BuildContext context, {
  required String title,
  required String message,
  required String confirmLabel,
  bool danger = false,
}) async {
  final result = await showHDialog<bool>(
    context, useRootNavigator: false,
    builder: (context) => HDialog(
      title: Text(title),
      content: [Text(message)],
      maxWidth: 440,
      actions: [
        HButton(
          label: const Text('Cancel'),
          variant: HButtonVariant.light,
          color: HButtonColor.defaultColor,
          onPressed: () => Navigator.pop(context, false),
        ),
        HButton(
          label: Text(confirmLabel),
          color: danger ? HButtonColor.danger : HButtonColor.primary,
          onPressed: () => Navigator.pop(context, true),
        ),
      ],
    ),
  );
  return result ?? false;
}

/// For things that cannot be undone: the user must type [word] to continue.
Future<bool> confirmByTyping(
  BuildContext context, {
  required String title,
  required List<Widget> message,
  required String word,
  required String confirmLabel,
}) async {
  final result = await showHDialog<bool>(
    context, useRootNavigator: false,
    builder: (context) => _TypedConfirm(title: title, message: message, word: word, confirmLabel: confirmLabel),
  );
  return result ?? false;
}

class _TypedConfirm extends StatefulWidget {
  const _TypedConfirm({required this.title, required this.message, required this.word, required this.confirmLabel});

  final String title;
  final List<Widget> message;
  final String word;
  final String confirmLabel;

  @override
  State<_TypedConfirm> createState() => _TypedConfirmState();
}

class _TypedConfirmState extends State<_TypedConfirm> {
  final _controller = TextEditingController();

  @override
  void initState() {
    super.initState();
    _controller.addListener(() => setState(() {}));
  }

  @override
  void dispose() {
    _controller.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final matches = _controller.text.trim() == widget.word;
    return HDialog(
      title: Text(widget.title),
      maxWidth: 480,
      content: [
        ...widget.message,
        const SizedBox(height: 16),
        HTextField(
          label: 'Type "${widget.word}" to confirm',
          controller: _controller,
          autofocus: true,
          autocorrect: false,
          onFieldSubmitted: (_) {
            if (matches) Navigator.pop(context, true);
          },
        ),
      ],
      actions: [
        HButton(
          label: const Text('Cancel'),
          variant: HButtonVariant.light,
          color: HButtonColor.defaultColor,
          onPressed: () => Navigator.pop(context, false),
        ),
        HButton(
          label: Text(widget.confirmLabel),
          color: HButtonColor.danger,
          onPressed: matches ? () => Navigator.pop(context, true) : null,
        ),
      ],
    );
  }
}
