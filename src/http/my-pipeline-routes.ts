import { sightOf } from '../auth/sight.ts';
import { configuredToday } from '../dates.ts';
import { AppError } from '../errors.ts';
import { page } from './forms.ts';
import { myPipelinePage } from './pages/my-pipeline.ts';
import type { PipelineScope } from './pages/my-pipeline.ts';
import { isManagerActor } from './pages/today-scope.ts';
import { seenUserIds } from './pages/user-pickers.ts';
import type { Route, RouteContext } from './router.ts';

/**
 * A banker (or analyst) sees their own deals, whatever the address asks. A manager or admin sees
 * their own by default, `?owner=team` for every deal in sight, or one banker they can see.
 */
function scopeOf(context: RouteContext): PipelineScope {
  const { db, actor } = context;
  const asked = context.url.searchParams.get('owner') ?? '';
  if (!isManagerActor(actor) || asked === '' || asked === actor.id) {
    return { ownerId: actor.id, title: 'My pipeline', canPick: isManagerActor(actor) };
  }
  if (asked === 'team') {
    return { ownerId: null, title: 'Team pipeline', canPick: true };
  }
  if (!seenUserIds(db, sightOf(db, actor)).has(asked)) {
    throw new AppError(404, 'Banker not found');
  }
  const row = db.prepare('SELECT display_name FROM users WHERE id = ?').get(asked) as
    { display_name: string } | undefined;
  if (!row) {
    throw new AppError(404, 'Banker not found');
  }
  return { ownerId: asked, title: `${row.display_name}’s pipeline`, canPick: true };
}

export const myPipelineRoutes: Route[] = [
  {
    method: 'GET',
    pattern: '/pipeline',
    handler: (context) =>
      page(myPipelinePage(context.db, context.actor, configuredToday(), scopeOf(context))),
  },
];
