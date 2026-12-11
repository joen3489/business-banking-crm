import type { Plan, PlannedRow } from './plan.ts';

/** The row numbers of rows, as "3, 7", from their `row N` locators. */
function rowNumbers(rows: PlannedRow[]): string {
  return rows.map((row) => row.locator.replace('row ', '')).join(', ');
}

/**
 * One manager decision per company. Rows of one company that name different managers change
 * nothing for it and count one error; rows that agree set the manager once, from the first row.
 */
export function settleManagers(plan: Plan): void {
  const byCompany = new Map<string, PlannedRow[]>();
  for (const row of plan.rows) {
    if (row.companyId && row.rmUserId) {
      byCompany.set(row.companyId, [...(byCompany.get(row.companyId) ?? []), row]);
    }
  }
  for (const rows of byCompany.values()) {
    const managers = new Set(rows.map((row) => row.rmUserId));
    if (managers.size > 1) {
      plan.errors += 1;
      plan.problems.push(
        `Rows ${rowNumbers(rows)}: rows name different managers for one client; its manager was not changed.`,
      );
    } else if (rows[0]) {
      rows[0].rmApply = true;
    }
  }
}
