/**
 * 경산목양교회 사진첩 → 구글 공유 드라이브 원본 보관
 *
 * 교회 구글 계정(admin@ksmych.org)의 script.google.com 에 붙여 넣어 씁니다.
 * 한 시간마다 사진첩에 올라온 사진 중 아직 안 넣은 사진의 원본을
 * 공유 드라이브 "경산목양교회 사진첩 › 부서 › 2026 › 20261207_행사이름" 폴더에 넣습니다.
 * (자동 선별에서 빠져 7일 뒤 지워질 사진은 사진첩이 알려 주지 않으므로 넣지 않습니다.)
 *
 * 새 버전을 붙여 넣을 때: DRIVE_URL 은 한 번 맞게 실행되면 기억해 두므로 다시 넣지 않아도 됩니다.
 *
 * 40MB 가 넘는 동영상은 나눠서 옮깁니다. 실행 기록에 "Drive API has not been used" 라고 나오면
 * 왼쪽 "서비스 +" 에서 Google Drive API 를 추가하고 다시 실행하면 됩니다.
 *
 * 처음 한 번:
 *   1. 아래 DRIVE_URL 에 공유 드라이브 주소를 붙여 넣고 저장합니다.
 *   2. 위쪽 함수 고르는 칸에서 setup 을 고르고 ▶실행 → 권한 허락.
 *   3. 실행 기록에 나온 "보관 열쇠"를 Cloudflare Pages 비밀값 KSMYCH_GOOGLE_DRIVE_BACKUP_TOKEN 에 넣습니다.
 *   4. backupNow 를 한 번 실행해 사진이 들어가는지 봅니다.
 */

// 공유 드라이브 "경산목양교회 사진첩" 을 열었을 때 주소창의 주소
const DRIVE_URL = '여기에_공유_드라이브_주소를_붙여_넣으세요';
// 사진첩 주소
const SITE_URL = 'https://photos-4kq.pages.dev';

const MAX_RUN_MS = 4.5 * 60 * 1000;          // Apps Script 한 번 실행은 6분까지라 4분 30초에서 멈춤
const MAX_FETCH_BYTES = 40 * 1024 * 1024;    // 이보다 크면 나눠서 옮김 (구글은 한 번에 50MB 까지만 받음)
const CHUNK_BYTES = 24 * 1024 * 1024;        // 한 조각 크기 (256KB 의 배수여야 함)
const BIG_START_MS = 2 * 60 * 1000;          // 큰 파일은 오래 걸려서, 실행 2분 안에만 새로 시작하고 나머지는 다음 시간에

function setup() {
  const props = PropertiesService.getScriptProperties();
  driveFolder_(); // 주소가 맞는지 먼저 확인

  let token = props.getProperty('BACKUP_TOKEN');
  if (!token) {
    token = (Utilities.getUuid() + Utilities.getUuid()).replace(/-/g, '');
    props.setProperty('BACKUP_TOKEN', token);
  }

  ScriptApp.getProjectTriggers()
    .filter(t => t.getHandlerFunction() === 'backupNow')
    .forEach(t => ScriptApp.deleteTrigger(t));
  ScriptApp.newTrigger('backupNow').timeBased().everyHours(1).create();

  Logger.log('준비 끝. 한 시간마다 자동으로 원본을 넣습니다.');
  Logger.log('보관 열쇠 (Cloudflare Pages 비밀값 KSMYCH_GOOGLE_DRIVE_BACKUP_TOKEN 에 넣으세요): ' + token);
}

function backupNow() {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(1000)) return; // 앞의 실행이 아직 도는 중
  try {
    run_();
  } finally {
    lock.releaseLock();
  }
}

