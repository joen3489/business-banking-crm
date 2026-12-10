/**
 * The demo OneDrive's starting files: fictional names and sizes only, nothing like real personal
 * data. A deal is its index in `SEED_DEALS`. Each folder holds files by subfolder name.
 */
import type { DemoUserKey } from './seed-data.ts';

export type DemoFile = readonly [name: string, size: number, daysAgo: number];

export type DemoDealFolder = {
  owner: DemoUserKey;
  deal: number;
  files: Record<string, readonly DemoFile[]>;
};

export const DEMO_DEAL_FOLDERS: readonly DemoDealFolder[] = [
  {
    owner: 'priya',
    deal: 8,
    files: {
      Financials: [
        ['Profit and loss, last full year.xlsx', 48_210, 9],
        ['Balance sheet, last full year.pdf', 212_480, 9],
        ['Interim statements, year to date.xlsx', 61_900, 3],
      ],
      'Tax returns': [['Business return, last full year.pdf', 1_204_300, 12]],
      Legal: [['Articles of organization.pdf', 388_100, 20]],
      Collateral: [],
      Correspondence: [['Kickoff call notes.docx', 22_540, 14]],
    },
  },
  {
    owner: 'priya',
    deal: 4,
    files: {
      Financials: [['Equipment quote summary.xlsx', 35_800, 5]],
      'Tax returns': [],
      Legal: [],
      Collateral: [['Equipment quote.pdf', 640_000, 5]],
      Correspondence: [],
    },
  },
];
