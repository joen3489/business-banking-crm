/**
 * SQL joining the person behind an audit row (`l`) as `u`; an import runs as `import:<admin id>`, so
 * it joins that admin. With `ACTOR_NAME_SQL` an import reads "Import by <admin>".
 */
export const ACTOR_JOIN_SQL = `LEFT JOIN users u ON u.id =
  CASE WHEN l.actor_id LIKE 'import:%' THEN substr(l.actor_id, 8) ELSE l.actor_id END`;
export const ACTOR_NAME_SQL = `CASE WHEN l.actor_id LIKE 'import:%' AND u.display_name IS NOT NULL
  THEN 'Import by ' || u.display_name ELSE u.display_name END`;
