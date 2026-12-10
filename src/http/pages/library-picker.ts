import type { Site, SiteDrive } from '../../microsoft/sites.ts';
import { html } from '../html.ts';
import type { SafeHtml } from '../html.ts';
import { card } from './layout-widgets.ts';
import { postForm } from './widgets.ts';

export type PickerState = {
  query: string;
  sites: Site[] | null;
  site: Site | null;
  drives: SiteDrive[] | null;
  message: string | null;
};

const SETTINGS = '/admin/library';

function searchForm(query: string): SafeHtml {
  return html`<form method="get" action="${SETTINGS}">
    <label
      >Site name
      <input type="search" name="q" value="${query}" maxlength="100" required />
    </label>
    <button type="submit" class="secondary">Search sites</button>
  </form>`;
}

function siteList(state: PickerState): SafeHtml {
  if (!state.sites) {
    return html``;
  }
  if (state.sites.length === 0) {
    return html`<p class="muted">No site matches that name.</p>`;
  }
  const items = state.sites.map((site) => {
    const href = `${SETTINGS}?${new URLSearchParams({ q: state.query, site: site.id }).toString()}`;
    return html`<li><a href="${href}">${site.name}</a></li>`;
  });
  return html`<ul>
    ${items}
  </ul>`;
}

function driveList(state: PickerState, version: number | undefined): SafeHtml {
  if (!state.drives || !state.site) {
    return html``;
  }
  if (state.drives.length === 0) {
    return html`<p class="muted">${state.site.name} has no document library you can use.</p>`;
  }
  const forms = state.drives.map((drive) =>
    postForm(
      SETTINGS,
      `Use ${drive.name}`,
      [
        html`<input type="hidden" name="siteId" value="${state.site?.id ?? ''}" />`,
        html`<input type="hidden" name="driveId" value="${drive.id}" />`,
      ],
      version,
    ),
  );
  return html`<h3>Libraries in ${state.site.name}</h3>
    ${forms}`;
}

/** Search SharePoint sites by name, pick a site, then one of its libraries. GET forms and links only. */
export function pickerCard(state: PickerState, version: number | undefined): SafeHtml {
  const note = state.message ? html`<p class="notice" role="status">${state.message}</p>` : '';
  return card(
    'Find the library in SharePoint',
    html`${note}
      <p class="muted">
        Search for the site by name, choose it, then choose its document library. The search uses
        your own Microsoft account.
      </p>
      ${searchForm(state.query)} ${siteList(state)} ${driveList(state, version)}`,
  );
}
