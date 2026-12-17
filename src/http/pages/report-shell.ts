import type { DatabaseSync } from 'node:sqlite';
import { PRODUCTS, PRODUCT_FAMILIES } from '../../domain/vocab.ts';
import { formatCents, formatRate, formatWholeDollars } from '../../money.ts';
import type { Cell, Control, ReportDefinition, Section } from '../../reports/table.ts';
import { chartFigure } from '../chart-svg.ts';
import { breadcrumb, recordTitle } from './record-layout.ts';
import { html, layout } from '../html.ts';
import type { SafeHtml } from '../html.ts';
import { teamOptions } from '../../reports/team.ts';
import { snapshotWeeks } from '../../reports/forecast-compare.ts';
import { configuredToday } from '../../dates.ts';
import { forecastBuckets } from '../../domain/forecast.ts';
import type { Sight } from '../../auth/sight.ts';
import { seenUserOptions } from './user-pickers.ts';
import { pipelineOptions } from './deal-data.ts';
import { card, csvButton, listCard, pageHeader } from './layout-widgets.ts';
import { glossary } from './terms.ts';
import type { Term } from './terms.ts';
import { dateField, filterActions, selectField, table, vocabOptions } from './widgets.ts';
import type { Option } from './widgets.ts';
import { dateText } from '../../domain/time-format.ts';

const RENEWAL_OPTIONS: Option[] = [
  ['new', 'New money'],
  ['renewal', 'Renewals'],
];

const CLOSE_OPTIONS: Option[] = [
  ['month', 'This month'],
  ['quarter', 'This quarter'],
];

function periodOptions(): Option[] {
  return forecastBuckets(configuredToday()).map((bucket) => [bucket.key, bucket.label] as const);
}

function forecastControl(db: DatabaseSync, sight: Sight, control: Control, chosen: string) {
  if (control === 'period') {
    return [selectField('Period', 'period', periodOptions(), chosen || 'q0')];
  }
  if (control === 'renewal') {
    return [selectField('Deals', 'renewal', RENEWAL_OPTIONS, chosen, 'All')];
  }
  const weeks = snapshotWeeks(db, sight).map((week) => [week, dateText(week)] as const);
  return [selectField('Compare with week of', 'compare', weeks, chosen, 'No comparison')];
}

function branchOptions(db: DatabaseSync): Option[] {
  const rows = db
    .prepare('SELECT id, name FROM branches WHERE archived = 0 ORDER BY name COLLATE NOCASE, id')
    .all() as Array<{ id: string; name: string }>;
  return rows.map((row) => [row.id, row.name] as const);
}

type FormState = { from: string; to: string; params: URLSearchParams };

function controlField(
  db: DatabaseSync,
  sight: Sight,
  control: Control,
  state: FormState,
): SafeHtml[] {
  const value = (name: string) => state.params.get(name) ?? '';
  switch (control) {
    case 'range':
      return [dateField('From', 'from', state.from), dateField('To', 'to', state.to)];
    case 'pipeline':
      return [selectField('Pipeline', 'pipeline', pipelineOptions(db), value('pipeline'), 'All')];
    case 'owner': {
      const owners: Option[] = [
        ['mine', 'Mine'],
        ['unassigned', 'Unassigned'],
        ...seenUserOptions(db, sight),
      ];
      return [selectField('Owner', 'owner', owners, value('owner'), 'Anyone')];
    }
    case 'banker':
      return [
        selectField('Banker', 'banker', seenUserOptions(db, sight), value('banker'), 'Everyone'),
      ];
    case 'team':
      return [selectField('Team', 'team', teamOptions(db, sight), value('team'), 'All teams')];
    case 'branch':
      return [selectField('Branch', 'branch', branchOptions(db), value('branch'), 'All')];
    case 'product':
      return [
        selectField('Product', 'product', vocabOptions(PRODUCTS), value('product'), 'All products'),
      ];
    case 'family':
      return [familySelect(value('family'))];
    case 'close':
      return [selectField('Expected close', 'close', CLOSE_OPTIONS, value('close'), 'Any time')];
    default:
      return forecastControl(db, sight, control, value(control));
  }
}

function familySelect(chosen: string): SafeHtml {
  return selectField(
    'Product family',
    'family',
    vocabOptions(PRODUCT_FAMILIES),
    chosen,
    'All families',
  );
}

function filterForm(
  db: DatabaseSync,
  sight: Sight,
  report: ReportDefinition,
  state: FormState,
): SafeHtml {
  const fields = report.controls.flatMap((control) => controlField(db, sight, control, state));
  return html`<form class="filters" method="get" action="/reports/${report.slug}">
    ${fields} ${filterActions()}
  </form>`;
}

/** Bars grow in 5 percent steps through classes, since inline styles are not allowed. */
function rateCell(bps: number): SafeHtml {
  const step = Math.min(20, Math.round(bps / 500));
  return html`<span class="report-rate-bar"
    ><span class="report-rate">${formatRate(bps)}</span
    ><span class="report-bar"><span class="report-bar-fill bar-${step}"></span></span
  ></span>`;
}

