/**
 * Kiosk Check-In — standalone self-service asset check-in.
 * Design: docs/superpowers/specs/2026-07-10-kiosk-checkin-design.md
 *
 * Independent of the bulkScanner project: own ServiceNow credentials, own
 * audit spreadsheet, own Apps Script deployment (public, no Google login).
 * Access control is a per-site token (KIOSK_TOKENS), not a Google identity.
 */

// ═══════════════════════════════════════════════════════════════════════
// ACCESS CONTROL — per-site token replaces Google-identity access control.
// ═══════════════════════════════════════════════════════════════════════

function getKioskTokens_() {
  try {
    var p = PropertiesService.getScriptProperties(); var map = {}; var perSite = { BAYSIDE_TOKEN: 'bayside', LC_TOKEN: 'lincoln', CHESS_TOKEN: 'chess', CLAW_TOKEN: 'clawiter', KATO_TOKEN: 'kato', SUNSET_TOKEN: 'sunset' }; Object.keys(perSite).forEach(function (name) { var v = String(p.getProperty(name) || '').trim(); if (v) map[v] = perSite[name]; }); return map;
  } catch (e) { return {}; }
}

/**
 * Throws ACCESS_DENIED on a missing/unknown token. Otherwise returns the
 * site's locationKey. No Google identity is ever consulted — the token IS
 * the credential, deliberately, so a device left logged out overnight still
 * works (see design doc "Why standalone").
 */
function enforceKioskAccess_(token) {
  var t = String(token === null || token === undefined ? '' : token).trim();
  if (!t) throw new Error('ACCESS_DENIED');
  var locationKey = getKioskTokens_()[t];
  if (!locationKey) throw new Error('ACCESS_DENIED');
  return locationKey;
}

// ═══════════════════════════════════════════════════════════════════════
// SITE CONFIG — stockroom/location sys-ids, copied once from ServiceNow.
// Update this map if a site's sys-ids ever change (see design doc's "Known
// trade-off": this is a second copy, not shared with bulkScanner).
// ═══════════════════════════════════════════════════════════════════════

// dymoPrinter: the DYMO Web API printer name (= the kiosk Mac's CUPS queue
// for the site's LabelWriter). Empty string disables label printing for the
// site — the client renders no print UI at all.
var SITES_ = {
  bayside:  { name: 'Bayside IT Helpdesk',  stockroomSysId: 'f10869051b04715010b56208624bcb37', locationSysId: '07d47e051bb3a11010b56208624bcb8e', dymoPrinter: 'Bayside' },
  lincoln:  { name: '300 Lincoln Centre',   stockroomSysId: '076f50613bffe65010b5377aa5e45a09', locationSysId: '13ffda38935d26d0e196383efaba10d5', dymoPrinter: 'DYMO LabelWriter 550 Turbo on DYMOLW550T2374ecE' },
  chess:    { name: 'Chess IT Helpdesk',    stockroomSysId: '6a28a9051b04715010b56208624bcb9e', locationSysId: '6f013e411bb3a11010b56208624bcb44', dymoPrinter: 'DYMO_CHESS' },
  clawiter: { name: 'Clawiter IT Helpdesk', stockroomSysId: 'b318ad811b9c66509f9f15ff034bcb95', locationSysId: '9057e32fdbd6f51075bf0afed39619f1', dymoPrinter: '' },
  kato:     { name: 'Kato IT Helpdesk',     stockroomSysId: '1d7829c11b9c66509f9f15ff034bcbbc', locationSysId: 'eaa7f2c51bb3a11010b56208624bcbbd', dymoPrinter: '' },
  sunset:   { name: 'Sunset IT Helpdesk',   stockroomSysId: '181c31b71ba492d0826dece66e4bcb28', locationSysId: 'a6a7f2c51bb3a11010b56208624bcbcf', dymoPrinter: '' }
};

function resolveSite_(locationKey) {
  var site = SITES_[locationKey];
  if (!site) throw new Error('SETUP: Unknown site "' + locationKey + '" — add it to SITES_.');
  return {
    key: locationKey,
    name: site.name,
    stockroomSysId: site.stockroomSysId || '',
    locationSysId: site.locationSysId || '',
    dymoPrinter: site.dymoPrinter || ''
  };
}

// ═══════════════════════════════════════════════════════════════════════
// SERVICENOW CLIENT — same shape as bulkScanner's snowFetch_/getSnowConfig_,
// implemented independently against this project's own credentials.
// ═══════════════════════════════════════════════════════════════════════

