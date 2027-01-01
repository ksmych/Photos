// 사진 파일 내보내기: /img/thumb/<id>, /img/web/<id>, /img/orig/<id>
// 동영상은 /img/video/<id> 로 재생하고, 화면용·목록용은 동영상의 한 장면입니다. 동영상을 볼 수 있는 사람은 화면용 사진과 같습니다.
// 원본은 관리자와 그 부서 담당만, 나머지는 승인된 앨범 + 부서 공개 여부에 따라. 교회행사에도 보이기로 고른 사진은 교회행사 공개 여부로도 봅니다.
import { getUser, isStaff, managesDept, canViewDept, SHARE_DEPT } from '../_lib/util.js';
import { siteOf } from '../_lib/sites.js';

export async function onRequestGet({ request, env, params }) {
  const [kind, id] = params.path || [];
  if (!['thumb', 'web', 'orig', 'video'].includes(kind) || !id) return new Response('Not found', { status: 404 });

  const photo = await env.DB.prepare(
    `SELECT p.id, p.album_id, p.orig_key, p.orig_name, p.orig_type, p.orig_size, p.hidden, p.qc_status, a.status, a.created_by,
            d.id AS dept_id, d.access, d.pw_hash
     FROM photos p JOIN albums a ON a.id = p.album_id JOIN depts d ON d.id = a.dept_id WHERE p.id = ?`
  ).bind(id).first();
  const site = siteOf(request.url);   // 부서 주소에서는 그 부서 사진만
  if (!photo || (site && photo.dept_id !== site.dept)) return new Response('Not found', { status: 404 });
  if (kind === 'video' && !/^video\//.test(photo.orig_type || '')) return new Response('Not found', { status: 404 });

  const user = await getUser(request, env);
  let viaShare = false;   // 원래 부서는 못 보지만 교회행사에서 볼 수 있는 사진
  if (kind === 'orig') {
    if (!managesDept(user, photo.dept_id)) return new Response('관리자만 원본을 받을 수 있습니다', { status: 403 });
  } else {
    const staffCanSee = managesDept(user, photo.dept_id) || (isStaff(user) && photo.created_by === user.email);
    const shown = photo.status !== 'rejected' && !photo.hidden && photo.qc_status === 'done';
    if (!shown && !staffCanSee) return new Response('Not found', { status: 404 });
    if (!(await canViewDept(request, env, { id: photo.dept_id, access: photo.access, pw_hash: photo.pw_hash }, user))) {
      const dept = await env.DB.prepare(
        `SELECT d.id, d.access, d.pw_hash FROM shares s JOIN depts d ON d.id = ? LEFT JOIN albums t ON t.id = s.target_album
         WHERE s.photo_id = ? AND (s.target_album IS NULL OR (t.dept_id = d.id AND t.status != 'rejected'))`
      ).bind(SHARE_DEPT, id).first();
      viaShare = !!dept && await canViewDept(request, env, dept, user);
      if (!viaShare) return new Response('비밀번호가 필요합니다', { status: 403 });
    }
  }

  if (kind === 'video') return sendVideo(request, env, photo, viaShare);

  const key = kind === 'orig' ? photo.orig_key : `${kind}/${photo.album_id}/${photo.id}.jpg`;
  const obj = await env.PHOTOS.get(key, viaShare ? { onlyIf: request.headers } : undefined);
  if (!obj) return new Response('Not found', { status: 404 });

  const headers = new Headers();
  obj.writeHttpMetadata(headers);
  headers.set('etag', obj.httpEtag);
  headers.set('x-robots-tag', 'noindex, noimageindex, noai, noimageai');
  const isPublic = kind !== 'orig' && photo.status !== 'rejected' && !photo.hidden && photo.access === 'public';
  headers.set('cache-control', isPublic ? 'public, max-age=86400' : 'private, max-age=3600');
  if (viaShare) {
    // 공유를 끄면 바로 안 보이도록, 볼 때마다 서버에 다시 묻게 합니다 (그대로면 304 로 짧게 답함)
    headers.set('cache-control', 'private, no-cache');
    if (!obj.body) return new Response(null, { status: 304, headers });
  }
  if (kind === 'orig') {
    const name = photo.orig_name || `${photo.id}.jpg`;
    headers.set('content-disposition', `attachment; filename*=UTF-8''${encodeURIComponent(name)}`);
  }
  return new Response(obj.body, { headers });
}

// 동영상 보내기. 아이폰은 나눠 받기(Range)가 되어야만 재생하고, 앞뒤로 넘겨 볼 때도 필요합니다.
async function sendVideo(request, env, photo, viaShare) {
  const size = photo.orig_size;
  const m = (request.headers.get('range') || '').match(/^bytes=(\d*)-(\d*)$/);
  let range = null;
  if (m && (m[1] || m[2])) {
    const start = m[1] ? Number(m[1]) : Math.max(0, size - Number(m[2]));
    const end = m[1] && m[2] ? Math.min(Number(m[2]), size - 1) : size - 1;
    if (start > end) return new Response(null, { status: 416, headers: { 'content-range': `bytes */${size}` } });
    range = { offset: start, length: end - start + 1 };
  }
  const obj = await env.PHOTOS.get(photo.orig_key, range ? { range } : undefined);
  if (!obj) return new Response('Not found', { status: 404 });
  const isPublic = photo.status !== 'rejected' && !photo.hidden && photo.access === 'public';
  const headers = new Headers({
    // 아이폰의 .mov 는 속이 MP4 와 같아서, MP4 로 알려야 다른 기기에서도 재생됩니다
    'content-type': photo.orig_type === 'video/quicktime' ? 'video/mp4' : photo.orig_type,
    'accept-ranges': 'bytes',
    etag: obj.httpEtag,
    'x-robots-tag': 'noindex, noimageindex, noai, noimageai',
    'cache-control': viaShare ? 'private, no-cache' : isPublic ? 'public, max-age=86400' : 'private, max-age=3600',
    'content-length': String(range ? range.length : size),
  });
  if (range) headers.set('content-range', `bytes ${range.offset}-${range.offset + range.length - 1}/${size}`);
  return new Response(obj.body, { status: range ? 206 : 200, headers });
}
