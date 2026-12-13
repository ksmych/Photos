// 주보: 노션 교회사역_DB에서 '홈페이지 공개'에 체크된 가장 최근 주보를 꺼내 대문에 보여 줍니다.
//   GET /api/bulletin                → { bulletins: [{ id, date, title }] } (공개 주보 전체, 최신순)
//   GET /api/bulletin/page/<쪽ID>     → { files: [{ name, kind, src }] }
//   GET /api/bulletin/file/<쪽ID>/<n> → n번째 주보 파일(사진 또는 PDF)
// 노션 파일 주소는 1시간이면 만료되므로, 매번 노션에서 새 주소를 받아 대신 전해 줍니다.
// 필요한 설정(Cloudflare Pages 변수): NOTION_TOKEN(비밀), NOTION_BULLETIN_DB(표 ID)
// 노션 표(교회사역_DB): 제목 "20260104경산목양주보"처럼 날짜로 시작, 파일 칸 '파일과 미디어',
// 체크 칸 '홈페이지 공개'. 체크된 줄의 원본 주보가 그대로 대문에 나옵니다. (날짜 칸이 따로 있으면 그것을 먼저 씁니다)
// 2026-12-13 목사님 결정: 헌금자 명단·새가족 소식도 종이 주보와 똑같이 공개(금액은 없고 교인들에게 이미 공개된 내용).

const NOTION = 'https://api.notion.com/v1';
const HEAD = { 'X-Robots-Tag': 'noindex, noimageindex, noarchive' };

function out(body, status = 200, extra = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'public, max-age=300', ...HEAD, ...extra },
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
const CHECK = '홈페이지 공개';
// '파일과 미디어' 칸의 원본 주보를 그대로 보여 줍니다. (예전 '홈페이지용' 이름 가린 그림은 더 쓰지 않습니다)
const SOURCES = ['파일과 미디어', '주보'];
// 목사님 요청(2026-12-13): 주보를 목·금요일에 미리 올려도, 그 주일 전날인 토요일 0시(한국 시간)부터 보입니다.
// 주보 날짜(제목 앞 YYYYMMDD 또는 '날짜' 칸)가 주일이므로 하루 전 0시가 공개 시각입니다.
const released = page => {
  const d = dateOf(page);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(d || '')) return true;
  return Date.now() >= Date.parse(d + 'T00:00:00+09:00') - 86400000;
};
const isPublic = page => !!(prop(page, CHECK) && prop(page, CHECK).checkbox) && released(page);
const pageFiles = page => {
  for (const name of SOURCES) {
    const files = ((prop(page, name) || {}).files || [])
      .map(f => ({ name: f.name || '', url: f.type === 'external' ? f.external.url : f.file && f.file.url }))
      .filter(f => f.url);
    if (files.length) return files;
  }
  return [];
};

const kindOf = name => (/\.pdf($|\?)/i.test(name) ? 'pdf' : 'image');

function dateOf(page) {
  const d = prop(page, '날짜');
  if (d && d.date && d.date.start) return d.date.start.slice(0, 10);
  const m = titleOf(page).match(/^(\d{4})(\d{2})(\d{2})/);
  return m ? `${m[1]}-${m[2]}-${m[3]}` : (page.created_time || '').slice(0, 10);
}

function titleOf(page) {
  for (const p of Object.values(page.properties || {})) {
    if (p.type === 'title') return p.title.map(t => t.plain_text).join('').trim();
  }
  return '';
}

