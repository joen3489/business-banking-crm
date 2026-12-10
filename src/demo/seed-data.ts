/**
 * Everything the demo shows is made up: no real person, company or address. Email domains end in
 * ".test", which can never be registered. Dates are offsets from today, so the demo always looks
 * current. Deals, loans, tasks and activity are in `seed-data-work.ts`.
 */
import type { Role } from '../auth/actor.ts';

/** The demo credit union's own domain; mail on it is internal and never logged. */
export const DEMO_STAFF_DOMAIN = 'cu-demo.test';

export type DemoUserKey = 'dana' | 'marcus' | 'priya' | 'tom' | 'lena';

export type DemoUser = { key: DemoUserKey; name: string; role: Role; email: string };

function user(key: DemoUserKey, name: string, role: Role): DemoUser {
  const email = `${name.toLowerCase().replace(' ', '.')}@${DEMO_STAFF_DOMAIN}`;
  return { key, name, role, email };
}

export const DEMO_USERS: readonly DemoUser[] = [
  user('dana', 'Dana Whitlock', 'admin'),
  user('marcus', 'Marcus Oyelaran', 'manager'),
  user('priya', 'Priya Nair', 'banker'),
  user('tom', 'Tom Reyes', 'banker'),
  user('lena', 'Lena Hofstad', 'analyst'),
];

/** A contact on a company: first name, last name, title and the role at the company. */
export type SeedContact = readonly [first: string, last: string, title: string, role: string];

export type SeedCompany = {
  name: string;
  industry: string;
  entity: string;
  city: string;
  state: string;
  revenueDollars: number;
  employees: number;
  owner: 'priya' | 'tom';
  contacts: readonly [SeedContact, SeedContact];
};

type Place = readonly [city: string, state: string];
type Size = readonly [revenueDollars: number, employees: number];

function company(
  name: string,
  industry: string,
  place: Place,
  size: Size,
  owner: 'priya' | 'tom',
  contacts: readonly [SeedContact, SeedContact],
): SeedCompany {
  const [city, state] = place;
  const [revenueDollars, employees] = size;
  const entity = revenueDollars > 8_000_000 ? 'c_corp' : 'llc';
  return { name, industry, entity, city, state, revenueDollars, employees, owner, contacts };
}