function getSnowConfig_() {
  var props = PropertiesService.getScriptProperties();
  var instance = (props.getProperty('SNOW_INSTANCE') || '').replace(/\/+$/, '');
  if (instance && !/^https?:\/\//i.test(instance)) instance = 'https://' + instance;
  var username = props.getProperty('SNOW_USERNAME') || '';
  var password = props.getProperty('SNOW_PASSWORD') || '';
  if (!instance) throw new Error('SETUP: Missing SNOW_INSTANCE.');
  if (!username) throw new Error('SETUP: Missing SNOW_USERNAME.');
  if (!password) throw new Error('SETUP: Missing SNOW_PASSWORD.');
  return {
    instance: instance,
    username: username,
    password: password,
    inStockValue: props.getProperty('SNOW_INSTOCK_VALUE') || '6'
  };
}

function snowFetch_(config, method, url, payload) {
  var options = {
    method: method,
    headers: {
      'Authorization': 'Basic ' + Utilities.base64Encode(config.username + ':' + config.password),
      'Accept': 'application/json',
      'Content-Type': 'application/json'
    },
    muteHttpExceptions: true
  };
  if (payload) options.payload = JSON.stringify(payload);

  var response;
  try { response = UrlFetchApp.fetch(url, options); }
  catch (e) { throw new Error('NETWORK: ' + e.message); }

  var code = response.getResponseCode();
  var raw  = response.getContentText();
  var body;
  try { body = JSON.parse(raw); }
  catch (e) { throw new Error('PARSE: Non-JSON (HTTP ' + code + '): ' + raw.substring(0, 300)); }

  if (code === 401) throw new Error('AUTH 401: Check SNOW_USERNAME / SNOW_PASSWORD.');
  if (code === 403) throw new Error('AUTH 403: Needs rest_service + asset_manager roles.');
  if (code === 404) throw new Error('NOT FOUND 404: Check SNOW_INSTANCE. URL: ' + url);
  if (code < 200 || code >= 300) {
    throw new Error('SNOW HTTP ' + code + ': ' + ((body && body.error && body.error.message) || raw.substring(0, 300)));
  }
  return body;
}

function displayVal_(f) {
  if (f === null || f === undefined || f === '') return '';
  if (typeof f === 'object') return f.display_value || f.value || '';
  return String(f);
}

function rawVal_(f) {
  if (f === null || f === undefined || f === '') return '';
  if (typeof f === 'object') return f.value || '';
  return String(f);
}

function sanitizeSnowQueryValue_(value) {
  return String(value === null || value === undefined ? '' : value).replace(/\^/g, '').trim();
}

function now_() {
  return Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'MMM d, yyyy h:mm a');
}

function _snowAssetUrl_(config, sysId) {
  if (!sysId || !config || !config.instance) return '';
  return config.instance + '/nav_to.do?uri=alm_hardware.do?sys_id=' + sysId;
}

// ═══════════════════════════════════════════════════════════════════════
// ASSET LOOKUP — tag/serial auto-detect, token-gated.
// ═══════════════════════════════════════════════════════════════════════

function lookupAsset_(config, value, mode) {
  value = sanitizeSnowQueryValue_(value);
  if (!value) return null;
  mode = mode || 'tag';
  var query;
  if (mode === 'serial') {
    query = 'serial_number=' + encodeURIComponent(value);
    if (value.length > 1 && value.charAt(0).toUpperCase() === 'S') {
      // %5E is the URL-encoded "^" ServiceNow uses as its OR operator.
      query += '%5EORserial_number=' + encodeURIComponent(value.substring(1));
    }
  } else {
    query = 'asset_tag=' + encodeURIComponent(value);
  }
  // sysparm_display_value=all returns BOTH display_value and value for every
  // field. This must not be "true": in that mode ServiceNow omits the raw
  // "value" key on reference fields, so assigned_to's sys_id is lost and the
  // ownership-mismatch check can never fire (client computeMismatch and
  // server isAssignedToMismatch_ both compare by sys_id).
  var url = config.instance + '/api/now/table/alm_hardware'
    + '?sysparm_query=' + query
    + '&sysparm_limit=1&sysparm_display_value=all'
    + '&sysparm_fields=sys_id,display_name,asset_tag,model,serial_number,assigned_to,install_status,substatus';
  var body = snowFetch_(config, 'get', url);
  if (!body.result || !Array.isArray(body.result) || body.result.length === 0) return null;
  var r = body.result[0];
  // Under =all every field is a {display_value, value} object — including
  // "empty" ones, which are still truthy — so unwrap everything through the
  // helpers and never test the raw field objects directly.
  return {
    sys_id:            rawVal_(r.sys_id),
    display_name:      displayVal_(r.display_name) || (displayVal_(r.asset_tag) + ' - ' + displayVal_(r.model)),
    tag:               displayVal_(r.asset_tag),
    model:             displayVal_(r.model),
    serial:            displayVal_(r.serial_number),
    assigned_to:       displayVal_(r.assigned_to),
    assigned_to_value: rawVal_(r.assigned_to),
    status:            displayVal_(r.install_status),
    substate:          displayVal_(r.substatus)
  };
}

/**
 * Auto-detect lookup: digits-only input tries asset tag first, else serial
 * first: then falls back to the other mode, then (for "S"-prefixed Mac
 * serials) strips the "S" and retries both modes. Same heuristic as
 * bulkScanner's lookupAssetAuto, reimplemented independently.
 */
