// 관리 화면 (목사님 전용): 앨범(메인에 걸기/내리기), 열람 요청, 부서 공개 설정, 올리는 사람·관리자, 원본 백업
// 부서 담당도 같은 화면을 씁니다(교회 주소와 부서 주소 모두). BY_DEPT 일 때는 맡은 부서 앨범과 담당이 할 수 있는 것만 보입니다.
(async function () {
  const SITE = document.body.dataset.site || null;   // 부서 주소이면 부서 id
  const content = $('#content');
  let me, issue = null, manageUrls = [];
  try { const r = await api('/api/me'); me = r.user; issue = r.auth_issue; manageUrls = r.manage_urls || []; } catch { me = null; }
  const manages = (me && me.manages) || [];
  const mine = SITE ? manages.includes(SITE) : manages.length > 0;
  const BY_DEPT = !!SITE || (!!me && me.role !== 'admin');   // 부서 앨범만 다루는 화면
  if (!me || (me.role !== 'admin' && !mine)) {
    const why = me && SITE
      ? `${me.email} 은 이 앨범을 관리하는 담당으로 등록되어 있지 않습니다. 목사님께 등록을 부탁해 주세요.`
      : me
      ? `${me.email} 으로 로그인되어 있지만 관리자 명단에 없습니다. 관리자 명단에 추가하려면 사진첩 메인 관리자(목사님)에게 카톡이나 이메일(minsungseo@gmail.com)로 이메일 주소를 알려주세요.`
      : `로그인이 확인되지 않았습니다.${issue ? ` 이유: ${issue}` : ''}`;
    content.replaceChildren(h('div', { class: 'notice' },
      h('p', {}, SITE ? '부서 담당만 볼 수 있는 화면입니다.' : '관리자만 볼 수 있는 화면입니다.'),
      h('p', { class: 'error' }, why),
      h('a', { class: 'btn', href: '/login?next=' + encodeURIComponent('/admin') }, '이메일로 로그인하기')));
    return;
  }
  const { depts } = await api('/api/manage/depts');
  const SHARE_DEPT = 'church-events';   // 고른 사진이 함께 보이는 부서 (functions/_lib/util.js 와 같은 값)
  const churchUrl = document.body.dataset.church || '';   // 부서 주소에서 교회 사진첩을 열 때 앞에 붙임
  const targetsHere = BY_DEPT ? await api('/api/manage/share-targets') : null;   // 부서 주소: 넣을 수 있는 교회행사 앨범
  if (BY_DEPT && !depts.some(d => d.id === SHARE_DEPT)) depts.push(targetsHere.dept);
  const deptName = id => (depts.find(d => d.id === id) || {}).name || id;

  const STATUS = { pending: '부서 사진첩', approved: '부서 사진첩', rejected: '내림' };
  let featured = null;
  let hero = null;   // 따로 고른 대문 배너 사진
  const tabs = BY_DEPT ? [
    ['visible', '앨범', () => showAlbums('visible', '아직 올라온 앨범이 없습니다.')],
    ['rejected', '내린 앨범', () => showAlbums('rejected', '내린 앨범이 없습니다.')],
  ] : [
    ['visible', '앨범', () => showAlbums('visible', '아직 올라온 앨범이 없습니다.')],
    ['rejected', '내린 앨범', () => showAlbums('rejected', '내린 앨범이 없습니다.')],
    ['viewers', '열람 요청', showViewers],
    ['depts', '부서 공개 설정', showDepts],
    ['users', '올리는 사람·관리자', showUsers],
    ['backup', '원본 백업', showBackup],
  ];
  const tabBar = h('div', { class: 'tabs', role: 'tablist' });
  const body = h('div');
  const usageBox = h('div');
  content.replaceChildren(usageBox, tabBar, body);
  if (!BY_DEPT) showUsage();

  // 저장 공간: 무료 10GB 중 얼마나 썼는지, 8GB 넘으면 빨간 경고
  async function showUsage() {
    try {
      const u = await api('/api/manage/usage');
      const gb = n => (n / 1024 ** 3).toFixed(n < 1024 ** 3 ? 2 : 1);
      const pct = Math.min(100, (u.bytes / u.free_bytes) * 100);
      usageBox.replaceChildren(h('div', { class: 'panel' + (u.over_alert ? ' warn' : '') },
        h('div', { class: 'row', style: 'justify-content:space-between' },
          h('strong', {}, '사진 저장 공간'),
          h('span', {}, `${gb(u.bytes)}GB / 무료 ${Math.round(u.free_bytes / 1024 ** 3)}GB · 사진 ${u.photos.toLocaleString()}장`)),
        h('div', { class: 'progress', style: 'margin-top:0.5rem' },
          h('div', { style: `width:${pct}%;${u.over_alert ? 'background:var(--accent)' : ''}` })),
        u.over_alert ? h('p', { class: 'error' },
          `${Math.round(u.alert_bytes / 1024 ** 3)}GB를 넘었습니다. 10GB를 넘으면 1GB당 한 달 약 20원이 나옵니다. "원본 백업"으로 오래된 원본을 받아 두신 뒤 정리를 검토해 주세요.`) : null));
    } catch { usageBox.replaceChildren(); }
  }
  function select(key) {
    tabBar.replaceChildren(...tabs.map(([k, label]) =>
      h('button', { class: 'btn small', role: 'tab', 'aria-selected': String(k === key), onclick: () => select(k) }, label)));
    body.replaceChildren(h('div', { class: 'notice' }, '불러오는 중…'));
    tabs.find(t => t[0] === key)[2]().catch(err => body.replaceChildren(h('div', { class: 'error' }, err.message)));
  }
  select('visible');

  async function albumPanel(a) {
    const { photos, shared, share_target, guests } = await api(`/api/manage/albums/${a.id}`);
    a.share_target = share_target;   // 비었으면 따로 앨범으로
    photos.forEach(p => { p.shared = shared.includes(p.id); });
    a.photos = photos;   // 대문 배너 고르기 창에서도 씁니다
    const FLAG = { blurry: '흔들림', dark: '어두움', bright: '너무 밝음', duplicate: '비슷한 사진', eyes_closed: '눈 감음', error: '검사 실패' };
    const shown = () => photos.filter(p => !p.hidden).length;
    const summary = h('div', { class: 'meta' });
    const updateSummary = () => {
      const waiting = photos.filter(p => p.qc_status === 'pending').length;
      summary.textContent = waiting
        ? `자동 선별 중… (${waiting}장 남음). 몇 분 뒤 새로 고쳐 주세요.`
        : `사이트에 보일 사진 ${shown()}장 / 뺀 사진 ${photos.length - shown()}장. 사진을 누르면 넣고 뺄 수 있습니다. 사진을 끌어다 놓거나(휴대폰은 꾹 누른 뒤 끌기) ◀ ▶ 로 순서를 바꾸고, "★ 대표" 를 누른 사진이 앨범 표지가 됩니다(순서는 그대로). 고르지 않으면 첫 사진이 대표입니다. 자동으로 빠진 사진은 7일 뒤 지워집니다.`;
    };
    let coverPick = a.cover_pick || null;
    const thumbs = h('div', { class: 'thumbs' }, photos.map(p => {
      const label = h('div', { class: p.video ? 'qc is-video' : 'qc' });
      const pic = h('img', { src: img('thumb', p.id), alt: '', loading: 'lazy', draggable: 'false' });
      const t = h('div', { class: 't', 'data-id': p.id }, pic, label,
        BY_DEPT ? null : h('button', { class: 'del', title: '사진 지우기', onclick: async e => {
          e.stopPropagation();
          if (!confirm(`이 ${p.video ? '동영상' : '사진'}을 완전히 지울까요? 원본도 함께 지워집니다.`)) return;
          await api(`/api/manage/photos/${p.id}`, { method: 'DELETE' });
          photos.splice(photos.indexOf(p), 1);
          t.remove();
          updateSummary();
          paintShare();
          if (hero && hero.photo_id === p.id) loadHero();
        } }, '✕'));
      const paint = () => {
        t.classList.toggle('off', !!p.hidden);
        t.classList.toggle('cover', p.id === coverPick);
        t.classList.toggle('shared', p.shared);
        t.classList.toggle('hero-pick', !!hero && p.id === hero.photo_id);
        const why = (p.qc_flags || []).map(f => FLAG[f] || f).join(', ');
        let left = '';
        if (p.hidden && p.hidden_by === 'qc' && p.qc_done_at) {
          const days = 7 - Math.floor((Date.now() - Date.parse(p.qc_done_at.replace(' ', 'T') + 'Z')) / 86400000);
          left = ` · ${Math.max(days, 0)}일 뒤 삭제`;
        }
        label.textContent = p.hidden ? `${p.video ? '▶ 동영상 · ' : ''}빠짐${why ? ' · ' + why : ''}${left}` : p.video ? `▶ 동영상${p.shared ? ' · 교회행사에도 보임' : ''}` : (p.qc_status === 'pending' ? '검사 중' : p.shared ? '교회행사에도 보임' : '');
      };
      p.paint = paint;
      // 누르면 보이기/빼기 전환
      pic.addEventListener('click', async () => {
        const hidden = !p.hidden;
        await api(`/api/manage/photos/${p.id}/visibility`, { json: { hidden } });
        p.hidden = hidden ? 1 : 0;
        if (hidden) p.shared = false;   // 뺀 사진은 교회행사에서도 빠지고, 다시 넣어도 저절로 켜지지 않습니다
        paint();
        updateSummary();
        paintShare();
        if (hero && hero.photo_id === p.id) loadHero();
      });
      // 순서 바꾸기: ◀ 앞으로, ▶ 뒤로. "★ 대표" 는 순서를 건드리지 않고 대표 사진만 정합니다
      const mv = (label, title, to) => h('button', { class: 'mv', type: 'button', title, onclick: e => { e.stopPropagation(); move(p, to()); } }, label);
      t.append(h('div', { class: 'moves' },
        mv('◀', '앞으로', () => photos.indexOf(p) - 1),
        h('button', { class: 'mv star', type: 'button', title: '대표 사진으로 (한 번 더 누르면 취소)', onclick: e => { e.stopPropagation(); pickCover(p); } }, '★ 대표'),
        mv('▶', '뒤로', () => photos.indexOf(p) + 1)));
      p.el = t;
      paint();
      return t;
    }));
    // 교회 사진첩에도 보이기: 고른 사진만 교회행사에도 나옵니다 (교회행사가 아닌 모든 부서의 앨범에 보이는 칸)
    const church = deptName(SHARE_DEPT);
    const shareBox = h('div', { class: 'share-box' });
    function paintShare() {
      const n = photos.filter(p => p.shared).length;
      shareBox.hidden = a.status === 'rejected' || a.dept_id === SHARE_DEPT;
      if (shareBox.hidden) return shareBox.replaceChildren();
      const dept = deptName(a.dept_id), open = deptPublic(a.dept_id);   // 전체 공개 부서면 이미 누구나 보는 사진
      const into = a.share_target && ((BY_DEPT ? targetsHere.albums : albumsNow).find(x => x.id === a.share_target) || { title: '다른 앨범' });
      shareBox.replaceChildren(...[
        h('h4', {}, `교회 사진첩(${church})에도 보이기 `, h('span', { class: `badge ${n ? 'pending' : ''}` }, n ? `켜짐 · ${n}장` : '꺼짐')),
        n ? h('p', {}, into ? ['교회행사 앨범 ', h('strong', {}, into.title), ' 안에 넣어 보이는 중'] : `${church}에 따로 앨범으로 보이는 중`) : null,
        h('p', { class: 'meta' }, open
          ? (n ? `이 ${n}장은 ${dept}와 ${church} 두 곳에 보입니다. 나중에 ${dept}를 잠가도 ${church}에는 계속 보이니, 그때는 여기서도 꺼 주세요.`
            : `${dept} 사진은 이미 누구나 볼 수 있습니다. 사진을 골라 켜면 ${church}에도 함께 보입니다.`)
          : n
          ? `이 ${n}장은 로그인하지 않은 사람도 누구나 볼 수 있습니다. 나머지 사진은 ${dept}에서 허락받은 분만 봅니다.`
          : `지금은 ${dept}에서 허락받은 분만 봅니다. 사진을 골라 켜면, 고른 사진만 로그인하지 않은 사람도 누구나 볼 수 있게 됩니다.`),
        h('div', { class: 'row' },
          h('button', { class: 'btn small', onclick: () => openSharePicker(a, photos, saveShare) }, n ? '사진·방법 바꾸기' : '보일 사진 고르기'),
          n ? h('a', { class: 'btn secondary small', href: `${churchUrl}/album.html?id=${into ? a.share_target : `${a.id}&shared=1`}`, target: '_blank' }, `${church}에서 보기`) : null,
          n ? h('button', { class: 'btn danger small', onclick: () => saveShare([], null) }, '모두 끄기') : null),
      ].filter(Boolean));
      repaintGuests();
    }
    async function saveShare(ids, target) {
      try {
        const r = await api(`/api/manage/albums/${a.id}/share`, { json: { ids, target } });
        photos.forEach(p => { p.shared = r.shared.includes(p.id); p.paint(); });
        a.share_target = r.share_target;
        paintShare();
        return true;
      } catch (err) { alert(err.message); return false; }
    }

    // 교회행사 앨범 쪽: 이 안에 넣어 보이는 다른 부서 사진 (여기서는 지우거나 뺄 수 없고, 원래 앨범에서 바꿉니다)
    const guestBox = h('div', { class: 'share-box', hidden: true });
    a.guests = guests;
    a.paintGuests = () => {
      guestBox.hidden = !a.guests.length;
      guestBox.replaceChildren(...a.guests.map(g => h('div', { class: 'row' },
        h('span', {}, h('strong', {}, `${deptName(g.dept_id)} 사진 ${g.count}장`), `이 이 앨범 안에 함께 보입니다 (${g.title})`),
        h('a', { class: 'btn secondary small', href: `#album-${g.id}` }, `${deptName(g.dept_id)} 앨범으로 가기`))),
        h('p', { class: 'meta' }, '표지와 메인 슬라이드쇼, 원본 받기에는 들어가지 않습니다. 빼거나 바꾸려면 원래 앨범에서 하세요.'));
    };
    a.paintGuests();
    paintShare();
    async function pickCover(p) {
      const next = coverPick === p.id ? null : p.id;
      try {
        await api(`/api/manage/albums/${a.id}/cover`, { json: { photo_id: next } });
        coverPick = next;
        a.cover_pick = next;
        photos.forEach(x => x.el.classList.toggle('cover', x.id === coverPick));
      } catch (err) { alert(err.message); }
    }
    async function saveOrder() {
      try {
        await api(`/api/manage/albums/${a.id}/order`, { json: { ids: photos.map(x => x.id) } });
      } catch (err) { alert(err.message); }
    }
    async function move(p, to) {
      const from = photos.indexOf(p);
      if (to < 0 || to >= photos.length || to === from) return;
      photos.splice(from, 1);
      photos.splice(to, 0, p);
      thumbs.replaceChildren(...photos.map(x => x.el));
      await saveOrder();
    }
    // 끌어다 놓아서 순서 바꾸기
    enableDrag(thumbs, () => {
      const order = [...thumbs.children].map(el => photos.find(x => x.el === el)).filter(Boolean);
      if (order.length !== photos.length || order.every((x, i) => x === photos[i])) return;
      photos.splice(0, photos.length, ...order);
      saveOrder();
    });
    updateSummary();
    const act = async (path, opts, confirmMsg) => {
      const g = a.guests.reduce((n, x) => n + x.count, 0);
      if (confirmMsg && !confirm(confirmMsg + (g ? `\n\n이 안에 함께 보이던 다른 부서 사진 ${g}장도 교회행사에서 빠집니다. 그 사진은 원래 앨범에 그대로 남습니다.` : ''))) return;
      await api(`/api/manage/albums/${a.id}${path}`, opts);
      if (g || a.share_target) return select('visible');
      panel.remove();
      if (!BY_DEPT) loadHero();
    };
    const panel = h('div', { class: 'panel', id: `album-${a.id}` },
      h('h3', {}, a.title, ' ', h('span', { class: `badge ${a.status}` }, STATUS[a.status]),
        featured && featured.album.id === a.id ? h('span', { class: 'badge approved', style: 'margin-left:0.3rem' }, '★ 지금 메인') : null),
      h('div', { class: 'meta' }, [deptName(a.dept_id), a.event_date && fmtDate(a.event_date), countText(photos), `올린 사람 ${a.created_by}`].filter(Boolean).join(' · ')),
      summary,
      thumbs,
      shareBox,
      guestBox,
      h('div', { class: 'row' },
        h('button', { class: 'btn secondary small', onclick: () => lightbox.open(photos.filter(p => !p.hidden), 0) }, '크게 보기'),
        !BY_DEPT && a.status !== 'rejected' && !(featured && featured.album.id === a.id) && deptPublic(a.dept_id)
          ? h('button', { class: 'btn ok', onclick: async () => {
              try { await api(`/api/manage/albums/${a.id}/feature`, { method: 'POST' }); select('visible'); }
              catch (err) { alert(err.message); }
            } }, '★ 메인에 걸기') : null,
        a.status === 'rejected' ? h('button', { class: 'btn ok', onclick: () => act('/restore', { method: 'POST' }) }, '다시 올리기') : null,
        a.status !== 'rejected' ? h('a', { class: 'btn secondary small', href: `/album.html?id=${a.id}`, target: '_blank' }, '사이트에서 보기') : null,
        h('button', { class: 'btn secondary small', onclick: async () => {
          const title = prompt('앨범 이름', a.title);
          if (title == null) return;
          const date = prompt('행사 날짜 (예: 2026-11-15). 앨범 이름 앞의 날짜도 같이 바뀝니다', a.event_date || '');
          if (date == null) return;
          await api(`/api/manage/albums/${a.id}`, { method: 'PATCH', json: { title, event_date: date } });
          select(a.status === 'rejected' ? 'rejected' : 'visible');
        } }, '이름·날짜 고치기'),
        h('button', { class: 'btn secondary small', onclick: e => downloadZip(e.target, `${deptName(a.dept_id)}_${a.title}`,
          photos.map(p => ({ url: img('orig', p.id), path: p.orig_name || `${p.id}.jpg` }))) }, '원본 모두 받기'),
        a.status !== 'rejected' ? h('button', { class: 'btn danger small', onclick: () => act('/reject', { method: 'POST' }, '사이트에서 내릴까요? 사진은 지워지지 않고 "내린 앨범"에 남습니다.') }, '사이트에서 내리기') : null,
        BY_DEPT ? null : h('button', { class: 'btn danger small', onclick: () => act('', { method: 'DELETE' }, '앨범과 원본 사진을 모두 지울까요? 되돌릴 수 없습니다.') }, '완전히 지우기')));
    return panel;
  }

  // 공유를 바꾸면 화면에 있는 교회행사 앨범들의 "함께 보입니다" 칸도 다시 그립니다
  function repaintGuests() {
    for (const t of albumsNow) {
      if (!t.paintGuests || t.dept_id !== SHARE_DEPT) continue;
      const loaded = albumsNow.filter(x => x.photos);
      const now = loaded.filter(x => x.share_target === t.id)
        .map(x => ({ id: x.id, title: x.title, dept_id: x.dept_id, count: x.photos.filter(p => p.shared).length })).filter(g => g.count);
      t.guests = [...t.guests.filter(g => !loaded.some(x => x.id === g.id)), ...now];
      t.paintGuests();
    }
  }

  function deptPublic(id) { return (depts.find(d => d.id === id) || {}).access === 'public'; }

  // 대문 배너: 첫 화면 맨 위 넓은 사진. 앨범 대표 사진과 따로 한 장을 골라 걸어 둡니다.
  const heroPanel = h('div', { class: 'panel' });
  let albumsNow = [];   // 지금 화면에 불러온 앨범들
  function setHero(next) {
    hero = next;
    document.querySelectorAll('.thumbs .t').forEach(t => t.classList.toggle('hero-pick', !!hero && t.dataset.id === hero.photo_id));
    heroPanel.replaceChildren(...[
      h('h3', {}, '대문 배너 사진'),
      hero ? h('img', { class: 'hero-preview', src: img('web', hero.photo_id), alt: '지금 고른 대문 배너 사진' }) : null,
      hero ? h('p', {}, h('strong', {}, `${hero.dept_name} · ${hero.album_title}`)) : null,
      hero && !hero.showing ? h('p', { class: 'error' }, '이 사진은 지금 사이트에 보이지 않는 사진이라, 대문 배너에는 메인 앨범의 대표 사진이 대신 나옵니다.') : null,
      h('p', { class: 'meta' }, hero
        ? '직접 고르신 사진입니다. 메인 앨범이 바뀌어도 그대로 있습니다.'
        : '따로 고른 사진이 없어 메인 앨범의 대표 사진이 나옵니다. 사진 한 장을 고르면 그 사진이 계속 걸립니다.'),
      h('div', { class: 'row' },
        h('button', { class: 'btn', onclick: openHeroPicker }, hero ? '다른 사진으로 바꾸기' : '대문 배너 사진 고르기'),
        hero ? h('button', { class: 'btn secondary small', onclick: () => pickHero(null) }, '고른 사진 취소하기') : null),
    ].filter(Boolean));
  }
  async function loadHero() {
    try { setHero((await api('/api/manage/hero')).hero); } catch { /* 다음에 다시 */ }
  }
  async function pickHero(photoId) {
    try { setHero((await api('/api/manage/hero', { json: { photo_id: photoId } })).hero); return true; }
    catch (err) { alert(err.message); return false; }
  }
  // 고르기 창: 전체 공개 부서의 보이는 사진만 앨범별로 보여 주고, 누른 한 장을 대문 배너로 겁니다
  function openHeroPicker() {
    const groups = albumsNow.filter(a => a.status !== 'rejected' && deptPublic(a.dept_id))
      .map(a => [a, (a.photos || []).filter(p => !p.hidden && !p.video && p.qc_status === 'done')])
      .filter(([, list]) => list.length);
    const close = () => dialog.close();
    const choose = async id => { if (await pickHero(id)) { close(); heroPanel.scrollIntoView({ block: 'center' }); } };
    const dialog = h('dialog', { class: 'picker', 'aria-label': '대문 배너 사진 고르기', onclose: () => {
      dialog.remove();
      document.body.style.overflow = '';
    } },
      h('div', { class: 'picker-head' },
        h('strong', {}, '걸고 싶은 사진을 누르세요'),
        h('button', { class: 'btn secondary small', type: 'button', onclick: close }, '닫기')),
      h('p', { class: 'meta' }, '옆으로 넓은 사진이 잘 어울립니다. 누구나 보는 자리라 전체 공개 부서의 사진만 나옵니다.'),
      groups.length ? groups.map(([a, list]) => [
        h('h3', {}, `${deptName(a.dept_id)} · ${a.title}`),
        h('div', { class: 'picker-grid' }, list.map((p, i) => h('button', {
          type: 'button', class: hero && hero.photo_id === p.id ? 'on' : null,
          'aria-label': `${a.title} ${i + 1}번째 사진`, onclick: () => choose(p.id),
        }, h('img', { src: img('thumb', p.id), alt: '', loading: 'lazy' })))),
      ]).flat() : h('p', {}, '고를 수 있는 사진이 아직 없습니다.'));
    document.body.append(dialog);
    document.body.style.overflow = 'hidden';
    dialog.showModal();
  }

  // 교회행사에도 보일 사진과 방법을 고르는 창. 아래 단추를 누르고 확인해야 켜집니다
  function openSharePicker(a, photos, save) {
    const church = deptName(SHARE_DEPT), open = deptPublic(a.dept_id);
    const list = photos.filter(p => !p.hidden && p.qc_status === 'done');
    const picked = new Set(list.filter(p => p.shared).map(p => p.id));
    // 방법: 'own' 따로 앨범으로 / 'into' 교회행사 앨범 안에. 처음에는 아무것도 골라 두지 않습니다
    let way = picked.size ? (a.share_target ? 'into' : 'own') : '';
    const day = x => x.event_date || x.created_at.slice(0, 10);
    const targets = (BY_DEPT ? [...targetsHere.albums] : albumsNow.filter(x => x.dept_id === SHARE_DEPT && x.status !== 'rejected')).sort((x, y) => (day(x) < day(y) ? 1 : -1));
    const same = targets.filter(x => day(x) === day(a));
    const into = h('select', { 'aria-label': `넣을 ${church} 앨범`, onchange: () => { way = 'into'; paint(); } },
      h('option', { value: '' }, '앨범을 고르세요'),
      targets.map(x => h('option', { value: x.id }, `${x.title}${same.includes(x) ? ' (같은 날 행사)' : ''}`)));
    into.value = a.share_target || '';
    const radio = (value, title, text, ...more) => {
      const input = h('input', { type: 'radio', name: 'share-way', value, onchange: () => { way = value; paint(); } });
      return h('div', { class: 'way' }, h('label', {}, input, h('span', {}, h('strong', {}, title), h('br'), text)), ...more);
    };
    const ways = h('div', { class: 'ways' },
      radio('own', `${church}에 따로 앨범으로`, `${deptName(a.dept_id)}만의 행사일 때. 고른 사진만 담긴 앨범이 하나 더 보입니다.`),
      radio('into', `${church} 앨범 안에 넣어 보이기`, '어른들과 같이 한 행사일 때. 이미 있는 앨범의 사진 뒤에 함께 보입니다.', into,
        same.length ? h('p', { class: 'meta' }, `같은 날 행사가 있습니다: ${same.map(x => x.title).join(', ')}`) : null));
    const target = () => (way === 'into' ? into.value : null);
    const done = h('button', { class: 'btn ok', type: 'button', onclick: async () => {
      const where = way === 'into' ? `${church} 앨범 "${into.selectedOptions[0].textContent}" 안에 넣어` : `${church}에 따로 앨범으로`;
      if (picked.size && !confirm(open ? `고른 ${picked.size}장을 ${where} 보이게 할까요?` : `고른 ${picked.size}장은 로그인하지 않은 사람도, 인터넷에서 누구나 볼 수 있게 됩니다.\n아이들 얼굴이 나온 사진이면 보여도 괜찮은지 한 번 더 확인해 주세요.\n\n${where} 보이게 할까요?`)) return;
      if (await save([...picked], target())) dialog.close();
    } });
    const cells = list.map((p, i) => h('button', { type: 'button', class: p.video ? 'video' : null, 'aria-label': `${i + 1}번째 ${p.video ? '동영상' : '사진'}`, onclick: () => {
      if (!picked.delete(p.id)) picked.add(p.id);
      paint();
    } }, h('img', { src: img('thumb', p.id), alt: '', loading: 'lazy' })));
    const paint = () => {
      ways.querySelectorAll('input').forEach(r => { r.checked = r.value === way; });
      cells.forEach((c, i) => { c.classList.toggle('on', picked.has(list[i].id)); c.setAttribute('aria-pressed', String(picked.has(list[i].id))); });
      const need = !picked.size ? '' : !way ? '보이는 방법을 골라 주세요' : way === 'into' && !into.value ? `넣을 ${church} 앨범을 골라 주세요` : '';
      done.disabled = !!need || (!picked.size && !photos.some(p => p.shared));
      done.textContent = need || (picked.size ? `고른 ${picked.size}장을 ${church}에도 보이기` : done.disabled ? '보일 사진을 골라 주세요' : `${church}에 아무 사진도 안 보이기`);
    };
    const all = on => { picked.clear(); if (on) list.forEach(p => picked.add(p.id)); paint(); };
    const dialog = h('dialog', { class: 'picker share-picker', 'aria-label': '교회 사진첩에도 보일 사진 고르기', onclose: () => {
      dialog.remove();
      document.body.style.overflow = '';
    } },
      h('div', { class: 'picker-head' },
        h('strong', {}, `${church}에도 보이기`),
        h('button', { class: 'btn secondary small', type: 'button', onclick: () => dialog.close() }, '그만두기')),
      open ? h('p', {}, `${deptName(a.dept_id)} 사진은 이미 누구나 볼 수 있습니다. 고른 사진이 ${church}에도 함께 보입니다.`)
        : h('p', { class: 'error' }, '여기서 고른 사진은 로그인하지 않은 사람도 누구나 볼 수 있습니다.'),
      h('p', { class: 'meta' }, `${deptName(a.dept_id)} · ${a.title}`),
      h('h3', {}, '1. 어떻게 보일까요?'), ways,
      h('h3', {}, '2. 보일 사진을 누르세요'),
      h('div', { class: 'row' },
        h('button', { class: 'btn secondary small', type: 'button', onclick: () => all(true) }, `모두 고르기 (${list.length}장)`),
        h('button', { class: 'btn secondary small', type: 'button', onclick: () => all(false) }, '모두 풀기')),
      list.length ? h('div', { class: 'picker-grid' }, cells) : h('p', {}, '고를 수 있는 사진이 아직 없습니다. 자동 선별이 끝난 사진만 나옵니다.'),
      h('div', { class: 'picker-foot' }, done));
    paint();
    document.body.append(dialog);
    document.body.style.overflow = 'hidden';
    dialog.showModal();
  }

  function featuredBox() {
    if (!featured) return h('div', { class: 'panel' }, h('h3', {}, '메인 슬라이드쇼'), h('p', {}, '아직 걸린 앨범이 없습니다. 전체 공개 부서에 앨범이 올라오면 자동으로 걸립니다.'));
    const until = new Date(featured.until);
    const left = until > new Date();
    return h('div', { class: 'panel' },
      h('h3', {}, '★ 지금 메인 슬라이드쇼'),
      h('p', {}, h('strong', {}, `${deptName(featured.album.dept_id)} · ${featured.album.title}`)),
      h('p', { class: 'meta' }, `${featured.chosen_by === 'auto' ? '가장 최근 앨범이라 자동으로' : '목사님이 직접'} 걸렸습니다. `,
        left ? `${new Date(until - 1).toLocaleDateString('ko-KR', { month: 'long', day: 'numeric', weekday: 'short', timeZone: 'Asia/Seoul' })} 밤 자정까지 걸려 있고, 그때 한 주 동안 올라온 가장 최근 앨범으로 바뀝니다.`
             : ''),
      h('p', { class: 'meta' }, '지금 바꾸시려면 아래 앨범에서 "★ 메인에 걸기"를 누르세요. 그 앨범이 다음 주일 밤 자정까지 걸립니다. 유초등부·중고등부 앨범은 전체 공개여도 저절로 걸리지 않고, 직접 거실 때만 걸립니다.'),
      featured.chosen_by !== 'auto' ? h('button', { class: 'btn secondary small', onclick: async () => {
        if (!confirm('직접 고른 것을 취소하고, 가장 최근 앨범이 자동으로 걸리게 할까요?')) return;
        await api('/api/manage/featured/auto', { method: 'POST' });
        select('visible');
      } }, '자동 선택으로 되돌리기') : null);
  }

  // 첫 화면 오른쪽 찬양 영상 (유튜브 주소)
  async function musicBox() {
    const { youtube } = await api('/api/manage/youtube').catch(() => ({ youtube: null }));
    const input = h('input', { type: 'url', placeholder: '유튜브 주소 붙여 넣기 (예: https://youtu.be/...)', value: youtube ? `https://youtu.be/${youtube}` : '', style: 'flex:1;min-width:14rem;width:auto' });
    const msg = h('p', { class: 'meta' }, youtube ? '지금 첫 화면 오른쪽 부서 목록 아래에 이 영상이 나옵니다.' : '아직 넣은 영상이 없습니다.');
    const save = async url => {
      try {
        const r = await api('/api/manage/youtube', { json: { url } });
        input.value = r.youtube ? `https://youtu.be/${r.youtube}` : '';
        msg.textContent = r.youtube ? '저장했습니다. 첫 화면 오른쪽 부서 목록 아래에 이 영상이 나옵니다.' : '영상을 뺐습니다.';
      } catch (err) { msg.textContent = err.message; }
    };
    return h('div', { class: 'panel' },
      h('h3', {}, '♪ 첫 화면 찬양 영상'),
      h('p', { class: 'meta' }, '유튜브에서 영상의 "공유 → 복사"를 누른 뒤 아래 칸에 붙여 넣고 저장하세요. 방문자가 누를 때만 재생됩니다. 공식 채널 영상을 쓰세요.'),
      h('div', { class: 'row' }, input,
        h('button', { class: 'btn small', onclick: () => save(input.value) }, '저장'),
        h('button', { class: 'btn secondary small', onclick: () => { if (confirm('첫 화면에서 영상을 뺄까요?')) save(''); } }, '빼기')),
      msg);
  }

  async function showAlbums(status, empty) {
    if (!BY_DEPT) featured = (await api('/api/manage/featured')).featured;
    let { albums } = await api(`/api/manage/albums?status=${status}`);
    if (BY_DEPT && !SITE) albums = albums.filter(a => manages.includes(a.dept_id));   // 다른 부서에 올린 자기 앨범은 여기서 못 고칩니다
    albumsNow = albums;
    if (!BY_DEPT) await loadHero();
    const top = BY_DEPT ? [h('div', { class: 'row', style: 'margin-bottom:1rem' }, h('a', { class: 'btn ok', href: '/upload' }, '📷 새 앨범·사진 올리기'),
      manageUrls.map(u => h('a', { class: 'btn secondary', href: u }, '부서 사진첩에서 관리하기')))]
      : status === 'visible' ? [heroPanel, featuredBox(), await musicBox()] : [];
    if (!albums.length) return body.replaceChildren(...top, h('div', { class: 'notice' }, empty));
    body.replaceChildren(...top, ...await Promise.all(albums.map(a => albumPanel(a))));
  }

  async function showViewers() {
    const { viewers } = await api('/api/manage/viewers');
    const members = depts.filter(d => d.access === 'members');
    const call = async (path, payload) => { await api(`/api/manage/viewers${path}`, { json: payload }); showViewers(); };
    const row = (v, buttons) => h('div', { class: 'item' },
      h('div', {}, h('strong', {}, v.name || '(이름 없음)'), ` · ${v.dept_name}`, h('div', { class: 'meta' }, v.email)),
      h('div', { class: 'row' }, buttons));
    const requested = viewers.filter(v => v.status === 'requested');
    const approved = viewers.filter(v => v.status === 'approved');
    const email = h('input', { type: 'email', placeholder: 'example@gmail.com' });
    const name = h('input', { type: 'text', placeholder: '예: 김철수 학생 엄마' });
    const dept = h('select', {}, members.map(d => h('option', { value: d.id }, d.name)));
    const msg = h('div', { class: 'error' });
    const form = h('form', { class: 'form' },
      h('p', {}, '요청 없이 직접 허락할 수도 있습니다.'),
      h('label', {}, '부서', dept), h('label', {}, '이름', name), h('label', {}, '이메일', email), msg,
      h('button', { class: 'btn', type: 'submit' }, '허락하기'));
    form.addEventListener('submit', async e => {
      e.preventDefault();
      try { await call('', { dept_id: dept.value, email: email.value, name: name.value }); }
      catch (err) { msg.textContent = err.message; }
    });
    body.replaceChildren(
      h('p', { class: 'meta', style: 'margin-bottom:0.6rem' },
        `허락받은 사람만 보는 부서: ${members.map(d => d.name).join(', ') || '없음'} ("부서 공개 설정"에서 바꿀 수 있습니다)`),
      h('div', { class: 'panel list' }, h('h3', {}, `새 열람 요청 ${requested.length}건`),
        requested.length ? requested.map(v => row(v, [
          h('button', { class: 'btn ok small', onclick: () => call('', { dept_id: v.dept_id, email: v.email }) }, '허락'),
          h('button', { class: 'btn danger small', onclick: () => call('/remove', { dept_id: v.dept_id, email: v.email }) }, '거절'),
        ])) : h('p', {}, '새 요청이 없습니다.')),
      h('div', { class: 'panel list' }, h('h3', {}, `허락한 사람 ${approved.length}명`),
        approved.map(v => row(v, [
          h('button', { class: 'btn secondary small', onclick: () => {
            if (confirm(`${v.name || v.email} 님의 ${v.dept_name} 열람 허락을 취소할까요?`)) call('/remove', { dept_id: v.dept_id, email: v.email });
          } }, '허락 취소'),
        ]))),
      members.length ? form : '');
  }

  async function showUsers() {
    const { users } = await api('/api/manage/users');
    const { managers, mails } = await api('/api/manage/managers');
    const ROLE = { uploader: '올리는 사람', admin: '관리자' };
    const name = h('input', { type: 'text', placeholder: '예: 홍길동 (청년부)' });
    const email = h('input', { type: 'email', placeholder: 'example@gmail.com' });
    const role = h('select', {},
      h('option', { value: 'uploader' }, '올리는 사람 (사진 올리기만)'),
      h('option', { value: 'admin' }, '관리자 (관리 화면 모두 사용)'));
    const msg = h('div', { class: 'error' });
    const form = h('form', { class: 'form' },
      h('p', {}, '이메일을 등록하면 그분은 그 이메일로 받은 확인 번호로 로그인합니다. 관리자로 등록하면 이 관리 화면도 쓸 수 있습니다.'),
      h('label', {}, '이름', name), h('label', {}, '이메일', email), h('label', {}, '권한', role), msg,
      h('button', { class: 'btn', type: 'submit' }, '등록하기'));
    const save = async (u, r) => {
      await api('/api/manage/users', { json: { name: u.name, email: u.email, role: r } });
      showUsers();
    };
    form.addEventListener('submit', async e => {
      e.preventDefault();
      try { await save({ name: name.value, email: email.value }, role.value); }
      catch (err) { msg.textContent = err.message; }
    });
    const other = r => (r === 'admin' ? 'uploader' : 'admin');
    body.replaceChildren(
      h('div', { class: 'panel list' }, users.length ? users.map(u => h('div', { class: 'item' },
        h('div', {}, h('strong', {}, u.name || '(이름 없음)'), ' ',
          h('span', { class: `badge${u.role === 'admin' ? ' approved' : ''}` }, ROLE[u.role] || u.role),
          h('div', { class: 'meta' }, u.email)),
        u.email === me.email ? h('span', { class: 'meta' }, '나') : h('div', { class: 'row' },
          h('button', { class: 'btn secondary small', onclick: async () => {
            if (!confirm(`${u.email} 을(를) ${ROLE[other(u.role)]}(으)로 바꿀까요?`)) return;
            try { await save(u, other(u.role)); } catch (err) { alert(err.message); }
          } }, `${ROLE[other(u.role)]}(으)로 바꾸기`),
          h('button', { class: 'btn danger small', onclick: async () => {
            if (!confirm(`${u.email} 의 권한을 모두 없앨까요?${managers.some(m => m.email === u.email) ? '\n부서 담당도 함께 없어집니다.' : ''}`)) return;
            try { await api(`/api/manage/users/${encodeURIComponent(u.email)}`, { method: 'DELETE' }); showUsers(); }
            catch (err) { alert(err.message); }
          } }, '권한 없애기')))) : h('p', {}, '등록된 사람이 없습니다.')),
      form, managerBox(managers, mails));
  }

  // 부서 담당: 맡은 부서의 앨범만 올리고 고칠 수 있는 사람
  function managerBox(managers, mails) {
    const name = h('input', { type: 'text', placeholder: '예: 유초등부 담당' });
    const email = h('input', { type: 'email' });
    // 부서를 고르면 정해 둔 부서 메일이 채워집니다 (메일 이름과 부서가 달라 헷갈리기 쉬움: youth@ 는 중고등부)
    const fillMail = () => { if (!email.value || Object.values(mails).includes(email.value)) email.value = mails[dept.value] || ''; };
    const dept = h('select', { onchange: fillMail }, h('option', { value: '' }, '부서를 고르세요'),
      depts.filter(d => mails[d.id]).map(d => h('option', { value: d.id }, d.name)));
    const msg = h('div', { class: 'error' });
    const form = h('form', { class: 'form' },
      h('p', {}, '맡은 부서의 앨범만 관리하는 분입니다. 사진 올리기, 이름·날짜·순서·대표 사진, 사진 빼기와 넣기, 앨범 내리기와 다시 올리기, 교회행사에도 보이기를 할 수 있습니다.'),
      h('p', { class: 'meta' }, '다른 부서, 공개 설정, 메인 슬라이드쇼와 대문 배너, 완전히 지우기는 할 수 없습니다.'),
      h('label', {}, '부서', dept), h('label', {}, '이름', name), h('label', {}, '이메일', email), msg,
      h('button', { class: 'btn', type: 'submit' }, '부서 담당으로 등록하기'));
    form.addEventListener('submit', async e => {
      e.preventDefault();
      try { await api('/api/manage/managers', { json: { dept_id: dept.value, name: name.value, email: email.value } }); showUsers(); }
      catch (err) { msg.textContent = err.message; }
    });
    return h('div', { id: 'managers' }, h('h2', {}, '부서 담당'),
      h('div', { class: 'panel list' }, managers.length ? managers.map(m => h('div', { class: 'item' },
        h('div', {}, h('strong', {}, m.name || '(이름 없음)'), ' ', h('span', { class: 'badge approved' }, `${m.dept_name} 담당`), h('div', { class: 'meta' }, m.email)),
        h('button', { class: 'btn danger small', onclick: async () => {
          if (!confirm(`${m.email} 의 ${m.dept_name} 담당을 없앨까요?`)) return;
          try { await api('/api/manage/managers/remove', { json: { dept_id: m.dept_id, email: m.email } }); showUsers(); }
          catch (err) { alert(err.message); }
        } }, '담당 없애기'))) : h('p', {}, '등록된 부서 담당이 없습니다.')),
      form);
  }

  async function showDepts() {
    const { depts: list } = await api('/api/manage/depts');
    depts.splice(0, depts.length, ...list);
    const LABEL = { public: '전체 공개', password: '🔒 비밀번호', members: '🔒 허락받은 사람만' };
    const setAccess = async (d, access) => {
      let password;
      if (access === 'password') {
        password = prompt(`${d.name} 비밀번호를 정해 주세요 (4자 이상)`);
        if (!password) return;
      }
      try { await api(`/api/manage/depts/${d.id}/access`, { json: { access, password } }); showDepts(); }
      catch (err) { alert(err.message); }
    };
    body.replaceChildren(h('div', { class: 'panel list' },
      h('p', {}, '전체 공개가 아닌 부서의 사진은 첫 화면에 나오지 않습니다. "허락받은 사람만"은 이메일로 로그인해 열람 요청을 보낸 분 중 목사님이 허락한 분만 볼 수 있습니다.'),
      list.map(d => h('div', { class: 'item' },
        h('div', {}, h('strong', {}, d.name), ' ', LABEL[d.access]),
        h('div', { class: 'row' },
          d.access !== 'public' ? h('button', { class: 'btn secondary small', onclick: () => setAccess(d, 'public') }, '전체 공개로') : null,
          h('button', { class: 'btn secondary small', onclick: () => setAccess(d, 'password') }, d.access === 'password' ? '비밀번호 바꾸기' : '비밀번호로'),
          d.access !== 'members' ? h('button', { class: 'btn secondary small', onclick: () => setAccess(d, 'members') }, '허락받은 사람만') : null)))));
  }

  async function showBackup() {
    const thisYear = new Date().getFullYear();
    const year = h('select', {}, Array.from({ length: 6 }, (_, i) => h('option', { value: thisYear - i }, `${thisYear - i}년`)));
    const out = h('div');
    const look = async () => {
      const { photos } = await api(`/api/manage/export?year=${year.value}`);
      if (!photos.length) return out.replaceChildren(h('p', {}, '그해 사진이 없습니다.'));
      const size = photos.reduce((s, p) => s + (p.orig_size || 0), 0);
      const gb = size / 1024 / 1024 / 1024;
      out.replaceChildren(
        h('p', {}, `사진 ${photos.length}장, 약 ${(size / 1024 / 1024).toFixed(0)}MB`),
        gb > 1.5 ? h('p', { class: 'error' }, '용량이 커서 한 번에 받으면 컴퓨터가 버거울 수 있습니다. "올라간 앨범"에서 앨범별로 받으시는 걸 권합니다.') : null,
        h('button', { class: 'btn', onclick: e => downloadZip(e.target, `경산목양교회_사진원본_${year.value}`,
          photos.map(p => ({ url: img('orig', p.id), path: `${safe(p.dept_name)}/${safe(p.title)}/${safe(p.orig_name || p.id + '.jpg')}` }))) },
          '원본 한꺼번에 받기 (zip)'));
    };
    body.replaceChildren(h('div', { class: 'form' },
      h('p', {}, '해마다 원본을 컴퓨터나 구글 드라이브에 한 번씩 보관해 두시면 안전합니다. 받은 zip 파일을 구글 드라이브에 올려 두세요.'),
      h('label', {}, '연도', year), h('button', { class: 'btn secondary', onclick: look }, '사진 수 확인'), out));
  }
})();

