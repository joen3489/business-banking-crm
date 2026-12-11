import { visibleSql } from '../auth/scope.ts';
import type { Sight } from '../auth/sight.ts';

/**
 * A condition on a `client_facts` row (named `fact` in the query) saying the viewer may count it.
 * A loan-keyed row carries facts about one loan, so it follows that loan's wall: it is left out when
 * the loan exists in a team the viewer cannot see. Other rows are directory data. `kindSql` is the
 * feed's key kind in the query. With no `sight` the condition carries the `{visible:loans:fact_loan}`
 * token, which the report builder fills in for the viewer. The panels and every report use this one rule.
 */
export function loanWallSql(fact: string, kindSql: string, sight?: Sight): string {
  const visible = sight ? visibleSql(sight, 'loans', 'fact_loan') : '{visible:loans:fact_loan}';
  return `NOT (${kindSql} = 'loan_number' AND EXISTS (
    SELECT 1 FROM loans fact_loan WHERE fact_loan.loan_number = ${fact}.row_key
      AND NOT (${visible})))`;
}
