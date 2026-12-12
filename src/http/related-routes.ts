import { AppError } from '../errors.ts';
import { readForm, redirect, runForm } from './forms.ts';
import { companyPath } from './paths.ts';
import type { Route, RouteContext } from './router.ts';

type Relation = { id: string; company_a_id: string; company_b_id: string };

/** What a banker picked ("it is our subsidiary") as the command's kind and parent. */
function kindAndParent(relation: string, thisId: string, otherId: string) {
  if (relation === 'subsidiary') {
    return { kind: 'parent_of', parentId: thisId };
  }
  if (relation === 'parent') {
    return { kind: 'parent_of', parentId: otherId };
  }
  return { kind: relation, parentId: null };
}

/** The link, which must have this company at one end; any other link is a 404. */
function linkOf(context: RouteContext): { link: Relation; otherId: string } {
  const link = context.db
    .prepare('SELECT id, company_a_id, company_b_id FROM company_relations WHERE id = ?')
    .get(context.params.child ?? '') as Relation | undefined;
  const id = context.params.id ?? '';
  if (!link || (link.company_a_id !== id && link.company_b_id !== id)) {
    throw new AppError(404, 'Relation not found');
  }
  return { link, otherId: link.company_a_id === id ? link.company_b_id : link.company_a_id };
}

const back = (id: string, saved: string) => redirect(`${companyPath(id)}?saved=${saved}`);

async function addRelation(context: RouteContext) {
  const id = context.params.id ?? '';
  const form = await readForm(context);
  const choice = kindAndParent(form.get('relation') ?? '', id, form.get('otherCompanyId') ?? '');
  await runForm(
    context,
    'companyRelation.add',
    { otherCompanyId: 'text', note: 'text' },
    {
      companyId: id,
      ...choice,
    },
  );
  return back(id, 'related');
}

async function updateRelation(context: RouteContext) {
  const id = context.params.id ?? '';
  const { link, otherId } = linkOf(context);
  const form = await readForm(context);
  const choice = kindAndParent(form.get('relation') ?? '', id, otherId);
  await runForm(context, 'companyRelation.update', { note: 'text' }, { id: link.id, ...choice });
  return back(id, 'related');
}

async function removeRelation(context: RouteContext) {
  const { link } = linkOf(context);
  await runForm(context, 'companyRelation.remove', {}, { id: link.id });
  return back(context.params.id ?? '', 'unrelated');
}

const post = (pattern: string, handler: Route['handler']): Route => ({
  method: 'POST',
  pattern,
  access: 'writer',
  handler,
});

export const relatedRoutes: Route[] = [
  post('/companies/:id/related', addRelation),
  post('/companies/:id/related/:child/update', updateRelation),
  post('/companies/:id/related/:child/remove', removeRelation),
];