const safe = s => String(s).trim().replace(/[\\/:*?"<>|]+/g, '_') || '_';

async function downloadZip(button, name, files) {
  if (!window.JSZip) return alert('압축 기능을 불러오지 못했습니다. 화면을 새로 고쳐 주세요.');
  const label = button.textContent;
  button.disabled = true;
  try {
    const zip = new JSZip();
    const used = new Set();
    for (let i = 0; i < files.length; i++) {
      button.textContent = `받는 중 ${i + 1}/${files.length}`;
      const res = await fetch(files[i].url, { credentials: 'same-origin' });
      if (!res.ok) throw new Error(`사진을 받지 못했습니다 (${res.status})`);
      let path = files[i].path;
      for (let n = 2; used.has(path); n++) path = files[i].path.replace(/(\.[^.]+)?$/, `_${n}$1`);
      used.add(path);
      zip.file(path, await res.blob(), { binary: true });
    }
    button.textContent = '파일 만드는 중…';
    const blob = await zip.generateAsync({ type: 'blob', compression: 'STORE' });
    const a = h('a', { href: URL.createObjectURL(blob), download: `${safe(name)}.zip` });
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 60_000);
  } catch (err) {
    alert(err.message);
  } finally {
    button.disabled = false;
    button.textContent = label;
  }
}

// 사진 칸을 끌어다 놓아 순서를 바꿉니다. 마우스는 조금 움직이면 바로, 휴대폰은 0.3초 꾹 누른 뒤 끕니다
// (그냥 밀면 화면이 넘어가도록). 끌기가 끝나면 onDrop() 을 부릅니다.
function enableDrag(grid, onDrop) {
  let drag = null;
  let suppressClick = false;
  const start = () => {
    if (!drag) return;
    drag.active = true;
    drag.el.classList.add('dragging');
    try { drag.el.setPointerCapture(drag.id); } catch { /* 무시 */ }
    if (navigator.vibrate) navigator.vibrate(15);
  };
  grid.addEventListener('pointerdown', e => {
    const el = e.target.closest('.t');
    if (!el || el.parentNode !== grid || e.target.closest('button') || e.button > 0) return;
    drag = { el, id: e.pointerId, x: e.clientX, y: e.clientY, active: false, touch: e.pointerType !== 'mouse' };
    if (drag.touch) drag.timer = setTimeout(start, 300);
  });
  grid.addEventListener('pointermove', e => {
    if (!drag || e.pointerId !== drag.id) return;
    const dist = Math.hypot(e.clientX - drag.x, e.clientY - drag.y);
    if (!drag.active) {
      if (drag.touch) { if (dist > 10) { clearTimeout(drag.timer); drag = null; } return; }
      if (dist < 8) return;
      start();
    }
    e.preventDefault();
    const over = document.elementFromPoint(e.clientX, e.clientY)?.closest('.t');
    if (!over || over === drag.el || over.parentNode !== grid) return;
    const r = over.getBoundingClientRect();
    grid.insertBefore(drag.el, e.clientX > r.left + r.width / 2 ? over.nextSibling : over);
  });
  // 휴대폰에서 끄는 동안 화면이 같이 움직이지 않게
  grid.addEventListener('touchmove', e => { if (drag && drag.active) e.preventDefault(); }, { passive: false });
  grid.addEventListener('contextmenu', e => { if (drag) e.preventDefault(); });
  const end = e => {
    if (!drag || e.pointerId !== drag.id) return;
    clearTimeout(drag.timer);
    const was = drag.active;
    drag.el.classList.remove('dragging');
    drag = null;
    if (was) { suppressClick = true; setTimeout(() => { suppressClick = false; }, 300); onDrop(); }
  };
  grid.addEventListener('pointerup', end);
  grid.addEventListener('pointercancel', end);
  // 끌기가 끝난 직후의 "누름"은 넣고 빼기로 치지 않음
  grid.addEventListener('click', e => { if (suppressClick) { e.stopPropagation(); e.preventDefault(); suppressClick = false; } }, true);
}
