import { sightOf } from '../auth/sight.ts';
import { visibleSql } from '../auth/scope.ts';
import { dealClauses, openStages } from './filters.ts';
import type { Cell, ReportContext, Section } from './table.ts';

type StageTime = { stage_id: string; entries: number; average_days: number };

/**
 * Per open stage, deals that entered it in the range and the average days each stayed. Stays come
 * from the stage changes in deal_events; a deal still in its stage counts up to today.
 */
function stageTimes(context: ReportContext): Map<string, StageTime> {
  const { db, filters, today } = context;
  const sight = sightOf(db, context.actor);
  const clauses = dealClauses(db, filters, sight);
  const rows = db
    .prepare(
      `WITH steps AS (
         SELECT e.deal_id, e.to_stage_id AS stage_id, e.at,
                LEAD(e.at) OVER (PARTITION BY e.deal_id ORDER BY e.id) AS left_at
         FROM deal_events e
         WHERE e.kind IN ('created', 'stage', 'reopened') AND e.to_stage_id IS NOT NULL
           AND ${visibleSql(sight, 'deal_events', 'e')}
       )
       SELECT steps.stage_id, count(*) AS entries,
              avg(max(0, julianday(coalesce(steps.left_at, ?)) - julianday(steps.at))) AS average_days
       FROM steps
       JOIN deals d ON d.id = steps.deal_id
       JOIN pipeline_stages s ON s.id = steps.stage_id
       WHERE s.kind = 'open' AND substr(steps.at, 1, 10) BETWEEN ? AND ?
         ${clauses.sql.map((sql) => `AND ${sql}`).join(' ')}
       GROUP BY steps.stage_id`,
    )
    .all(`${today}T23:59:59.999Z`, filters.from, filters.to, ...clauses.params) as StageTime[];
  return new Map(rows.map((row) => [row.stage_id, row]));
}

export function cycleTimeSections(context: ReportContext): Section[] {
  const times = stageTimes(context);
  const rows = openStages(context.db, context.filters.pipelineId).map((stage): Cell[] => {
    const time = times.get(stage.id);
    return [
      stage.pipelineName,
      stage.name,
      time?.entries ?? 0,
      time ? Math.round(time.average_days * 10) / 10 : null,
    ];
  });
  return [
    {
      slug: 'cycle-time',
      title: 'Average days in each stage',
      headers: ['Pipeline', 'Stage', 'Deals entered', 'Average days in stage'],
      rows,
      numeric: [3, 4],
      empty: 'There are no stages to report on.',
    },
  ];
}
