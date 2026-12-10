import type { DatabaseSync } from 'node:sqlite';
import type { Actor } from '../../auth/actor.ts';
import { visibleSql } from '../../auth/scope.ts';
import { sightOf } from '../../auth/sight.ts';
import { configuredToday } from '../../dates.ts';
import { html } from '../html.ts';
import type { SafeHtml } from '../html.ts';
import { companyPath, dealPath, referralSourcePath } from '../paths.ts';
import { card } from './layout-widgets.ts';
import { addDetails, emptyRow, longDate } from './record-layout.ts';
import { dateField, postForm, referralSourceOptions, selectField } from './widgets.ts';

type DealReferral = {
  version: number;
  referral_source_id: string | null;
  referred_on: string | null;
  source_name: string | null;
};

/** The deal's referral source, with a form to set or change it. */
export function dealReferralPanel(db: DatabaseSync, actor: Actor, dealId: string): SafeHtml | '' {
  const deal = db
    .prepare(
      `SELECT d.version, d.referral_source_id, d.referred_on, r.name AS source_name
       FROM deals d LEFT JOIN referral_sources r ON r.id = d.referral_source_id
       WHERE d.id = ? AND ${visibleSql(sightOf(db, actor), 'deals', 'd')}`,
    )
    .get(dealId) as DealReferral | undefined;
  if (!deal) {
    return '';
  }
  const current = deal.referral_source_id
    ? html`<p>
        <a href="${referralSourcePath(deal.referral_source_id)}">${deal.source_name}</a>
        ${deal.referred_on ? `referred on ${longDate(deal.referred_on)}` : ''}
      </p>`
    : html`<p>No referral source.</p>`;
  const action = dealPath(dealId, '/referral');
  const form =
    actor.role === 'analyst'
      ? ''
      : addDetails({
          id: 'referral',
          summary: deal.referral_source_id ? 'Change referral source' : 'Set referral source',
          formAction: action,
          body: postForm(
            action,
            'Save referral',
            [
              selectField(
                'Referral source',
                'referralSourceId',
                referralSourceOptions(db),
                deal.referral_source_id ?? '',
                'Choose a source',
              ),
              dateField('Referred on', 'referredOn', deal.referred_on ?? configuredToday()),
            ],
            deal.version,
          ),
        });
  if (!deal.referral_source_id) {
    return emptyRow('No referral source', form);
  }
  return card('Referral source', html`${current}${form}`);
}

type CompanyReferral = {
  version: number;
  first_referral_source_id: string | null;
  source_name: string | null;
};

/** The company's first referral source; managers can correct it. */
export function companyReferralPanel(
  db: DatabaseSync,
  actor: Actor,
  companyId: string,
): SafeHtml | '' {
  const company = db
    .prepare(
      `SELECT c.version, c.first_referral_source_id, r.name AS source_name
       FROM companies c LEFT JOIN referral_sources r ON r.id = c.first_referral_source_id
       WHERE c.id = ?`,
    )
    .get(companyId) as CompanyReferral | undefined;
  if (!company) {
    return '';
  }
  const current = company.first_referral_source_id
    ? html`<p>
        First referred by
        <a href="${referralSourcePath(company.first_referral_source_id)}">${company.source_name}</a>
      </p>`
    : html`<p>No referral source yet.</p>`;
  const action = companyPath(companyId, '/first-referral');
  const canCorrect = actor.role === 'admin' || actor.role === 'manager';
  const form = canCorrect
    ? addDetails({
        id: 'first-referral',
        summary: 'Correct first referral source',
        formAction: action,
        body: postForm(
          action,
          'Save',
          [
            selectField(
              'Referral source',
              'referralSourceId',
              referralSourceOptions(db),
              company.first_referral_source_id ?? '',
              'None',
            ),
          ],
          company.version,
        ),
      })
    : '';
  if (!company.first_referral_source_id) {
    return emptyRow('No referral source yet', form);
  }
  return card('Referral', html`${current}${form}`);
}