function run_() {
  const start = Date.now();
  const root = driveFolder_();
  tidyYears_(root);
  let saved = 0;
  const later = {};   // 이번에 못 옮긴 큰 파일 (다음 시간에 다시)

  while (Date.now() - start < MAX_RUN_MS) {
    const res = api_('get', '/api/backup/pending?limit=200&big=1');
    const photos = (res.photos || []).filter(p => !later[p.id]);
    if (!photos.length) break;

    for (const p of photos) {
      if (Date.now() - start > MAX_RUN_MS) break;
      let fileId;
      if (p.orig_size && p.orig_size > MAX_FETCH_BYTES) {
        if (Date.now() - start > BIG_START_MS) { later[p.id] = true; continue; }
        try {
          fileId = copyBig_(p, albumFolder_(root, p));
          saved++;
        } catch (e) {   // 한 파일이 안 돼도 나머지 사진은 계속 넣음
          Logger.log('큰 파일을 아직 못 넣었습니다 (다음 시간에 다시): ' + p.album_title + ' / ' + p.orig_name + ' / ' + e.message);
          later[p.id] = true;
          continue;
        }
      } else {
        const r = UrlFetchApp.fetch(SITE_URL + '/api/backup/photos/' + encodeURIComponent(p.id) + '/orig', {
          headers: { Authorization: 'Bearer ' + token_() },
          muteHttpExceptions: true,
        });
        if (r.getResponseCode() === 404) {
          fileId = 'missing';
        } else if (r.getResponseCode() !== 200) {
          throw new Error('원본을 받지 못했습니다 (' + r.getResponseCode() + '): ' + p.id);
        } else {
          const albumFolder = albumFolder_(root, p);
          const blob = r.getBlob().setName(p.orig_name || (p.id + '.jpg'));
          const file = albumFolder.createFile(blob);
          file.setDescription('사진첩 사진 ' + p.id);
          fileId = file.getId();
          saved++;
        }
      }
      api_('post', '/api/backup/done', { items: [{ id: p.id, file_id: fileId }] });
    }
  }
  Logger.log('이번에 넣은 사진: ' + saved + '장');
}

// 부서 › 연도 › 행사 폴더
function albumFolder_(root, p) {
  const deptFolder = folder_(root, 'dept:' + p.dept_id, p.dept_name);
  const yearFolder = folder_(deptFolder, 'year:' + p.dept_id + ':' + year_(p), year_(p));
  return folder_(yearFolder, 'album:' + p.album_id, p.album_title);
}

// 큰 파일(동영상)을 24MB 씩 사진첩에서 받아 드라이브로 이어 보냅니다. 끝까지 가야 드라이브에 파일이 생기므로, 중간에 멈춰도 깨진 파일은 남지 않습니다.
function copyBig_(p, folder) {
  const size = p.orig_size;
  const type = p.orig_type || 'application/octet-stream';
  const open = UrlFetchApp.fetch('https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&supportsAllDrives=true&fields=id,size', {
    method: 'post',
    contentType: 'application/json; charset=UTF-8',
    headers: { Authorization: 'Bearer ' + ScriptApp.getOAuthToken(), 'X-Upload-Content-Type': type, 'X-Upload-Content-Length': String(size) },
    payload: JSON.stringify({ name: p.orig_name || p.id, parents: [folder.getId()], description: '사진첩 동영상 ' + p.id }),
    muteHttpExceptions: true,
  });
  if (open.getResponseCode() !== 200) throw new Error('드라이브가 받지 않음 ' + open.getResponseCode() + ': ' + open.getContentText().slice(0, 300));
  const headers = open.getHeaders();
  const to = headers.Location || headers.location;

  for (let from = 0; from < size; from += CHUNK_BYTES) {
    const end = Math.min(from + CHUNK_BYTES, size) - 1;
    const part = UrlFetchApp.fetch(SITE_URL + '/api/backup/photos/' + encodeURIComponent(p.id) + '/orig', {
      headers: { Authorization: 'Bearer ' + token_(), Range: 'bytes=' + from + '-' + end },
      muteHttpExceptions: true,
    });
    const bytes = part.getResponseCode() === 206 ? part.getContent() : [];
    if (bytes.length !== end - from + 1) throw new Error('원본 조각을 받지 못함 ' + part.getResponseCode());
    const sent = UrlFetchApp.fetch(to, {
      method: 'put',
      contentType: type,
      headers: { 'Content-Range': 'bytes ' + from + '-' + end + '/' + size },
      payload: bytes,
      followRedirects: false,   // 308 은 "이어서 보내세요" 라는 뜻
      muteHttpExceptions: true,
    });
    const code = sent.getResponseCode();
    const last = end === size - 1;
    if (last && (code === 200 || code === 201)) return JSON.parse(sent.getContentText()).id;
    const got = sent.getHeaders();
    if (last || code !== 308 || (got.Range || got.range) !== 'bytes=0-' + end) throw new Error('드라이브에 보내다 멈춤 ' + code + ': ' + sent.getContentText().slice(0, 300));
  }
}

