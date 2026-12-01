/**
 * Ok-In backend — Google Apps Script (container-bound to a Google Sheet)
 *
 * Sheets
 *   설정    : A=key, B=value   (eventName, link, active, registeredAt)
 *   참석자  : 닉네임 | 이름 | 전화번호(텍스트) | 인증시각 | 기기ID
 *
 * Script properties
 *   ADMIN_PASSWORD : 관리자 비밀번호
 *
 * Web app: execute as "나", access "모든 사용자". 모든 요청은 POST(text/plain, JSON 본문).
 *
 * 부하 대응 설계
 *  - 조회(info, 인증 실패/이미 인증)는 CacheService 캐시만 읽고 잠금을 쓰지 않는다.
 *  - 잠금(LockService)은 실제 인증 성공(시트 쓰기) 구간에서만 잡는다.
 *  - 실패 제한은 "이름 단위"로 걸고, 전체 한도는 남용 방지용으로 크게 잡는다.
 *  - 기기ID를 인증 행에 저장해, 응답이 유실되어 재시도해도 같은 기기에는 같은 결과를 돌려준다.
 */

var SHEET_CONFIG = '설정';
var SHEET_ATT = '참석자';
var ATT_HEADER = ['닉네임', '이름', '전화번호', '인증시각', '기기ID'];
var ATT_COLS = 5;
var TZ = 'Asia/Seoul';

var CACHE_TTL = 30;              // 초. 읽기 캐시 수명 (쓰기 시에는 즉시 무효화)
var NAME_FAIL_LIMIT = 15;        // 같은 이름으로 실패 허용 횟수
var NAME_FAIL_WINDOW = 600;      // 초 (10분)
var GLOBAL_FAIL_LIMIT = 3000;    // 전체 실패 허용 횟수 (남용 방지용 상한)
var GLOBAL_FAIL_WINDOW = 300;    // 초 (5분)
var ADMIN_FAIL_LIMIT = 5;
var ADMIN_FAIL_WINDOW = 600;     // 초 (10분)
var ADMIN_TOKEN_TTL = 21600;     // 초 (6시간, CacheService 최대치)

/* ------------------------------------------------------------------ */
/* 선택 실행: 시트 생성 + 비밀번호 placeholder (실행하지 않아도 동작함)  */
/* ------------------------------------------------------------------ */
function setup() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  ensureSheets_(ss);
  var props = PropertiesService.getScriptProperties();
  if (!props.getProperty('ADMIN_PASSWORD')) {
    props.setProperty('ADMIN_PASSWORD', 'CHANGE_ME');
  }
}

/* ------------------------------------------------------------------ */
/* Entry points                                                        */
/* ------------------------------------------------------------------ */
function doGet() {
  return json_({ ok: true, service: 'ok-in' });
}

function doPost(e) {
  var res;
  try {
    var body = JSON.parse((e && e.postData && e.postData.contents) || '{}');
    res = route_(body);
  } catch (err) {
    res = { ok: false, error: 'SERVER' };
  }
  return json_(res);
}

function route_(b) {
  switch (b.action) {
    case 'info':          return info_();
    case 'verify':        return verify_(b);
    case 'adminLogin':    return adminLogin_(b);
    case 'adminStatus':   return adminGuard_(b, adminStatus_);
    case 'adminParse':    return adminGuard_(b, adminParse_);
    case 'adminRegister': return adminGuard_(b, adminRegister_);
    case 'adminUnverify': return adminGuard_(b, adminUnverify_);
    case 'adminClear':    return adminGuard_(b, adminClear_);
    default:              return { ok: false, error: 'BAD_REQUEST' };
  }
}

function json_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}

/* ------------------------------------------------------------------ */
/* Public                                                              */
/* ------------------------------------------------------------------ */
function info_() {
  var cfg = getConfigCached_(CacheService.getScriptCache());
  return { ok: true, active: cfg.active, eventName: cfg.active ? cfg.eventName : '' };
}

