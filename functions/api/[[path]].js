// 사진첩 API. 공개(/api/...)와 관리(/api/manage/...)로 나뉩니다.
import {
  json, fail, getUser, isStaff, isAdmin, hashPassword, deptToken, deptCookieName,
  canViewDept, managesDept, timingSafeEqualHex, authIssue, SHARE_DEPT, uploadKeyOk, readRange,
} from '../_lib/util.js';
import { siteOf, siteOrigin, churchOrigin, sendsToSite, DEPT_MAILS, HIDDEN_DEPTS } from '../_lib/sites.js';

const MAX_ORIGINAL = 60 * 1024 * 1024;   // 원본 한 장 최대 60MB
const MAX_WEB = 8 * 1024 * 1024;
const VIDEO_PART = 10 * 1024 * 1024;       // 동영상은 10MB 씩 나눠 받습니다 (Cloudflare 무료는 한 번에 100MB 까지만 받음)
const VIDEO_PARTS = 10;                     // 그래서 한 개 최대 100MB. 화면의 안내 글은 public/js/upload.js 의 VIDEO_MAX
const VIDEO_TYPES = { mp4: 'video/mp4', m4v: 'video/mp4', mov: 'video/quicktime', webm: 'video/webm', '3gp': 'video/3gpp' };
const UUID_RE = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const REJECT_KEEP_DAYS = 7;   // 자동으로 걸러진 사진을 되살릴 수 있는 기간
const FREE_BYTES = 10 * 1024 ** 3;          // R2 무료 10GB
const ALERT_BYTES = 8 * 1024 ** 3;          // 8GB 넘으면 알림
const ALERT_EVERY_DAYS = 7;                 // 알림 메일은 일주일에 한 번까지

// 저장 공간 사용량 (원본 + 화면용 + 목록용). 예전 사진처럼 크기 기록이 없으면 원본의 10%로 어림합니다.
async function storageUsage(env) {
  const row = await env.DB.prepare(
    `SELECT COUNT(*) AS photos,
       COALESCE(SUM(COALESCE(orig_size, 0) + COALESCE(web_size, orig_size * 0.08, 0) + COALESCE(thumb_size, orig_size * 0.02, 0)), 0) AS bytes
     FROM photos`
  ).first();
  const bytes = Math.round(row.bytes);
  return { photos: row.photos, bytes, free_bytes: FREE_BYTES, alert_bytes: ALERT_BYTES, over_alert: bytes >= ALERT_BYTES };
}

export async function onRequest(context) {
  const { request, env, params } = context;
  const parts = (params.path || []).map(decodeURIComponent);
  const method = request.method;
  try {
    const user = await getUser(request, env);
    const site = siteOf(request.url);
    if (site && !(await siteAllows(parts, method, request, env, user, site))) return fail(404, `${site.short} 사진첩에 없는 주소입니다`);
    if (parts[0] === 'manage') return await manage(parts.slice(1), method, request, env, user, site);
    if (parts[0] === 'qc') return await qcApi(parts.slice(1), method, request, env);
    if (parts[0] === 'backup') return await backupApi(parts.slice(1), method, request, env);
    if (parts[0] === 'bulk') return await bulkApi(parts.slice(1), method, request, env);
    return await publicApi(parts, method, request, env, user, site);
  } catch (err) {
    console.error(err);
    return fail(500, '서버 오류가 발생했습니다. 잠시 후 다시 시도해 주세요.');
  }
}

// 부서 주소(kids, youth, 2030.ksmych.org)에서 열리는 것은 여기 적은 것뿐입니다. 앨범과 사진은 그 부서 것만.
async function siteAllows(parts, method, request, env, user, site) {
  const album = async id => (await env.DB.prepare('SELECT dept_id FROM albums WHERE id = ?').bind(id).first())?.dept_id === site.dept;
  const photo = async id => (await env.DB.prepare('SELECT a.dept_id FROM photos p JOIN albums a ON a.id = p.album_id WHERE p.id = ?').bind(id).first())?.dept_id === site.dept;
  const [res, id, action] = parts;
  if (res === 'me' || res === 'home') return method === 'GET' && !id;
  if (res === 'depts') return id === site.dept;
  if (res === 'albums') return !!id && !new URL(request.url).searchParams.has('shared') && album(id);
  if (res !== 'manage') return false;
  if (!user) return true;   // manage 가 "로그인이 필요합니다" 로 답함
  const [, what, mid, act] = parts;
  if (method === 'DELETE') return false;   // 완전히 지우기는 교회 관리 화면에서만
  if (what === 'depts' || what === 'share-targets') return !mid && method === 'GET';
  if (what === 'albums') return !mid || (act !== 'feature' && album(mid));
  if (what === 'photos') return !!mid && act === 'visibility' && photo(mid);
  return false;
}

/* ───────────── 공통 조회 ───────────── */

// 사이트에 보이는 사진: 선별이 끝났고 빠지지 않은 사진
const SHOWN = "p.hidden = 0 AND p.qc_status = 'done'";
// 동영상도 photos 표에 들어갑니다. web/, thumb/ 에는 동영상의 한 장면이 있어 사진과 똑같이 다루고, orig/ 에 동영상이 있습니다.
const IS_VIDEO = "(COALESCE(p.orig_type, '') LIKE 'video/%')";
// 사이트에 보이는 앨범: 내리지 않은 앨범 (approved 는 예전 값, pending 과 같음)
const VISIBLE = "a.status IN ('pending', 'approved')";

// count/cover 는 사이트에 보이는 사진 기준, total 은 숨긴 사진 포함
// 앨범 이름 앞에 행사 날짜를 "20261115_" 로 붙입니다. 날짜가 없으면 오늘(한국 시간).
// 이미 붙어 있던 날짜는 떼고 다시 붙여서, 날짜를 고치면 이름 앞부분도 같이 바뀝니다.
function todayKst() {
  return new Date(Date.now() + 9 * 3600_000).toISOString().slice(0, 10);
}
function datedTitle(title, eventDate) {
  const name = String(title || '').trim().replace(/^\d{8}_\s*/, '').trim();
  return name ? `${eventDate.replace(/-/g, '')}_${name}`.slice(0, 90) : '';
}

const ALBUM_COLS = `a.id, a.dept_id, a.title, a.event_date, a.status, a.created_by, a.created_at, a.reviewed_at,
  (SELECT COUNT(*) FROM photos p WHERE p.album_id = a.id AND ${SHOWN}) AS count,
  (SELECT COUNT(*) FROM photos p WHERE p.album_id = a.id) AS total,
  (SELECT COUNT(*) FROM photos p WHERE p.album_id = a.id AND p.qc_status = 'pending') AS qc_pending,
  (SELECT value FROM settings WHERE key = 'cover:' || a.id) AS cover_pick,
  COALESCE(
    (SELECT p.id FROM photos p JOIN settings s ON s.key = 'cover:' || a.id AND s.value = p.id WHERE p.album_id = a.id AND ${SHOWN}),
    (SELECT p.id FROM photos p WHERE p.album_id = a.id AND ${SHOWN} ORDER BY ${IS_VIDEO}, p.sort, p.created_at LIMIT 1)) AS cover`;
// cover: 관리자가 고른 대표 사진(settings 'cover:<앨범id>'), 없거나 빠졌으면 순서상 첫 사진 (사진이 없으면 동영상 장면)

// 감춘 부서(HIDDEN_DEPTS)는 이 두 곳에서 빠지므로, 부서를 묻는 모든 길에서 없는 부서가 됩니다.
async function listDepts(env) {
  const { results } = await env.DB.prepare('SELECT id, name, sort, access, pw_hash FROM depts ORDER BY sort').all();
  return results.filter(d => !HIDDEN_DEPTS.includes(d.id));
}

async function getDept(env, id) {
  if (HIDDEN_DEPTS.includes(id)) return null;
  return env.DB.prepare('SELECT id, name, access, pw_hash FROM depts WHERE id = ?').bind(id).first();
}

async function getAlbum(env, id) {
  return env.DB.prepare(`SELECT ${ALBUM_COLS} FROM albums a WHERE a.id = ?`).bind(id).first();
}

async function albumPhotos(env, albumId, { all = false } = {}) {
  const { results } = await env.DB.prepare(
    `SELECT id, width, height, orig_name, orig_size, qc_status, qc_flags, qc_score, qc_done_at, hidden, hidden_by, ${IS_VIDEO} AS video
     FROM photos p WHERE album_id = ? ${all ? '' : 'AND ' + SHOWN} ORDER BY sort, created_at`
  ).bind(albumId).all();
  return results.map(p => ({ ...p, qc_flags: p.qc_flags ? JSON.parse(p.qc_flags) : [] }));
}

// 교회행사에도 보이기 (shares 표). 두 가지 방법이 있고 앨범마다 하나만 씁니다.
//   따로 앨범으로: target_album 이 비어 있음 → sharedAlbums, sharedPhotos
//   교회행사 앨범 안에: target_album = 그 앨범 → guestCounts, guestPhotos

