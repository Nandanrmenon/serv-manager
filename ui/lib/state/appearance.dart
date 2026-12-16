import 'dart:async';
import 'dart:convert';

import 'package:hornbill/hornbill.dart';
import 'package:material_ui/material_ui.dart';
import 'package:web/web.dart' as web;

import '../api/api_client.dart';

/// Accent colours people can choose: hornbill's colour schemes.
/// Orange, the hornbill's casque, is HornbillOS's own.
const accents = <String, ({String label, HColourScheme scheme})>{
  'orange': (label: 'Orange', scheme: HColourScheme.orange),
  'red': (label: 'Red', scheme: HColourScheme.red),
  'pink': (label: 'Pink', scheme: HColourScheme.pink),
  'purple': (label: 'Purple', scheme: HColourScheme.purple),
  'indigo': (label: 'Indigo', scheme: HColourScheme.indigo),
  'blue': (label: 'Blue', scheme: HColourScheme.blue),
  'cyan': (label: 'Cyan', scheme: HColourScheme.cyan),
  'teal': (label: 'Teal', scheme: HColourScheme.teal),
  'green': (label: 'Green', scheme: HColourScheme.green),
  'amber': (label: 'Amber', scheme: HColourScheme.amber),
  'yellow': (label: 'Yellow', scheme: HColourScheme.yellow),
  'brown': (label: 'Brown', scheme: HColourScheme.brown),
  'monochrome': (label: 'Graphite', scheme: HColourScheme.monochrome),
};

enum Corners {
  square('Square', 0),
  subtle('Subtle', 0.5),
  standard('Standard', 1),
  round('Round', 1.5);

  const Corners(this.label, this.scale);

  final String label;

  /// hornbill's radiusScale: every corner it draws is multiplied by this.
  final double scale;
}

enum ButtonLook {
  solid('Solid', HButtonVariant.solid),
  soft('Soft', HButtonVariant.light),
  outlined('Outlined', HButtonVariant.bordered);

  const ButtonLook(this.label, this.variant);

  final String label;
  final HButtonVariant variant;
}

enum FieldLook {
  bordered('Bordered', HTextFieldVariant.bordered),
  filled('Filled', HTextFieldVariant.faded),
  underlined('Underlined', HTextFieldVariant.underlined);

  const FieldLook(this.label, this.variant);

  final String label;
  final HTextFieldVariant variant;
}

/// How HornbillOS looks for one person.
@immutable
class AppearanceSettings {
  const AppearanceSettings({
    this.theme = ThemeMode.system,
    this.accent = 'orange',
    this.corners = Corners.standard,
    this.buttons = ButtonLook.solid,
    this.fields = FieldLook.bordered,
    this.wallpaper = 0,
  });

  final ThemeMode theme;
  final String accent;
  final Corners corners;
  final ButtonLook buttons;
  final FieldLook fields;

  /// Index into the desktop's wallpapers.
  final int wallpaper;

  HColourScheme get scheme => (accents[accent] ?? accents['orange']!).scheme;

  HTheme get hTheme => HTheme(
    colourScheme: scheme,
    tokens: HThemeTokens(radiusScale: corners.scale),
    // Bordered fields stay visible on cards in both light and dark mode; the others are a matter of taste.
    textFieldThemeData: HTextFieldThemeData(variant: fields.variant),
    buttonThemeData: HButtonThemeData(color: HButtonColor.primary, variant: buttons.variant),
  );

  AppearanceSettings copyWith({
    ThemeMode? theme,
    String? accent,
    Corners? corners,
    ButtonLook? buttons,
    FieldLook? fields,
    int? wallpaper,
  }) => AppearanceSettings(
    theme: theme ?? this.theme,
    accent: accent ?? this.accent,
    corners: corners ?? this.corners,
    buttons: buttons ?? this.buttons,
    fields: fields ?? this.fields,
    wallpaper: wallpaper ?? this.wallpaper,
  );