function verify_(b) {
  var name = normName_(b.name);
  var phone = normPhone_(b.phone);
  var device = String(b.deviceId || '').slice(0, 64);
  if (!name || !isValidPhone_(phone)) {
    return { ok: false, error: 'INVALID_INPUT' };
  }

  var cache = CacheService.getScriptCache();
  if (isThrottled_(cache, name)) return { ok: false, error: 'RATE_LIMIT' };

  var cfg = getConfigCached_(cache);
  if (!cfg.active) return { ok: false, error: 'NO_EVENT' };

  // ---- 잠금 없이 캐시로 판정 (비당첨자·이미 인증된 경우 대부분 여기서 끝난다)
  var hit = findAttendee_(getAttendeesCached_(cache), name, phone);
  if (!hit) {
    recordFail_(cache, name);
    return { ok: false, error: 'NOT_FOUND' };
  }
  if (hit.verifiedAt) return reissue_(hit, device, cfg);

  // ---- 실제 인증(시트 쓰기)만 잠금 안에서 처리. 시트를 기준으로 다시 확인한다.
  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    var sheet = attSheet_();
    var cur = sheet.getRange(hit.row, 1, 1, ATT_COLS).getValues()[0];
    if (normName_(cur[1]) !== name || normPhone_(cur[2]) !== phone) {
      invalidate_(cache);                       // 그 사이 목록이 교체됨
      return { ok: false, error: 'NOT_FOUND' };
    }
    if (cur[3]) {                               // 동시에 다른 요청이 먼저 인증함
      invalidate_(cache);
      return reissue_({ nickname: String(cur[0]), verifiedAt: String(cur[3]), deviceId: String(cur[4] || '') }, device, cfg);
    }
    var stamp = Utilities.formatDate(new Date(), TZ, 'yyyy-MM-dd HH:mm:ss');
    var cells = sheet.getRange(hit.row, 4, 1, 2);
    cells.setNumberFormat('@');
    cells.setValues([[stamp, device]]);
    invalidate_(cache);
    return { ok: true, eventName: cfg.eventName, nickname: hit.nickname, link: cfg.link };
  } finally {
    lock.releaseLock();
  }
}

// 이미 인증된 행: 같은 기기에서 다시 오면(응답 유실 후 재시도 등) 같은 결과를 돌려준다.
function reissue_(row, device, cfg) {
  if (device && row.deviceId && row.deviceId === device) {
    return { ok: true, eventName: cfg.eventName, nickname: row.nickname, link: cfg.link, reissued: true };
  }
  return { ok: false, error: 'ALREADY_VERIFIED' };
}

/* ------------------------------------------------------------------ */
/* Admin                                                               */
/* ------------------------------------------------------------------ */
function adminLogin_(b) {
  var cache = CacheService.getScriptCache();
  if (getCount_(cache, 'afail') >= ADMIN_FAIL_LIMIT) {
    return { ok: false, error: 'RATE_LIMIT' };
  }
  var pw = PropertiesService.getScriptProperties().getProperty('ADMIN_PASSWORD');
  if (!pw || pw === 'CHANGE_ME' || String(b.password || '') !== pw) {
    bumpCount_(cache, 'afail', ADMIN_FAIL_WINDOW);
    return { ok: false, error: pw === 'CHANGE_ME' ? 'PASSWORD_NOT_SET' : 'BAD_PASSWORD' };
  }
  var token = Utilities.getUuid() + Utilities.getUuid();
  cache.put('adm_' + token, '1', ADMIN_TOKEN_TTL);
  return { ok: true, token: token };
}

function adminGuard_(b, fn) {
  var token = String(b.token || '');
  if (!token || !CacheService.getScriptCache().get('adm_' + token)) {
    return { ok: false, error: 'UNAUTHORIZED' };
  }
  return fn(b);
}