// 따로 앨범으로 보이는 다른 부서 앨범. 장수와 표지는 고른 사진만으로 만들고,
// 고르지 않은 사진의 장수·번호나 올린 사람은 내보내지 않습니다. albumId 를 주면 그 앨범만.
async function sharedAlbums(env, albumId = null) {
  const mine = `FROM photos p JOIN shares s ON s.photo_id = p.id WHERE s.target_album IS NULL AND p.album_id = a.id AND ${SHOWN}`;
  const { results } = await env.DB.prepare(
    `SELECT a.id, a.title, a.event_date, a.created_at, (SELECT COUNT(*) ${mine}) AS count,
       (SELECT p.id ${mine} ORDER BY EXISTS (SELECT 1 FROM settings c WHERE c.key = 'cover:' || p.album_id AND c.value = p.id) DESC, ${IS_VIDEO}, p.sort, p.created_at LIMIT 1) AS cover
     FROM albums a WHERE ${VISIBLE} AND a.dept_id != ?1 AND (?2 IS NULL OR a.id = ?2)
       AND a.id IN (SELECT p.album_id FROM shares s JOIN photos p ON p.id = s.photo_id)`
  ).bind(SHARE_DEPT, albumId).all();
  return results.filter(a => a.count > 0).map(a => ({ ...a, dept_id: SHARE_DEPT, shared: true }));
}

async function sharedPhotos(env, albumId) {
  const { results } = await env.DB.prepare(
    `SELECT p.id, p.width, p.height, ${IS_VIDEO} AS video FROM photos p JOIN shares s ON s.photo_id = p.id
     WHERE s.target_album IS NULL AND p.album_id = ? AND ${SHOWN} ORDER BY p.sort, p.created_at`
  ).bind(albumId).all();
  return results;
}

// 교회행사 앨범 안에 넣어 보이는 다른 부서 사진. 표지·메인 슬라이드쇼·대문 배너·원본 받기에는 쓰지 않습니다.
const GUESTS = `FROM shares s JOIN photos p ON p.id = s.photo_id JOIN albums a ON a.id = p.album_id
  WHERE ${SHOWN} AND ${VISIBLE} AND s.target_album`;

async function guestPhotos(env, albumId) {
  const { results } = await env.DB.prepare(
    `SELECT p.id, p.width, p.height, ${IS_VIDEO} AS video ${GUESTS} = ? ORDER BY a.event_date, a.created_at, a.id, p.sort, p.created_at`
  ).bind(albumId).all();
  return results;
}

// 앨범 목록의 장수에 안에 넣은 사진을 더합니다
async function addGuestCounts(env, albums) {
  const { results } = await env.DB.prepare(`SELECT s.target_album AS id, COUNT(*) AS n ${GUESTS} IS NOT NULL GROUP BY s.target_album`).all();
  for (const g of results) for (const a of albums) if (a.id === g.id) a.count += g.n;
  return albums;
}

// 걸린 때(UTC 문자열) 다음에 오는 첫 월요일 0시(한국 시간)를 UTC 밀리초로
function nextMondayKst(since) {
  const KST = 9 * 3600000;
  const k = new Date(Date.parse(since.replace(' ', 'T') + 'Z') + KST);
  const days = ((8 - k.getUTCDay()) % 7) || 7;
  return Date.UTC(k.getUTCFullYear(), k.getUTCMonth(), k.getUTCDate() + days) - KST;
}

// 아이들 부서: 전체 공개여도 메인 슬라이드쇼에 저절로 걸리지 않습니다. 관리자가 "메인에 걸기"로 고를 때만.
const NO_AUTO_FEATURE = ['kids', 'teens'];

// 지금 메인 슬라이드쇼에 걸 앨범. 걸린 뒤 첫 월요일 0시(주일 밤 자정)까지는 그대로 두고,
// 그때가 지났거나 걸린 앨범이 내려졌으면 공개 부서(아이들 부서 빼고)의 가장 최근 앨범으로 바꿉니다.
async function currentFeatured(env) {
  const depts = await listDepts(env);
  const open = depts.filter(d => d.access === 'public').map(d => d.id);
  const cur = await env.DB.prepare(
    'SELECT album_id, since, chosen_by FROM featured ORDER BY id DESC LIMIT 1'
  ).first();
  const curAlbum = cur ? await getAlbum(env, cur.album_id) : null;
  const auto = open.filter(id => !NO_AUTO_FEATURE.includes(id));
  const inTime = !!cur && Date.now() < nextMondayKst(cur.since);
  // 아이들 부서 앨범은 직접 건 것만, 그 주에만
  const valid = !!curAlbum && curAlbum.status !== 'rejected' && curAlbum.count > 0
    && (auto.includes(curAlbum.dept_id) || (open.includes(curAlbum.dept_id) && cur.chosen_by !== 'auto' && inTime));
  const pack = (album, row) => ({
    album, since: row.since, chosen_by: row.chosen_by,
    until: new Date(nextMondayKst(row.since)).toISOString(),
  });
  if (valid && inTime) return pack(curAlbum, cur);
  if (!auto.length) return null;
  const marks = auto.map(() => '?').join(',');
  const { results } = await env.DB.prepare(
    `SELECT ${ALBUM_COLS} FROM albums a WHERE ${VISIBLE} AND a.dept_id IN (${marks}) ORDER BY COALESCE(a.event_date, substr(a.created_at, 1, 10)) DESC, a.created_at DESC LIMIT 10`
  ).bind(...auto).all();
  const newest = results.find(a => a.count > 0);
  if (!newest) return valid ? pack(curAlbum, cur) : null;
  await env.DB.prepare("INSERT INTO featured (album_id, chosen_by) VALUES (?, 'auto')").bind(newest.id).run();
  const row = await env.DB.prepare('SELECT since, chosen_by FROM featured ORDER BY id DESC LIMIT 1').first();
  return pack(newest, row);
}

// 관리자가 따로 고른 대문 배너 사진(settings 'hero'). 메인 앨범이 바뀌어도 그대로입니다.
// 첫 화면은 누구나 보므로, 전체 공개 부서의 보이는 사진일 때만 showing 이 참입니다. 고르지 않았거나 지워졌으면 null.
async function heroPick(env) {
  const row = await env.DB.prepare(
    `SELECT p.id AS photo_id, a.title AS album_title, d.name AS dept_name,
       (${SHOWN} AND ${VISIBLE} AND d.access = 'public') AS showing
     FROM settings s JOIN photos p ON p.id = s.value JOIN albums a ON a.id = p.album_id JOIN depts d ON d.id = a.dept_id
     WHERE s.key = 'hero'`
  ).first();
  return row ? { ...row, showing: !!row.showing } : null;
}

// 공개 답에서는 올린 사람 이메일과 원본 파일 이름을 뺍니다 (파일 이름에 사람 이름이 있을 수 있음). 관리 화면은 /api/manage 로 받습니다.
const publicAlbum = ({ created_by, ...a }) => a;
const publicPhotos = list => list.map(({ orig_name, ...p }) => p);

const publicDept = d => ({ id: d.id, name: d.name, access: d.access, locked: d.access !== 'public' });

/* ───────────── 공개 API ───────────── */

// 부서 주소의 첫 화면: 가장 최근 앨범(슬라이드쇼)과 그 부서의 모든 앨범. 볼 수 없는 사람에게는 앨범을 하나도 알리지 않습니다.
async function siteHome(request, env, user, site) {
  const dept = await getDept(env, site.dept);
  const out = { dept: publicDept(dept), church: churchOrigin(request.url) };
  if (!(await canViewDept(request, env, dept, user))) return json({ ...out, unlocked: false, featured: null, albums: [] });
  const { results } = await env.DB.prepare(
    `SELECT ${ALBUM_COLS} FROM albums a WHERE a.dept_id = ? AND ${VISIBLE}
     ORDER BY COALESCE(a.event_date, substr(a.created_at, 1, 10)) DESC, a.created_at DESC`
  ).bind(site.dept).all();
  const albums = results.filter(a => a.count > 0).map(publicAlbum);
  const featured = albums.length ? { album: albums[0], photos: publicPhotos(await albumPhotos(env, albums[0].id)) } : null;
  return json({ ...out, unlocked: true, featured, albums });
}