function lookupAssetAuto_(config, value) {
  value = String(value === null || value === undefined ? '' : value).trim();
  if (!value) return null;
  var isLikelyTag = /^\d+$/.test(value);
  var firstMode  = isLikelyTag ? 'tag'    : 'serial';
  var secondMode = isLikelyTag ? 'serial' : 'tag';
  var asset = lookupAsset_(config, value, firstMode);
  if (asset) return asset;
  asset = lookupAsset_(config, value, secondMode);
  if (asset) return asset;
  if (value.length > 1 && value.charAt(0).toUpperCase() === 'S') {
    var stripped = value.substring(1);
    asset = lookupAsset_(config, stripped, 'serial');
    if (asset) return asset;
    asset = lookupAsset_(config, stripped, 'tag');
    if (asset) return asset;
  }
  return null;
}

function lookupAssetAuto(token, value) {
  enforceKioskAccess_(token);
  return lookupAssetAuto_(getSnowConfig_(), value);
}

// ═══════════════════════════════════════════════════════════════════════
// USER SEARCH — typeahead for the "declare the user" field, token-gated.
// ═══════════════════════════════════════════════════════════════════════

function searchUsers(token, query) {
  enforceKioskAccess_(token);
  if (!query || typeof query !== 'string') return [];
  query = sanitizeSnowQueryValue_(query);
  if (query.length < 2) return [];
  var config = getSnowConfig_();
  var q = encodeURIComponent(query);
  var sysparmQuery = 'active=true'
    + '%5EnameLIKE' + q
    + '%5EORuser_nameLIKE' + q
    + '%5EORemailLIKE' + q;
  var url = config.instance + '/api/now/table/sys_user'
    + '?sysparm_query=' + sysparmQuery
    + '&sysparm_limit=10'
    + '&sysparm_display_value=true'
    + '&sysparm_fields=sys_id,name,user_name,email';
  var body = snowFetch_(config, 'get', url);
  if (!body.result) return [];
  return body.result.map(function(u) {
    return { sys_id: u.sys_id || '', name: u.name || '', user_name: u.user_name || '', email: u.email || '' };
  });
}

// ═══════════════════════════════════════════════════════════════════════
// CHECK-IN — the core action. One PATCH per asset; mismatch is warn-only.
// ═══════════════════════════════════════════════════════════════════════

/**
 * True when the asset's current assignee is known and differs from the
 * declared user. Compares by sys_id (exact) rather than display name —
 * names can format differently ("Jones, Alice" vs "Alice Jones"); sys_ids
 * can't. An unassigned asset (no assigned_to_value on record) never
 * mismatches — there is nothing to contradict.
 */
function isAssignedToMismatch_(asset, declaredUserSysId) {
  var current = asset && asset.assigned_to_value ? String(asset.assigned_to_value) : '';
  if (!current) return false;
  return current !== String(declaredUserSysId || '');
}

function checkIn(token, data) {
  var locationKey = enforceKioskAccess_(token);
  var site = resolveSite_(locationKey);
  var config = getSnowConfig_();

  if (!data || !Array.isArray(data.assets) || data.assets.length === 0) {
    throw new Error('checkIn: No assets.');
  }
  if (!data.userSysId || !data.userName || !data.userEmail) {
    throw new Error('checkIn: Declared user required.');
  }

  var results = [];
  var auditEntries = [];
  for (var i = 0; i < data.assets.length; i++) {
    var a = data.assets[i];
    var mismatch = isAssignedToMismatch_(a, data.userSysId);
    var workNote = site.name + ' Kiosk Self-Service - Returned by ' + data.userName + ' (' + data.userEmail + ')';
    if (mismatch) workNote += '. Previously assigned to ' + (a.assigned_to || '(unknown)') + '.';

    var entry = {
      timestamp:       now_(),
      user:            data.userName + ' (' + data.userEmail + ')',
      location:        site.name,
      tag:             a.tag || '',
      serial:          a.serial || '',
      sysId:           a.sys_id || '',
      workNotes:       workNote,
      priorAssignedTo: a.assigned_to || '',
      mismatch:        mismatch ? (a.assigned_to || '(unknown)') : '',
      snowUrl:         _snowAssetUrl_(config, a.sys_id)
    };

    try {
      if (!a.sys_id) throw new Error('Missing sys_id');
      var payload = {
        install_status: config.inStockValue,
        substatus:      a.mode === 'offboard' ? 'offboarding_hold' : 'available',
        assigned_to:    '',
        managed_by:  '',
        work_notes:     workNote
      };
      if (a.mode === 'offboard') delete payload.assigned_to;if (site.stockroomSysId) payload.stockroom = site.stockroomSysId;
      if (site.locationSysId)  payload.location  = site.locationSysId;
      snowFetch_(config, 'patch', config.instance + '/api/now/table/alm_hardware/' + a.sys_id, payload);
      entry.success = true;
      results.push({ tag: a.tag, success: true, mismatch: mismatch });
    } catch (e) {
      entry.success = false;
      entry.error = e.message;
      results.push({ tag: a.tag, success: false, error: e.message });
    }
    auditEntries.push(entry);
  }
  writeAuditLog_(auditEntries);
  return results;
}

