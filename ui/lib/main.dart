import 'package:material_ui/material_ui.dart';

import 'platform/platform.dart';
import 'start.dart';

Future<void> main() async {
  WidgetsFlutterBinding.ensureInitialized();
  await initPlatform();
  start();
}
