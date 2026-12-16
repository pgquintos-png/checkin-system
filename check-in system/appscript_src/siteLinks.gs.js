function printKioskLinks() {
  var props = PropertiesService.getScriptProperties();
  var base = ScriptApp.getService().getUrl();
  var tokens = JSON.parse(props.getProperty('KIOSK_TOKENS') || '{}');
  Object.keys(tokens).forEach(function(token) {
    var site = SITES_[tokens[token]];
    Logger.log((site ? site.name : tokens[token]) + ': ' + base + '?token=' + token);
  });
  Logger.log('Label editor: ' + base + '?admin=' + props.getProperty('ADMIN_TOKEN'));
}
