/**
 * One-time setup helper — sets this project's Script Properties in bulk
 * instead of clicking through Project Settings > Script Properties by hand.
 *
 * Usage:
 *   1. Paste this file into the Apps Script project (Editor > Files > +)
 *      alongside code.gs and checkin.html.
 *   2. Fill in the SETUP_ values below with real credentials/IDs.
 *   3. Select `setupKioskProperties` in the function dropdown and click Run.
 *   4. Open View > Logs (or Executions) — the generated KIOSK_TOKENS and
 *      ADMIN_TOKEN are printed there ONCE. Copy each "token -> site" line
 *      (and the admin link) down now; that's the only place the raw
 *      secrets are shown before you bookmark them into each physical
 *      kiosk's URL / your own label-editor link.
 *   5. Delete this file from the Apps Script project (or blank out SETUP_)
 *      once you've copied the tokens down. It's excluded from git via
 *      .gitignore — DO NOT remove that entry or commit this file with real
 *      values filled in; it holds a plaintext ServiceNow password.
 *
 * Re-running setupKioskProperties() regenerates a brand new KIOSK_TOKENS
 * map (all previous kiosk URLs stop working) — only do that intentionally.
 * ADMIN_TOKEN is generated once and left alone on subsequent runs, since
 * there's no per-site equivalent that would need to stay in sync with it.
 */

var SETUP_ = {
  SNOW_INSTANCE:      'https://zoox.service-now.com', // e.g. https://your-instance.service-now.com
  SNOW_USERNAME:      'sn_sa_asset_checkin', // this project's own integration user — do not reuse bulkScanner's
  SNOW_PASSWORD:      '<REDACTED>',
  AUDIT_SHEET_ID:     '1c8s4uTYqK3_QawVDRt_Vvc1z_IwYORu8PNMLXRZmNvg'  // Spreadsheet ID (from its URL) of this project's own audit log sheet
};

function setupKioskProperties() {
  var missing = Object.keys(SETUP_).filter(function(k) {
    return !SETUP_[k] || String(SETUP_[k]).indexOf('REPLACE_ME') !== -1;
  });
  if (missing.length > 0) {
    throw new Error('Fill in SETUP_ before running: ' + missing.join(', '));
  }

  var props = PropertiesService.getScriptProperties();
  props.setProperties(SETUP_, false); // false = merge; don't wipe unrelated properties

  var tokens = generateKioskTokens_();
  props.setProperty('KIOSK_TOKENS', JSON.stringify(tokens));

  // Only generate once — re-running setupKioskProperties() shouldn't
  // invalidate an admin link that's already been bookmarked, the way it
  // deliberately does for kiosk tokens (see file header).
  if (!props.getProperty('ADMIN_TOKEN')) {
    props.setProperty('ADMIN_TOKEN', randomToken_());
  }

  Logger.log('Script Properties set: ' + Object.keys(SETUP_).concat(['KIOSK_TOKENS', 'ADMIN_TOKEN']).join(', '));
  Logger.log('--- KIOSK_TOKENS: copy these down now, this is the only time they print ---');
  Object.keys(tokens).forEach(function(token) {
    Logger.log(tokens[token] + '  ->  .../exec?token=' + token);
  });
  Logger.log('--- Label editor: .../exec?admin=' + props.getProperty('ADMIN_TOKEN') + ' ---');
}

/**
 * Generates ADMIN_TOKEN on its own, without touching KIOSK_TOKENS or
 * requiring SETUP_ to be filled in — safe to run any time, even against a
 * project with kiosks already deployed. No-ops (logs and returns the
 * existing token) if one is already set, since re-generating would break
 * a bookmarked label-editor link with no way to reach it again after.
 */
function setupAdminToken() {
  var props = PropertiesService.getScriptProperties();
  var existing = props.getProperty('ADMIN_TOKEN');
  if (existing) {
    Logger.log('ADMIN_TOKEN already set — not regenerating (would break the existing label-editor link).');
    Logger.log('--- Label editor: .../exec?admin=' + existing + ' ---');
    return;
  }
  var token = randomToken_();
  props.setProperty('ADMIN_TOKEN', token);
  Logger.log('ADMIN_TOKEN generated.');
  Logger.log('--- Label editor: .../exec?admin=' + token + ' ---');
}

/**
 * One random token per site, keyed off code.gs's SITES_ so the token map
 * always matches whatever sites are actually configured there.
 */
function generateKioskTokens_() {
  var tokens = {};
  Object.keys(SITES_).forEach(function(siteKey) {
    tokens[randomToken_()] = siteKey;
  });
  return tokens;
}

// Three concatenated UUIDs (Apps Script's Utilities.getUuid() draws from a
// secure random source), deshed into a 96-hex-char token — long and
// unguessable, since the token doubles as the kiosk's only credential.
function randomToken_() {
  return (Utilities.getUuid() + Utilities.getUuid() + Utilities.getUuid()).replace(/-/g, '');
}

/**
 * Sanity-check what's currently set, without echoing secrets in full.
 */
function printKioskPropertiesStatus() {
  var props = PropertiesService.getScriptProperties().getProperties();
  ['SNOW_INSTANCE', 'SNOW_USERNAME', 'SNOW_PASSWORD', 'SNOW_INSTOCK_VALUE', 'AUDIT_SHEET_ID', 'KIOSK_TOKENS', 'ADMIN_TOKEN'].forEach(function(k) {
    var v = props[k];
    if (!v) { Logger.log(k + ': NOT SET'); return; }
    if (k === 'SNOW_PASSWORD') { Logger.log(k + ': set (' + v.length + ' chars)'); return; }
    Logger.log(k + ': ' + v);
  });
}
