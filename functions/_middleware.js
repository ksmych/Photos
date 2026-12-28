// 주소(도메인)에 따라 보여 줄 사이트를 나눕니다.
//   ksmych.org, www.ksmych.org  → 교회 대문 홈페이지 (public/site/ 폴더)
//   kids. / youth. / 2030.ksmych.org → 유초등부 / 중고등부 / 청년부만의 사진첩 (public/dept-site/ 폴더, 이름과 설정은 _lib/sites.js)
//   그 밖의 주소(photos.ksmych.org, photos-4kq.pages.dev) → 지금까지의 사진첩
// 대문은 누구나 볼 수 있고 검색엔진에도 나오게 하되, AI 학습용 수집은 robots.txt 로 막습니다.

import { siteOf, siteOrigin, sendsToSite } from './_lib/sites.js';
import { sitePage } from './_lib/site-pages.js';

const HOME_HOSTS = new Set(['ksmych.org', 'www.ksmych.org']);

// 교회 사진첩. DEPT_SITES 가 켜져 있으면 그 부서의 화면은 부서 주소로 보냅니다.
// 교회행사에서 여는 공유 앨범(&shared=1)과 교회행사 앨범은 교회 사진첩에 그대로 있습니다.
async function church(context, url) {
  const { env, request } = context;
  const path = url.pathname.replace(/\.html$/, '');
  if (path.split('/')[1] === 'dept-site') return Response.redirect(`${url.origin}/`, 302);   // 부서 화면의 틀은 부서 주소에서만
  const id = url.searchParams.get('id');
  if (!env.DEPT_SITES || !id || request.method !== 'GET') return context.next();
  const go = (dept, to) => new Response(null, { status: 302, headers: { location: siteOrigin(url, dept) + to, 'cache-control': 'no-store' } });
  if (path === '/dept' && sendsToSite(env, id)) return go(id, '/');
  if (path === '/album' && !url.searchParams.has('shared')) {
    const album = await env.DB.prepare('SELECT dept_id FROM albums WHERE id = ?').bind(id).first().catch(() => null);
    if (album && sendsToSite(env, album.dept_id)) return go(album.dept_id, `/album?id=${encodeURIComponent(id)}`);
  }
  return context.next();
}

export async function onRequest(context) {
  const url = new URL(context.request.url);
  const site = siteOf(url);
  if (site) return sitePage(context, site);
  if (!HOME_HOSTS.has(url.hostname)) return church(context, url);

  // www 로 들어오면 대표 주소로 보냅니다.
  if (url.hostname === 'www.ksmych.org') {
    url.hostname = 'ksmych.org';
    return Response.redirect(url.toString(), 301);
  }

  // 사진첩 주소로 바로 가는 짧은 길
  if (url.pathname === '/photos' || url.pathname.startsWith('/photos/')) {
    return Response.redirect('https://photos.ksmych.org/', 302);
  }

  // 주보는 대문에서도 꺼내 갈 수 있게 열어 둡니다.
  if (url.pathname === '/api/bulletin' || url.pathname.startsWith('/api/bulletin/')) return context.next();
  // 맨 아래 필름 띠(사진첩 메인에 걸렸던 사진)도 대문에서 꺼내 갈 수 있게 합니다. 사진 권한 검사는 /img 쪽에서 그대로 합니다.
  if (url.pathname === '/api/filmstrip' || url.pathname.startsWith('/img/thumb/')) return context.next();

  // 대문 사이트의 파일만 꺼내 줍니다. (사진첩의 관리·올리기 화면, API 는 이 주소에서 열리지 않음)
  const path = url.pathname === '/' || url.pathname === '/index.html' ? '/site/' : '/site' + url.pathname;
  const res = await context.env.ASSETS.fetch(new URL(path + url.search, url.origin));

  if (res.status !== 200) {
    return Response.redirect('https://ksmych.org/', 302);
  }

  const headers = new Headers(res.headers);
  headers.delete('X-Robots-Tag'); // 사진첩용 '검색 막기' 표시를 대문에서는 뺍니다.
  return new Response(res.body, { status: 200, headers });
}
