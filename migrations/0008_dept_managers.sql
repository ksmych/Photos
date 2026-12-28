-- 부서 담당: 그 부서 앨범만 관리하는 사람. 사진첩을 새 코드로 바꾸기 전에 한 번 실행합니다.
-- 표 하나만 더하고, 있던 자료는 바꾸지 않습니다.
CREATE TABLE IF NOT EXISTS dept_managers (
  dept_id    TEXT NOT NULL REFERENCES depts(id),
  email      TEXT NOT NULL,
  name       TEXT,
  added_by   TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (dept_id, email)
);