// ═══════════════════════════════════════════════════════════════════════
// AUDIT LOG — this project's own spreadsheet (AUDIT_SHEET_ID), independent
// of bulkScanner's. Same append-only-header-growth pattern.
// ═══════════════════════════════════════════════════════════════════════

var AUDIT_SHEET_NAME_ = 'Audit Log';
var AUDIT_HEADERS_ = [
  'Timestamp', 'Declared User', 'Site',
  'Asset Tag', 'Serial', 'Sys ID',
  'Prior Assigned To', 'Assigned-To Mismatch',
  'Work Notes', 'Success', 'Error', 'SNOW URL'
];

function _getAuditSheet_() {
  var sheetId = PropertiesService.getScriptProperties().getProperty('AUDIT_SHEET_ID');
  if (!sheetId) return null;
  var ss = SpreadsheetApp.openById(sheetId);
  var sh = ss.getSheetByName(AUDIT_SHEET_NAME_);
  if (!sh) {
    sh = ss.insertSheet(AUDIT_SHEET_NAME_);
    sh.appendRow(AUDIT_HEADERS_);
    sh.getRange(1, 1, 1, AUDIT_HEADERS_.length).setFontWeight('bold');
    sh.setFrozenRows(1);
  } else if (sh.getLastColumn() < AUDIT_HEADERS_.length) {
    sh.getRange(1, 1, 1, AUDIT_HEADERS_.length).setValues([AUDIT_HEADERS_]);
    sh.getRange(1, 1, 1, AUDIT_HEADERS_.length).setFontWeight('bold');
  }
  return sh;
}

function writeAuditLog_(entries) {
  try {
    if (!entries || entries.length === 0) return;
    var sh = _getAuditSheet_();
    if (!sh) return;
    var rows = entries.map(function(e) {
      return [
        e.timestamp || now_(),
        e.user || '',
        e.location || '',
        e.tag || '',
        e.serial || '',
        e.sysId || '',
        e.priorAssignedTo || '',
        e.mismatch || '',
        e.workNotes || '',
        e.success ? 'yes' : 'no',
        e.error || '',
        e.snowUrl || ''
      ];
    });
    // getLastRow()+setValues is read-then-write: two concurrent kiosk
    // submissions could compute the same start row and overwrite each
    // other. Serialize with a script lock; fall back to appendRow (atomic
    // per row) if the lock can't be acquired.
    var lock = LockService.getScriptLock();
    var locked = false;
    try { locked = lock.tryLock(10000); } catch (lockErr) {}
    try {
      if (locked) {
        sh.getRange(sh.getLastRow() + 1, 1, rows.length, rows[0].length).setValues(rows);
      } else {
        for (var i = 0; i < rows.length; i++) sh.appendRow(rows[i]);
      }
    } finally {
      if (locked) lock.releaseLock();
    }
  } catch (e) {
    Logger.log('writeAuditLog_ swallowed: ' + e.message);
  }
}

// ═══════════════════════════════════════════════════════════════════════
// ADMIN ACCESS — separate secret from KIOSK_TOKENS; gates the label editor
// served at the same URL (?admin=...) instead of a second deployment.
// ═══════════════════════════════════════════════════════════════════════

function enforceAdminAccess_(token) {
  var t = String(token === null || token === undefined ? '' : token).trim();
  var adminToken = PropertiesService.getScriptProperties().getProperty('ADMIN_TOKEN') || '';
  if (!t || !adminToken || t !== adminToken) throw new Error('ACCESS_DENIED');
}

// ═══════════════════════════════════════════════════════════════════════
// LABEL TEMPLATE — structured JSON model for the Dymo label, editable via
// the admin label editor (labelEditor.html) instead of hand-editing XML.
// Stored as LABEL_TEMPLATE_JSON; falls back to DEFAULT_LABEL_MODEL_ (today's
// live layout, extracted from the checkin.html template it replaces) until
// the first Save.
// ═══════════════════════════════════════════════════════════════════════

var ALLOWED_FIELDS_ = ['Asset', 'ReturnedBy', 'returnDate', 'reimage', 'checkinType'];

var DEFAULT_LABEL_MODEL_ = {
  width: 2.0633333,
  height: 1.9000001,
  elements: [
    { id: 'logo', type: 'image', x: 1.5371951, y: 0.20166712, width: 0.61500263, height: 0.58542013 },
    { id: 'reimage', type: 'text', x: 0.22287306, y: 0.21, width: 1.25, height: 0.55,
      fontName: 'Segoe UI', fontSize: 10, bold: true, italic: false, align: 'Left',
      content: [{ field: 'reimage' }] },
    { id: 'asset', type: 'text', x: 0.22287306, y: 0.8256885, width: 1.2919624, height: 0.39641222,
      fontName: 'Segoe UI', fontSize: 28.3, bold: true, italic: false, align: 'Left',
      content: [{ field: 'Asset' }] },
    { id: 'returnedBy', type: 'text', x: 0.24523269, y: 1.7191226, width: 1.470556, height: 0.125,
      fontName: 'Segoe UI', fontSize: 8.7, bold: true, italic: false, align: 'Left',
      content: [{ field: 'ReturnedBy' }] },
    { id: 'checkinType', type: 'text', x: 0.22287306, y: 1.222, width: 1.5152754, height: 0.13,
      fontName: 'Segoe UI', fontSize: 13, bold: true, italic: false, align: 'Left',
      content: [{ field: 'checkinType' }] },
    { id: 'returnDate', type: 'text', x: 0.22287306, y: 1.352, width: 1.5152754, height: 0.36,
      fontName: 'Segoe UI', fontSize: 19.8, bold: true, italic: false, align: 'Left',
      content: [{ field: 'returnDate' }] }
  ]
};

