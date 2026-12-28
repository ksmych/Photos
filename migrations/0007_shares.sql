-- "교회 사진첩에도 보이기": 다른 부서 앨범에서 고른 사진을 교회행사에도 보여 줍니다. 사진첩을 새 코드로 바꾸기 전에 한 번 실행합니다.
-- 표 하나만 더하고, 있던 자료는 바꾸지 않습니다.
CREATE TABLE IF NOT EXISTS shares (
  photo_id     TEXT PRIMARY KEY REFERENCES photos(id) ON DELETE CASCADE,
  target_album TEXT REFERENCES albums(id) ON DELETE CASCADE,   -- 비었으면 교회행사에 따로 앨범으로, 있으면 그 교회행사 앨범 안에
  shared_by    TEXT,
  created_at   TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS shares_target ON shares (target_album);
