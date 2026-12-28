// 부서 사진첩(유초등부, 중고등부, 청년부)이 함께 쓰는 화면: 첫 화면(슬라이드쇼, 해마다 나눈 앨범)과 앨범 화면
const plainTitle = a => a.title.replace(/^\d{8}_\s*/, '');   // 앨범 이름 앞의 날짜는 떼고, 날짜는 따로 적습니다
const albumDay = a => a.event_date || a.created_at.slice(0, 10);
const albumLink = a => `/album?id=${encodeURIComponent(a.id)}`;
const cover = a => h('img', { src: img('thumb', a.cover), alt: '', loading: 'lazy' });

if (document.body.dataset.page === 'home') home(); else album();

async function home() {
  const gate = $('#gate');
  let data;
  try { data = await api('/api/home'); }
  catch { return gate.replaceChildren(h('div', { class: 'notice' }, '사진첩을 불러오지 못했습니다. 잠시 후 다시 열어 주세요.')); }
  if (!data.unlocked) return data.dept.access === 'password' ? askPassword(data.dept, gate) : askMember(data.dept, gate);
  gate.replaceChildren();
  if (!data.albums.length) return gate.replaceChildren(h('div', { class: 'notice' }, '아직 올라온 사진이 없습니다. 곧 만나요!'));
  slideshow(data.featured);

  // 해마다 나누어, 새해부터. 앨범은 행사 날짜가 늦은 것부터 (서버가 보낸 차례)
  const years = {};
  for (const a of data.albums) (years[albumDay(a).slice(0, 4)] ||= []).push(a);
  const list = Object.keys(years).sort().reverse();
  $('#years').hidden = list.length < 2;
  $('#years').replaceChildren(...list.map(y => h('a', { href: `#y${y}` }, y)));
  $('#all').replaceChildren(...list.map(y => h('section', { class: 'year', id: `y${y}` },
    h('h2', {}, `${y}년`, h('span', {}, `앨범 ${years[y].length}개`)),
    h('div', { class: 'album-grid' }, years[y].map(a => h('a', { class: 'album-card', href: albumLink(a) },
      h('div', { class: 'thumb' }, cover(a)),
      h('div', { class: 'info' }, h('div', { class: 'name' }, plainTitle(a)),
        h('div', { class: 'day' }, `${fmtDate(albumDay(a)).slice(6)} · ${a.count}장`))))))));
}

function slideshow({ album: a, photos }) {
  let i = Math.max(0, photos.findIndex(p => p.id === a.cover));
  let timer = null;
  const back = h('img', { class: 'backdrop', alt: '' });
  const pic = h('img', { class: 'center', alt: `${plainTitle(a)} 사진` });
  const show = n => {
    i = (n + photos.length) % photos.length;
    pic.src = img('web', photos[i].id);
    back.src = img('thumb', photos[i].id);
    new Image().src = img('web', photos[(i + 1) % photos.length].id);
  };
  const turn = d => { show(i + d); clearInterval(timer); if (photos.length > 1) timer = setInterval(() => show(i + 1), 5000); };
  $('#show').replaceChildren(
    h('div', { class: 'k-photo' },
      h('button', { class: 'pic', 'aria-label': '사진 크게 보기', onclick: () => lightbox.open(photos, i) }, back, pic),
      photos.length > 1 ? h('button', { class: 'arrow prev', 'aria-label': '이전 사진', onclick: () => turn(-1) }, '‹') : null,
      photos.length > 1 ? h('button', { class: 'arrow next', 'aria-label': '다음 사진', onclick: () => turn(1) }, '›') : null),
    h('a', { class: 'k-caption', href: albumLink(a) }, h('strong', {}, plainTitle(a)), h('span', {}, `${fmtDate(albumDay(a))} · 사진 ${a.count}장 모두 보기`)));
  $('#show').hidden = false;
  turn(0);
}

async function album() {
  const id = param('id');
  if (!id) return location.replace('/');
  let data;
  try { data = await api(`/api/albums/${encodeURIComponent(id)}`); }
  catch (e) {
    if (e.status === 403) return location.replace('/');   // 잠긴 때: 첫 화면에서 로그인이나 비밀번호
    $('#title').textContent = '이 사진첩에 없는 앨범입니다';
    return $('#meta').replaceChildren('지워졌거나 내려진 앨범이거나, 다른 부서의 앨범입니다. ',
      h('a', { href: `${document.body.dataset.church}/` }, '교회 사진첩으로 가기'));
  }
  const { album: a, photos } = data;
  document.title = `${plainTitle(a)} | ${document.querySelector('.k-logo span').textContent}`;
  $('#title').textContent = plainTitle(a);
  $('#meta').textContent = `${fmtDate(albumDay(a))} · 사진 ${photos.length}장`;
  $('#grid').append(...photos.map((p, i) =>
    h('button', { 'aria-label': `${i + 1}번째 사진 크게 보기`, onclick: () => lightbox.open(photos, i) },
      h('img', { src: img('thumb', p.id), alt: '', loading: 'lazy' }))));
}

/* 부서가 잠겨 있을 때 */
function askForm(box, path, input, words, label, button) {
  const msg = h('div', { class: 'error', role: 'alert' });
  const form = h('form', { class: 'form' }, words, h('label', {}, label, input), msg, h('button', { class: 'btn', type: 'submit' }, button));
  form.addEventListener('submit', async e => {
    e.preventDefault();
    msg.textContent = '';
    try { await api(path, { json: { password: input.value, name: input.value } }); home(); }
    catch (err) { msg.textContent = err.message; }
  });
  box.replaceChildren(form);
}

function askPassword(dept, box) {
  askForm(box, `/api/depts/${dept.id}/unlock`, h('input', { type: 'password', autocomplete: 'current-password' }),
    h('p', {}, `비밀번호를 넣어야 사진을 볼 수 있습니다. 비밀번호는 ${document.body.dataset.ask} 물어보세요.`), '비밀번호', '사진 보기');
}

async function askMember(dept, box) {
  const intro = h('p', {}, `🔒 ${document.body.dataset.guard} 보호하려고, 목사님께 허락받은 분만 사진을 볼 수 있습니다.`);
  const { logged_in, request_status } = await api(`/api/depts/${dept.id}`);
  if (!logged_in) return box.replaceChildren(h('div', { class: 'form' }, intro,
    h('p', {}, '먼저 이메일로 로그인한 뒤 열람 요청을 보내 주세요. 이메일로 받은 확인 번호를 넣으면 로그인됩니다.'),
    h('a', { class: 'btn', href: '/login?next=%2F' }, '이메일로 로그인하기')));
  if (request_status === 'requested') return box.replaceChildren(h('div', { class: 'form' }, intro,
    h('p', { class: 'good' }, '열람 요청을 보냈습니다. 목사님이 허락하시면 이 화면에서 바로 볼 수 있습니다.')));
  askForm(box, `/api/depts/${dept.id}/request`, h('input', { type: 'text', maxlength: 40, placeholder: `예: ${document.body.dataset.example}` }),
    intro, '누구신지 적어 주세요', '열람 요청 보내기');
}
