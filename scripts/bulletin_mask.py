"""주보 이름 칸 자동 가리기.

노션 교회사역_DB에서 '파일과 미디어'에 주보 그림(PNG·JPG)이 올라왔지만 '홈페이지용' 칸이 빈 주보를 찾아,
('홈페이지 공개' 체크는 더 이상 보지 않습니다. 목사님은 주보를 다 만든 뒤에 그림 파일로 올리므로
 그림이 올라온 주보는 완성본입니다.)
1면 왼쪽 아래 하늘색 테두리 칸(지난주 예물·새가족 소식) 안쪽을 통째로 안내 문구로 덮은 뒤
'홈페이지용' 칸에 넣습니다. 홈페이지는 '홈페이지용' 칸의 그림만 보여 줍니다.

칸 높이는 광고 분량에 따라 매주 달라지므로 위치를 정해 두지 않고 테두리를 찾아서 덮습니다.
테두리를 확실히 찾지 못하면 덮지 않고 '홈페이지 처리' 칸에 실패라고 적어 둡니다.

필요한 GitHub 비밀값: NOTION_TOKEN, NOTION_BULLETIN_DB
"""

import io
import json
import os
import sys
import urllib.request
import uuid

from PIL import Image, ImageDraw, ImageFont

NOTION = "https://api.notion.com/v1"
WEB = "홈페이지용"
STATUS = "홈페이지 처리"
SOURCES = ["파일과 미디어", "주보"]
IMAGE_EXT = (".png", ".jpg", ".jpeg")
MESSAGE = ["헌금자 명단과 새가족 소식은", "교회 주보를 참고해 주세요."]
FONTS = [
    "/usr/share/fonts/truetype/nanum/NanumGothicBold.ttf",
    "/usr/share/fonts/truetype/nanum/NanumGothic.ttf",
    "/usr/share/fonts/opentype/noto/NotoSansCJK-Bold.ttc",
    "/usr/share/fonts/opentype/unifont/unifont.otf",
]


class NotFound(Exception):
    pass


class NotReady(Exception):
    """아직 그림 파일(PNG·JPG)이 없음. 실패로 적지 않고 다음에 다시 봄."""


# ───────────── 그림: 테두리 찾아 덮기 ─────────────

def white(c):
    return min(c[:3]) > 232


# ★ 이름 칸(왼쪽 아래) 테두리 색. 2026년 주보는 하늘색(청록).
#   주보 틀 색이 바뀌면(예: 2027년 연두색) 새 주보 그림에서 테두리 색을 재어 여기에 추가하거나 바꾸면 됩니다.
#   GitHub 비밀값/변수 BORDER_COLORS="96B1B3,B0C4C5" 처럼 넣어도 됩니다(쉼표로 여러 색).
#   색이 맞지 않으면 테두리를 못 찾아 덮지 않고 '자동 가림 실패'로 멈춥니다(이름이 나가지 않음).
BORDER_COLORS = os.environ.get("BORDER_COLORS") or "96B1B3,B0C4C5"
BORDER_TOLERANCE = 30
_BORDER = [tuple(int(h[i:i + 2], 16) for i in (0, 2, 4)) for h in BORDER_COLORS.replace("#", "").split(",") if h.strip()]


def frame(c):
    r, g, b = c[:3]
    return any((r - R) ** 2 + (g - G) ** 2 + (b - B) ** 2 <= BORDER_TOLERANCE ** 2 for R, G, B in _BORDER)


