/** Demo vendors and their engagements on demo deals, built through the real commands. */
import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { Actor } from '../auth/actor.ts';
import { runCommand } from '../commands/index.ts';
import { sweepVendorReviews } from '../vendors/review-runner.ts';

type SeedVendor = {
  name: string;
  city: string;
  categories: string[];
  status: string;
  /** Days from today to the review date; negative is overdue for review. */
  reviewInDays: number;
  notes: string;
  /** A person who works there, so the deal's contact picker has someone to offer. */
  contact?: { firstName: string; lastName: string; title: string };
};

const VENDORS: readonly SeedVendor[] = [
  {
    name: 'Tri-County Appraisal Group',
    city: 'Columbus',
    categories: ['appraiser'],
    status: 'approved',
    reviewInDays: 200,
    notes: 'Certified commercial appraisers; usually 10 to 15 business days.',
    contact: { firstName: 'Dana', lastName: 'Whitfield', title: 'Senior appraiser' },
  },
  {
    name: 'Greenfield Environmental Services',
    city: 'Dayton',
    categories: ['environmental'],
    status: 'approved',
    reviewInDays: 120,
    notes: 'Phase I and II site assessments.',
    contact: { firstName: 'Marcus', lastName: 'Oyelaran', title: 'Project manager' },
  },
  {
    name: 'Lakeside Title and Escrow',
    city: 'Toledo',
    categories: ['title'],
    status: 'approved',
    reviewInDays: 90,
    notes: '',
  },
  {
    name: 'Hartwell and Pike LLP',
    city: 'Cleveland',
    categories: ['attorney'],
    status: 'approved',
    reviewInDays: 150,
    notes: 'Closing counsel for commercial real estate.',
  },
  {
    name: 'Summit CPA Partners',
    city: 'Akron',
    categories: ['cpa'],
    status: 'on_watch',
    reviewInDays: -12,
    notes: 'Two late deliveries last quarter; confirm timing before ordering.',
  },
  {
    name: 'Ridgeway Insurance Agency',
    city: 'Columbus',
    categories: ['insurance', 'other'],
    status: 'do_not_use',
    reviewInDays: 30,
    notes: 'Removed after repeated certificate errors.',
  },
];

type SeedEngagement = {
  vendor: number;
  category: string;
  deal: number;
  banker: 'priya' | 'tom';
  orderedDaysAgo: number;
  receivedDaysAgo: number | null;
  feeDollars: number;
};

/** Deals are indexes into the demo deals. Tom's appraisal on deal 13 is the one overdue report. */
const ENGAGEMENTS: readonly SeedEngagement[] = [
  engagement(0, 'appraiser', 9, 'priya', 30, 16, 3200),
  engagement(1, 'environmental', 9, 'priya', 28, 10, 2400),
  engagement(0, 'appraiser', 13, 'tom', 25, null, 4100),
  engagement(0, 'appraiser', 19, 'tom', 60, 45, 3600),
  engagement(2, 'title', 19, 'tom', 12, null, 1500),
  engagement(3, 'attorney', 8, 'priya', 9, 4, 2800),
  engagement(4, 'cpa', 12, 'priya', 6, null, 900),
];

function engagement(
  vendor: number,
  category: string,
  deal: number,
  banker: 'priya' | 'tom',
  orderedDaysAgo: number,
  receivedDaysAgo: number | null,
  feeDollars: number,
): SeedEngagement {
  return { vendor, category, deal, banker, orderedDaysAgo, receivedDaysAgo, feeDollars };
}

function addDays(iso: string, days: number): string {
  const date = new Date(`${iso}T12:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

type Run = { db: DatabaseSync; actor: Actor };

function exec(run: Run, command: string, input: Record<string, unknown>, version?: number) {
  return runCommand(run.db, run.actor, {
    command,
    idempotencyKey: randomUUID(),
    input,
    expectedVersion: version,
  }) as { id: string };
}

export function seedVendors(
  db: DatabaseSync,
  manager: Actor,
  bankers: Record<'priya' | 'tom', Actor>,
  today: string,
  dealIds: string[],
): void {
  const vendorIds = VENDORS.map((vendor) => {
    const company = exec({ db, actor: manager }, 'company.create', {
      legalName: vendor.name,
      entityType: 'vendor',
      city: vendor.city,
      state: 'OH',
    });
    const input = {
      companyId: company.id,
      categories: vendor.categories,
      status: vendor.status,
      reviewOn: addDays(today, vendor.reviewInDays),
      notes: vendor.notes,
    };
    if (vendor.contact) {
      exec({ db, actor: manager }, 'contact.create', {
        ...vendor.contact,
        companyId: company.id,
        role: 'other',
      });
    }
    return exec({ db, actor: manager }, 'vendor.create', input);
  });
  for (const entry of ENGAGEMENTS) {
    const run = { db, actor: bankers[entry.banker] };
    const dealId = dealIds[entry.deal];
    const vendorId = vendorIds[entry.vendor];
    const created = exec(run, 'dealVendor.add', {
      dealId,
      vendorId: vendorId?.id,
      category: entry.category,
      orderedOn: addDays(today, -entry.orderedDaysAgo),
      feeCents: entry.feeDollars * 100,
    });
    if (entry.receivedDaysAgo !== null) {
      const receivedOn = addDays(today, -entry.receivedDaysAgo);
      exec(run, 'dealVendor.receive', { id: created.id, receivedOn }, 1);
    }
  }
  // Summit CPA's review date has passed: its "Review vendor" task opens for the managers.
  sweepVendorReviews(db, today);
}