function cellHtml(cell: Cell, whole: boolean): SafeHtml | string | number {
  if (cell === null) {
    return '';
  }
  if (typeof cell === 'string') {
    // One written date everywhere: a plain ISO date reads "Dec 13, 2026" on screen (CSV keeps ISO).
    return dateText(cell);
  }
  if (typeof cell !== 'object') {
    return cell;
  }
  if ('cents' in cell) {
    return whole ? formatWholeDollars(cell.cents) : formatCents(cell.cents);
  }
  return 'bps' in cell ? rateCell(cell.bps) : html`<a href="${cell.href}">${cell.text}</a>`;
}

/** A section as a table: whole dollars, or cents where `whole` is false (the builder's loan reports). */
export function sectionTable(section: Section, whole = true): SafeHtml {
  const rows = section.rows.map((row) => {
    const total = row[1] === 'Total';
    const cells = row.map((cell, index) => {
      const phone = section.phone?.[index];
      return phone
        ? html`<td class="${phone}">${cellHtml(cell, whole)}</td>`
        : html`<td>${cellHtml(cell, whole)}</td>`;
    });
    return total
      ? html`<tr class="report-total">
          ${cells}
        </tr>`
      : html`<tr>
          ${cells}
        </tr>`;
  });
  const options = section.phone ? { className: 'phone-rows' } : {};
  const grid = table(
    section.headers,
    rows,
    section.empty,
    section.numeric,
    section.headerNotes,
    options,
  );
  return section.note
    ? html`${grid}
        <p class="muted report-note">${section.note}</p>`
    : grid;
}

function csvLink(report: ReportDefinition, section: Section, first: boolean, query: string) {
  const params = new URLSearchParams(query);
  if (!first) {
    params.set('section', section.slug);
  }
  const text = params.toString();
  return csvButton(`/reports/${report.slug}.csv${text ? `?${text}` : ''}`);
}

const REPORT_TERMS: Record<string, readonly Term[]> = {
  pipeline: ['weighted'],
  forecast: ['commit', 'bestCase', 'pipeline', 'omitted', 'weighted', 'coverage'],
};

/** "Mine | Team" above a report that opens on a banker's own deals; Team is an empty owner. */
function ownerSwitch(report: ReportDefinition, sight: Sight, params: URLSearchParams) {
  if (!report.defaultMine) {
    return '';
  }
  const mine = params.get('owner') === 'mine';
  const link = (owner: string, label: string, current: boolean) => {
    const next = new URLSearchParams(params);
    next.set('owner', owner);
    const href = `/reports/${report.slug}?${next.toString()}`;
    return html`<a href="${href}" aria-current="${current ? 'true' : 'false'}">${label}</a>`;
  };
  return html`<div class="scope-switch" role="group" aria-label="Whose deals">
    ${link('mine', 'Mine', mine)} ${link('', sight.all ? 'All' : 'Team', !mine)}
  </div>`;
}

/** One report: its filter form, then each section as a table with a CSV link. */
export function reportPage(
  db: DatabaseSync,
  sight: Sight,
  report: ReportDefinition,
  sections: Section[],
  state: FormState,
  query: string,
): SafeHtml {
  const [firstSection] = sections;
  const single = sections.length === 1 && firstSection;
  const csv = single ? csvLink(report, firstSection, true, query) : '';
  const action = report.action
    ? html`<a class="button secondary" href="${report.action.href}">${report.action.label}</a>`
    : '';
  const header = html`${breadcrumb('Reports', '/reports', report.title)}
  ${pageHeader(report.title, report.summary, [html`${action}${csv}`])}`;
  const body = sections.map((section) => {
    const chart = section.chart ? chartFigure(section.chart) : html``;
    if (single) {
      return html`${chart}${listCard(sectionTable(section), filterForm(db, sight, report, state))}`;
    }
    const download = csvLink(report, section, section === firstSection, query);
    return card(
      section.title,
      html`<p class="actions">${download}</p>
        ${chart}${sectionTable(section)}`,
    );
  });
  const separate = sections.length === 1 ? '' : filterForm(db, sight, report, state);
  const terms = REPORT_TERMS[report.slug];
  const explain = terms ? glossary(terms) : '';
  const switcher = ownerSwitch(report, sight, state.params);
  return layout(
    recordTitle('Report', report.title),
    html`${header}${switcher}${separate}${body}${explain}`,
  );
}

/** The list of built-in reports. */
export function reportIndexPage(
  reports: readonly ReportDefinition[],
  saved: SafeHtml | '' = '',
): SafeHtml {
  const items = reports.map(
    (report) =>
      html`<li>
        <a class="report-link" href="/reports/${report.slug}">${report.title}</a>
        <div class="sub">${report.summary}</div>
      </li>`,
  );
  return layout(
    'Reports',
    html`${pageHeader('Reports', 'Built-in reports on the pipeline, loans and bankers’ work.')}
    ${card(
      'Built-in reports',
      html`<ul class="report-list">
        ${items}
      </ul>`,
    )}${saved}`,
  );
}
