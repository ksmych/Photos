// 부서 주소(kids.ksmych.org 등)의 화면. public/dept-site/ 의 화면 하나에 sites.js 의 이름과 글을 채워 보냅니다. 모양은 public/dept-site/<부서 id>/look.css.
// 여기 적지 않은 주소는 열리지 않고 첫 화면으로 갑니다. 관리·올리기·앨범 화면의 자료 검사는 /api 와 /img 가 합니다.
import { churchOrigin } from './sites.js';

const PAGES = { '/': '', '/index': '', '/album': 'album', '/upload': 'upload', '/admin': 'admin' };
const FILES = /^\/(js|css|icons)\/|^\/(login|login\.html|sw\.js|robots\.txt)$/;
const esc = s => s.replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

export async function sitePage(context, site) {
  const { request, env } = context;
  const url = new URL(request.url);
  const path = url.pathname;
  const go = to => new Response(null, { status: 302, headers: { location: to, 'cache-control': 'no-store' } });

  if (path === '/api/bulletin' || path.startsWith('/api/bulletin/')) return new Response('Not found', { status: 404 });
  if (path.startsWith('/api/') || path.startsWith('/img/') || path === '/share-target') return context.next();
  if (FILES.test(path) || /^\/dept-site\/site\.(css|js)$/.test(path) || (path.startsWith(`/dept-site/${site.dept}/`) && /\.(css|png|svg)$/.test(path))) return context.next();

  if (path === '/manifest.webmanifest') return manifest(site);
  // 예전 부서 주소: 이 부서면 첫 화면, 다른 부서면 교회 사진첩으로
  if (path === '/dept' || path === '/dept.html') {
    const id = url.searchParams.get('id');
    return go(!id || id === site.dept ? `${url.origin}/` : `${churchOrigin(request.url)}/dept?id=${encodeURIComponent(id)}`);
  }

  const page = PAGES[path.replace(/\.html$/, '')];
  if (page === undefined) return go(`${url.origin}/`);
  const res = await env.ASSETS.fetch(new URL(`/dept-site/${page}`, url.origin));
  if (!res.ok) return res;
  const fill = { NAME: site.name, SHORT: site.short, LINE: site.line, COLOR: site.color, DEPT: site.dept, FONT: site.font,
    GUARD: site.guard, ASK: site.ask, EXAMPLE: site.example, CHURCH: churchOrigin(request.url) };
  const html = (await res.text()).replace(/%([A-Z]+)%/g, (all, key) => (key in fill ? esc(fill[key]) : all));
  return new Response(html, { headers: {
    'content-type': 'text/html; charset=utf-8',
    'cache-control': 'public, max-age=0, must-revalidate',
    'x-robots-tag': 'noindex, nofollow, noimageindex, noai, noimageai',
  } });
}

function manifest(site) {
  const icon = size => ({ src: `/dept-site/${site.dept}/icon-${size}.png`, sizes: `${size}x${size}`, type: 'image/png', purpose: 'any maskable' });
  return new Response(JSON.stringify({
    name: `${site.name} 사진첩`, short_name: `${site.short} 사진첩`, description: site.line, lang: 'ko',
    start_url: '/', scope: '/', display: 'standalone', background_color: site.color, theme_color: site.color,
    icons: [icon(192), icon(512)],
    share_target: { action: '/share-target', method: 'POST', enctype: 'multipart/form-data',
      params: { files: [{ name: 'photos', accept: ['image/*', '.jpg', '.jpeg', '.png', '.heic', '.webp', 'video/*', '.mp4', '.mov'] }] } },
  }), { headers: { 'content-type': 'application/manifest+json; charset=utf-8', 'cache-control': 'public, max-age=0, must-revalidate' } });
}
