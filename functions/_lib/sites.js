// 지금 쓰지 않아 감춘 부서 (목사님 결정 2026-12-31: 사진이 없는 부서는 보이지 않게).
// 메뉴, 첫 화면 목록, 올리기, 관리 화면, 올리기 열쇠 어디에서도 없는 부서로 다룹니다. 자료(depts 표)는 그대로 있습니다.
// 다시 쓰려면 이 목록에서 그 이름만 지우고 올리면 됩니다. 앨범이 있는 부서나 아래 SITES 의 부서, 교회행사는 넣지 않습니다.
export const HIDDEN_DEPTS = [
  'newcomers',   // 새가족
  'mens',        // 남전도회
  'anna',        // 안나회
  'womens1',     // 1여전도회
  'womens2',     // 2여전도회
];

// 부서만의 주소: 겉은 독립된 사이트, 속은 교회 사진첩과 같은 프로젝트·자료.
// 이름이나 소개 글을 바꾸려면 여기만 고치면 됩니다. 열쇠(kids, teens, youth)는 depts 표의 부서 id 입니다.
// 조심: 주소 youth.ksmych.org 는 중고등부(teens)이고, 부서 id youth 는 청년부(2030.ksmych.org)입니다. 메일 이름과 같은 짝입니다.
// guard·ask·example 은 부서를 잠갔을 때 나오는 안내 글, font 는 제목 글꼴(구글 글꼴 이름)
export const SITES = {
  kids: {
    host: 'kids.ksmych.org',
    name: '경산목양교회 유초등부',
    short: '유초등부',
    line: '예수님 안에서 무럭무럭 자라는 우리 아이들',
    color: '#fff6e3', font: 'Jua',
    guard: '아이들을', ask: '선생님께', example: '김철수 학생 엄마',
  },
  teens: {
    host: 'youth.ksmych.org',
    name: '경산목양교회 중고등부',
    short: '중고등부',
    line: '경산목양교회 중고등부',
    color: '#ffd60a', font: 'Do+Hyeon',
    guard: '학생들을', ask: '선생님께', example: '김철수 학생 엄마',
  },
  youth: {
    host: '2030.ksmych.org',
    name: '경산목양교회 청년부',
    short: '청년부',
    line: '경산목양교회 청년부',
    color: '#22323a', font: 'Gowun+Batang:wght@700',
    guard: '사진에 나온 분들을', ask: '부서 담당자에게', example: '청년부 김철수',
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

// 이 컴퓨터에서 시험할 때의 이름: 진짜 주소의 첫 마디 + .localhost (kids.localhost, youth.localhost = 중고등부, 2030.localhost = 청년부)
const localHost = s => `${s.host.split('.')[0]}.localhost`;

// 이 주소가 부서만의 주소이면 { dept, name, local, ... }, 아니면 null. visitor.kids.localhost 는 로그인 안 한 사람
export function siteOf(url) {
  const host = new URL(url).hostname;
  for (const [dept, s] of Object.entries(SITES)) {
    const local = localHost(s);
    if (host === s.host || host === local || host === `visitor.${local}`) return { dept, local, ...s };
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
export const siteOrigin = (url, dept) => origin(url, SITES[dept].host, localHost(SITES[dept]));
export const churchOrigin = url => origin(url, CHURCH_HOST, 'localhost');

// 교회 사진첩에서 그 부서를 부서 주소로 보낼지. 설정 DEPT_SITES 에 부서 id 를 적어야 켜집니다 (예: "kids teens youth". 메일 이름이 아니라 부서 id). 처음에는 꺼져 있음
export const sendsToSite = (env, dept) =>
  !!SITES[dept] && String(env.DEPT_SITES || '').split(/[\s,]+/).includes(dept);
