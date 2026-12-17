import { activitySections } from './activity.ts';
import { bookOfBusinessSections } from './book-of-business.ts';
import { concentrationSections } from './concentration.ts';
import { conversionSections } from './conversion.ts';
import { cycleTimeSections } from './cycle-time.ts';
import { forecastSections } from './forecast.ts';
import { maturitySections } from './maturities.ts';
import { missingFieldSections } from './missing-fields.ts';
import { pipelineSections } from './pipeline.ts';
import { referralSections } from './referrals.ts';
import { relationshipSections } from './relationships.ts';
import { crossSellSections } from './cross-sell.ts';
import { tableauDriftSections } from './tableau-drift.ts';
import type { ReportDefinition } from './table.ts';

export const REPORTS: readonly ReportDefinition[] = [
  {
    slug: 'pipeline',
    title: 'Pipeline',
    summary: 'Open deals by pipeline and stage: count, amount and weighted amount.',
    controls: ['pipeline', 'owner', 'team', 'product', 'family', 'close', 'renewal'],
    defaultMine: true,
    build: pipelineSections,
  },
  {
    slug: 'relationships',
    title: 'Relationships',
    summary:
      'Companies by relationship stage: product deals, open and weighted totals, and families covered.',
    controls: ['owner', 'team'],
    build: relationshipSections,
  },
  {
    slug: 'cross-sell',
    title: 'Cross-sell gaps',
    summary:
      'Clients by product family they neither hold nor discuss, with Start a deal. Holdings from Tableau and booked loans.',
    controls: ['owner', 'family'],
    build: crossSellSections,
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
    controls: ['period', 'owner', 'team', 'product', 'family', 'renewal', 'compare'],
    defaultMine: true,
    defaultTeam: true,
    build: forecastSections,
  },
  {
    slug: 'book-of-business',
    title: 'Book of business',
    summary:
      'Per relationship manager: clients, Tableau figures, open pipeline and activity in the last 30 days. Click a manager for their clients.',
    controls: [],
    build: bookOfBusinessSections,
  },
  {
    slug: 'tableau-drift',
    title: 'Tableau drift',
    summary:
      'Where the CRM and Tableau disagree about who is in charge of a client. Managers and admins only.',
    controls: [],
    access: 'manager',
    build: tableauDriftSections,
  },
  {
    slug: 'concentration',
    title: 'Concentration',
    summary:
      'Booked balances and open lending pipeline by product family, industry and collateral type, against board limits. Managers and admins only.',
    controls: ['team'],
    access: 'manager',
    action: { href: '/admin/concentration', label: 'Set limits' },
    build: concentrationSections,
  },
  {
    slug: 'missing-fields',
    title: 'Missing required fields',
    summary: 'Open contacts, companies, deals and loans that lack a required custom field.',
    controls: [],
    build: missingFieldSections,
  },
];
