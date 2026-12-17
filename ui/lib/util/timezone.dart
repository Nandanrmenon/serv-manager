/// "America/Argentina/Buenos_Aires" -> "America / Argentina / Buenos Aires".
String timezoneLabel(String zone) => zone.replaceAll('_', ' ').replaceAll('/', ' / ');
