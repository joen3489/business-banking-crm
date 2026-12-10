import { activitySections } from './activity.ts';
import { conversionSections } from './conversion.ts';
import { cycleTimeSections } from './cycle-time.ts';
import { forecastSections } from './forecast.ts';
import { maturitySections } from './maturities.ts';
import { missingFieldSections } from './missing-fields.ts';
import { pipelineSections } from './pipeline.ts';
import { referralSections } from './referrals.ts';
import type { ReportDefinition } from './table.ts';

export const REPORTS: readonly ReportDefinition[] = [
  {
    slug: 'pipeline',
    title: 'Pipeline',
    summary: 'Open deals by pipeline and stage: count, amount and weighted amount.',
    controls: ['pipeline', 'owner', 'team', 'product', 'close'],
    build: pipelineSections,
  },
  {
    slug: 'conversion',
    title: 'Conversion',
    summary: 'Deals created, won and lost, win rate, days to close and why deals were lost.',
    controls: ['range', 'pipeline', 'owner', 'team', 'branch'],
    build: conversionSections,
  },
  {
    slug: 'cycle-time',
    title: 'Cycle time',
    summary: 'Average days deals spend in each stage.',
    controls: ['range', 'pipeline', 'owner', 'team', 'branch'],
    build: cycleTimeSections,
  },
  {
    slug: 'referrals',
    title: 'Referral sources',
    summary: 'Deals referred, won and booked loan balances by referral source.',
    defaultMonths: 12,
    controls: ['range', 'pipeline', 'owner', 'team', 'branch'],
    build: referralSections,
  },
  {
    slug: 'maturities',
    title: 'Maturities and reviews',
    summary: 'Booked loans maturing and annual reviews due in 30, 60, 90 and 180 days.',
    controls: ['owner', 'team', 'branch'],
    build: maturitySections,
  },
  {
    slug: 'activity',
    title: 'Banker activity',
    summary: 'Calls, meetings, emails logged and notes, tasks completed, deals created and won.',
    controls: ['range', 'banker', 'team'],
    build: activitySections,
  },
  {
    slug: 'forecast',
    title: 'Forecast',
    summary:
      'Closed won, commit, best case and pipeline against goal by month and quarter, and changes since an earlier week.',
    controls: ['period', 'team', 'compare'],
    build: forecastSections,
  },
  {
    slug: 'missing-fields',
    title: 'Missing required fields',
    summary: 'Open contacts, companies, deals and loans that lack a required custom field.',
    controls: [],
    build: missingFieldSections,
  },
];