export async function onRequestGet(context) {
  const { env, request, params } = context;
  if (!env.NOTION_TOKEN || !env.NOTION_BULLETIN_DB) return out({ bulletins: [], reason: '설정 없음: NOTION_TOKEN 또는 NOTION_BULLETIN_DB 변수가 이 배포에 없음' }, 200, { 'Cache-Control': 'no-store' });

  const cache = caches.default;
  const key = new Request(new URL(request.url).toString(), { method: 'GET' });
  const hit = await cache.match(key);
  if (hit) return hit;

  const parts = params.p || [];
  let res;
  try {
    if (parts.length === 0) {
      // 공개로 체크된 주보 전체 목록 (날짜·제목만, 최신순). 그림은 펼칠 때 /page/<id> 로 받습니다.
      const rows = [];
      let cursor;
      for (let i = 0; i < 10; i++) {
        const data = await notion(env, `/databases/${env.NOTION_BULLETIN_DB}/query`, {
          method: 'POST',
          body: JSON.stringify({
            filter: { property: CHECK, checkbox: { equals: true } },
            sorts: [{ timestamp: 'created_time', direction: 'descending' }],
            page_size: 100,
            ...(cursor ? { start_cursor: cursor } : {}),
          }),
        });
        rows.push(...(data.results || []));
        if (!data.has_more) break;
        cursor = data.next_cursor;
      }
      if (!rows.length) {
        return out({ bulletins: [], reason: "'홈페이지 공개'에 체크된 주보가 없음" }, 200, { 'Cache-Control': 'no-store' });
      }
      const bulletins = rows
        .filter(released)
        .map(p => ({ id: p.id.replace(/-/g, ''), date: dateOf(p) || null, title: titleOf(p) }))
        .sort((x, y) => String(y.date).localeCompare(String(x.date)));
      res = out({ bulletins });
    } else if (parts[0] === 'page' && /^[0-9a-f]{32}$/.test(parts[1] || '') && parts.length === 2) {
      const page = await notion(env, `/pages/${parts[1]}`);
      const parent = page.parent && page.parent.database_id ? page.parent.database_id.replace(/-/g, '') : '';
      if (parent !== env.NOTION_BULLETIN_DB.replace(/-/g, '') || !isPublic(page)) return out({ files: [] }, 404, { 'Cache-Control': 'no-store' });
      const list = pageFiles(page);
      res = out({ files: list.map((f, i) => ({ name: f.name, kind: kindOf(f.name || f.url), src: `/api/bulletin/file/${parts[1]}/${i}` })) });
    } else if (parts[0] === 'file' && /^[0-9a-f]{32}$/.test(parts[1] || '') && /^\d{1,2}$/.test(parts[2] || '')) {
      const page = await notion(env, `/pages/${parts[1]}`);
      const parent = page.parent && page.parent.database_id ? page.parent.database_id.replace(/-/g, '') : '';
      if (parent !== env.NOTION_BULLETIN_DB.replace(/-/g, '') || !isPublic(page)) return new Response('없음', { status: 404 });
      const f = (pageFiles(page))[Number(parts[2])];
      if (!f) return new Response('없음', { status: 404 });
      const file = await fetch(f.url);
      if (!file.ok) return new Response('없음', { status: 404 });
      const type = file.headers.get('Content-Type') || (kindOf(f.name || f.url) === 'pdf' ? 'application/pdf' : 'image/jpeg');
      res = new Response(file.body, { headers: { 'Content-Type': type, 'Cache-Control': 'public, max-age=3600', ...HEAD } });
    } else {
      return new Response('없음', { status: 404 });
    }
  } catch (err) {
    console.error(err);
    const m = String(err && err.message || err);
    const why = /notion 401/.test(m) ? '노션 열쇠(NOTION_TOKEN)가 맞지 않음'
      : /notion 404/.test(m) ? '노션 표를 찾지 못함: 표가 "교회 홈페이지" 연결에 연결되지 않았거나 NOTION_BULLETIN_DB 값이 다름'
      : /notion 400/.test(m) ? '노션 표 칸 이름이 맞지 않음(홈페이지 공개·파일과 미디어)' : m;
    return out({ bulletins: [], error: true, reason: why }, 200, { 'Cache-Control': 'no-store' });
  }
  context.waitUntil(cache.put(key, res.clone()));
  return res;
}
