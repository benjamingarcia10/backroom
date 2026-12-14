import { MODULES } from '../../src/shared/domain.ts'
import type { Fixture } from './types.ts'

const hour = (h: number, m = 0) => h * 60 + m

const weekdays = (days: number[], opens: number, closes: number) => days.map((weekday) => ({ weekday, opens, closes }))

const OWNER = 'per-demo-owner'
const MANAGER = 'per-demo-manager'
const TEO = 'per-demo-staff-1'
const PRIYA = 'per-demo-staff-2'
const JONAH = 'per-demo-staff-3'
const MEI = 'per-demo-staff-4'

const MORNING = [hour(9), hour(13, 30)] as const
const AFTERNOON = [hour(13, 30), hour(18)] as const
const FULL_DAY = [hour(9), hour(17)] as const
const SATURDAY = [hour(10), hour(16)] as const

/** The same shift on several days of a week. Day 0 is the first day of the week, a Monday here. */
const on = (personId: string, days: number[], [starts, ends]: readonly [number, number], note?: string) =>
  days.map((day) => ({ personId, day, starts, ends, ...(note ? { note } : {}) }))

/** Maple & Finch, an invented shop with two locations, six invented people, a few posts and a short handbook. */
export const demo: Fixture = {
  business: {
    name: 'Maple & Finch',
    timeZone: 'America/Chicago',
    weekStart: 1,
    payPeriod: 'biweekly',
    payPeriodAnchor: '2026-01-05',
    modules: [...MODULES],
  },
  locations: [
    {
      id: 'loc-demo-main-street',
      name: 'Main Street',
      address: '100 Example Street',
      hours: [...weekdays([1, 2, 3, 4, 5], hour(9), hour(18)), ...weekdays([6], hour(10), hour(16))],
    },
    {
      id: 'loc-demo-riverside',
      name: 'Riverside',
      address: '200 Sample Avenue',
      hours: [...weekdays([2, 3, 4, 5, 6], hour(11), hour(20)), ...weekdays([0], hour(11), hour(17))],
    },
  ],
  people: [
    { id: 'per-demo-owner', email: 'owner@example.com', displayName: 'Rowan Vale', role: 'owner', state: 'active' },
    { id: 'per-demo-manager', email: 'manager@example.com', displayName: 'Imani Brook', role: 'manager', state: 'active' },
    { id: 'per-demo-staff-1', email: 'staff1@example.com', displayName: 'Teo Marsh', role: 'staff', state: 'active' },
    { id: 'per-demo-staff-2', email: 'staff2@example.com', displayName: 'Priya Lark', role: 'staff', state: 'active' },
    { id: 'per-demo-staff-3', email: 'staff3@example.com', displayName: 'Jonah Reed', role: 'staff', state: 'active' },
    { id: 'per-demo-staff-4', email: 'staff4@example.com', displayName: 'Mei Hollis', role: 'staff', state: 'invited' },
  ],
  shiftTemplates: [
    { id: 'tpl-demo-morning', name: 'Morning', starts: MORNING[0], ends: MORNING[1] },
    { id: 'tpl-demo-afternoon', name: 'Afternoon', starts: AFTERNOON[0], ends: AFTERNOON[1] },
    { id: 'tpl-demo-full-day', name: 'Full day', starts: FULL_DAY[0], ends: FULL_DAY[1] },
  ],
  schedule: [
    {
      locationId: 'loc-demo-main-street',
      week: 0,
      state: 'published',
      shifts: [
        ...on(OWNER, [0, 2, 4], FULL_DAY),
        ...on(MANAGER, [1, 3], FULL_DAY),
        ...on(MANAGER, [5], SATURDAY),
        ...on(TEO, [0, 1, 3], MORNING),
        ...on(TEO, [5], SATURDAY, 'Stock delivery at 11'),
        ...on(PRIYA, [0, 2, 4], AFTERNOON),
        ...on(JONAH, [1, 3], AFTERNOON),
        ...on(JONAH, [4], MORNING),
      ],
    },
    {
      locationId: 'loc-demo-riverside',
      week: 0,
      state: 'published',
      shifts: [...on(JONAH, [2], [hour(11), hour(17)]), ...on(PRIYA, [5], [hour(11), hour(20)]), ...on(MEI, [6], [hour(11), hour(17)])],
    },
    {
      locationId: 'loc-demo-main-street',
      week: 1,
      state: 'draft',
      shifts: [
        ...on(OWNER, [0, 2], FULL_DAY),
        ...on(MANAGER, [1, 3, 4], FULL_DAY),
        ...on(TEO, [0, 1], MORNING),
        ...on(PRIYA, [0, 2], AFTERNOON),
        ...on(JONAH, [3], AFTERNOON),
      ],
    },
  ],
  announcements: [
    {
      id: 'ann-demo-holiday-hours',
      title: 'Holiday hours start next week',
      body: [
        'From Monday both shops open an hour earlier and close an hour later.',
        '',
        '- **Main Street:** 8 AM to 7 PM on weekdays',
        '- **Riverside:** 10 AM to 9 PM, Tuesday to Saturday',
        '',
        'The schedule already shows the longer shifts. Tell a manager by Friday if a new time does not work for you.',
      ].join('\n'),
      pinned: true,
      authorId: 'per-demo-manager',
      postedAt: '2026-12-08T15:00:00.000Z',
      readBy: ['per-demo-owner', 'per-demo-staff-2'],
    },
    {
      id: 'ann-demo-returns',
      title: 'Returns policy updated',
      body: 'Store credit now lasts a full year. The **Returns policy** page in the handbook has the new wording. Read it before your next shift on the till.',
      pinned: false,
      authorId: 'per-demo-owner',
      postedAt: '2026-12-10T17:30:00.000Z',
      readBy: ['per-demo-manager'],
    },
    {
      id: 'ann-demo-stockroom',
      title: 'Stockroom shelves moved',
      body: 'Gift wrap and bags now live on the left-hand shelves by the back door. Seasonal stock is on the top row, labelled by week.',
      pinned: false,
      authorId: 'per-demo-manager',
      postedAt: '2026-12-11T14:00:00.000Z',
      readBy: ['per-demo-staff-3'],
    },
  ],
  handbook: [
    {
      id: 'hb-demo-opening',
      title: 'Opening routine',
      body: [
        'Allow 30 minutes before the doors open. Work through the steps in order and tick the opening checklist as you go.',
        '',
        '## Before you unlock',
        '',
        '1. Come in through the back door and switch off the alarm within 30 seconds.',
        '2. Turn on the lights at the panel by the stockroom.',
        '3. Walk the shop floor and check that nothing was left out overnight.',
        '',
        '## The till',
        '',
        '- Count the float and write the total in the shift log.',
        '- Check that the card reader is charged and connected.',
        '- Put a fresh roll in the receipt printer if the current one shows a coloured stripe.',
        '',
        '## The shop floor',
        '',
        'Straighten the front tables and refill anything that sold out yesterday. Face the shelves so labels point forward.',
        '',
        '### Window display',
        '',
        'Switch on the window lights and check the display against the photo in the stockroom.',
        '',
        '## Unlocking',
        '',
        'Unlock the front door on the hour, not before. Flip the sign to **Open** and put out the board on the pavement.',
        '',
        '> If anything is broken or missing, tell the manager on duty before you open.',
      ].join('\n'),
    },
    {
      id: 'hb-demo-fitting-rooms',
      title: 'Fitting room routine',
      body: [
        'One person looks after the fitting rooms on every shift.',
        '',
        '## Letting customers in',
        '',
        '- Up to five items each. Give the customer a numbered tag that matches the count.',
        '- Note the cubicle number on the board.',
        '',
        '## Between customers',
        '',
        'Clear the cubicle, put hangers back on the rail and return anything not bought to the floor within the hour.',
        '',
        '## Closing the fitting rooms',
        '',
        'Close the fitting rooms 15 minutes before the shop closes. Check every cubicle, behind every curtain, for forgotten items and put them in the lost property box.',
      ].join('\n'),
    },
    {
      id: 'hb-demo-returns',
      title: 'Returns policy',
      body: [
        'Customers can return most items within **30 days** with a receipt.',
        '',
        '## With a receipt',
        '',
        'Refund to the original payment method. Card refunds take up to five working days to reach the customer.',
        '',
        '## Without a receipt',
        '',
        'Offer store credit at the current selling price. Store credit lasts one year.',
        '',
        '## Items we cannot take back',
        '',
        '| Item | Why |',
        '| --- | --- |',
        '| Gift cards | They work like cash |',
        '| Earrings | Hygiene |',
        '| Sale items marked final | They were sold as seen |',
        '',
        'Ask the manager on duty about anything else.',
      ].join('\n'),
    },
  ],
  checklists: [
    {
      id: 'chk-demo-main-opening',
      locationId: 'loc-demo-main-street',
      name: 'Opening',
      weekdays: [1, 2, 3, 4, 5, 6],
      items: [
        'Turn off the alarm and unlock the front door',
        'Lights and music on',
        'Count the float into the till',
        'Check the answering machine and email',
        'Walk the floor and face the shelves',
        'Turn the sign to Open',
      ],
    },
    {
      id: 'chk-demo-main-closing',
      locationId: 'loc-demo-main-street',
      name: 'Closing',
      weekdays: [1, 2, 3, 4, 5, 6],
      items: [
        'Turn the sign to Closed',
        'Count the till and fill in the cash sheet',
        'Put the takings in the safe',
        'Sweep the floor',
        'Take out the rubbish',
        'Lights off, set the alarm and lock up',
      ],
    },
    {
      id: 'chk-demo-riverside-opening',
      locationId: 'loc-demo-riverside',
      name: 'Opening',
      weekdays: [0, 2, 3, 4, 5, 6],
      items: ['Unlock and turn off the alarm', 'Count the float', 'Put the sandwich board outside'],
    },
  ],
  recurringTasks: [
    { id: 'rec-demo-recycling', locationId: 'loc-demo-main-street', title: 'Take the recycling out', weekdays: [1, 4] },
    { id: 'rec-demo-windows', locationId: 'loc-demo-main-street', title: 'Clean the front windows', weekdays: [5] },
  ],
  tasks: [
    { id: 'task-demo-price', locationId: 'loc-demo-main-street', title: 'Price the new delivery', offset: 0, personId: TEO },
    { id: 'task-demo-display', locationId: 'loc-demo-main-street', title: 'Refresh the window display', offset: 0 },
    { id: 'task-demo-supplier', locationId: 'loc-demo-main-street', title: 'Call the supplier about the late order', offset: 0, personId: OWNER },
  ],
  logFields: [
    { id: 'log-demo-customers', label: 'Customers served', kind: 'number', required: true, min: 0, max: 2000 },
    { id: 'log-demo-deliveries', label: 'Deliveries arrived', kind: 'times' },
    { id: 'log-demo-floor', label: 'Shop floor checked', kind: 'yes_no' },
    { id: 'log-demo-notes', label: 'Notes for the next shift', kind: 'text' },
  ],
  // Four weeks of counts at Main Street, so the trend has something to show.
  logEntries: Array.from({ length: 28 }, (_, index) => ({
    id: `log-demo-customers-${index + 1}`,
    fieldId: 'log-demo-customers',
    personId: index % 2 === 0 ? TEO : PRIYA,
    locationId: 'loc-demo-main-street',
    offset: -(index + 1),
    value: 40 + ((index * 17) % 31),
  })),
}