async function publicApi(parts, method, request, env, user, site) {
  const [res, id, action] = parts;

  if (res === 'me' && method === 'GET') {
    const more = {};
    if (site) more.site = { dept: site.dept, church: churchOrigin(request.url) };
    else if (user?.manages) more.manage_urls = user.manages.filter(d => sendsToSite(env, d)).map(d => `${siteOrigin(request.url, d)}/admin`);
    return json({ user, auth_issue: user ? null : (authIssue.get(request) || null), ...more });
  }

  if (res === 'home' && method === 'GET' && site) return siteHome(request, env, user, site);

  // 첫 화면: 부서 목록 + 메인에 건 최근 앨범(슬라이드쇼) + 새로 올라온 앨범들 (공개 부서만)
  if (res === 'home' && method === 'GET') {
    const depts = await listDepts(env);
    const open = depts.filter(d => d.access === 'public').map(d => d.id);
    let featured = null;
    let recent = [];
    const cur = await currentFeatured(env);
    if (cur) featured = { album: publicAlbum(cur.album), photos: publicPhotos(await albumPhotos(env, cur.album.id)) };
    if (open.length) {
      const marks = open.map(() => '?').join(',');
      const { results: rec } = await env.DB.prepare(
        `SELECT ${ALBUM_COLS} FROM albums a WHERE ${VISIBLE} AND a.dept_id IN (${marks})
         ORDER BY COALESCE(a.event_date, substr(a.created_at, 1, 10)) DESC, a.created_at DESC LIMIT 12`
      ).bind(...open).all();
      recent = await addGuestCounts(env, rec.filter(a => a.count > 0).slice(0, 6));
    }
    // 오른쪽 목록(트리): 공개 부서마다 최근 앨범 5개
    const tree = {};
    if (open.length) {
      const marks = open.map(() => '?').join(',');
      const { results: all } = await env.DB.prepare(
        `SELECT ${ALBUM_COLS} FROM albums a WHERE ${VISIBLE} AND a.dept_id IN (${marks})
         ORDER BY COALESCE(a.event_date, substr(a.created_at, 1, 10)) DESC, a.created_at DESC`
      ).bind(...open).all();
      for (const a of await addGuestCounts(env, all.filter(x => x.count > 0))) {
        const list = (tree[a.dept_id] ||= []);
        if (list.length < 5) list.push({ id: a.id, title: a.title, count: a.count });
      }
    }
    const yt = await env.DB.prepare("SELECT value FROM settings WHERE key = 'youtube'").first();
    const hero = await heroPick(env);
    return json({
      depts: depts.map(publicDept), featured, recent: recent.map(publicAlbum), tree, youtube: yt ? yt.value : null,
      hero: hero && hero.showing ? hero.photo_id : null,
    });
  }

  // 교회 대문 맨 아래 필름 띠: 그동안 메인에 걸렸던 앨범을 최근 것부터 (공개 부서만, 대표 사진 1장씩)
  // 걸린 기록이 적으면 최근 공개 앨범으로 채웁니다. 아이들 부서 앨범은 관리자가 직접 메인에 건 적이 있을 때만.
  if (res === 'filmstrip' && method === 'GET') {
    const N = 8;
    const depts = await listDepts(env);
    const open = depts.filter(d => d.access === 'public').map(d => d.id);
    await currentFeatured(env);
    const ok = a => a && a.status !== 'rejected' && a.count > 0 && a.cover && open.includes(a.dept_id);
    const albums = [];
    const seen = new Set();
    const push = a => {
      if (!ok(a) || seen.has(a.id) || albums.length >= N) return;
      seen.add(a.id);
      albums.push({ id: a.id, title: a.title, event_date: a.event_date, cover: a.cover });
    };
    const { results: hist } = await env.DB.prepare(
      "SELECT album_id, MAX(id) AS last, MAX(chosen_by != 'auto') AS by_hand FROM featured GROUP BY album_id ORDER BY last DESC LIMIT 30"
    ).all();
    for (const h of hist) {
      if (albums.length >= N) break;
      const a = await getAlbum(env, h.album_id);
      if (a && (h.by_hand || !NO_AUTO_FEATURE.includes(a.dept_id))) push(a);
    }
    const auto = open.filter(id => !NO_AUTO_FEATURE.includes(id));
    if (albums.length < N && auto.length) {
      const marks = auto.map(() => '?').join(',');
      const { results: rec } = await env.DB.prepare(
        `SELECT ${ALBUM_COLS} FROM albums a WHERE ${VISIBLE} AND a.dept_id IN (${marks})
         ORDER BY COALESCE(a.event_date, substr(a.created_at, 1, 10)) DESC, a.created_at DESC LIMIT 20`
      ).bind(...auto).all();
      rec.forEach(push);
    }
    return json({ albums });
  }

  if (res === 'depts' && id && !action && method === 'GET') {
    const dept = await getDept(env, id);
    if (!dept) return fail(404, '없는 부서입니다');
    const unlocked = await canViewDept(request, env, dept, user);
    if (!unlocked) {
      let request_status = null;
      if (dept.access === 'members' && user) {
        const row = await env.DB.prepare('SELECT status FROM dept_viewers WHERE dept_id = ? AND email = ?')
          .bind(id, user.email).first();
        request_status = row ? row.status : 'none';
      }
      return json({ dept: publicDept(dept), unlocked: false, albums: [], logged_in: !!user, request_status });
    }
    const { results } = await env.DB.prepare(
      `SELECT ${ALBUM_COLS} FROM albums a WHERE a.dept_id = ? AND ${VISIBLE}
       ORDER BY COALESCE(a.event_date, substr(a.created_at, 1, 10)) DESC, a.created_at DESC`
    ).bind(id).all();
    const church = id === SHARE_DEPT;
    const albums = (church ? await addGuestCounts(env, results) : results).filter(a => a.count > 0);
    const shared = church ? await sharedAlbums(env) : [];
    if (shared.length) {
      const key = a => `${a.event_date || a.created_at.slice(0, 10)} ${a.created_at}`;
      albums.push(...shared);
      albums.sort((a, b) => (key(a) < key(b) ? 1 : key(a) > key(b) ? -1 : 0));
    }
    return json({ dept: publicDept(dept), unlocked: true, albums: albums.map(publicAlbum) });
  }

  // 허락받은 사람만 보는 부서: 로그인한 사람이 열람 요청
  if (res === 'depts' && id && action === 'request' && method === 'POST') {
    if (!user) return fail(401, '먼저 로그인해 주세요');
    const dept = await getDept(env, id);
    if (!dept || dept.access !== 'members') return fail(400, '요청할 수 없는 부서입니다');
    const body = await request.json().catch(() => ({}));
    const name = String(body.name || '').trim().slice(0, 40);
    if (!name) return fail(400, '이름을 적어 주세요 (예: 홍길동, 김철수 학생 엄마)');
    await env.DB.prepare(
      `INSERT INTO dept_viewers (dept_id, email, name) VALUES (?, ?, ?)
       ON CONFLICT(dept_id, email) DO UPDATE SET name = excluded.name`
    ).bind(id, user.email, name).run();
    return json({ ok: true });
  }

  if (res === 'depts' && id && action === 'unlock' && method === 'POST') {
    const dept = await getDept(env, id);
    if (!dept) return fail(404, '없는 부서입니다');
    if (dept.access !== 'password' || !dept.pw_hash) return fail(400, '비밀번호 부서가 아닙니다');
    const body = await request.json().catch(() => ({}));
    const pw = String(body.password || '');
    const full = await env.DB.prepare('SELECT pw_salt FROM depts WHERE id = ?').bind(id).first();
    const { hash } = await hashPassword(pw, full.pw_salt);
    if (!timingSafeEqualHex(hash, dept.pw_hash)) return fail(403, '비밀번호가 맞지 않습니다');
    const token = await deptToken(env, dept);
    const cookie = `${deptCookieName(id)}=${token}; Path=/; Max-Age=${60 * 60 * 24 * 180}; HttpOnly; Secure; SameSite=Lax`;
    return json({ ok: true }, 200, { 'set-cookie': cookie });
  }

  // 교회행사에서 연 다른 부서 앨범 (?shared=1): 누가 열어도 고른 사진만
  if (res === 'albums' && id && method === 'GET' && new URL(request.url).searchParams.has('shared')) {
    const dept = await getDept(env, SHARE_DEPT);
    const [album] = await sharedAlbums(env, id);
    if (!dept || !album) return fail(404, '없는 앨범입니다');
    if (!(await canViewDept(request, env, dept, user))) return json({ locked: true, dept: publicDept(dept) }, 403);
    return json({ album, dept: publicDept(dept), photos: await sharedPhotos(env, id) });
  }

  if (res === 'albums' && id && method === 'GET') {
    const album = await getAlbum(env, id);
    if (!album) return fail(404, '없는 앨범입니다');
    const dept = await getDept(env, album.dept_id);
    if (!dept) return fail(404, '없는 앨범입니다');
    const staff = isStaff(user) || managesDept(user, album.dept_id);
    if (album.status === 'rejected' && !staff) return fail(404, '없는 앨범입니다');
    if (!(await canViewDept(request, env, dept, user))) {
      return json({ locked: true, dept: publicDept(dept) }, 403);
    }
    const photos = publicPhotos(await albumPhotos(env, id));
    if (dept.id === SHARE_DEPT && album.status !== 'rejected') {
      const guests = await guestPhotos(env, id);   // 이 앨범 사진 뒤에
      album.count += guests.length;
      photos.push(...guests);
    }
    return json({ album: publicAlbum(album), dept: publicDept(dept), photos });
  }

  return fail(404, '없는 주소입니다');
}

/* ───────────── 관리 API (로그인 필요) ───────────── */