// 폴더를 한 번 만들면 번호를 기억해 두고, 사진첩에서 이름이 바뀌면 드라이브 폴더 이름도 따라 바꿉니다.
function folder_(parent, key, name) {
  const props = PropertiesService.getScriptProperties();
  const id = props.getProperty(key);
  if (id) {
    try {
      const f = DriveApp.getFolderById(id);
      if (!f.isTrashed()) {
        if (f.getName() !== name) f.setName(name);
        if (!isIn_(f, parent)) f.moveTo(parent); // 연도 폴더가 생기기 전에 만든 폴더는 옮김
        return f;
      }
    } catch (e) { /* 지워졌으면 새로 만듦 */ }
  }
  const same = parent.getFoldersByName(name);
  const f = same.hasNext() ? same.next() : parent.createFolder(name);
  props.setProperty(key, f.getId());
  return f;
}

// 부서 폴더 바로 아래에 있는 "20261207_행사" 폴더를 그 해 연도 폴더 안으로 옮깁니다.
// (연도 폴더를 쓰기 전에 만든 폴더 정리용. 이미 정리돼 있으면 아무것도 안 함)
function tidyYears_(root) {
  const depts = root.getFolders();
  while (depts.hasNext()) {
    const dept = depts.next();
    const albums = dept.getFolders();
    const move = [];
    while (albums.hasNext()) {
      const a = albums.next();
      const m = a.getName().match(/^(\d{4})\d{4}_/);
      if (m) move.push([a, m[1]]);
    }
    for (const [a, y] of move) {
      const same = dept.getFoldersByName(y);
      a.moveTo(same.hasNext() ? same.next() : dept.createFolder(y));
    }
  }
}

function isIn_(folder, parent) {
  const it = folder.getParents();
  while (it.hasNext()) if (it.next().getId() === parent.getId()) return true;
  return false;
}

// 행사 날짜의 연도 (없으면 앨범 이름 앞 8자리, 그것도 없으면 '연도 없음')
function year_(p) {
  const m = String(p.event_date || '').match(/^(\d{4})/) || String(p.album_title || '').match(/^(\d{4})\d{4}_/);
  return m ? m[1] : '연도 없음';
}

function driveFolder_() {
  const props = PropertiesService.getScriptProperties();
  const m = String(DRIVE_URL).match(/folders\/([A-Za-z0-9_-]+)/);
  const id = m ? m[1] : props.getProperty('DRIVE_ID');
  if (!id) throw new Error('DRIVE_URL 에 공유 드라이브 주소를 붙여 넣어 주세요.');
  const f = DriveApp.getFolderById(id);
  props.setProperty('DRIVE_ID', id);
  return f;
}

function token_() {
  const t = PropertiesService.getScriptProperties().getProperty('BACKUP_TOKEN');
  if (!t) throw new Error('먼저 setup 을 실행해 주세요.');
  return t;
}

function api_(method, path, body) {
  const opt = { method: method, headers: { Authorization: 'Bearer ' + token_() }, muteHttpExceptions: true };
  if (body) {
    opt.contentType = 'application/json';
    opt.payload = JSON.stringify(body);
  }
  const r = UrlFetchApp.fetch(SITE_URL + path, opt);
  if (r.getResponseCode() === 401) throw new Error('보관 열쇠가 맞지 않습니다. Cloudflare 의 KSMYCH_GOOGLE_DRIVE_BACKUP_TOKEN 을 확인해 주세요.');
  if (r.getResponseCode() !== 200) throw new Error('사진첩 응답 오류 ' + r.getResponseCode() + ': ' + r.getContentText().slice(0, 200));
  return JSON.parse(r.getContentText());
}