// Base64 PNG of the Zoox logo, extracted once from the label template this
// project already prints today — not user-editable via the label editor,
// only its position/size (and whether it's present at all) are.
var LOGO_IMAGE_DATA_ = 'iVBORw0KGgoAAAANSUhEUgAAAZEAAAGPCAYAAACd/e28AAAAAXNSR0IArs4c6QAAAARnQU1BAACxjwv8YQUAAAAJcEhZcwAAEnQAABJ0Ad5mH3gAAHUWSURBVHhe7Z2H11RF9rW/P2xG1MnZGR11zJhRHBMmzCIiopgQEwoqIg4qJsxhDAgqGBExIJhFzHHi737zFO9uD0V1903d7+3us9faq+NNdU6dXbn+3//93//d+D+udjqdTqezKBGRVzOHw+FwOEoAEVk99t7hcDgcjkJwEXE4HA5HabiIOBwOh6M0XEQcDofDURouIg6Hw+EoDRcRh8PhcJSGi4jD4XA4SsNFxOFwOByl4SLicDgcjtJwEXE4HI4K+F8MHXs3mnARcTgcjgpAREZZSMZNRJTwzuGiw1EG1nf65Uu6Tln+97//DUz9NkrwmojD4XCUxKgJRgouIg6HY9zx73//O/vPf/4TyHt9blqQ5n6ofXB/dYFzxhwk1CIi33//ffbQQw9l8+bNy6644ops7ty52Zw5c7LLLrssvHeODi+//PIk8QV84pJLLsmuuuqqbPny5dk//vGP4D9xphnUzORI47PPPsvWrVuXPfXUU9l9992XLVmyJLv22muDv+AP559/fjZjxozs3HPPbXHmzJnZrFmzstmzZ4f/4DuXXnppdvHFF9fGiy66KDcvvPDC7IILLgj3et5554V75D3n4Td8/Oabb87uvffebOXKldl7772XffXVV9m//vWvsVTYgpSvI5ZqGhvE5rHKIvLNN99kN910U/aXv/wl++1vf5v98pe/zH7yk59k22+/fbbjjjuG9zF/+tOfZj/72c+cQ8if//zn21C/YXfs/4tf/CLbd999Q+Z87rnntinVDUrmcWwN7Pj1119n7777brZq1aps8eLFIeAee+yx2QEHHJDts88+2S677JL97ne/C3ECfyBOTJgwIUnFEHwIn5H/1EXOXZU77LBDIOf7zW9+k+28887hOY866qjstNNOC2KzcOHCICwfffRREJbY3xEO1cKsoAxKPqgsIh988EF2yCGHhAT9/e9/n/36178OBhdxlpi/+tWvnENIbE9Gisn3/G5tr/8efPDB2V133RUylzAomcexBZ988km2du3a7Pbbbw9B869//Wu29957h4CKACAIKjjyGT+IfcNS3/NKwfSPf/xj4B/+8IcQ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';

function getLabelModel_() {
  var raw = PropertiesService.getScriptProperties().getProperty('LABEL_TEMPLATE_JSON');
  if (!raw) return DEFAULT_LABEL_MODEL_;
  try {
    return JSON.parse(raw);
  } catch (e) {
    return DEFAULT_LABEL_MODEL_;
  }
}

/**
 * Throws with a descriptive message on the first problem found. Field
 * bindings are restricted to ALLOWED_FIELDS_ because buildLabelFields()
 * (checkin.html) only ever supplies those five values — anything else
 * would silently print a literal "{{unknownField}}" on the label.
 */
