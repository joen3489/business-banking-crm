/**
 * The two demo bankers' fictional mailboxes. Each message names a seeded contact, so the sync
 * logs it on that contact's timeline. Some messages are meant to be skipped: one with a routing and
 * account number, and a few from senders who are no contact, which fill the Not logged list once a
 * banker turns it on.
 */
import { DEMO_USERS, demoContactEmail } from './seed-data.ts';

export type DemoMessage = {
  folder: 'inbox' | 'sentitems';
  daysAgo: number;
  hour: number;
  /** A seeded contact (company index, contact index), or an outside address. */
  from: readonly [number, 0 | 1] | string;
  subject: string;
  body: string;
};

function inbound(
  daysAgo: number,
  hour: number,
  who: readonly [number, 0 | 1] | string,
  subject: string,
  body: string,
): DemoMessage {
  return { folder: 'inbox', daysAgo, hour, from: who, subject, body };
}

function outbound(
  daysAgo: number,
  hour: number,
  who: readonly [number, 0 | 1],
  subject: string,
  body: string,
): DemoMessage {
  return { folder: 'sentitems', daysAgo, hour, from: who, subject, body };
}

const PRIYA: readonly DemoMessage[] = [
  inbound(1, 14, [1, 0], 'Equipment quote', 'Priya, the numbers look good. Can we talk Thursday?'),
  outbound(
    1,
    16,
    [1, 0],
    'Re: Equipment quote',
    'Thursday at 10 works. I will bring the term sheet.',
  ),
  inbound(
    3,
    9,
    [3, 1],
    'Tax returns',
    'Attached are the returns you asked for; the CPA is cc ed next time.',
  ),
  outbound(
    5,
    11,
    [4, 0],
    'Fleet financing next steps',
    'Here is the checklist for approval and closing.',
  ),
  inbound(6, 15, [7, 1], 'Question about the line', 'Does the line renew every year or every two?'),
  inbound(8, 13, [6, 0], 'Closing date', 'We can sign on the 15th if the title work is done.'),
  inbound(
    9,
    10,
    [4, 1],
    'Wire details for closing',
    'Routing number 021000021 and account number 123456789012 for the wire.',
  ),
  inbound(
    12,
    8,
    'sales@bulkpaper-supply.test',
    'Spring paper catalog',
    'Our new catalog is attached.',
  ),
  inbound(
    4,
    10,
    'j.alvarez@ridgeline-dental-lab.test',
    'Referral from Larkspur Dental',
    'Dr. Hughes said you finance lab equipment. Could we set up a call next week?',
  ),
  inbound(
    7,
    16,
    'events@lakeshore-chamber.test',
    'Chamber breakfast sign-up',
    'Seats for the January breakfast are open until Friday.',
  ),
  outbound(
    14,
    17,
    [2, 0],
    'Welcome and next steps',
    'Thank you for meeting with me. Next I will send the application.',
  ),
];

const TOM: readonly DemoMessage[] = [
  inbound(
    1,
    10,
    [13, 1],
    'Board packet',
    'The board meets Tuesday; can you send the final terms by Monday?',
  ),
  outbound(1, 12, [13, 1], 'Re: Board packet', 'Final terms are attached. Happy to join by phone.'),
  inbound(2, 16, [24, 0], 'Revised proposal', 'We would like a 25 year amortization if possible.'),
  outbound(4, 9, [15, 0], 'Insurance certificate', 'Please name the credit union as loss payee.'),
  inbound(7, 14, [21, 1], 'Renewal', 'Let us renew the line before it matures.'),
  inbound(
    10,
    11,
    [22, 0],
    'Solar season',
    'We are booked through March; financing timeline is flexible.',
  ),
  inbound(
    11,
    9,
    [16, 0],
    'Payoff and account numbers',
    'My account number is 4417 8823 9910 5521; please confirm the payoff.',
  ),
  inbound(
    15,
    8,
    'newsletter@marine-trade-weekly.test',
    'This week in marine trade',
    'News digest.',
  ),
  inbound(
    5,
    13,
    'owner@sandpiper-cafe.test',
    'Second location',
    'We are opening a second cafe in the spring and want to talk about a loan.',
  ),
  outbound(18, 15, [20, 0], 'Thank you', 'It was a pleasure closing this with you.'),
];

export type DemoMailbox = {
  mailbox: string;
  messages: readonly DemoMessage[];
};

export const DEMO_MAILBOXES: readonly DemoMailbox[] = DEMO_USERS.map((user) => {
  const messages = user.key === 'priya' ? PRIYA : user.key === 'tom' ? TOM : [];
  return { mailbox: user.email, messages };
});

/** The address a message's counterpart writes from or is written to. */
export function counterpartAddress(message: DemoMessage): string {
  return typeof message.from === 'string' ? message.from : demoContactEmail(...message.from);
}
