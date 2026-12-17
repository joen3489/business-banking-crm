# Glossary and hover tips

Every word the CRM explains is defined once, in `GLOSSARY` in `src/http/pages/terms.ts`. This page prints the same list; `test/tips.test.ts` fails when the two differ.

The **Glossary** page (`/glossary`, under **Help** in the menu, every role) lists the same words and definitions alphabetically.

## Hover tips

`tip(label, text)` in `src/http/pages/tip.ts` draws a word, a small "?" button and the definition. The definition shows on hover, while the button has keyboard focus (Tab) and when it is tapped, with no script. The button is named "What is <word>?" and points at the text with `aria-describedby`; the text has `role="tooltip"`. No element of a tip carries a `title`. `termLabel(term, label)` draws a tip from a glossary entry.

Styles are in `src/http/static/tip.css`. The text is fixed to the viewport and anchored to its button (CSS anchor positioning), so a card or a table that scrolls sideways never clips it; it opens below and to the right, and flips left, centres or opens above to stay on screen. A browser without anchor positioning opens it below the word. Printed pages drop the marks.

Where tips appear without page code:

- **Stat tiles** (`statTiles` in `layout-widgets.ts`): a tile whose label the glossary knows (Open deals, Weighted pipeline, Weighted, Won this month, Lost this month, Overdue tasks, Due today, Calls this week, Meetings this week, Booked this month or quarter, Closed this quarter, Closed, Goal, Commit, Pipeline, Stuck deals, Outstanding, Original amount) shows the definition in a tip on its label. A tile's own `hint` is used when the glossary has no line for the label. A linked tile with a tip makes its label the link and stretches it over the tile, so the "?" button is never inside a link.
- **Table headings** (`table` in `table.ts`): headings the glossary knows (Weighted, Weighted amount, Probability, Stage chance, Days in stage, Last touch, Flag, Limit status, Open deals, Relationship total, Lifecycle, Ownership, Responsible, Maturity, Loan original amount, Days, Commit, Best case, Omitted, Coverage) get a tip; `options.hint` adds or replaces one by heading text. Below 900px wide a table stacks into cards and hides its heading row, and its heading tips with it.

## Definitions

- **Amount**: What the member asked to borrow on this deal. Closed amount is what was approved and accepted when it was won.
- **Annual review**: The date the loan's yearly review is due, as entered on the loan.
- **Best case**: Deals that could close in the period if things go well.
- **Booked**: The closed amount of deals won in the period, against the goal your manager set under Goals.
- **Calls this week**: Calls logged since Monday. With a goal set, the weekly pace is the goal spread evenly over its weeks.
- **Closed amount**: What was approved and accepted when the deal was won. Amount is what was asked for.
- **Closed this quarter**: The closed amount of deals won this quarter.
- **Closed**: The closed amount of deals won in the chosen period.
- **Closing soon**: Open deals expected to close in the next 14 days that are not stuck.
- **Commit**: Deals you expect to close in the period.
- **Coverage**: Open deals (commit, best case and pipeline) divided by the part of the goal still to win. 2.0x means twice what is needed.
- **Days**: Days since the last contact.
- **Days in stage**: Days since the deal entered its current stage.
- **Deposits**: The Tableau column marked as deposits, as of the last sync. The core system is the record of truth.
- **Due today**: Open tasks due today.
- **Expected close**: Your best estimate of when the deal will close. It decides which forecast period the deal counts in.
- **Goal**: The team's booked goal for the quarter, set by a manager under Goals.
- **Guarantor**: A person or company that promises to repay the loan if the borrower does not. A limited guarantee has a cap.
- **Key date**: A date that needs action: a loan maturity, a loan annual review or a membership anniversary.
- **Last touch**: When the most recent call, meeting, note or email on this deal happened; a meeting still to come does not count.
- **Limit status**: Where a concentration limit is set: Over limit when the booked balance is above it; Over limit with pipeline when booked balance and open lending pipeline together are above it; Near limit when the booked balance is 80% of it or more.
- **Loan original amount**: The original amount of loans booked on deals this source referred. Pending loans do not count.
- **Lost reason**: Record the member's outcome, such as chose another lender or project cancelled. Never a credit decision: those stay in the loan system.
- **Lost this month**: Deals marked lost with a close date this month. The reason records the member's outcome, never a credit decision.
- **Maturity**: The date the loan comes due. Key dates lists it so the renewal starts in time.
- **Meetings this week**: Meetings logged since Monday. With a goal set, the weekly pace is the goal spread evenly over its weeks.
- **Member**: Member: has an open membership. Former member: every membership closed. Prospect: no membership yet.
- **Omitted**: Left out of the forecast, such as long shots.
- **Open deals**: Deals not yet won or lost. The figure under the count is their amounts added up.
- **Open pipeline**: The amounts of open deals you can see, added up.
- **Original amount**: The amount the loan was booked for.
- **Outstanding**: The current balance where one has been entered; otherwise the original amount.
- **Overdue tasks**: Open tasks with a due date before today.
- **Owner**: The banker who works the deal. A manager can reassign it, and a manager can reopen it once it is won or lost.
- **Ownership**: Percent of the business this person owns, if known.
- **Pipeline**: Other open deals expected to close in the period, not yet commit or best case.
- **Prospect list**: A named list of companies, contacts or referral sources you are trying to reach, each with a status and a next follow-up.
- **Referral source**: Who sent the business: a CPA, attorney, broker, existing member, employee and so on. Set on the deal.
- **Relationship total**: Deposits plus the balances of booked loans you can see.
- **Responsible**: The loan's officer, or for an anniversary the owner of the member's company or contact.
- **Sequence**: A short series of emails sent from your own mailbox, one step at a time, to contacts you enroll. A reply can stop it.
- **Special Assets (walled team)**: A walled team's deals, loans, tasks and notes stay hidden from other teams. You may see that another team works a company, never the details.
- **Stage chance**: The deal's chance to close, set for each stage under Settings, Pipelines. Moving the deal changes it.
- **Stuck**: An open deal with no activity for 21 days or more, more than 30 days in one stage, no next step, or an expected close date that has passed. A stage can set its own number of days under Settings, Pipelines; a deal younger than that is never stuck.
- **Tier**: The relationship tier from the Tableau book of business, as of the last sync.
- **Weighted**: Each open deal's amount times its stage's chance to close, added up. A rough guide to what will close.
- **Won this month**: Deals marked won with a close date this month. Dollars are the closed amount, else the deal's amount.