  Map<String, dynamic> toJson() => {
    'version': 1,
    'theme': theme.name,
    'accent': accent,
    'corners': corners.name,
    'buttons': buttons.name,
    'fields': fields.name,
    'wallpaper': wallpaper,
  };

  /// Unknown or damaged values fall back to the defaults, one by one.
  factory AppearanceSettings.fromJson(Object? json) {
    if (json is! Map) return const AppearanceSettings();
    T pick<T extends Enum>(List<T> values, Object? name, T fallback) =>
        values.where((v) => v.name == name).firstOrNull ?? fallback;
    final accent = json['accent'];
    final wallpaper = json['wallpaper'];
    return AppearanceSettings(
      theme: pick(ThemeMode.values, json['theme'], ThemeMode.system),
      accent: accent is String && accents.containsKey(accent) ? accent : 'orange',
      corners: pick(Corners.values, json['corners'], Corners.standard),
      buttons: pick(ButtonLook.values, json['buttons'], ButtonLook.solid),
      fields: pick(FieldLook.values, json['fields'], FieldLook.bordered),
      wallpaper: wallpaper is int && wallpaper >= 0 ? wallpaper : 0,
    );
  }

  @override
  bool operator ==(Object other) => other is AppearanceSettings && jsonEncode(other.toJson()) == jsonEncode(toJson());

  @override
  int get hashCode => jsonEncode(toJson()).hashCode;
}

/// The current appearance. Kept in this browser (so even the sign-in screen
/// looks right) and in the account on the server (so it follows the person).
class Appearance extends ChangeNotifier {
  Appearance(this._api) : _value = _readCache();

  final ApiClient _api;
  AppearanceSettings _value;
  Timer? _saveTimer;

  /// Only save to an account once its own settings were read, never over them.
  bool _loadedFromAccount = false;

  static const _cacheKey = 'hornbillos.appearance';

  AppearanceSettings get value => _value;

  static AppearanceSettings _readCache() {
    try {
      final raw = web.window.localStorage.getItem(_cacheKey);
      return raw == null ? const AppearanceSettings() : AppearanceSettings.fromJson(jsonDecode(raw));
    } catch (_) {
      return const AppearanceSettings();
    }
  }

  void _writeCache() => web.window.localStorage.setItem(_cacheKey, jsonEncode(_value.toJson()));

  /// After signing in: take the account's appearance. An account without one
  /// keeps what this browser shows, and saves it.
  Future<void> loadFromAccount() async {
    try {
      final saved = await _api.prefs('appearance');
      _loadedFromAccount = true;
      if (saved == null) {
        _scheduleSave();
      } else {
        _set(AppearanceSettings.fromJson(saved), save: false);
      }
    } catch (_) {
      // The defaults or this browser's choice keep working.
    }
  }

  /// Signed out: the next account must not overwrite its own settings with these.
  void signedOut() {
    _saveTimer?.cancel();
    _loadedFromAccount = false;
  }

  void update(AppearanceSettings Function(AppearanceSettings) change) => _set(change(_value), save: true);

  void _set(AppearanceSettings next, {required bool save}) {
    if (next == _value) return;
    _value = next;
    _writeCache();
    notifyListeners();
    if (save) _scheduleSave();
  }

  void _scheduleSave() {
    if (!_loadedFromAccount) return;
    _saveTimer?.cancel();
    _saveTimer = Timer(const Duration(milliseconds: 600), () {
      _api.savePrefs('appearance', _value.toJson()).catchError((_) {});
    });
  }

  @override
  void dispose() {
    _saveTimer?.cancel();
    super.dispose();
  }
}

/// Gives widgets below it the [Appearance], and rebuilds them when it changes.
class AppearanceScope extends InheritedNotifier<Appearance> {
  const AppearanceScope({super.key, required Appearance appearance, required super.child})
    : super(notifier: appearance);

  static Appearance of(BuildContext context) =>
      context.dependOnInheritedWidgetOfExactType<AppearanceScope>()!.notifier!;
}