async function manage(parts, method, request, env, user, site) {
  if (!user) return fail(401, '로그인이 필요합니다');
  const staff = isStaff(user);   // 관리자와 올리는 사람. 부서 담당은 맡은 부서 앨범만
  if (!staff && !user.manages) return fail(403, '사진 올리기 권한이 없습니다. 관리자에게 등록을 요청해 주세요.');
  const [res, id, action] = parts;

  if (res === 'depts' && !id && method === 'GET') {
    const depts = await listDepts(env);
    return json({ depts: depts.filter(d => (staff || managesDept(user, d.id)) && (!site || d.id === site.dept)).map(publicDept) });
  }

  // "교회행사 앨범 안에 넣기"에서 고를 앨범 (부서 담당은 교회행사 앨범 목록을 따로 볼 수 없으므로 이름과 날짜만)
  if (res === 'share-targets' && !id && method === 'GET') {
    if (!isAdmin(user) && !user.manages) return fail(403, '권한이 없습니다');
    const { results } = await env.DB.prepare(
      `SELECT a.id, a.title, a.event_date, a.created_at FROM albums a WHERE a.dept_id = ? AND ${VISIBLE} ORDER BY a.created_at DESC LIMIT 200`
    ).bind(SHARE_DEPT).all();
    return json({ dept: publicDept(await getDept(env, SHARE_DEPT)), albums: results });
  }

  // 앨범 만들기 (올리는 사람)
  if (res === 'albums' && !id && method === 'POST') {
    const body = await request.json().catch(() => ({}));
    const deptId = String(body.dept_id || '');
    const eventDate = body.event_date ? String(body.event_date) : todayKst();
    if (!DATE_RE.test(eventDate)) return fail(400, '날짜 형식이 맞지 않습니다');
    const title = datedTitle(String(body.title || '').slice(0, 80), eventDate);
    if (!title) return fail(400, '행사 이름을 적어 주세요');
    if (!(await getDept(env, deptId))) return fail(400, '부서를 골라 주세요');
    if ((!staff && !managesDept(user, deptId)) || (site && deptId !== site.dept)) return fail(403, '이 부서에는 앨범을 만들 수 없습니다');
    return json({ album: await insertAlbum(env, deptId, title, eventDate, user.email) }, 201);
  }

  // 내가 올린 앨범 (관리자는 전체, 부서 담당은 맡은 부서 전체도)
  if (res === 'albums' && !id && method === 'GET') {
    const url = new URL(request.url);
    const status = url.searchParams.get('status');
    const where = [];
    const binds = [];
    if (!isAdmin(user)) {
      const mine = staff ? ['a.created_by = ?'] : [];
      if (staff) binds.push(user.email);
      for (const d of user.manages || []) { mine.push('a.dept_id = ?'); binds.push(d); }
      where.push(`(${mine.join(' OR ')})`);
    }
    if (site) { where.push('a.dept_id = ?'); binds.push(site.dept); }
    if (status === 'visible') where.push(VISIBLE);
    else if (status) { where.push('a.status = ?'); binds.push(status); }
    const { results } = await env.DB.prepare(
      `SELECT ${ALBUM_COLS}, d.name AS dept_name FROM albums a JOIN depts d ON d.id = a.dept_id
       ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY a.created_at DESC LIMIT 200`
    ).bind(...binds).all();
    return json({ albums: results });
  }

  if (res === 'albums' && id) {
    const album = await getAlbum(env, id);
    if (!album) return fail(404, '없는 앨범입니다');
    const mine = staff && album.created_by === user.email;
    const manager = managesDept(user, album.dept_id);   // 관리자 또는 이 부서 담당
    const canEdit = manager || (mine && album.status === 'pending');

    if (!action && method === 'GET') {
      if (!manager && !mine) return fail(403, '권한이 없습니다');
      const { results } = await env.DB.prepare(
        'SELECT s.photo_id, s.target_album FROM shares s JOIN photos p ON p.id = s.photo_id WHERE p.album_id = ?').bind(id).all();
      const { results: guests } = await env.DB.prepare(
        `SELECT a.id, a.title, a.dept_id, COUNT(*) AS count ${GUESTS} = ? GROUP BY a.id ORDER BY a.event_date, a.created_at, a.id`).bind(id).all();
      return json({
        album, photos: await albumPhotos(env, id, { all: true }),
        shared: results.map(r => r.photo_id), share_target: results[0]?.target_album || null, guests,
      });
    }

    // 올리기를 마쳤을 때: 자동 선별(GitHub Actions)을 깨웁니다
    if (action === 'done' && method === 'POST') {
      if (!manager && !mine) return fail(403, '권한이 없습니다');
      const triggered = await triggerQc(env);
      return json({ ok: true, triggered });
    }

    // 사진을 고르면 찍은 날짜로 행사 날짜를 맞춥니다 (올린 사람도 가능, 아직 사진이 없는 새 앨범만)
    if (action === 'date' && method === 'POST') {
      if (!canEdit) return fail(403, '권한이 없습니다');
      if (album.total > 0) return fail(400, '사진이 있는 앨범은 관리 화면에서 고쳐 주세요');
      const body = await request.json().catch(() => ({}));
      const eventDate = String(body.event_date || '');
      if (!DATE_RE.test(eventDate)) return fail(400, '날짜 형식이 맞지 않습니다');
      await env.DB.prepare('UPDATE albums SET title = ?, event_date = ? WHERE id = ?')
        .bind(datedTitle(album.title, eventDate), eventDate, id).run();
      return json({ album: await getAlbum(env, id) });
    }

    // 사진 한 장 올리기: 원본 + 웹용 + 썸네일
    if (action === 'photos' && method === 'POST') {
      if (!canEdit) return fail(403, '이 앨범에는 사진을 더할 수 없습니다');
      return await savePhoto(request, env, id);
    }

    // 동영상 올리기: 시작 → 조각들 → 마침
    if (action === 'videos' && parts.length > 2 && ['POST', 'PUT'].includes(method)) {
      if (!canEdit) return fail(403, '이 앨범에는 동영상을 더할 수 없습니다');
      return await saveVideo(parts.slice(3), method, request, env, id);
    }

    // 부서 담당이 할 수 있는 것: 순서, 대표 사진, 교회행사에도 보이기, 내리기·다시 올리기, 이름·날짜.
    // 메인에 걸기, 부서 옮기기, 완전히 지우기는 관리자만.
    const byManager = manager && (['order', 'cover', 'share', 'restore', 'reject'].includes(action) || (!action && method === 'PATCH'));
    if (!isAdmin(user) && !byManager) {
      // 올린 사람은 승인 전 자기 앨범을 지울 수 있음
      if (!action && method === 'DELETE' && mine && album.status === 'pending') {
        await deleteAlbum(env, id);
        return json({ ok: true });
      }
      return fail(403, '관리자만 할 수 있습니다');
    }

    // 아래는 관리자 전용 (byManager 에 적은 것은 부서 담당도)
    // 사진 순서 바꾸기: ids 를 원하는 순서로 보냅니다.
    // 지금 쓰고 있는 sort 값(대부분 찍은 시각)을 그대로 나눠 주기 때문에, 나중에 올리는 사진도 찍은 시각대로 끼어듭니다.
    if (action === 'order' && method === 'POST') {
      const body = await request.json().catch(() => ({}));
      const ids = Array.isArray(body.ids) ? body.ids.map(String) : [];
      const { results } = await env.DB.prepare('SELECT id, sort FROM photos WHERE album_id = ?').bind(id).all();
      const have = new Set(results.map(r => r.id));
      if (ids.length !== results.length || ids.some(x => !have.has(x)) || new Set(ids).size !== ids.length) {
        return fail(400, '사진 목록이 맞지 않습니다. 새로 고친 뒤 다시 해 주세요');
      }
      const values = results.map(r => Number(r.sort) || 0).sort((a, b) => a - b);
      for (let i = 1; i < values.length; i++) if (values[i] <= values[i - 1]) values[i] = values[i - 1] + 1;
      await env.DB.batch(ids.map((pid, i) =>
        env.DB.prepare('UPDATE photos SET sort = ? WHERE id = ? AND album_id = ?').bind(values[i], pid, id)));
      return json({ ok: true });
    }

    // 대표 사진 정하기: 순서는 그대로 두고 앨범 표지만 바꿉니다(대문 배너를 따로 고르지 않았으면 메인 앨범의 대표 사진이 대문 배너에도 나옴). photo_id 가 없으면 자동(첫 사진)으로
    if (action === 'cover' && method === 'POST') {
      const body = await request.json().catch(() => ({}));
      const pid = body.photo_id ? String(body.photo_id) : '';
      if (!pid) {
        await env.DB.prepare('DELETE FROM settings WHERE key = ?').bind(`cover:${id}`).run();
        return json({ ok: true, cover_pick: null });
      }
      const ok = await env.DB.prepare('SELECT 1 FROM photos WHERE id = ? AND album_id = ?').bind(pid, id).first();
      if (!ok) return fail(400, '이 앨범의 사진이 아닙니다');
      await env.DB.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
        .bind(`cover:${id}`, pid).run();
      return json({ ok: true, cover_pick: pid });
    }

    // 메인에 걸기: 이 앨범을 지금부터 다음 월요일 0시까지 메인 슬라이드쇼에
    if (action === 'feature' && method === 'POST') {
      const dept = await getDept(env, album.dept_id);
      if (album.status === 'rejected') return fail(400, '내린 앨범은 메인에 걸 수 없습니다');
      if (dept?.access !== 'public') return fail(400, '전체 공개 부서의 앨범만 메인에 걸 수 있습니다');
      if (!album.count) return fail(400, '보이는 사진이 없는 앨범입니다');
      await env.DB.prepare('INSERT INTO featured (album_id, chosen_by) VALUES (?, ?)').bind(id, user.email).run();
      return json({ featured: await currentFeatured(env) });
    }

    // 교회행사에도 보이기: 보낸 ids 만 공유하고 나머지는 끕니다. 빈 목록이면 모두 끔
    // target 은 넣을 교회행사 앨범, 없으면(null) 따로 앨범으로. 방법이나 앨범을 바꾸면 옮겨집니다.
    // 사진이 빠지거나 앨범(이 앨범이나 넣은 앨범)을 내리거나 부서를 옮기면 공유도 꺼지고, 다시 켜려면 여기서 새로 골라야 합니다.
    if (action === 'share' && method === 'POST') {
      const body = await request.json().catch(() => ({}));
      if (!Array.isArray(body.ids)) return fail(400, '사진 목록이 맞지 않습니다');
      const ids = [...new Set(body.ids.map(String))];
      const target = ids.length && body.target ? String(body.target) : null;
      if (ids.length) {
        if (body.target === undefined) return fail(400, '따로 앨범으로 보일지, 교회행사 앨범 안에 넣을지 골라 주세요');
        if (album.dept_id === SHARE_DEPT) return fail(400, '이미 교회행사에 있는 앨범입니다');
        if (album.status === 'rejected') return fail(400, '내린 앨범은 교회행사에 보일 수 없습니다');
        const shown = new Set((await albumPhotos(env, id)).map(p => p.id));
        if (ids.some(x => !shown.has(x))) return fail(400, '사이트에 보이는 이 앨범의 사진만 고를 수 있습니다. 새로 고친 뒤 다시 해 주세요');
        const to = target && await getAlbum(env, target);
        if (target && (!to || to.dept_id !== SHARE_DEPT || to.status === 'rejected')) return fail(400, '넣을 교회행사 앨범을 찾을 수 없습니다. 새로 고친 뒤 다시 골라 주세요');
      }
      await env.DB.batch([
        unshareAlbum(env, id),
        env.DB.prepare('INSERT INTO shares (photo_id, target_album, shared_by) SELECT value, ?, ? FROM json_each(?)')
          .bind(target, user.email, JSON.stringify(ids)),
      ]);
      return json({ ok: true, shared: ids, share_target: target });
    }

    // restore: 다시 올리기 / reject: 사이트에서 내리기
    if (['restore', 'reject'].includes(action) && method === 'POST') {
      const status = { restore: 'pending', reject: 'rejected' }[action];
      await env.DB.prepare(
        "UPDATE albums SET status = ?, reviewed_by = ?, reviewed_at = strftime('%Y-%m-%d %H:%M:%f','now') WHERE id = ?"
      ).bind(status, user.email, id).run();
      if (action === 'reject') await unshareAlbum(env, id).run();
      return json({ album: await getAlbum(env, id) });
    }

    if (!action && method === 'PATCH') {
      const body = await request.json().catch(() => ({}));
      const eventDate = (body.event_date !== undefined ? body.event_date : album.event_date) || todayKst();
      if (!DATE_RE.test(eventDate)) return fail(400, '날짜 형식이 맞지 않습니다');
      const title = datedTitle(body.title != null ? String(body.title).slice(0, 80) : album.title, eventDate);
      const deptId = body.dept_id || album.dept_id;
      if (!title) return fail(400, '행사 이름을 적어 주세요');
      if (!(await getDept(env, deptId))) return fail(400, '없는 부서입니다');
      if (deptId !== album.dept_id && (!isAdmin(user) || site)) return fail(403, '부서 옮기기는 교회 관리 화면에서 관리자만 할 수 있습니다');
      if (deptId !== album.dept_id) await unshareAlbum(env, id).run();
      await env.DB.prepare('UPDATE albums SET title = ?, event_date = ?, dept_id = ? WHERE id = ?')
        .bind(title, eventDate, deptId, id).run();
      return json({ album: await getAlbum(env, id) });
    }

    if (!action && method === 'DELETE') {
      await deleteAlbum(env, id);
      return json({ ok: true });
    }
  }

  if (!staff && res !== 'photos') return fail(403, '관리자만 할 수 있습니다');

  // 저장 공간 사용량 (관리자 화면 위쪽에 표시)
  if (res === 'usage' && method === 'GET') {
    if (!isAdmin(user)) return fail(403, '관리자만 할 수 있습니다');
    return json(await storageUsage(env));
  }

  // 지금 메인 슬라이드쇼 (관리자 화면용) / 자동으로 되돌리기
  if (res === 'featured' && !id && method === 'GET') {
    return json({ featured: await currentFeatured(env) });
  }
  if (res === 'featured' && id === 'auto' && method === 'POST') {
    if (!isAdmin(user)) return fail(403, '관리자만 할 수 있습니다');
    await env.DB.prepare('DELETE FROM featured').run();
    return json({ featured: await currentFeatured(env) });
  }

  // 대문 배너 사진 고르기: photo_id 가 없으면 취소(메인 앨범의 대표 사진으로)
  if (res === 'hero' && !id && method === 'GET') {
    if (!isAdmin(user)) return fail(403, '관리자만 할 수 있습니다');
    return json({ hero: await heroPick(env) });
  }
  if (res === 'hero' && !id && method === 'POST') {
    if (!isAdmin(user)) return fail(403, '관리자만 할 수 있습니다');
    const body = await request.json().catch(() => ({}));
    const pid = body.photo_id ? String(body.photo_id) : '';
    if (!pid) {
      await env.DB.prepare("DELETE FROM settings WHERE key = 'hero'").run();
      return json({ hero: null });
    }
    const photo = await env.DB.prepare(
      `SELECT d.access, (${SHOWN} AND ${VISIBLE}) AS visible
       FROM photos p JOIN albums a ON a.id = p.album_id JOIN depts d ON d.id = a.dept_id WHERE p.id = ?`
    ).bind(pid).first();
    if (!photo) return fail(404, '없는 사진입니다');
    if (photo.access !== 'public') return fail(400, '대문 배너는 누구나 보는 자리라 전체 공개 부서의 사진만 걸 수 있습니다');
    if (!photo.visible) return fail(400, '사이트에 보이는 사진만 대문 배너로 걸 수 있습니다. 빠졌거나 검사 중인 사진인지 확인해 주세요');
    await env.DB.prepare("INSERT INTO settings (key, value) VALUES ('hero', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value")
      .bind(pid).run();
    return json({ hero: await heroPick(env) });
  }

  // 첫 화면 오른쪽 찬양 영상 (유튜브). 주소를 넣으면 영상 번호만 뽑아 저장, 빈 값이면 없앰
  if (res === 'youtube' && !id && method === 'GET') {
    const yt = await env.DB.prepare("SELECT value FROM settings WHERE key = 'youtube'").first();
    return json({ youtube: yt ? yt.value : null });
  }
  if (res === 'youtube' && !id && method === 'POST') {
    if (!isAdmin(user)) return fail(403, '관리자만 할 수 있습니다');
    const body = await request.json().catch(() => ({}));
    const raw = String(body.url || '').trim();
    if (!raw) {
      await env.DB.prepare("DELETE FROM settings WHERE key = 'youtube'").run();
      return json({ youtube: null });
    }
    const m = raw.match(/(?:youtu\.be\/|[?&]v=|\/(?:embed|shorts|live)\/)([\w-]{11})/) || raw.match(/^([\w-]{11})$/);
    if (!m) return fail(400, '유튜브 영상 주소가 아닌 것 같습니다. 유튜브에서 "공유 → 복사" 한 주소를 넣어 주세요');
    await env.DB.prepare("INSERT INTO settings (key, value) VALUES ('youtube', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value")
      .bind(m[1]).run();
    return json({ youtube: m[1] });
  }

  // 사진 보이기/빼기 (관리자와 그 부서 담당): 자동 선별 결과를 직접 바꿈. hidden_by 의 'admin' 은 사람이 직접 바꿨다는 뜻
  if (res === 'photos' && id && action === 'visibility' && method === 'POST') {
    const at = isAdmin(user) ? null : await env.DB.prepare('SELECT a.dept_id FROM photos p JOIN albums a ON a.id = p.album_id WHERE p.id = ?').bind(id).first();
    if (!isAdmin(user) && !managesDept(user, at?.dept_id)) return fail(403, '관리자만 할 수 있습니다');
    const body = await request.json().catch(() => ({}));
    await env.DB.prepare("UPDATE photos SET hidden = ?, hidden_by = 'admin' WHERE id = ?")
      .bind(body.hidden ? 1 : 0, id).run();
    if (body.hidden) await env.DB.prepare('DELETE FROM shares WHERE photo_id = ?').bind(id).run();
    return json({ ok: true });
  }

  if (res === 'photos' && id && method === 'DELETE') {
    const photo = await env.DB.prepare(
      'SELECT p.*, a.created_by, a.status FROM photos p JOIN albums a ON a.id = p.album_id WHERE p.id = ?'
    ).bind(id).first();
    if (!photo) return fail(404, '없는 사진입니다');
    const allowed = isAdmin(user) || (staff && photo.created_by === user.email && photo.status === 'pending');
    if (!allowed) return fail(403, '권한이 없습니다');
    await deletePhotoObjects(env, photo);
    await env.DB.prepare('DELETE FROM photos WHERE id = ?').bind(id).run();
    return json({ ok: true });
  }

  if (!isAdmin(user)) return fail(403, '관리자만 할 수 있습니다');

  // 사진 올리는 사람·관리자 관리 (ADMIN_EMAILS 에 적힌 최종 관리자는 여기서 바뀌지 않음)
  if (res === 'users' && !id && method === 'GET') {
    const { results } = await env.DB.prepare('SELECT email, name, role, created_at FROM users ORDER BY created_at').all();
    return json({ users: results });
  }
  if (res === 'users' && !id && method === 'POST') {
    const body = await request.json().catch(() => ({}));
    const email = String(body.email || '').trim().toLowerCase();
    const name = String(body.name || '').trim().slice(0, 40);
    const role = body.role === 'admin' ? 'admin' : 'uploader';
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return fail(400, '이메일 주소가 맞지 않습니다');
    await env.DB.prepare(
      'INSERT INTO users (email, name, role) VALUES (?, ?, ?) ON CONFLICT(email) DO UPDATE SET name = excluded.name, role = excluded.role'
    ).bind(email, name, role).run();
    return json({ ok: true }, 201);
  }
  if (res === 'users' && id && method === 'DELETE') {
    if (id.toLowerCase() === user.email) return fail(400, '자기 자신의 권한은 없앨 수 없습니다');
    await env.DB.batch(['users', 'dept_managers'].map(t => env.DB.prepare(`DELETE FROM ${t} WHERE email = ?`).bind(id.toLowerCase())));
    return json({ ok: true });
  }

  // 부서 담당 정하기 / 없애기
  if (res === 'managers' && !id && method === 'GET') {
    const { results } = await env.DB.prepare(
      'SELECT m.dept_id, d.name AS dept_name, m.email, m.name FROM dept_managers m JOIN depts d ON d.id = m.dept_id ORDER BY d.sort, m.created_at').all();
    return json({ managers: results, mails: DEPT_MAILS });
  }
  if (res === 'managers' && (!id || id === 'remove') && method === 'POST') {
    const body = await request.json().catch(() => ({}));
    const email = String(body.email || '').trim().toLowerCase();
    const deptId = String(body.dept_id || '');
    if (id === 'remove') {
      await env.DB.prepare('DELETE FROM dept_managers WHERE dept_id = ? AND email = ?').bind(deptId, email).run();
      return json({ ok: true });
    }
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return fail(400, '이메일 주소가 맞지 않습니다');
    if (!(await getDept(env, deptId))) return fail(400, '부서를 골라 주세요');
    const owner = Object.keys(DEPT_MAILS).find(d => DEPT_MAILS[d] === email);
    if (owner && owner !== deptId) return fail(400, `${email} 은 ${(await getDept(env, owner)).name} 메일입니다. 부서를 다시 골라 주세요`);
    if (!DEPT_MAILS[deptId]) return fail(400, '부서 담당은 청년부, 중고등부, 유초등부에만 둡니다');
    await env.DB.prepare(
      'INSERT INTO dept_managers (dept_id, email, name, added_by) VALUES (?, ?, ?, ?) ON CONFLICT(dept_id, email) DO UPDATE SET name = excluded.name'
    ).bind(deptId, email, String(body.name || '').trim().slice(0, 40), user.email).run();
    return json({ ok: true }, 201);
  }

  // 부서 공개 방식: public / password(비밀번호 함께) / members
  if (res === 'depts' && id && action === 'access' && method === 'POST') {
    if (!(await getDept(env, id))) return fail(404, '없는 부서입니다');
    const body = await request.json().catch(() => ({}));
    const access = String(body.access || '');
    if (access === 'password') {
      const pw = String(body.password || '');
      if (pw.length < 4) return fail(400, '비밀번호는 4자 이상으로 정해 주세요');
      const { hash, salt } = await hashPassword(pw);
      await env.DB.prepare("UPDATE depts SET access = 'password', pw_hash = ?, pw_salt = ? WHERE id = ?")
        .bind(hash, salt, id).run();
    } else if (access === 'public' || access === 'members') {
      await env.DB.prepare('UPDATE depts SET access = ?, pw_hash = NULL, pw_salt = NULL WHERE id = ?')
        .bind(access, id).run();
    } else {
      return fail(400, '공개 방식을 골라 주세요');
    }
    return json({ ok: true });
  }

  // 열람 요청과 허락한 사람
  if (res === 'viewers' && !id && method === 'GET') {
    const { results } = await env.DB.prepare(
      `SELECT v.dept_id, d.name AS dept_name, v.email, v.name, v.status, v.created_at
       FROM dept_viewers v JOIN depts d ON d.id = v.dept_id ORDER BY v.status DESC, v.created_at DESC`
    ).all();
    return json({ viewers: results });
  }
  if (res === 'viewers' && !id && method === 'POST') {
    // 허락하기 (요청 승인 또는 직접 추가)
    const body = await request.json().catch(() => ({}));
    const email = String(body.email || '').trim().toLowerCase();
    const deptId = String(body.dept_id || '');
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return fail(400, '이메일 주소가 맞지 않습니다');
    if (!(await getDept(env, deptId))) return fail(400, '부서를 골라 주세요');
    await env.DB.prepare(
      `INSERT INTO dept_viewers (dept_id, email, name, status) VALUES (?, ?, ?, 'approved')
       ON CONFLICT(dept_id, email) DO UPDATE SET status = 'approved', name = COALESCE(NULLIF(excluded.name, ''), dept_viewers.name)`
    ).bind(deptId, email, String(body.name || '').trim().slice(0, 40)).run();
    return json({ ok: true });
  }
  if (res === 'viewers' && id === 'remove' && method === 'POST') {
    // 거절하기 / 허락 취소
    const body = await request.json().catch(() => ({}));
    await env.DB.prepare('DELETE FROM dept_viewers WHERE dept_id = ? AND email = ?')
      .bind(String(body.dept_id || ''), String(body.email || '').toLowerCase()).run();
    return json({ ok: true });
  }

  // 원본 백업 목록 (연도별)
  if (res === 'export' && method === 'GET') {
    const year = new URL(request.url).searchParams.get('year') || '';
    if (!/^\d{4}$/.test(year)) return fail(400, '연도를 골라 주세요');
    const { results } = await env.DB.prepare(
      `SELECT p.id, p.orig_name, p.orig_size, a.id AS album_id, a.title, a.event_date, d.name AS dept_name
       FROM photos p JOIN albums a ON a.id = p.album_id JOIN depts d ON d.id = a.dept_id
       WHERE a.status != 'rejected' AND p.hidden = 0 AND substr(COALESCE(a.event_date, a.created_at), 1, 4) = ?
       ORDER BY d.sort, a.event_date, a.title, p.sort, p.created_at`
    ).bind(year).all();
    return json({ photos: results });
  }

  return fail(404, '없는 주소입니다');
}

