// 주소(도메인)에 따라 보여 줄 사이트를 나눕니다.
//   ksmych.org, www.ksmych.org  → 교회 대문 홈페이지 (public/site/ 폴더)
//   그 밖의 주소(photos.ksmych.org, photos-4kq.pages.dev) → 지금까지의 사진첩
// 대문은 누구나 볼 수 있고 검색엔진에도 나오게 하되, AI 학습용 수집은 robots.txt 로 막습니다.

const HOME_HOSTS = new Set(['ksmych.org', 'www.ksmych.org']);

export async function onRequest(context) {
  const url = new URL(context.request.url);
  if (!HOME_HOSTS.has(url.hostname)) return context.next();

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