function validateLabelModel_(model) {
  if (!model || typeof model !== 'object') throw new Error('Label model must be an object.');
  if (typeof model.width !== 'number' || model.width <= 0) throw new Error('Label width must be a positive number.');
  if (typeof model.height !== 'number' || model.height <= 0) throw new Error('Label height must be a positive number.');
  if (!Array.isArray(model.elements)) throw new Error('Label elements must be an array.');

  var seenImage = false;
  model.elements.forEach(function(el, i) {
    if (!el || typeof el !== 'object') throw new Error('Element ' + i + ' must be an object.');
    ['x', 'y', 'width', 'height'].forEach(function(k) {
      if (typeof el[k] !== 'number' || !isFinite(el[k]) || el[k] < 0) {
        throw new Error('Element ' + i + ': "' + k + '" must be a non-negative number.');
      }
    });
    if (el.type === 'image') {
      if (seenImage) throw new Error('Only one image element is allowed.');
      seenImage = true;
    } else if (el.type === 'text') {
      if (!Array.isArray(el.content) || el.content.length === 0) {
        throw new Error('Element ' + i + ': text elements need at least one content run.');
      }
      el.content.forEach(function(run) {
        if (!run || typeof run !== 'object') throw new Error('Element ' + i + ': invalid content run.');
        if (run.field !== undefined) {
          if (ALLOWED_FIELDS_.indexOf(run.field) === -1) throw new Error('Element ' + i + ': unknown field "' + run.field + '".');
        } else if (typeof run.text !== 'string') {
          throw new Error('Element ' + i + ': each content run needs "field" or "text".');
        }
      });
    } else {
      throw new Error('Element ' + i + ': unknown type "' + el.type + '".');
    }
  });
}

