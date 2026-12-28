// 부서만의 주소: 겉은 독립된 사이트, 속은 교회 사진첩과 같은 프로젝트·자료.
// 이름이나 소개 글을 바꾸려면 여기만 고치면 됩니다. 열쇠(kids)는 depts 표의 부서 id 입니다.
export const SITES = {
  kids: {
    host: 'kids.ksmych.org',
    name: '경산목양교회 유초등부',
    short: '유초등부',
    line: '예수님 안에서 무럭무럭 자라는 우리 아이들',
    color: '#fff6e3',
  },
};
// 부서 담당 메일 (2026-12-28 목사님 결정). 메일 이름과 부서 id 는 서로 다릅니다:
// youth@ 는 중고등부(teens)이고, 부서 id youth 는 청년부입니다. 메일 이름으로 부서를 짐작하지 말고 이 표만 씁니다.
// 부서 담당은 이 세 부서에만 둡니다.
export const DEPT_MAILS = {
  youth: '2030@ksmych.org',   // 청년부
  teens: 'youth@ksmych.org',  // 중고등부
  kids: 'kids@ksmych.org',    // 유초등부
};
const CHURCH_HOST = 'photos.ksmych.org';

const isLocal = host => host === 'localhost' || host === '127.0.0.1' || host.endsWith('.localhost');

// 이 주소가 부서만의 주소이면 { dept, name, ... }, 아니면 null. 이 컴퓨터에서는 kids.localhost (visitor.kids.localhost 는 로그인 안 한 사람)
export function siteOf(url) {
  const host = new URL(url).hostname;
  for (const [dept, s] of Object.entries(SITES)) {
    if (host === s.host || host === `${dept}.localhost` || host === `visitor.${dept}.localhost`) return { dept, ...s };
  }
  return null;
}

// 부서 주소와 교회 사진첩 주소 (이 컴퓨터에서 시험할 때는 같은 포트의 localhost)
function origin(url, host, local) {
  const u = new URL(url);
  if (!isLocal(u.hostname)) return `https://${host}`;
  const visitor = u.hostname.startsWith('visitor.') ? 'visitor.' : '';
  return `${u.protocol}//${visitor}${local}${u.port ? ':' + u.port : ''}`;
}
export const siteOrigin = (url, dept) => origin(url, SITES[dept].host, `${dept}.localhost`);
export const churchOrigin = url => origin(url, CHURCH_HOST, 'localhost');

// 교회 사진첩에서 그 부서를 부서 주소로 보낼지. 설정 DEPT_SITES 에 부서 id 를 적어야 켜집니다 (예: "kids"). 처음에는 꺼져 있음
export const sendsToSite = (env, dept) =>
  !!SITES[dept] && String(env.DEPT_SITES || '').split(/[\s,]+/).includes(dept);
