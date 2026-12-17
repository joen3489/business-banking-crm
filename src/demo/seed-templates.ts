/** Demo email templates, made through the real commands: two shared and one personal. */
import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { Actor } from '../auth/actor.ts';
import { runCommand } from '../commands/index.ts';

type Template = { name: string; subject: string; body: string };

const SHARED: readonly Template[] = [
  {
    name: 'Intro to business banking',
    subject: 'Introduction from {{banker.name}}, business banking',
    body: [
      'Hi {{contact.first_name}},',
      "I'm {{banker.name}} on the business banking team. I would like to learn how {{company.name}} handles its banking today and see where we can help with lending, deposits or treasury.",
      'Do you have 20 minutes this week for a call?',
      'Thank you,\n{{banker.name}}\n{{banker.email}}',
    ].join('\n\n'),
  },
  {
    name: 'Document request',
    subject: 'Documents for {{deal.name}}',
    body: [
      'Hi {{contact.first_name}},',
      'To keep {{deal.name}} ({{deal.amount}}) moving, please send the following by the end of next week:',
      '- Last two years of business tax returns\n- Year-to-date profit and loss statement\n- Current debt schedule',
      'Thank you,\n{{banker.name}}',
    ].join('\n\n'),
  },
  {
    name: 'Outstanding documents',
    subject: 'Documents still needed for {{deal.name}}',
    body: [
      'Hi {{contact.first_name}},',
      'Thank you for what you have sent so far. To keep {{deal.name}} moving, we still need:',
      '{{deal.outstanding_items}}',
      'Thank you,\n{{banker.name}}',
    ].join('\n\n'),
  },
  {
    name: 'Follow-up after intro',
    subject: 'Following up, {{contact.first_name}}',
    body: [
      'Hi {{contact.first_name}},',
      'I wrote a few days ago about how the business banking team can work with {{company.name}}. If it helps, I can send a one-page overview of our lending and treasury options.',
      'Thank you,\n{{banker.name}}',
    ].join('\n\n'),
  },
  {
    name: 'Closing the loop',
    subject: 'Should I close the loop, {{contact.first_name}}?',
    body: [
      'Hi {{contact.first_name}},',
      'I have not heard back, so I will stop writing. If business banking becomes useful for {{company.name}}, reply here and I will pick it up.',
      'Thank you,\n{{banker.name}}\n{{banker.email}}',
    ].join('\n\n'),
  },
];

const PERSONAL: Template = {
  name: 'Quick check-in',
  subject: 'Checking in, {{contact.first_name}}',
  body: 'Hi {{contact.first_name}},\n\nIt has been a while since we spoke on {{today}}. Is there anything {{company.name}} needs from us?\n\n{{banker.name}}',
};

function create(db: DatabaseSync, actor: Actor, scope: string, template: Template): void {
  runCommand(db, actor, {
    command: 'emailTemplate.create',
    idempotencyKey: randomUUID(),
    input: { ...template, scope },
  });
}

export function seedTemplates(db: DatabaseSync, manager: Actor, banker: Actor): void {
  SHARED.forEach((template) => create(db, manager, 'shared', template));
  create(db, banker, 'personal', PERSONAL);
}
