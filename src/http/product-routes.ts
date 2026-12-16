import { sightOf } from '../auth/sight.ts';
import { page, redirect, runForm } from './forms.ts';
import type { FieldSpec } from './forms.ts';
import { PRODUCTS_PATH, productsPage } from './pages/products-admin.ts';
import type { Route, RouteContext } from './router.ts';

const DETAILS: FieldSpec = {
  label: 'text',
  family: 'text',
  pipelineId: 'text',
  amountMeaning: 'text',
  isLending: 'flag',
};

/** Runs a product command from Settings, Products and comes back with "Saved". */
function productAction(command: string, spec: FieldSpec, withId = true) {
  return async (context: RouteContext) => {
    await runForm(context, command, spec, withId ? { id: context.params.id } : {});
    return redirect(`${PRODUCTS_PATH}?saved=log`);
  };
}

export const productRoutes: Route[] = [
  {
    method: 'GET',
    pattern: PRODUCTS_PATH,
    access: 'manager',
    handler: (context) =>
      page(
        productsPage(
          context.db,
          sightOf(context.db, context.actor),
          context.actor.role === 'admin',
        ),
      ),
  },
  {
    method: 'POST',
    pattern: PRODUCTS_PATH,
    access: 'manager',
    handler: productAction('product.create', DETAILS, false),
  },
  {
    method: 'POST',
    pattern: `${PRODUCTS_PATH}/:id/update`,
    access: 'manager',
    handler: productAction('product.update', DETAILS),
  },
  {
    method: 'POST',
    pattern: `${PRODUCTS_PATH}/:id/move`,
    access: 'manager',
    handler: productAction('product.move', { direction: 'text' }),
  },
  {
    method: 'POST',
    pattern: `${PRODUCTS_PATH}/:id/archive`,
    access: 'manager',
    handler: productAction('product.archive', {}),
  },
  {
    method: 'POST',
    pattern: `${PRODUCTS_PATH}/:id/restore`,
    access: 'manager',
    handler: productAction('product.restore', {}),
  },
];
