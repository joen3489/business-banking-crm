import type { DatabaseSync } from 'node:sqlite';
import type { Actor } from '../../auth/actor.ts';
import type { SafeHtml } from '../html.ts';

/**
 * A section on a record page, drawn by the module that owns its data. Record pages draw every
 * panel registered for their type, in order; a later slice adds its panel with one line here.
 */
export type RecordPanel = (db: DatabaseSync, actor: Actor, recordId: string) => SafeHtml | '';

export const companyPanels: RecordPanel[] = [];
export const contactPanels: RecordPanel[] = [];
export const dealPanels: RecordPanel[] = [];
export const loanPanels: RecordPanel[] = [];

/** Sections of the Today page, drawn for the signed-in user in order. */
export type TodaySection = (db: DatabaseSync, actor: Actor, today: string) => SafeHtml | '';

export const todaySections: TodaySection[] = [];