/* ───────────── 앨범 만들기, 사진 넣기 (관리 화면과 올리기 열쇠가 함께 씀) ───────────── */

async function insertAlbum(env, deptId, title, eventDate, by) {
  const albumId = crypto.randomUUID();
  await env.DB.prepare(
    'INSERT INTO albums (id, dept_id, title, event_date, created_by) VALUES (?, ?, ?, ?, ?)'
  ).bind(albumId, deptId, title, eventDate, by).run();
  return getAlbum(env, albumId);
}

// 사진 한 장: 원본 + 웹용 + 썸네일
async function savePhoto(request, env, id) {
  const form = await request.formData();
  const orig = form.get('original');
  const web = form.get('web');
  const thumb = form.get('thumb');
  if (!(orig instanceof File) || !(web instanceof File) || !(thumb instanceof File)) {
    return fail(400, '사진 파일이 빠졌습니다');
  }
  if (orig.size > MAX_ORIGINAL) return fail(413, '사진 한 장이 너무 큽니다 (60MB 이하)');
  if (web.size > MAX_WEB || thumb.size > MAX_WEB) return fail(413, '변환된 사진이 너무 큽니다');
  if (!/^image\//.test(orig.type || 'image/')) return fail(400, '사진 파일만 올릴 수 있습니다');

  const photoId = crypto.randomUUID();
  const ext = (orig.name.match(/\.([a-z0-9]{2,5})$/i)?.[1] || 'jpg').toLowerCase();
  const origKey = `orig/${id}/${photoId}.${ext}`;
  await env.PHOTOS.put(origKey, orig.stream(), { httpMetadata: { contentType: orig.type || 'application/octet-stream' } });
  await env.PHOTOS.put(`web/${id}/${photoId}.jpg`, web.stream(), { httpMetadata: { contentType: 'image/jpeg' } });
  await env.PHOTOS.put(`thumb/${id}/${photoId}.jpg`, thumb.stream(), { httpMetadata: { contentType: 'image/jpeg' } });

  const sort = Number(form.get('sort')) || 0;
  await env.DB.prepare(
    `INSERT INTO photos (id, album_id, orig_key, orig_name, orig_type, orig_size, web_size, thumb_size, width, height, sort)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).bind(photoId, id, origKey, orig.name.slice(0, 200), orig.type, orig.size, web.size, thumb.size,
    Number(form.get('width')) || null, Number(form.get('height')) || null, sort).run();
  return json({ photo: { id: photoId } }, 201);
}

// 동영상 한 개 (100MB 까지). 나눠 받아 R2 에서 한 파일로 합칩니다. 마치지 못한 조각은 R2 가 7일 뒤 스스로 지웁니다.
//   POST videos                       { name }             → { id, ext, upload, part_size }
//   PUT  videos/<id>/<번호>?ext=&upload=  조각             → { part }
//   POST videos/<id>/done?ext=&upload=   한 장면(web, thumb), 이름, 조각 목록 → 사진 표에 적음
async function saveVideo([vid, step], method, request, env, albumId) {
  if (!vid && method === 'POST') {
    const body = await request.json().catch(() => ({}));
    const ext = (String(body.name || '').match(/\.([a-z0-9]{2,5})$/i)?.[1] || '').toLowerCase();
    if (!Object.hasOwn(VIDEO_TYPES, ext)) return fail(400, '사진첩에서 볼 수 없는 동영상 형식입니다. MP4 로 바꿔서 올려 주세요');
    const id = crypto.randomUUID();
    const up = await env.PHOTOS.createMultipartUpload(`orig/${albumId}/${id}.${ext}`, { httpMetadata: { contentType: VIDEO_TYPES[ext] } });
    return json({ id, ext, upload: up.uploadId, part_size: VIDEO_PART }, 201);
  }

  const q = new URL(request.url).searchParams;
  const ext = q.get('ext') || '';
  const upload = q.get('upload') || '';
  if (!UUID_RE.test(vid || '') || !Object.hasOwn(VIDEO_TYPES, ext) || !upload) return fail(400, '동영상 정보가 맞지 않습니다');
  const key = `orig/${albumId}/${vid}.${ext}`;

  if (method === 'PUT') {
    const n = Number(step);
    const size = Number(request.headers.get('content-length'));
    if (!Number.isInteger(n) || n < 1) return fail(400, '동영상 정보가 맞지 않습니다');
    if (n > VIDEO_PARTS || size > VIDEO_PART) return fail(413, '동영상은 한 개에 100MB 까지 올릴 수 있습니다');
    if (!size || !request.body) return fail(400, '동영상 내용이 비어 있습니다');
    return json({ part: await env.PHOTOS.resumeMultipartUpload(key, upload).uploadPart(n, request.body) });
  }

  if (step !== 'done') return fail(404, '없는 주소입니다');
  const row = await env.DB.prepare('SELECT id FROM photos WHERE id = ?').bind(vid).first();
  if (row) return json({ photo: { id: vid } });   // 답을 못 받아 다시 보낸 때
  const form = await request.formData();
  const web = form.get('web');
  const thumb = form.get('thumb');
  if (!(web instanceof File) || !(thumb instanceof File)) return fail(400, '동영상 장면 그림이 빠졌습니다');
  if (web.size > MAX_WEB || thumb.size > MAX_WEB) return fail(413, '동영상 장면 그림이 너무 큽니다');
  let obj = await env.PHOTOS.head(key);   // 합치기까지 되고 적지 못한 때
  if (!obj) {
    const list = JSON.parse(String(form.get('parts') || '[]'));
    obj = await env.PHOTOS.resumeMultipartUpload(key, upload).complete(list);
  }
  await env.PHOTOS.put(`web/${albumId}/${vid}.jpg`, web.stream(), { httpMetadata: { contentType: 'image/jpeg' } });
  await env.PHOTOS.put(`thumb/${albumId}/${vid}.jpg`, thumb.stream(), { httpMetadata: { contentType: 'image/jpeg' } });
  // 자동 선별(흔들림 등)은 사진만 하므로 동영상은 바로 보입니다
  await env.DB.prepare(
    `INSERT INTO photos (id, album_id, orig_key, orig_name, orig_type, orig_size, web_size, thumb_size, width, height, sort, qc_status, qc_done_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'done', datetime('now'))`
  ).bind(vid, albumId, key, String(form.get('name') || `${vid}.${ext}`).slice(0, 200), VIDEO_TYPES[ext], obj.size, web.size, thumb.size,
    Number(form.get('width')) || null, Number(form.get('height')) || null, Number(form.get('sort')) || 0).run();
  return json({ photo: { id: vid } }, 201);
}

/* ───────────── 올리기 열쇠 API (교회 컴퓨터의 올리기 프로그램) ─────────────
   Authorization: Bearer <DESKTOP_UPLOAD_KEY>. 여기 적은 네 가지만 됩니다: 앨범 목록, 앨범 만들기, 사진 넣기, 다 올렸다고 알리기.
   지우기, 내리기, 이름 고치기, 사람과 설정은 열쇠로 할 수 없습니다. DESKTOP_UPLOAD_KEY 가 없으면 이 길 전체가 닫힙니다. */

const BY_KEY = '올리기 열쇠';
const bulkAlbum = a => ({ id: a.id, dept_id: a.dept_id, title: a.title, event_date: a.event_date, status: a.status, count: a.count, total: a.total });

async function bulkApi(parts, method, request, env) {
  if (!(await uploadKeyOk(request, env))) return fail(401, '올리기 열쇠가 맞지 않습니다');
  const [res, id, action] = parts;
  if (res !== 'albums' || parts.length > 3) return fail(404, '없는 주소입니다');

  // 앨범 목록
  if (!id && method === 'GET') {
    const { results } = await env.DB.prepare(`SELECT ${ALBUM_COLS} FROM albums a ORDER BY a.created_at DESC`).all();
    const usage = await storageUsage(env);
    return json({ albums: results.map(bulkAlbum), bytes: usage.bytes, free_bytes: usage.free_bytes });
  }

  // 앨범 만들기. 같은 부서에 같은 이름이 있으면 새로 만들지 않고 그 앨범을 알려 줍니다.
  if (!id && method === 'POST') {
    const body = await request.json().catch(() => ({}));
    const deptId = String(body.dept_id || '');
    const eventDate = String(body.event_date || '');
    if (!DATE_RE.test(eventDate)) return fail(400, '날짜 형식이 맞지 않습니다');
    const title = datedTitle(String(body.title || '').slice(0, 80), eventDate);
    if (!title) return fail(400, '행사 이름을 적어 주세요');
    if (!(await getDept(env, deptId))) return fail(400, '부서를 골라 주세요');
    const same = await env.DB.prepare('SELECT id FROM albums WHERE dept_id = ? AND title = ? LIMIT 1').bind(deptId, title).first();
    if (same) return json({ album: bulkAlbum(await getAlbum(env, same.id)), existed: true });
    return json({ album: bulkAlbum(await insertAlbum(env, deptId, title, eventDate, BY_KEY)) }, 201);
  }

  if (id) {
    const album = await getAlbum(env, id);
    if (!album) return fail(404, '없는 앨범입니다');
    // 이미 있는 사진의 크기만 (두 번 올리지 않으려고). 걸러진 사진도 넣어야 다시 올리지 않습니다.
    if (!action && method === 'GET') {
      const { results } = await env.DB.prepare('SELECT orig_size FROM photos WHERE album_id = ?').bind(id).all();
      return json({ album: bulkAlbum(album), sizes: results.map(p => p.orig_size) });
    }
    if (action === 'photos' && method === 'POST') {
      if (album.status === 'rejected') return fail(403, '내려진 앨범에는 사진을 더할 수 없습니다');
      return savePhoto(request, env, id);
    }
    if (action === 'done' && method === 'POST') return json({ ok: true, triggered: await triggerQc(env) });
  }
  return fail(405, '올리기 열쇠로는 할 수 없는 일입니다');
}

// 이 앨범 사진의 공유와, 이 앨범 안에 넣어 보이던 다른 부서 사진의 공유를 모두 끕니다 (지울 때는 표 설정으로 저절로 지워짐)
function unshareAlbum(env, albumId) {
  return env.DB.prepare('DELETE FROM shares WHERE target_album = ?1 OR photo_id IN (SELECT id FROM photos WHERE album_id = ?1)').bind(albumId);
}

async function deletePhotoObjects(env, photo) {
  await env.PHOTOS.delete([
    photo.orig_key,
    `web/${photo.album_id}/${photo.id}.jpg`,
    `thumb/${photo.album_id}/${photo.id}.jpg`,
  ]);
}

async function deleteAlbum(env, albumId) {
  const { results } = await env.DB.prepare('SELECT id, album_id, orig_key FROM photos WHERE album_id = ?').bind(albumId).all();
  for (const p of results) await deletePhotoObjects(env, p);
  await env.DB.batch([
    env.DB.prepare('DELETE FROM photos WHERE album_id = ?').bind(albumId),
    env.DB.prepare('DELETE FROM settings WHERE key = ?').bind(`cover:${albumId}`),
    env.DB.prepare('DELETE FROM featured WHERE album_id = ?').bind(albumId),
    env.DB.prepare('DELETE FROM albums WHERE id = ?').bind(albumId),
  ]);
}

/* ───────────── 자동 선별 API (GitHub Actions 전용) ───────────── */

async function triggerQc(env) {
  if (!env.GH_DISPATCH_TOKEN || !env.GH_REPO) return false;
  try {
    const res = await fetch(`https://api.github.com/repos/${env.GH_REPO}/actions/workflows/photo-qc.yml/dispatches`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${env.GH_DISPATCH_TOKEN}`,
        accept: 'application/vnd.github+json',
        'user-agent': 'church-photo-album',
      },
      body: JSON.stringify({ ref: env.GH_BRANCH || 'main' }),
    });
    return res.status === 204;
  } catch {
    return false;
  }
}

