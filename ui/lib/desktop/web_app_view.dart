import 'dart:js_interop';

import 'package:hornbill/hornbill.dart';
import 'package:material_symbols_icons/symbols.dart';
import 'package:material_ui/material_ui.dart';
import 'package:web/web.dart' as web;

import 'window_frame.dart';

/// An installed app's own page, inside a window.
///
/// The page is another site (another port), so the browser keeps it separate
/// from HornbillOS: it signs in on its own and cannot read HornbillOS's data.
class WebAppView extends StatefulWidget {
  const WebAppView({super.key, required this.url, required this.title, required this.active});

  final Uri url;
  final String title;

  /// The window is in front. Otherwise a click first brings it forward.
  final bool active;

  @override
  State<WebAppView> createState() => _WebAppViewState();
}

class _WebAppViewState extends State<WebAppView> {
  web.HTMLIFrameElement? _frame;
  bool _loaded = false;

  void _created(Object element) {
    final frame = element as web.HTMLIFrameElement
      ..src = widget.url.toString()
      ..title = widget.title
      ..allow = 'fullscreen; autoplay; clipboard-read; clipboard-write; picture-in-picture'
      ..style.border = 'none'
      ..style.width = '100%'
      ..style.height = '100%';
    frame.onload = (web.Event _) {
      if (mounted) setState(() => _loaded = true);
    }.toJS;
    _frame = frame;
    _pointerEvents();
  }

  void _pointerEvents() {
    // While a window moves, the page must not take the pointer, or the drag stops.
    _frame?.style.pointerEvents = windowDragging.value ? 'none' : 'auto';
  }

  @override
  void initState() {
    super.initState();
    windowDragging.addListener(_pointerEvents);
  }

  @override
  void didUpdateWidget(WebAppView old) {
    super.didUpdateWidget(old);
    if (old.url != widget.url) {
      _loaded = false;
      _frame?.src = widget.url.toString();
    }
  }

  @override
  void dispose() {
    windowDragging.removeListener(_pointerEvents);
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    return Stack(
      fit: StackFit.expand,
      children: [
        HtmlElementView.fromTagName(tagName: 'iframe', onElementCreated: _created),
        if (!_loaded) const Center(child: HSpinner()),
        // Behind another window: the first click only brings this one forward.
        if (!widget.active) const MouseRegion(opaque: true, child: SizedBox.expand()),
      ],
    );
  }
}

/// Title bar buttons for an app window: reload, and open in a browser tab.
List<Widget> webAppActions(BuildContext context, Uri url, VoidCallback reload) => [
  HButton(
    icon: Symbols.refresh_rounded,
    tooltip: 'Reload',
    onPressed: reload,
    size: HButtonSize.sm,
    variant: HButtonVariant.flat,
    color: HButtonColor.defaultColor,
  ),
  HButton(
    icon: Symbols.open_in_new_rounded,
    tooltip: 'Open in a browser tab',
    onPressed: () => web.window.open(url.toString(), '_blank'),
    size: HButtonSize.sm,
    variant: HButtonVariant.flat,
    color: HButtonColor.defaultColor,
  ),
];