function adminStatus_() {
  var cfg = readConfig_();
  var rows = readAttendees_(attSheet_());
  var out = [];
  var verified = 0;
  for (var i = 0; i < rows.length; i++) {
    if (rows[i].verifiedAt) verified++;
    out.push({
      row: rows[i].row,
      nickname: rows[i].nickname,
      name: rows[i].name,
      phone: rows[i].phone,
      verifiedAt: rows[i].verifiedAt
    });
  }
  return {
    ok: true,
    event: cfg.eventName ? { name: cfg.eventName, link: cfg.link, active: cfg.active } : null,
    total: out.length,
    verified: verified,
    rows: out
  };
}

function adminParse_(b) {
  var parsed = parseAttendees_(b.text);
  return { ok: true, rows: parsed.rows, valid: parsed.valid, invalid: parsed.invalid };
}

function adminRegister_(b) {
  var name = String(b.eventName || '').trim();
  var link = String(b.link || '').trim();
  if (!name) return { ok: false, error: 'EVENT_NAME_REQUIRED' };
  if (!/^https?:\/\/\S+$/i.test(link)) return { ok: false, error: 'LINK_INVALID' };

  var parsed = parseAttendees_(b.text);
  if (parsed.valid === 0) return { ok: false, error: 'NO_VALID_ROWS' };

  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    var ss = SpreadsheetApp.getActiveSpreadsheet();
    ensureSheets_(ss);
    var sheet = attSheet_();
    clearAttendees_(sheet);

    var values = [];
    for (var i = 0; i < parsed.rows.length; i++) {
      var r = parsed.rows[i];
      if (!r.error) values.push([r.nickname, r.name, r.phone, '', '']);
    }
    var range = sheet.getRange(2, 1, values.length, ATT_COLS);
    range.setNumberFormat('@');
    range.setValues(values);

    writeConfig_({
      eventName: name,
      link: link,
      active: 'TRUE',
      registeredAt: Utilities.formatDate(new Date(), TZ, 'yyyy-MM-dd HH:mm:ss')
    });
    invalidate_(CacheService.getScriptCache());
    return { ok: true, registered: values.length, skipped: parsed.invalid };
  } finally {
    lock.releaseLock();
  }
}

function adminUnverify_(b) {
  var row = Number(b.row);
  var phone = normPhone_(b.phone);
  if (!row || row < 2) return { ok: false, error: 'BAD_REQUEST' };

  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    var sheet = attSheet_();
    if (row > sheet.getLastRow()) return { ok: false, error: 'NOT_FOUND' };
    var cur = normPhone_(sheet.getRange(row, 3).getValue());
    if (cur !== phone) return { ok: false, error: 'NOT_FOUND' };
    sheet.getRange(row, 4, 1, 2).clearContent();
    invalidate_(CacheService.getScriptCache());
    return { ok: true };
  } finally {
    lock.releaseLock();
  }
}

function adminClear_() {
  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    clearAttendees_(attSheet_());
    writeConfig_({ eventName: '', link: '', active: 'FALSE', registeredAt: '' });
    invalidate_(CacheService.getScriptCache());
    return { ok: true };
  } finally {
    lock.releaseLock();
  }
}

/* ------------------------------------------------------------------ */
/* Parsing / normalization (pure functions)                            */
/* ------------------------------------------------------------------ */
function normName_(s) {
  return String(s == null ? '' : s).normalize('NFC').replace(/\s+/g, '').toLowerCase();
}

function normPhone_(s) {
  var d = String(s == null ? '' : s).replace(/\D/g, '');
  if (d.indexOf('82') === 0 && d.length >= 11) d = '0' + d.slice(2);   // +82 10-xxxx-xxxx
  if (/^1[016789]\d{7,8}$/.test(d)) d = '0' + d;                         // 시트에서 앞 0 소실
  return d;
}

function isValidPhone_(p) {
  return /^01[016789]\d{7,8}$/.test(p);
}

