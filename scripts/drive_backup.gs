/**
 * 경산목양교회 사진첩 → 구글 공유 드라이브 원본 보관
 *
 * 교회 구글 계정(admin@ksmych.org)의 script.google.com 에 붙여 넣어 씁니다.
 * 한 시간마다 사진첩에 공개된 좋은 사진 중 아직 안 넣은 사진의 원본을
 * 공유 드라이브 "경산목양교회 사진첩 › 부서 › 20261207_행사이름" 폴더에 넣습니다.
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
const MAX_FETCH_BYTES = 49 * 1024 * 1024;    // 구글이 한 번에 받을 수 있는 크기(50MB) 아래만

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
  let saved = 0;

  while (Date.now() - start < MAX_RUN_MS) {
    const res = api_('get', '/api/backup/pending?limit=20');
    const photos = res.photos || [];
    if (!photos.length) break;

    for (const p of photos) {
      if (Date.now() - start > MAX_RUN_MS) break;
      let fileId;
      if (p.orig_size && p.orig_size > MAX_FETCH_BYTES) {
        Logger.log('너무 커서 건너뜀 (관리 화면 "원본 받기"로 직접 보관): ' + p.album_title + ' / ' + p.orig_name);
        fileId = 'too-big';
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
          const deptFolder = folder_(root, 'dept:' + p.dept_id, p.dept_name);
          const albumFolder = folder_(deptFolder, 'album:' + p.album_id, p.album_title);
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

// 폴더를 한 번 만들면 번호를 기억해 두고, 사진첩에서 이름이 바뀌면 드라이브 폴더 이름도 따라 바꿉니다.
function folder_(parent, key, name) {
  const props = PropertiesService.getScriptProperties();
  const id = props.getProperty(key);
  if (id) {
    try {
      const f = DriveApp.getFolderById(id);
      if (!f.isTrashed()) {
        if (f.getName() !== name) f.setName(name);
        return f;
      }
    } catch (e) { /* 지워졌으면 새로 만듦 */ }
  }
  const same = parent.getFoldersByName(name);
  const f = same.hasNext() ? same.next() : parent.createFolder(name);
  props.setProperty(key, f.getId());
  return f;
}

function driveFolder_() {
  const m = String(DRIVE_URL).match(/folders\/([A-Za-z0-9_-]+)/);
  if (!m) throw new Error('DRIVE_URL 에 공유 드라이브 주소를 붙여 넣어 주세요.');
  return DriveApp.getFolderById(m[1]);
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
