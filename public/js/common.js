// 모든 화면이 함께 쓰는 도우미
const $ = sel => document.querySelector(sel);

function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'class') el.className = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const c of children.flat()) {
    if (c == null || c === false) continue;
    el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return el;
}

async function api(path, opts = {}) {
  const init = { credentials: 'same-origin', ...opts, headers: { ...(opts.headers || {}) } };
  if (opts.json !== undefined) {
    init.method = init.method || 'POST';
    init.body = JSON.stringify(opts.json);
    init.headers['content-type'] = 'application/json';
  }
  const res = await fetch(path, init);
  let data = null;
  try { data = await res.json(); } catch { data = null; }
  if (!res.ok) {
    const err = new Error((data && data.error) || `오류가 발생했습니다 (${res.status})`);
    err.status = res.status;
    err.data = data;
    throw err;
  }
  return data;
}

const img = (kind, id) => `/img/${kind}/${encodeURIComponent(id)}`;

// "사진 12장 · 동영상 2개"
function countText(list, sep = ' · ') {
  const v = list.filter(p => p.video).length;
  const n = list.length - v;
  return [n || !v ? `사진 ${n}장` : null, v ? `동영상 ${v}개` : null].filter(Boolean).join(sep);
}

// 앨범 화면의 사진 칸들. 누르면 크게 보고, 동영상(▶ 표시)은 재생됩니다
const photoButtons = photos => photos.map((p, i) =>
  h('button', { class: p.video ? 'video' : null, 'aria-label': p.video ? `${i + 1}번째 동영상 재생하기` : `${i + 1}번째 사진 크게 보기`, onclick: () => lightbox.open(photos, i) },
    h('img', { src: img('thumb', p.id), alt: '', loading: 'lazy' })));

// 저절로 넘어가는 슬라이드쇼에는 사진만 씁니다. 동영상뿐인 앨범이면 그 장면을 씁니다
const stillsOf = photos => (photos.some(p => !p.video) ? photos.filter(p => !p.video) : photos);

function fmtDate(d) {
  if (!d) return '';
  const [y, m, day] = d.slice(0, 10).split('-');
  return `${y}년 ${Number(m)}월 ${Number(day)}일`;
}

function param(name) {
  return new URLSearchParams(location.search).get(name);
}

function albumCard(a) {
  return h('a', { class: 'album-card', href: `/album.html?id=${encodeURIComponent(a.id)}${a.shared ? '&shared=1' : ''}` },
    h('div', { class: 'thumb' },
      a.cover ? h('img', { src: img('thumb', a.cover), alt: '', loading: 'lazy' }) : h('div', { class: 'noimg' }, '📷')),
    h('div', { class: 'info' },
      h('div', { class: 'name' }, a.title),
      h('div', { class: 'count' }, `${a.count}장`)));
}

/* 머리말의 부서 메뉴 (넓은 화면에서만 보임). 첫 화면 정보로 한 번 만들고 잠시 기억해 둡니다. */
async function fillNav() {
  const nav = document.getElementById('nav');
  if (!nav) return;
  let depts = null;
  try { depts = JSON.parse(sessionStorage.getItem('depts-2') || 'null'); } catch { /* 저장 안 됨 */ }
  if (!depts) {
    try {
      depts = (await api('/api/home')).depts.map(d => ({ id: d.id, name: d.name }));
      try { sessionStorage.setItem('depts-2', JSON.stringify(depts)); } catch { /* 저장 안 됨 */ }
    } catch { return; }
  }
  const here = new URLSearchParams(location.search).get('id');
  nav.replaceChildren(h('a', { href: '/', class: location.pathname === '/' ? 'on' : null }, '홈'),
    ...depts.map(d => h('a', { href: `/dept.html?id=${encodeURIComponent(d.id)}`,
      class: location.pathname.startsWith('/dept') && here === d.id ? 'on' : null }, d.name)));
}
fillNav();

/* 크게 보기 (화면 가득, 큰 버튼, 손가락으로 밀어서 넘기기) */
const lightbox = (() => {
  let photos = [];
  let idx = 0;
  let root;
  let sx = null;
  const oops = h('p', { class: 'lb-oops', hidden: true }, '이 기기에서는 재생할 수 없는 동영상입니다. 다른 휴대폰이나 컴퓨터에서 열어 보세요.');
  const video = h('video', { controls: true, playsinline: true, preload: 'metadata', hidden: true });
  video.addEventListener('error', () => { if (video.hasAttribute('src')) { video.hidden = true; oops.hidden = false; } });

  // 넘기거나 닫으면 소리가 남지 않게 멈추고, 받던 것도 그만 받습니다
  function stopVideo() {
    oops.hidden = true;
    video.hidden = true;
    if (!video.hasAttribute('src')) return;
    video.pause();
    video.removeAttribute('src');
    video.load();
  }

  function build() {
    root = h('div', { class: 'lightbox', role: 'dialog', 'aria-modal': 'true', 'aria-label': '사진 크게 보기' },
      h('div', { class: 'lb-top' },
        h('span', { id: 'lb-count' }),
        h('button', { class: 'btn small close', onclick: close }, '닫기 ✕')),
      h('div', { class: 'lb-img' }, h('img', { id: 'lb-img', alt: '' }), video, oops),
      h('div', { class: 'lb-bottom' },
        h('button', { class: 'btn', onclick: () => go(-1) }, '◀ 이전'),
        h('button', { class: 'btn', onclick: () => go(1) }, '다음 ▶')));
    document.body.append(root);
    root.addEventListener('touchstart', e => { sx = e.target === video ? null : e.touches[0].clientX; }, { passive: true });
    root.addEventListener('touchend', e => {
      if (sx == null) return;   // 동영상 위에서는 재생 막대를 끄는 손짓
      const dx = e.changedTouches[0].clientX - sx;
      if (Math.abs(dx) > 50) go(dx < 0 ? 1 : -1);
    });
    document.addEventListener('keydown', e => {
      if (!root.classList.contains('open') || (e.target === video && e.key !== 'Escape')) return;
      if (e.key === 'ArrowLeft') go(-1);
      if (e.key === 'ArrowRight') go(1);
      if (e.key === 'Escape') close();
    });
  }

  function show() {
    const p = photos[idx];
    const pic = root.querySelector('#lb-img');
    stopVideo();
    pic.hidden = !!p.video;
    if (p.video) {
      pic.removeAttribute('src');
      video.poster = img('web', p.id);
      video.src = img('video', p.id);
      video.hidden = false;
      video.play().catch(() => { /* 저절로 재생이 막힌 기기: ▶ 를 누르면 됨 */ });
    } else pic.src = img('web', p.id);
    root.querySelector('#lb-count').textContent = `${idx + 1} / ${photos.length}`;
    const next = photos[(idx + 1) % photos.length];
    if (next) new Image().src = img('web', next.id);
  }
  function go(d) { idx = (idx + d + photos.length) % photos.length; show(); }
  function open(list, i) {
    if (!root) build();
    photos = list; idx = i;
    root.classList.add('open');
    document.body.style.overflow = 'hidden';
    show();
  }
  function close() {
    stopVideo();
    root.classList.remove('open');
    document.body.style.overflow = '';
  }
  return { open, close };
})();

// 홈 화면 설치와 "공유 → 사진첩" 을 위한 서비스 워커
if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('/sw.js').catch(() => {});
}