function xmlEscape_(s) {
  return String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function _brushesXml_() {
  return '<Brushes>' +
    '<BackgroundBrush><SolidColorBrush><Color A="0" R="0" G="0" B="0" /></SolidColorBrush></BackgroundBrush>' +
    '<BorderBrush><SolidColorBrush><Color A="1" R="0" G="0" B="0" /></SolidColorBrush></BorderBrush>' +
    '<StrokeBrush><SolidColorBrush><Color A="1" R="0" G="0" B="0" /></SolidColorBrush></StrokeBrush>' +
    '<FillBrush><SolidColorBrush><Color A="0" R="0" G="0" B="0" /></SolidColorBrush></FillBrush>' +
    '</Brushes>';
}

function _objectLayoutXml_(el) {
  return '<ObjectLayout><DYMOPoint><X>' + el.x + '</X><Y>' + el.y + '</Y></DYMOPoint>' +
    '<Size><Width>' + el.width + '</Width><Height>' + el.height + '</Height></Size></ObjectLayout>';
}

// A field-bound run becomes a literal {{FieldName}} token — same
// convention checkin.html's fillLabelTemplate() already substitutes at
// print time — so that function needs no changes.
function _runTextXml_(run) {
  return run.field !== undefined ? ('{' + '{' + run.field + '}' + '}') : xmlEscape_(run.text || '');
}

function _imageObjectXml_(el) {
  return '<ImageObject>' +
    '<Name>' + xmlEscape_(el.id) + '</Name>' +
    _brushesXml_() +
    '<Rotation>Rotation0</Rotation>' +
    '<OutlineThickness>1</OutlineThickness>' +
    '<IsOutlined>False</IsOutlined>' +
    '<BorderStyle>SolidLine</BorderStyle>' +
    '<Margin><DYMOThickness Left="0" Top="0" Right="0" Bottom="0" /></Margin>' +
    '<Data>' + LOGO_IMAGE_DATA_ + '</Data>' +
    '<ScaleMode>Uniform</ScaleMode>' +
    '<HorizontalAlignment>Center</HorizontalAlignment>' +
    '<VerticalAlignment>Middle</VerticalAlignment>' +
    _objectLayoutXml_(el) +
    '</ImageObject>';
}

function _textObjectXml_(el) {
  var text = el.content.map(_runTextXml_).join('');
  var align = el.align || 'Left';
  return '<TextObject>' +
    '<Name>' + xmlEscape_(el.id) + '</Name>' +
    _brushesXml_() +
    '<Rotation>Rotation0</Rotation>' +
    '<OutlineThickness>1</OutlineThickness>' +
    '<IsOutlined>False</IsOutlined>' +
    '<BorderStyle>SolidLine</BorderStyle>' +
    '<Margin><DYMOThickness Left="0" Top="0" Right="0" Bottom="0" /></Margin>' +
    '<HorizontalAlignment>' + align + '</HorizontalAlignment>' +
    '<VerticalAlignment>Middle</VerticalAlignment>' +
    '<FitMode>AlwaysFit</FitMode>' +
    '<IsVertical>False</IsVertical>' +
    '<FormattedText>' +
    '<FitMode>AlwaysFit</FitMode>' +
    '<HorizontalAlignment>' + align + '</HorizontalAlignment>' +
    '<VerticalAlignment>Middle</VerticalAlignment>' +
    '<IsVertical>False</IsVertical>' +
    '<LineTextSpan><TextSpan>' +
    '<Text>' + text + '</Text>' +
    '<FontInfo>' +
    '<FontName>' + xmlEscape_(el.fontName || 'Segoe UI') + '</FontName>' +
    '<FontSize>' + (el.fontSize || 10) + '</FontSize>' +
    '<IsBold>' + (el.bold ? 'True' : 'False') + '</IsBold>' +
    '<IsItalic>' + (el.italic ? 'True' : 'False') + '</IsItalic>' +
    '<IsUnderline>False</IsUnderline>' +
    '<FontBrush><SolidColorBrush><Color A="1" R="0" G="0" B="0" /></SolidColorBrush></FontBrush>' +
    '</FontInfo>' +
    '</TextSpan></LineTextSpan>' +
    '</FormattedText>' +
    _objectLayoutXml_(el) +
    '</TextObject>';
}

function renderLabelXml_(model) {
  validateLabelModel_(model);
  var objects = model.elements.map(function(el) {
    if (el.type === 'image') return _imageObjectXml_(el);
    return _textObjectXml_(el);
  }).join('');
  return '<' + '?xml version="1.0" encoding="utf-8"?>' +
    '<DesktopLabel Version="1">' +
    '<DYMOLabel Version="4">' +
    '<Description>DYMO Label</Description>' +
    '<Orientation>Landscape</Orientation>' +
    '<LabelName>ZipDisk</LabelName>' +
    '<InitialLength>0</InitialLength>' +
    '<BorderStyle>SolidLine</BorderStyle>' +
    '<DYMORect><DYMOPoint><X>0.22</X><Y>0.060000002</Y></DYMOPoint>' +
    '<Size><Width>' + model.width + '</Width><Height>' + model.height + '</Height></Size></DYMORect>' +
    '<BorderColor><SolidColorBrush><Color A="1" R="0" G="0" B="0" /></SolidColorBrush></BorderColor>' +
    '<BorderThickness>1</BorderThickness>' +
    '<Show_Border>False</Show_Border>' +
    '<HasFixedLength>False</HasFixedLength>' +
    '<FixedLengthValue>0</FixedLengthValue>' +
    '<DynamicLayoutManager>' +
    '<RotationBehavior>ClearObjects</RotationBehavior>' +
    '<LabelObjects>' + objects + '</LabelObjects>' +
    '</DynamicLayoutManager>' +
    '</DYMOLabel>' +
    '<LabelApplication>Blank</LabelApplication>' +
    '<DataTable><Columns /><Rows /></DataTable>' +
    '</DesktopLabel>';
}

// ═══════════════════════════════════════════════════════════════════════
// LABEL EDITOR ENDPOINTS — admin-token-gated, called from labelEditor.html
// the same way lookupAssetAuto/checkIn are called from checkin.html.
// ═══════════════════════════════════════════════════════════════════════

function getLabelModel(adminToken) {
  enforceAdminAccess_(adminToken);
  return getLabelModel_();
}

function saveLabelModel(adminToken, model) {
  enforceAdminAccess_(adminToken);
  validateLabelModel_(model);
  PropertiesService.getScriptProperties().setProperty('LABEL_TEMPLATE_JSON', JSON.stringify(model));
  return renderLabelXml_(model);
}


// ═══════════════════════════════════════════════════════════════════════
// SERVE HTML — doGet IS the check-in page for kiosks. The only other view
// is the label editor, reached via ?admin= on this same URL/deployment
// (not a separate ?view= param scheme, and not a second deployment) —
// see design doc's "Architecture & Deployment".
// ═══════════════════════════════════════════════════════════════════════

function doGet(e) {
  var adminParam = (e && e.parameter && e.parameter.admin) || '';
  if (adminParam) {
    try {
      enforceAdminAccess_(adminParam);
      var adminTmpl = HtmlService.createTemplateFromFile('labelEditor');
      adminTmpl.adminToken = adminParam;
      adminTmpl.labelModelJson = JSON.stringify(getLabelModel_());
      adminTmpl.allowedFieldsJson = JSON.stringify(ALLOWED_FIELDS_);
      return adminTmpl.evaluate()
        .setTitle('Label Editor')
        .addMetaTag('viewport', 'width=device-width, initial-scale=1');
    } catch (err) {
      // Bad admin token — fall through to the ordinary kiosk-token path
      // below rather than failing distinctly, so a bad guess reveals nothing.
    }
  }

  var token = (e && e.parameter && e.parameter.token) || '';
  var locationKey;
  try {
    locationKey = enforceKioskAccess_(token);
  } catch (err) {
    // Deliberately generic — never hint that a kiosk exists behind a bad token.
    return HtmlService.createHtmlOutput(getPickerHtml_()).setTitle('Choose your site').addMetaTag('viewport', 'width=device-width, initial-scale=1');
  }
  var site = resolveSite_(locationKey);
  var tmpl = HtmlService.createTemplateFromFile('checkin');
  tmpl.token = token;
  tmpl.execUrl = ScriptApp.getService().getUrl(); tmpl.siteName = site.name;
  tmpl.dymoPrinter = site.dymoPrinter;
  tmpl.labelTemplateXml = renderLabelXml_(getLabelModel_());
  return tmpl.evaluate()
    .setTitle('Asset Check-In — ' + site.name)
    .addMetaTag('viewport', 'width=device-width, initial-scale=1');
}


// SITE PICKER + REMEMBERED TOKEN: the picker page saves the token in localStorage on this device after a one-time setup.
function getSiteChoices(password) { checkKioskPassword_(password); return Object.keys(SITES_).map(function (k) { return { key: k, name: SITES_[k].name }; }); }
function getCheckinHtml(token) { var locationKey = enforceKioskAccess_(token); var site = resolveSite_(locationKey); var tmpl = HtmlService.createTemplateFromFile('checkin'); tmpl.token = String(token).trim(); tmpl.execUrl = ScriptApp.getService().getUrl(); tmpl.siteName = site.name; tmpl.dymoPrinter = site.dymoPrinter; tmpl.labelTemplateXml = renderLabelXml_(getLabelModel_()); return tmpl.evaluate().getContent(); }
function verifyKioskToken(token, siteKey) { var locationKey = enforceKioskAccess_(token); if (!siteKey || locationKey !== siteKey) throw new Error('ACCESS_DENIED'); return getCheckinHtml(token); }
function checkKioskPassword_(password) { var expected = String(PropertiesService.getScriptProperties().getProperty('KIOSK_PASSWORD') || ''); var given = String(password === null || password === undefined ? '' : password); var ok = expected.length >= 8 && given.length === expected.length; if (ok) { var diff = 0; for (var i = 0; i < expected.length; i++) { diff |= expected.charCodeAt(i) ^ given.charCodeAt(i); } ok = diff === 0; } if (!ok) { Utilities.sleep(1500); throw new Error('ACCESS_DENIED'); } }
function getCheckinHtmlForSite(password, siteKey) { checkKioskPassword_(password); var tokens = getKioskTokens_(); var token = ''; Object.keys(tokens).forEach(function (t) { if (tokens[t] === siteKey) token = t; }); if (!token) throw new Error('ACCESS_DENIED'); return getCheckinHtml(token); }
function getPickerHtml_() { return `<!DOCTYPE html><html><head><base target="_top"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>IT Helpdesk Kiosk</title><style>body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:#efede4;font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;color:#1f2d24}.card{background:#fdfbf4;border-radius:16px;box-shadow:0 4px 24px rgba(0,0,0,.08);padding:32px;width:min(480px,92vw)}h1{margin:0 0 6px;font-size:22px;color:#2f5d3f}p{margin:0 0 20px;color:#5b6b60;font-size:14px}.sites{display:grid;grid-template-columns:1fr 1fr;gap:10px}button{font:inherit;cursor:pointer;border-radius:10px;border:1px solid #cfd6c8;background:#fff;padding:14px 10px;font-weight:600}.sites button:hover{background:#3f7a52;color:#fff;border-color:#3f7a52}input{width:100%;box-sizing:border-box;padding:12px;font:inherit;border:1px solid #cfd6c8;border-radius:10px}#go{width:100%;margin-top:12px;background:#3f7a52;color:#fff;border-color:#3f7a52}#msg{margin-top:12px;min-height:18px;font-size:13px;color:#b3261e}</style></head><body><div class="card"><div id="lock"><h1>IT Helpdesk Kiosk</h1><p>Enter the kiosk password to continue.</p><input id="pwd" type="password" placeholder="Kiosk password" autocomplete="off"><button id="go">Unlock</button></div><div id="pick" style="display:none"><h1>Choose your site</h1><p>Select this kiosk location.</p><div class="sites" id="sites"></div></div><div id="msg"></div></div><script>var PK="kioskPw",SK="kioskSite",pass="";function $(i){return document.getElementById(i);}function show(h){document.open();document.write(h);document.close();}function msg(t){$("msg").textContent=t;}function ls(op,k,v){try{if(op==="g"){return localStorage.getItem(k)||"";}if(op==="s"){localStorage.setItem(k,v);}if(op==="r"){localStorage.removeItem(k);}}catch(e){}return "";}function enter(key){msg("Opening...");google.script.run.withSuccessHandler(function(h){ls("s",SK,key);show(h);}).withFailureHandler(function(){ls("r",SK);msg("Could not open that site.");}).getCheckinHtmlForSite(pass,key);}function unlocked(list){$("lock").style.display="none";$("pick").style.display="block";var box=$("sites");box.innerHTML="";list.forEach(function(s){var b=document.createElement("button");b.textContent=s.name;b.onclick=function(){enter(s.key);};box.appendChild(b);});msg("");}function unlock(p,auto){pass=p;msg(auto?"":"Checking...");google.script.run.withSuccessHandler(function(list){ls("s",PK,p);var site=ls("g",SK);if(auto&&site){enter(site);}else{unlocked(list);}}).withFailureHandler(function(e){if(String(e&&e.message).indexOf("ACCESS_DENIED")>-1){ls("r",PK);msg(auto?"":"Wrong password.");}else{msg("Could not reach the server. Try again.");}$("lock").style.display="block";}).getSiteChoices(p);}$("go").onclick=function(){var p=$("pwd").value;if(!p){return msg("Enter the password.");}unlock(p,false);};$("pwd").onkeydown=function(e){if(e.key==="Enter"){$("go").click();}};var saved=ls("g",PK);if(saved){$("lock").style.display="none";unlock(saved,true);}</script></body></html>`; }