def find_panel(im):
    """왼쪽 아래 하늘색 테두리 칸의 안쪽 사각형 (left, top, right, bottom)."""
    W, H = im.size
    px = im.load()
    if W < H or W < 800:
        raise NotFound("주보 한 면(가로로 긴 그림)이 아님")
    x0 = max(2, round(W * 0.025))

    # 1) 왼쪽 테두리 세로줄을 따라 내려가며, 흰 틈 바로 아래에서 시작하는 하늘색 칸을 찾음
    top = None
    for y in range(int(H * 0.3), int(H * 0.9)):
        if frame(px[x0, y]) and any(all(white(px[x0, y - j - k]) for k in range(3)) for j in (1, 2, 3)):
            top = y
            break
    if top is None:
        raise NotFound("왼쪽 아래 칸의 하늘색 테두리를 찾지 못함")
    bottom = top
    y = top
    while y < H - 1:
        if white(px[x0, y]) and white(px[x0, min(H - 1, y + 1)]) and white(px[x0, min(H - 1, y + 2)]):
            break
        bottom = y
        y += 1
    if not 0.15 * H < bottom - top < 0.7 * H:
        raise NotFound(f"칸 높이가 평소와 다름 ({bottom - top}px)")

    ym = (top + bottom) // 2
    # 2) 안쪽 왼쪽 끝
    x = x0
    while x < W * 0.12 and not white(px[x, ym]):
        x += 1
    il = x
    # 3) 바깥 오른쪽 테두리: 가운데에서 왼쪽으로 오며 처음 만나는 하늘색
    x = int(W * 0.52)
    while x > W * 0.35 and white(px[x, ym]):
        x -= 1
    for _ in range(4):  # 크기를 줄인 그림은 테두리 가장자리가 흐려 있으므로 몇 칸 더 들어가 봄
        if frame(px[x, ym]):
            break
        x -= 1
    if not frame(px[x, ym]):
        raise NotFound("칸 오른쪽 테두리를 찾지 못함")
    ro = x
    while x > W * 0.35 and not white(px[x, ym]):
        x -= 1
    ir = x
    # 4) 안쪽 위·아래 끝
    xs = il + 3
    y = top
    while y < ym and not white(px[xs, y]):
        y += 1
    it = y
    y = bottom
    while y > ym and not white(px[xs, y]):
        y -= 1
    ib = y

    # 5) 확인: 네 변이 모두 하늘색 테두리로 닫혀 있어야 함
    checks = [px[x0, top + (bottom - top) * k // 6] for k in range(1, 6)]
    checks += [px[ro, top + (bottom - top) * k // 6] for k in range(1, 6)]
    checks += [px[x0 + (ro - x0) * k // 6, top + 1] for k in range(1, 6)]
    checks += [px[x0 + (ro - x0) * k // 6, bottom - 1] for k in range(1, 6)]
    if sum(frame(c) for c in checks) < len(checks) - 2:
        raise NotFound("테두리가 닫힌 네모가 아님")
    if il > W * 0.06 or ir - il < W * 0.35 or ib - it < 0.12 * H:
        raise NotFound("칸 안쪽 크기가 평소와 다름")
    return il, it, ir, ib


def font(size):
    for path in FONTS:
        if os.path.exists(path):
            return ImageFont.truetype(path, size)
    raise RuntimeError("한글 글꼴이 없음 (fonts-nanum 설치 필요)")


def mask(im):
    im = im.convert("RGB")
    l, t, r, b = find_panel(im)
    d = ImageDraw.Draw(im)
    d.rectangle([l, t, r, b], fill=(255, 255, 255))
    f = font(max(18, round(im.size[0] * 0.018)))
    gap = round(f.size * 0.6)
    boxes = [d.textbbox((0, 0), s, font=f) for s in MESSAGE]
    total = sum(bb[3] - bb[1] for bb in boxes) + gap * (len(MESSAGE) - 1)
    y = (t + b) // 2 - total // 2
    for s, bb in zip(MESSAGE, boxes):
        w = bb[2] - bb[0]
        d.text(((l + r) // 2 - w // 2 - bb[0], y - bb[1]), s, font=f, fill=(51, 51, 51))
        y += bb[3] - bb[1] + gap
    return im


# ───────────── 노션 ─────────────

def notion(path, body=None, method=None, raw=None, ctype="application/json"):
    data = raw if raw is not None else (json.dumps(body).encode() if body is not None else None)
    req = urllib.request.Request(NOTION + path, data=data, method=method or ("POST" if data else "GET"))
    req.add_header("Authorization", "Bearer " + os.environ["NOTION_TOKEN"])
    req.add_header("Notion-Version", "2022-06-28")
    if data is not None:
        req.add_header("Content-Type", ctype)
    try:
        with urllib.request.urlopen(req, timeout=60) as res:
            return json.load(res)
    except urllib.error.HTTPError as e:
        raise RuntimeError(f"notion {e.code} {path}: {e.read()[:300]!r}") from None


def download(url):
    with urllib.request.urlopen(url, timeout=60) as res:
        return res.read()


def source_files(page):
    for name in SOURCES:
        p = page["properties"].get(name)
        if p and p.get("files"):
            out = []
            for f in p["files"]:
                url = f["external"]["url"] if f["type"] == "external" else f["file"]["url"]
                out.append((f.get("name") or "주보", url))
            return out
    blocks = notion(f"/blocks/{page['id']}/children?page_size=50").get("results", [])
    out = []
    for bl in blocks:
        if bl["type"] in ("image", "pdf", "file"):
            v = bl[bl["type"]]
            url = v["external"]["url"] if v["type"] == "external" else v["file"]["url"]
            out.append((v.get("name") or url.split("?")[0].rsplit("/", 1)[-1], url))
    return out


def upload(name, data):
    up = notion("/file_uploads", {"filename": name, "content_type": "image/png"})
    boundary = uuid.uuid4().hex
    body = (
        f"--{boundary}\r\nContent-Disposition: form-data; name=\"file\"; filename=\"{name}\"\r\n"
        "Content-Type: image/png\r\n\r\n"
    ).encode() + data + f"\r\n--{boundary}--\r\n".encode()
    notion(f"/file_uploads/{up['id']}/send", raw=body, ctype=f"multipart/form-data; boundary={boundary}")
    return {"type": "file_upload", "file_upload": {"id": up["id"]}, "name": name}


def set_status(page_id, text, files=None):
    props = {STATUS: {"rich_text": [{"type": "text", "text": {"content": text[:1900]}}]}}
    if files is not None:
        props[WEB] = {"files": files}
    notion(f"/pages/{page_id}", {"properties": props}, method="PATCH")


def todo():
    db = os.environ["NOTION_BULLETIN_DB"]
    data = notion(f"/databases/{db}/query", {
        "filter": {"and": [
            {"property": SOURCES[0], "files": {"is_not_empty": True}},
            {"property": WEB, "files": {"is_empty": True}},
            {"property": STATUS, "rich_text": {"does_not_contain": "실패"}},
        ]},
        "page_size": 100,
    })
    return data.get("results", [])


def process(page):
    title = "".join(t["plain_text"] for p in page["properties"].values() if p.get("type") == "title" for t in p["title"])
    # 그림 파일(PNG·JPG)만 씁니다. PDF·한글 파일 등은 무시하고, 그림이 하나도 없으면 아직 안 올린 것으로 봅니다.
    files = [(n, u) for n, u in source_files(page) if n.lower().split("?")[0].endswith(IMAGE_EXT)]
    if not files:
        raise NotReady()
    images, hits = [], 0
    for i, (name, url) in enumerate(files):
        im = Image.open(io.BytesIO(download(url)))
        try:
            im = mask(im)
            hits += 1
        except NotFound:
            im = im.convert("RGB")
        images.append(im)
    if hits != 1:
        raise NotFound("이름 칸이 있는 면을 찾지 못함" if hits == 0 else "이름 칸으로 보이는 면이 둘 이상")
    out = []
    for i, im in enumerate(images, 1):
        buf = io.BytesIO()
        im.save(buf, "PNG", optimize=True)
        out.append(upload(f"{title or '주보'}_홈페이지용_{i}.png", buf.getvalue()))
    return out


def main():
    if len(sys.argv) == 3:  # 시험용: python bulletin_mask.py 입력.png 출력.png
        mask(Image.open(sys.argv[1])).save(sys.argv[2])
        return
    pages = todo()
    print(f"가릴 주보: {len(pages)}개")
    for page in pages:
        try:
            files = process(page)
            set_status(page["id"], "자동 가림 완료", files)
            print("완료", page["id"])
        except NotReady:
            print("그림 없음, 건너뜀", page["id"])
        except NotFound as e:
            set_status(page["id"], f"자동 가림 실패: {e}. 이름 칸을 가린 그림을 '홈페이지용' 칸에 직접 넣어 주세요.")
            print("실패", page["id"], e)


if __name__ == "__main__":
    main()
