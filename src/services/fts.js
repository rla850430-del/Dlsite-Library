// works_fts 동기화: work_id 단위 DELETE 후 재INSERT (앱 트랜잭션 안에서 호출)

export function rebuildFtsForWork(db, workId) {
  const work = db
    .prepare(
      `SELECT w.id, w.work_code, w.title, w.circle_id, w.series_id,
              c.name AS circle_name, s.name AS series_name,
              (SELECT GROUP_CONCAT(tt.title_ko, ' ') FROM work_title_translations tt WHERE tt.work_id = w.id) AS title_tr,
              (SELECT GROUP_CONCAT(st.name_ko, ' ') FROM series_translations st WHERE st.series_id = w.series_id) AS series_tr,
              us.memo AS memo
         FROM works w
         LEFT JOIN circles c ON c.id = w.circle_id
         LEFT JOIN series s ON s.id = w.series_id
         LEFT JOIN work_user_state us ON us.work_id = w.id
        WHERE w.id = ?`,
    )
    .get(workId);
  if (!work) return;

  // 원문 + 모든 언어 번역을 함께 색인한다(원문 검색 유지 + 언어와 무관하게 번역문 검색 지원)
  const titleText = [work.title, work.title_tr].filter(Boolean).join(' ');
  const seriesText = [work.series_name, work.series_tr].filter(Boolean).join(' ');
  const tags = db
    .prepare(
      `SELECT t.name, (SELECT GROUP_CONCAT(tg.name_ko, ' ') FROM tag_translations tg WHERE tg.tag_id = t.id) AS name_tr
         FROM work_tags wt JOIN tags t ON t.id = wt.tag_id
        WHERE wt.work_id = ? ORDER BY t.name`,
    )
    .all(workId)
    .flatMap((r) => [r.name, r.name_tr])
    .filter(Boolean);
  const people = db
    .prepare(
      `SELECT p.name FROM work_people wp JOIN people p ON p.id = wp.person_id
        WHERE wp.work_id = ? ORDER BY p.name`,
    )
    .all(workId)
    .map((r) => r.name);

  // work_id 는 UNINDEXED 컬럼이라 값이 숫자/문자 어느 쪽으로 저장됐을 수 있으므로 CAST 로 비교한다
  db.prepare('DELETE FROM works_fts WHERE CAST(work_id AS INTEGER) = ?').run(workId);
  db.prepare(
    `INSERT INTO works_fts(work_id, work_code, title, circle_name, series_name, tags_text, people_text, memo)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    String(workId),
    work.work_code,
    titleText,
    work.circle_name ?? '',
    seriesText,
    tags.join(' '),
    people.join(' '),
    work.memo ?? '',
  );
}

export function rebuildAllFts(db) {
  db.exec('DELETE FROM works_fts');
  const ids = db.prepare('SELECT id FROM works ORDER BY id').all();
  for (const { id } of ids) rebuildFtsForWork(db, id);
}
