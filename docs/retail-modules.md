# Retail modules, deferred

These modules are out of the first release. This page records what they must cover and the questions to settle, so the design pass can start from here.

The requirements come from a real shop's spreadsheet, read on 2026-12-13. That workbook had 17 tabs and no formula that linked one tab to another. Every fact below was retyped by hand in several places.

## Why they are deferred

- Inventory is the largest piece of the workbook. Six of the 17 tabs describe stock.
- The shop also runs a point-of-sale system. Any inventory module has to decide which system owns the count.
- Scheduling pain is daily and has no such dependency, so it ships first.

## Inventory

**What the spreadsheet did.**

- One master list of items, each a design, size and colour with a price and a quantity.
- A cell of text codes per item logged every change, such as a date followed by `+1in` for incoming or `c` for a card sale. Staff then changed the quantity by hand.
- Separate tabs repeated the same items for a second location, for the shop floor by rack, for incoming shipments, for outgoing transfers and for a sale list.
- Incoming shipments carried a checklist per line. Point of sale updated, inventory updated, on the floor, each with a name and date.
- Outgoing transfers carried stock before, quantity taken and stock after, with a received tick from the other location.
- A "last piece" flag told staff to refill the floor or mark a design as gone.

**What the module needs.**

- An item table with variants, a price and optional attributes that each business names.
- Stock per location, derived from a movement log. Movement kinds are incoming, outgoing, sold, hold, repair, exchange and count correction.
- Transfers between locations, with a sent step and a received step.
- A floor view that groups items by a place the business defines, such as a rack.
- A count workflow that compares a physical count with the derived stock and records the correction.
- Sale lists as a saved filter with a discount, not a copy of the items.

**Questions for the design pass.**

- Does the point-of-sale system own the stock count, with Backroom reading from it, or does Backroom own it?
- Is there an import or API for the point-of-sale system in use, and is it common enough across small shops to build on?
- How are variants modelled for businesses that do not sell by size and colour?
- Does a shift log entry such as a rack count belong to inventory once this module exists?

## Holds, repairs and special orders

**What the spreadsheet did.** One tab listed an item, a customer name, a phone number, a hold date, a last-piece flag, a free-text status and follow-up notes signed by staff. Nothing marked a row as open or closed.

**What the module needs.**

- A record with a kind (hold, repair or special order), an item, a customer contact, a due or expiry date and a state.
- States are open, ready, collected, released and cancelled.
- A follow-up log of dated notes, each with its author.
- A list of open records that are past their date.

**Questions for the design pass.**

- Customer contact details are personal data. Decide who can see them, how long they are kept and how they are removed.
- Should a hold reserve stock in the inventory module?

## Store credit and gift cards

**What the spreadsheet did.** One tab listed the date issued, the amount pending, the amount used, the employee, the kind, the original order or invoice number, the items returned and the date used. Corrections were written as notes beside the row.

**What the module needs.**

- A credit record with an issued amount, a kind and a reference to the original sale.
- Redemptions as separate rows, so the balance is calculated and partial use works.
- A lookup by customer or code at the till.

**Questions for the design pass.**

- Does the point-of-sale system already issue gift cards, which would make this module a duplicate?
- Are credits tied to a named customer or to a code on a slip?

## Cash sales log and deposits

**What the spreadsheet did.** A new tab each month listed sales taken in cash or by bank transfer, with free-text items. Another tab listed bank deposits by month with a note and the owner's confirmation.

**What the module needs.**

- A sale entry with a date, a payment method the business defines, an amount and a note.
- A deposit entry with a date, an amount and a confirmation by the owner.
- A reconciliation view per period that compares cash taken with cash deposited.

**Questions for the design pass.**

- Should a sale entry reduce stock once inventory exists?
- Is this module only for payments that bypass the point-of-sale system?

## How these fit the first release

- Each module is a switch in the business settings, like the first-release modules.
- The first release already has locations, people, roles and an audit trail. The retail modules reuse them.
- The spreadsheet importer in the first release is built per tab kind. Each retail module adds its own importer.