async function qcApi(parts, method, request, env) {
  const auth = request.headers.get('authorization') || '';
  if (!env.QC_TOKEN || !timingSafeEqualHex(auth, `Bearer ${env.QC_TOKEN}`)) return fail(401, 'unauthorized');
  const [res, id, action] = parts;

  if (res === 'pending' && method === 'GET') {
    const { results } = await env.DB.prepare(
      "SELECT DISTINCT album_id FROM photos WHERE qc_status = 'pending' LIMIT 50"
    ).all();
    return json({ albums: results.map(r => r.album_id) });
  }

  if (res === 'albums' && id && method === 'GET') {
    const { results } = await env.DB.prepare(
      `SELECT id FROM photos p WHERE album_id = ? AND NOT ${IS_VIDEO} ORDER BY sort, created_at`   // 동영상은 검사하지 않음
    ).bind(id).all();
    return json({ photos: results });
  }

  if (res === 'photos' && id && action === 'web' && method === 'GET') {
    const photo = await env.DB.prepare('SELECT id, album_id FROM photos WHERE id = ?').bind(id).first();
    if (!photo) return fail(404, 'not found');
    const obj = await env.PHOTOS.get(`web/${photo.album_id}/${photo.id}.jpg`);
    if (!obj) return fail(404, 'not found');
    return new Response(obj.body, { headers: { 'content-type': 'image/jpeg', 'cache-control': 'no-store' } });
  }

  // 결과 적기. 관리자가 직접 보이기/빼기 한 사진은 건드리지 않음
  if (res === 'albums' && id && method === 'POST') {
    const body = await request.json().catch(() => ({}));
    const stmts = [];
    for (const [photoId, r] of Object.entries(body.results || {})) {
      const hidden = r.recommended ? 0 : 1;
      stmts.push(env.DB.prepare(
        `UPDATE photos SET qc_status = 'done', qc_flags = ?, qc_score = ?, qc_done_at = datetime('now'),
           hidden = CASE WHEN hidden_by = 'admin' THEN hidden ELSE ? END,
           hidden_by = CASE WHEN hidden_by = 'admin' THEN hidden_by ELSE 'qc' END
         WHERE id = ? AND album_id = ?`
      ).bind(JSON.stringify(r.flags || []), r.score ?? null, hidden, photoId, id));
    }
    if (stmts.length) {
      await env.DB.batch([...stmts, env.DB.prepare(
        'DELETE FROM shares WHERE photo_id IN (SELECT id FROM photos WHERE album_id = ? AND hidden = 1)').bind(id)]);
    }
    return json({ ok: true, updated: stmts.length });
  }

  // 저장 공간 확인 (GitHub Actions 가 6시간마다). 8GB 넘었고 최근 일주일 안에 알리지 않았으면 send_alert
  if (res === 'usage' && !id && method === 'GET') {
    const usage = await storageUsage(env);
    const last = await env.DB.prepare("SELECT value FROM settings WHERE key = 'usage_alert_at'").first();
    const recent = last && Date.now() - Date.parse(last.value) < ALERT_EVERY_DAYS * 86400000;
    return json({ ...usage, send_alert: usage.over_alert && !recent });
  }
  if (res === 'usage' && id === 'alerted' && method === 'POST') {
    await env.DB.prepare(
      "INSERT INTO settings (key, value) VALUES ('usage_alert_at', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value"
    ).bind(new Date().toISOString()).run();
    return json({ ok: true });
  }

  // 걸러진 지 7일 지난 사진 지우기 (관리자가 되살리지 않은 것만)
  if (res === 'cleanup' && method === 'POST') {
    const { results } = await env.DB.prepare(
      `SELECT id, album_id, orig_key FROM photos
       WHERE hidden = 1 AND hidden_by = 'qc' AND qc_done_at < datetime('now', ?) LIMIT 500`
    ).bind(`-${REJECT_KEEP_DAYS} days`).all();
    for (const p of results) {
      await deletePhotoObjects(env, p);
      await env.DB.prepare('DELETE FROM photos WHERE id = ?').bind(p.id).run();
    }
    return json({ ok: true, deleted: results.length });
  }

  return fail(404, 'not found');
}

