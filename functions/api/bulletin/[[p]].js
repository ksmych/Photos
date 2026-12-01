// 주보: 노션 '주보' 표에서 '공개'에 체크된 가장 최근 주보를 꺼내 대문에 보여 줍니다.
//   GET /api/bulletin                → { date, title, files: [{ name, kind, src }] }
//   GET /api/bulletin/file/<쪽ID>/<n> → n번째 주보 파일(사진 또는 PDF)
// 노션 파일 주소는 1시간이면 만료되므로, 매번 노션에서 새 주소를 받아 대신 전해 줍니다.
// 필요한 설정(Cloudflare Pages 변수): NOTION_TOKEN(비밀), NOTION_BULLETIN_DB(표 ID)
// 노션 표의 칸 이름: 날짜(날짜), 주보(파일), 공개(체크박스). 제목 칸 이름은 무엇이든 됩니다.

const NOTION = 'https://api.notion.com/v1';
const HEAD = { 'X-Robots-Tag': 'noindex, noimageindex, noarchive' };

function out(body, status = 200, extra = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'public, max-age=600', ...HEAD, ...extra },
  });
}

async function notion(env, path, init = {}) {
  const res = await fetch(NOTION + path, {
    ...init,
    headers: {
      Authorization: `Bearer ${env.NOTION_TOKEN}`,
      'Notion-Version': '2022-06-28',
      'Content-Type': 'application/json',
    },
  });
  if (!res.ok) throw new Error(`notion ${res.status}`);
  return res.json();
}

const prop = (page, name) => page.properties && page.properties[name];
const isPublic = page => !!(prop(page, '공개') && prop(page, '공개').checkbox);
const filesOf = page => ((prop(page, '주보') && prop(page, '주보').files) || [])
  .map(f => ({ name: f.name || '', url: f.type === 'external' ? f.external.url : f.file && f.file.url }))
  .filter(f => f.url);
const kindOf = name => (/\.pdf($|\?)/i.test(name) ? 'pdf' : 'image');

function titleOf(page) {
  for (const p of Object.values(page.properties || {})) {
    if (p.type === 'title') return p.title.map(t => t.plain_text).join('').trim();
  }
  return '';
}

export async function onRequestGet(context) {
  const { env, request, params } = context;
  if (!env.NOTION_TOKEN || !env.NOTION_BULLETIN_DB) return out({ bulletin: null }, 200, { 'Cache-Control': 'no-store' });

  const cache = caches.default;
  const key = new Request(new URL(request.url).toString(), { method: 'GET' });
  const hit = await cache.match(key);
  if (hit) return hit;

  const parts = params.p || [];
  let res;
  try {
    if (parts.length === 0) {
      const data = await notion(env, `/databases/${env.NOTION_BULLETIN_DB}/query`, {
        method: 'POST',
        body: JSON.stringify({
          filter: { property: '공개', checkbox: { equals: true } },
          sorts: [{ property: '날짜', direction: 'descending' }],
          page_size: 5,
        }),
      });
      const page = (data.results || []).find(p => filesOf(p).length);
      if (!page) {
        res = out({ bulletin: null });
      } else {
        const date = prop(page, '날짜') && prop(page, '날짜').date ? prop(page, '날짜').date.start : null;
        const id = page.id.replace(/-/g, '');
        const files = filesOf(page).map((f, i) => ({ name: f.name, kind: kindOf(f.name || f.url), src: `/api/bulletin/file/${id}/${i}` }));
        res = out({ bulletin: { date, title: titleOf(page), files } });
      }
    } else if (parts[0] === 'file' && /^[0-9a-f]{32}$/.test(parts[1] || '') && /^\d{1,2}$/.test(parts[2] || '')) {
      const page = await notion(env, `/pages/${parts[1]}`);
      const parent = page.parent && page.parent.database_id ? page.parent.database_id.replace(/-/g, '') : '';
      const f = filesOf(page)[Number(parts[2])];
      if (parent !== env.NOTION_BULLETIN_DB.replace(/-/g, '') || !isPublic(page) || !f) return new Response('없음', { status: 404 });
      const file = await fetch(f.url);
      if (!file.ok) return new Response('없음', { status: 404 });
      const type = file.headers.get('Content-Type') || (kindOf(f.name || f.url) === 'pdf' ? 'application/pdf' : 'image/jpeg');
      res = new Response(file.body, { headers: { 'Content-Type': type, 'Cache-Control': 'public, max-age=3600', ...HEAD } });
    } else {
      return new Response('없음', { status: 404 });
    }
  } catch (err) {
    console.error(err);
    return out({ bulletin: null, error: true }, 200, { 'Cache-Control': 'no-store' });
  }
  context.waitUntil(cache.put(key, res.clone()));
  return res;
}
