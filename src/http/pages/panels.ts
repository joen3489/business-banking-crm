import type { DatabaseSync } from 'node:sqlite';
import type { Actor } from '../../auth/actor.ts';
import type { SafeHtml } from '../html.ts';
import * as timeline from './timeline.ts';
import { companyDealsPanel } from './deal-panels.ts';
import { keyDatesSection } from './key-dates.ts';
import { companyLoansPanel, contactLoansPanel, dealLoansPanel } from './loan-panels.ts';

/**
 * A section on a record page, drawn by the module that owns its data. Record pages draw every
 * panel registered for their type, in order; a later slice adds its panel with one line here.
 */
export type RecordPanel = (db: DatabaseSync, actor: Actor, recordId: string) => SafeHtml | '';

export const companyPanels: RecordPanel[] = [timeline.companyTimelinePanel];
export const contactPanels: RecordPanel[] = [timeline.contactTimelinePanel];
export const dealPanels: RecordPanel[] = [timeline.dealTimelinePanel];
export const loanPanels: RecordPanel[] = [timeline.loanTimelinePanel];
export const companyPanels: RecordPanel[] = [companyDealsPanel];
export const contactPanels: RecordPanel[] = [];
export const dealPanels: RecordPanel[] = [];
export const companyPanels: RecordPanel[] = [companyLoansPanel];
export const contactPanels: RecordPanel[] = [contactLoansPanel];
export const dealPanels: RecordPanel[] = [dealLoansPanel];
export const loanPanels: RecordPanel[] = [];

/** Sections of the Today page, drawn for the signed-in user in order. */
export type TodaySection = (db: DatabaseSync, actor: Actor, today: string) => SafeHtml | '';

export const todaySections: TodaySection[] = [keyDatesSection];
