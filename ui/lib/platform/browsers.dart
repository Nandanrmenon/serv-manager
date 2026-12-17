/// Chrome, Edge, Brave, Opera and other Chromium browsers all say "Chrome/";
/// Safari and Firefox (and Firefox-based browsers like Zen) do not.
bool isChromium(String userAgent) =>
    (userAgent.contains('Chrome/') || userAgent.contains('Chromium/')) && !userAgent.contains('Firefox/');