export const SEED_COMPANIES: readonly SeedCompany[] = [
  company('Brindle Creek Bakery', 'Food production', ['Dayton', 'OH'], [2_400_000, 24], 'priya', [
    ['Nora', 'Castellan', 'Owner', 'owner'],
    ['Eli', 'Brandvold', 'Bookkeeper', 'bookkeeper'],
  ]),
  company(
    'Cobalt Ridge Machining',
    'Precision manufacturing',
    ['Toledo', 'OH'],
    [9_800_000, 61],
    'priya',
    [
      ['Gideon', 'Marsh', 'President', 'owner'],
      ['Imani', 'Okoro', 'Controller', 'controller'],
    ],
  ),
  company('Larkspur Dental Group', 'Healthcare', ['Columbus', 'OH'], [4_100_000, 32], 'priya', [
    ['Anika', 'Sorensen', 'Managing partner', 'owner'],
    ['Wes', 'Tillman', 'Practice manager', 'officer'],
  ]),
  company('Tallgrass Farm Supply', 'Agriculture supply', ['Lima', 'OH'], [6_700_000, 38], 'priya', [
    ['Harlan', 'Pruitt', 'Owner', 'owner'],
    ['Delia', 'Voss', 'CFO', 'cfo'],
  ]),
  company(
    'Meridian Point Logistics',
    'Trucking and logistics',
    ['Fort Wayne', 'IN'],
    [14_200_000, 92],
    'priya',
    [
      ['Rafael', 'Quintero', 'CEO', 'owner'],
      ['Joanna', 'Liebert', 'Controller', 'controller'],
    ],
  ),
  company('Foxglove Landscaping', 'Landscaping', ['Bloomington', 'IN'], [1_900_000, 21], 'priya', [
    ['Tessa', 'Moriarty', 'Owner', 'owner'],
    ['Cal', 'Duffy', 'Operations lead', 'employee'],
  ]),
  company('Ironwood Fabrication', 'Metal fabrication', ['Gary', 'IN'], [7_300_000, 47], 'priya', [
    ['Bram', 'Ostrowski', 'Owner', 'owner'],
    ['Lucia', 'Fenwick', 'Office manager', 'bookkeeper'],
  ]),
  company(
    'Saltmarsh Seafood Co',
    'Wholesale food',
    ['Baltimore', 'MD'],
    [11_500_000, 55],
    'priya',
    [
      ['Mirabel', 'Dacosta', 'President', 'owner'],
      ['Teo', 'Lindgren', 'CFO', 'cfo'],
    ],
  ),
  company('Quillfeather Print Studio', 'Printing', ['Pittsburgh', 'PA'], [2_800_000, 19], 'priya', [
    ['Odette', 'Prewitt', 'Owner', 'owner'],
    ['Simon', 'Achterberg', 'Production manager', 'employee'],
  ]),
  company('Northfield Veterinary Clinic', 'Veterinary', ['Erie', 'PA'], [3_300_000, 26], 'priya', [
    ['Callum', 'Rees', 'Owner', 'owner'],
    ['Paloma', 'Ibarra', 'Clinic administrator', 'officer'],
  ]),
  company(
    'Amberlight Property Partners',
    'Real estate',
    ['Cleveland', 'OH'],
    [5_200_000, 12],
    'priya',
    [
      ['Warren', 'Kessler', 'Managing member', 'owner'],
      ['Yara', 'Benedetti', 'Asset manager', 'officer'],
    ],
  ),
  company('Kestrel Auto Repair', 'Automotive service', ['Akron', 'OH'], [2_100_000, 17], 'priya', [
    ['Dominic', 'Strand', 'Owner', 'owner'],
    ['Ruth', 'Abernathy', 'Bookkeeper', 'bookkeeper'],
  ]),
  company(
    'Wren and Alder Architects',
    'Professional services',
    ['Madison', 'WI'],
    [3_900_000, 22],
    'priya',
    [
      ['Sabine', 'Holloway', 'Principal', 'owner'],
      ['Idris', 'Calloway', 'Operations director', 'officer'],
    ],
  ),
  company('Pinecrest Senior Living', 'Senior care', ['Green Bay', 'WI'], [12_600_000, 88], 'tom', [
    ['Beatrix', 'Nakamura', 'Executive director', 'officer'],
    ['Hollis', 'Garrity', 'CFO', 'cfo'],
  ]),
  company('Bluebell Childcare Centers', 'Childcare', ['Rockford', 'IL'], [4_800_000, 45], 'tom', [
    ['Marisol', 'Ferreira', 'Owner', 'owner'],
    ['Quentin', 'Abbott', 'Business manager', 'controller'],
  ]),
  company('Harrow Street Brewing', 'Beverage', ['Milwaukee', 'WI'], [3_600_000, 29], 'tom', [
    ['Declan', 'Mooney', 'Co-founder', 'owner'],
    ['Priscilla', 'Yoon', 'Finance lead', 'controller'],
  ]),
  company(
    'Copperline Electric',
    'Electrical contractor',
    ['Joliet', 'IL'],
    [8_400_000, 52],
    'tom',
    [
      ['Anselm', 'Vukovic', 'Owner', 'owner'],
      ['Greta', 'Halvorsen', 'Office manager', 'bookkeeper'],
    ],
  ),
  company(
    'Sundial Solar Installers',
    'Solar installation',
    ['Peoria', 'IL'],
    [6_100_000, 34],
    'tom',
    [
      ['Kaito', 'Brennan', 'Founder', 'owner'],
      ['Ursula', 'Peralta', 'CFO', 'cfo'],
    ],
  ),
  company('Gable and Finch Hardware', 'Retail', ['Springfield', 'IL'], [5_500_000, 37], 'tom', [
    ['Ignatius', 'Rowe', 'Owner', 'owner'],
    ['Cordelia', 'Whitaker', 'Store manager', 'employee'],
  ]),
  company(
    'Rookery Coffee Roasters',
    'Food and beverage',
    ['Kalamazoo', 'MI'],
    [2_700_000, 23],
    'tom',
    [
      ['Soren', 'Ahlberg', 'Owner', 'owner'],
      ['Maeve', 'Delacroix', 'Operations manager', 'officer'],
    ],
  ),
  company(
    'Driftwood Marine Services',
    'Marine services',
    ['Traverse City', 'MI'],
    [4_400_000, 28],
    'tom',
    [
      ['Phineas', 'Gallagher', 'Owner', 'owner'],
      ['Linnea', 'Sandoval', 'Controller', 'controller'],
    ],
  ),
  company('Halcyon Physical Therapy', 'Healthcare', ['Lansing', 'MI'], [3_100_000, 24], 'tom', [
    ['Rosalind', 'Eberhart', 'Owner', 'owner'],
    ['Napoleon', 'Achebe', 'Billing manager', 'bookkeeper'],
  ]),
  company('Ashgrove Orchards', 'Agriculture', ['Grand Rapids', 'MI'], [3_800_000, 41], 'tom', [
    ['Thaddeus', 'Linden', 'Owner', 'owner'],
    ['Wilhelmina', 'Cho', 'Farm manager', 'officer'],
  ]),
  company(
    'Millstone Title and Escrow',
    'Title services',
    ['Indianapolis', 'IN'],
    [2_300_000, 15],
    'tom',
    [
      ['Corinne', 'Valdez', 'President', 'owner'],
      ['Bastian', 'Hollander', 'Closing manager', 'officer'],
    ],
  ),
  company('Zephyr Cold Storage', 'Cold storage', ['Louisville', 'KY'], [16_800_000, 74], 'tom', [
    ['Evander', 'Prentiss', 'CEO', 'owner'],
    ['Fiona', 'Kowalczyk', 'CFO', 'cfo'],
  ]),
];

function slug(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');
}

/** The email a seeded contact has: first.last at a ".test" domain named for the company. */
export function demoContactEmail(companyIndex: number, contactIndex: 0 | 1): string {
  const found = SEED_COMPANIES[companyIndex];
  const contact = found?.contacts[contactIndex];
  if (!found || !contact) {
    throw new Error(`No demo contact at ${companyIndex}/${contactIndex}`);
  }
  return `${slug(contact[0])}.${slug(contact[1])}@${slug(found.name)}.test`;
}

export type SeedReferralSource = { kind: string; name: string; owner: 'priya' | 'tom' };

export const SEED_REFERRAL_SOURCES: readonly SeedReferralSource[] = [
  { kind: 'broker', name: 'Voss Commercial Brokerage', owner: 'priya' },
  { kind: 'broker', name: 'Tidewater Capital Advisors', owner: 'tom' },
  { kind: 'cpa', name: 'Okafor and Lindqvist CPAs', owner: 'priya' },
  { kind: 'cpa', name: 'Brightwater Tax Partners', owner: 'tom' },
  { kind: 'attorney', name: 'Hale Ostrander Law', owner: 'priya' },
  { kind: 'attorney', name: 'Pemberton Reyes Legal', owner: 'tom' },
];