function splitLine_(line) {
  if (line.indexOf('\t') >= 0) {
    return line.split('\t').map(function (s) { return s.trim(); });
  }
  if (/[,，]/.test(line)) {
    return line.split(/[,，]/).map(function (s) { return s.trim(); });
  }
  // 공백 구분: 닉네임 이름 전화번호 (전화번호 안에 공백·하이픈이 있어도 줄 끝에서 읽는다)
  var m = line.trim().match(/^(\S+)\s+(.+?)\s+(\+?\d[\d\s-]*\d)$/);
  if (m) return [m[1], m[2].trim(), m[3]];
  return line.trim().split(/\s+/);
}

/**
 * 입력 텍스트(열 순서: 닉네임 / 이름 / 전화번호)를 파싱한다.
 * returns { rows:[{line,nickname,name,phone,error}], valid, invalid }
 */
function parseAttendees_(text) {
  var lines = String(text == null ? '' : text).split(/\r?\n/);
  var rows = [];
  var seen = {};
  var first = true;
  for (var i = 0; i < lines.length; i++) {
    var raw = lines[i];
    if (!raw.trim()) continue;
    var cells = splitLine_(raw);

    if (first) {                                   // 헤더 행 감지
      first = false;
      if (/닉네임|이름|전화|연락처|phone|name/i.test(raw) && !/\d{3,}/.test(raw)) continue;
    }

    var row = { line: i + 1, nickname: '', name: '', phone: '', error: '' };
    if (cells.length < 3) {
      row.nickname = cells[0] || '';
      row.error = '열이 부족합니다 (닉네임/이름/전화번호)';
    } else {
      row.nickname = cells[0];
      row.name = cells[1];
      row.phone = normPhone_(cells[2]);
      if (!row.nickname || !normName_(row.name)) row.error = '닉네임 또는 이름이 비어 있습니다';
      else if (!isValidPhone_(row.phone)) row.error = '전화번호 형식 오류';
      else {
        var key = normName_(row.name) + '|' + row.phone;
        if (seen[key]) row.error = '이름+전화번호 중복';
        else seen[key] = true;
      }
    }
    rows.push(row);
  }
  var invalid = rows.filter(function (r) { return r.error; }).length;
  return { rows: rows, valid: rows.length - invalid, invalid: invalid };
}

/* ------------------------------------------------------------------ */
/* Sheet helpers                                                       */
/* ------------------------------------------------------------------ */
function ensureSheets_(ss) {
  var cfg = ss.getSheetByName(SHEET_CONFIG);
  if (!cfg) {
    cfg = ss.insertSheet(SHEET_CONFIG);
    cfg.getRange(1, 1, 4, 2).setValues([
      ['eventName', ''], ['link', ''], ['active', 'FALSE'], ['registeredAt', '']
    ]);
    cfg.getRange(1, 2, 4, 1).setNumberFormat('@');
  }
  var att = ss.getSheetByName(SHEET_ATT);
  if (!att) {
    att = ss.insertSheet(SHEET_ATT);
    att.setFrozenRows(1);
  }
  // 헤더가 이전 버전(4열)이면 5열로 맞춘다.
  var head = att.getRange(1, 1, 1, ATT_COLS).getValues()[0];
  if (String(head[4]) !== ATT_HEADER[4] || String(head[0]) !== ATT_HEADER[0]) {
    att.getRange(1, 1, 1, ATT_COLS).setValues([ATT_HEADER]).setFontWeight('bold');
  }
  att.getRange(2, 1, Math.max(att.getMaxRows() - 1, 1), ATT_COLS).setNumberFormat('@'); // 앞자리 0 보존
}

function attSheet_() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sh = ss.getSheetByName(SHEET_ATT);
  if (!sh) { ensureSheets_(ss); sh = ss.getSheetByName(SHEET_ATT); }
  return sh;
}

