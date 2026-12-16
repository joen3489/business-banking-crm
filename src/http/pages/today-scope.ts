import { runCommand } from '../../commands/index.ts';
import { savedListOwners } from '../../commands/user-preferences.ts';
import type { Actor } from '../../auth/actor.ts';
import { MANAGERS } from '../../commands/shared.ts';
import { html } from '../html.ts';
import type { SafeHtml } from '../html.ts';
import type { RouteContext } from '../router.ts';

/** Whose figures Today leads with: the viewer's own, or the team the viewer can see. */
export type TodayScope = 'mine' | 'team';
export type TodayView = { scope: TodayScope };

export const MINE_VIEW: TodayView = { scope: 'mine' };

/** Who a Today section is for: a person's own work, a manager's team, or an analyst's report desk. */
export type TodayAudience = TodayScope | 'analyst';

/** Analysts get the report desk whatever the scope; everyone else gets the scope they are on. */
export function audienceOf(actor: Actor, view: TodayView): TodayAudience {
  return actor.role === 'analyst' ? 'analyst' : view.scope;
}

export function isManagerActor(actor: Actor): boolean {
  return (MANAGERS as readonly string[]).includes(actor.role);
}

/** Managers and admins open on the team; everyone else has only their own view. */
export function viewFor(actor: Actor, chosen: TodayScope | null): TodayView {
  return isManagerActor(actor) ? { scope: chosen ?? 'team' } : MINE_VIEW;
}

/**
 * The scope for this request. A `?scope=` in the address is the person's pick and is remembered in
 * their own settings (the same place as the deals list owner); with none, the remembered pick applies.
 */
export function todayViewOf(context: RouteContext): TodayView {
  const { db, actor } = context;
  if (!isManagerActor(actor)) {
    return MINE_VIEW;
  }
  const saved = savedListOwners(db, actor.id).today;
  const asked = context.url.searchParams.get('scope');
  if (asked === 'mine' || asked === 'team') {
    if (asked !== saved) {
      runCommand(db, actor, {
        command: 'user.setListOwner',
        idempotencyKey: crypto.randomUUID(),
        input: { list: 'today', owner: asked },
      });
    }
    return { scope: asked };
  }
  return viewFor(actor, saved === 'mine' || saved === 'team' ? saved : null);
}

/** "Mine | Team": two links above the tiles. */
export function scopeSwitch(view: TodayView): SafeHtml {
  const link = (scope: TodayScope, label: string) =>
    html`<a href="/?scope=${scope}" aria-current="${view.scope === scope ? 'true' : 'false'}"
      >${label}</a
    >`;
  return html`<div class="scope-switch" role="group" aria-label="Whose figures">
    ${link('mine', 'Mine')} ${link('team', 'Team')}
  </div>`;
}