/* ───────────── 구글 드라이브 원본 보관 API (교회 구글 계정의 Apps Script 전용) ───────────── */
// 사진첩에 남는 사진의 원본을 공유 드라이브 "경산목양교회 사진첩 › 부서 › 앨범" 에 넣습니다 (목사님 결정 2026-12-07).
// 자동 선별이 끝난 사진 중, 자동 선별에서 빠져 7일 뒤 지워질 사진만 넣지 않습니다.
// 관리자가 직접 뺀 사진(지워지지 않음)과 관리자가 되살린 사진은 넣습니다.
// Apps Script 가 한 시간마다 아직 안 넣은 사진을 묻고(pending), 원본을 받아(orig) 드라이브에 넣은 뒤 알려 줍니다(done).
// 사이트에서 사진을 지워도 드라이브의 원본은 그대로 남습니다.

const KEEP = "p.qc_status = 'done' AND NOT (p.hidden = 1 AND p.hidden_by = 'qc')";

const BACKUP_TABLE = `CREATE TABLE IF NOT EXISTS backups (
  photo_id      TEXT PRIMARY KEY,
  drive_file_id TEXT,
  backed_at     TEXT NOT NULL DEFAULT (datetime('now'))
)`;

async function backupApi(parts, method, request, env) {
  const auth = request.headers.get('authorization') || '';
  if (!env.KSMYCH_GOOGLE_DRIVE_BACKUP_TOKEN || !timingSafeEqualHex(auth, `Bearer ${env.KSMYCH_GOOGLE_DRIVE_BACKUP_TOKEN}`)) return fail(401, 'unauthorized');
  await env.DB.prepare(BACKUP_TABLE).run();
  const [res, id, action] = parts;

  if (res === 'pending' && method === 'GET') {
    const q = new URL(request.url).searchParams;
    // 예전 Apps Script 는 49MB 넘는 파일을 'too-big' 으로 적고 건너뛰었습니다. 나눠 받을 줄 아는 새 것(big=1)에는 그것도 다시 알려 줍니다.
    const todo = q.get('big') === '1' ? "(b.photo_id IS NULL OR b.drive_file_id = 'too-big')" : 'b.photo_id IS NULL';
    const limit = Math.min(Math.max(parseInt(q.get('limit'), 10) || 50, 1), 200);
    const { results } = await env.DB.prepare(
      `SELECT p.id, p.orig_name, p.orig_type, p.orig_size, p.sort,
         a.id AS album_id, a.title AS album_title, a.event_date,
         d.id AS dept_id, d.name AS dept_name, d.sort AS dept_sort
       FROM photos p JOIN albums a ON a.id = p.album_id JOIN depts d ON d.id = a.dept_id
       LEFT JOIN backups b ON b.photo_id = p.id
       WHERE ${todo} AND ${KEEP}
       ORDER BY a.event_date, a.created_at, p.sort, p.created_at
       LIMIT ?`
    ).bind(limit).all();
    const left = await env.DB.prepare(
      `SELECT COUNT(*) AS n FROM photos p JOIN albums a ON a.id = p.album_id
       LEFT JOIN backups b ON b.photo_id = p.id
       WHERE ${todo} AND ${KEEP}`
    ).first();
    return json({ photos: results, remaining: left.n });
  }

  if (res === 'photos' && id && action === 'orig' && method === 'GET') {
    const photo = await env.DB.prepare('SELECT orig_key, orig_type, orig_size FROM photos WHERE id = ?').bind(id).first();
    if (!photo) return fail(404, 'not found');
    // 큰 동영상은 나눠 받아 갑니다 (Apps Script 는 한 번에 50MB 까지만 받음)
    const range = photo.orig_size ? readRange(request, photo.orig_size) : null;
    if (range?.bad) return new Response(null, { status: 416, headers: { 'content-range': range.header } });
    const obj = await env.PHOTOS.get(photo.orig_key, range ? { range: { offset: range.offset, length: range.length } } : undefined);
    if (!obj) return fail(404, 'not found');
    if (range) {
      return new Response(obj.body, { status: 206, headers: {
        'content-type': photo.orig_type || 'application/octet-stream', 'cache-control': 'no-store', 'content-range': range.header } });
    }
    return new Response(obj.body, {
      headers: { 'content-type': photo.orig_type || 'application/octet-stream', 'cache-control': 'no-store' },
    });
  }

  if (res === 'done' && method === 'POST') {
    const body = await request.json().catch(() => ({}));
    const items = Array.isArray(body.items) ? body.items.slice(0, 200) : [];
    const stmts = items.filter(it => it && typeof it.id === 'string').map(it => env.DB.prepare(
      `INSERT INTO backups (photo_id, drive_file_id) VALUES (?, ?)
       ON CONFLICT(photo_id) DO UPDATE SET drive_file_id = excluded.drive_file_id, backed_at = datetime('now')`
    ).bind(it.id, String(it.file_id || '').slice(0, 100)));
    if (stmts.length) await env.DB.batch(stmts);
    return json({ ok: true, saved: stmts.length });
  }

  return fail(404, 'not found');
}