function clearAttendees_(sheet) {
  var last = sheet.getLastRow();
  if (last > 1) sheet.getRange(2, 1, last - 1, ATT_COLS).clearContent();
}

function readAttendees_(sheet) {
  var last = sheet.getLastRow();
  if (last < 2) return [];
  var vals = sheet.getRange(2, 1, last - 1, ATT_COLS).getValues();
  var out = [];
  for (var i = 0; i < vals.length; i++) {
    var v = vals[i];
    if (!String(v[1]).trim() && !String(v[2]).trim()) continue;
    out.push({
      row: i + 2,
      nickname: String(v[0]),
      name: String(v[1]),
      nameKey: normName_(v[1]),
      phone: normPhone_(v[2]),
      verifiedAt: v[3] ? String(v[3]) : '',
      deviceId: v[4] ? String(v[4]) : ''
    });
  }
  return out;
}

function findAttendee_(rows, nameKey, phone) {
  for (var i = 0; i < rows.length; i++) {
    if (rows[i].nameKey === nameKey && rows[i].phone === phone) return rows[i];
  }
  return null;
}

function readConfig_() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sh = ss.getSheetByName(SHEET_CONFIG);
  var cfg = { eventName: '', link: '', active: false };
  if (!sh) return cfg;
  var vals = sh.getRange(1, 1, Math.max(sh.getLastRow(), 1), 2).getValues();
  var map = {};
  for (var i = 0; i < vals.length; i++) map[String(vals[i][0])] = vals[i][1];
  cfg.eventName = String(map.eventName || '');
  cfg.link = String(map.link || '');
  cfg.active = String(map.active).toUpperCase() === 'TRUE' && !!cfg.eventName && !!cfg.link;
  return cfg;
}

function writeConfig_(c) {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  ensureSheets_(ss);
  var sh = ss.getSheetByName(SHEET_CONFIG);
  sh.getRange(1, 1, 4, 2).setValues([
    ['eventName', c.eventName], ['link', c.link], ['active', c.active], ['registeredAt', c.registeredAt]
  ]);
}

/* ------------------------------------------------------------------ */
/* Read cache (CacheService)                                           */
/* ------------------------------------------------------------------ */
function getConfigCached_(cache) {
  var raw = cache.get('cfg');
  if (raw) { try { return JSON.parse(raw); } catch (e) {} }
  var cfg = readConfig_();
  cache.put('cfg', JSON.stringify(cfg), CACHE_TTL);
  return cfg;
}

function getAttendeesCached_(cache) {
  var raw = cache.get('att');
  if (raw) { try { return JSON.parse(raw); } catch (e) {} }
  var rows = readAttendees_(attSheet_());
  var s = JSON.stringify(rows);
  if (s.length < 90000) cache.put('att', s, CACHE_TTL);   // CacheService 값 한도(100KB) 보호
  return rows;
}

function invalidate_(cache) {
  cache.removeAll(['cfg', 'att']);
}

/* ------------------------------------------------------------------ */
/* Counters / throttle                                                 */
/* ------------------------------------------------------------------ */
function getCount_(cache, key) {
  return Number(cache.get(key) || 0);
}

function bumpCount_(cache, key, ttl) {
  cache.put(key, String(getCount_(cache, key) + 1), ttl);
}

function nameKey_(name) {
  return 'vn_' + String(name).slice(0, 30);
}

// 비당첨자의 "해당 없음"이 많아도 정상 참석자가 막히지 않도록 이름 단위로 제한한다.
function isThrottled_(cache, name) {
  if (getCount_(cache, 'vfail') >= GLOBAL_FAIL_LIMIT) return true;
  return getCount_(cache, nameKey_(name)) >= NAME_FAIL_LIMIT;
}

function recordFail_(cache, name) {
  bumpCount_(cache, nameKey_(name), NAME_FAIL_WINDOW);
  bumpCount_(cache, 'vfail', GLOBAL_FAIL_WINDOW);
}
