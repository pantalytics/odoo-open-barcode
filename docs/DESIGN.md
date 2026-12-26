# Open Barcode: design

Written by Rutger's AI agent (Pantalytics), not reviewed by a human.

## Goal

A warehouse worker on Odoo 19 Community receives, picks, moves and counts with a scanner or a phone, without touching the
keyboard, and without a wrong quantity ending up in the stock. It fits what somebody knows who comes from Enterprise.

**Done:**
1. With a scanner (that types like a keyboard) or a phone's camera: receipt, delivery, internal move, pick/pack/ship, batch
   or wave when installed, inventory count; with lots, serial numbers, packages, locations and several units of measure.
2. Wrong barcode, too many, wrong lot, wrong location: seen and heard at once, and nothing is booked by mistake.
3. A 300 line receipt feels immediate; a dropped network loses no scan and books none twice.
4. Migrate: barcodes, nomenclatures and the settings per operation type of an Enterprise backup do what they did.

## Parts

| Module | What | Licence |
|---|---|---|
| `pan_barcode` | The scanning screens. Depends on `stock`, `barcodes`, `barcodes_gs1_nomenclature` | LGPL-3 |
| `pan_barcode_batch`, `pan_barcode_mrp` | Install themselves: batches and waves; components and finished products of a manufacturing order | LGPL-3 |

## Decisions

1. **Standard stock underneath.** The app writes `stock.move.line` and `stock.quant` through Odoo's own methods and validates with Odoo's
   own button, with its own questions (backorder, lots). No stock logic of our own, no override of how Odoo reserves.
2. **One screen, in Owl:** a list of lines, the one you are on, big buttons, a clear sign and sound for right and wrong. Made for a
   390 px phone and a rugged scanner first; works with gloves and in the sun: large, high contrast.
3. **What a scan means** is decided in one place on the client from data loaded at the start (product, lot, package, location, GS1 with its
   parts, command), so it works at scanning speed. Unknown ones go to the server once.
4. **More than asked** is never silent: a clear question once per line. A product that is not on the document: a question too, or
   refused when the operation type says so.
5. **Saving:** every scan is kept on the device first and sent in order with its own number; the server takes each number once, whoever sends it.
   **The server keeps what each number booked, and everything later names the number.** An undo, a shelf or a package says "of these scans", never "of
   pieces that look like this": the browser does not describe again what it thinks the server did. A scan carries what the screen showed and what was
   meant: place, lot, package, transfer, the quantity seen, and only the questions that were really answered with yes (`yes`). The server checks the
   same things and refuses what was not answered. Its answer says what was booked (`booked`), and the screen goes on from that.
   Every document has its own queue, sent in its own company: one that fails never holds up another.
6. **Settings per operation type** (order of scanning, location required, extra products allowed, allow full reservation, ...), with safe defaults that need no setup.
7. **Rights** are those of Inventory; the app opens nothing extra, also not over RPC.
8. Barcodes for commands (validate, cancel, next, print) can be printed on one sheet.
9. The camera uses what Odoo Community already ships; if it does not work on a browser, say so.

## Decided while building

- **A package or location after products is for those products**, a location before products for what comes. The next products start again.
- **A product scanned by itself on an unplanned transfer** needs no question: nothing was asked. New opens an empty transfer of yours again if there is one.
- **A lot number goes before a product only while a product waits for its lot.** The same number on two products: the product scanned last.
- **Questions are not answered by a scan** of a product: that sounds the alarm. Only Yes and No, on the screen or from the sheet.
- **The scans the server took are kept 90 days** by their number (`pan.barcode.scan`), refusals too: a scan sent again gets the same answer.
- **Undo puts the quantity back on a line that waits**, as it was reserved. It does not reserve again, so it never takes another transfer's goods.
- **A batch is one document.** Each piece says for which transfer; one package is for one transfer; a product nobody asked for is refused. A transfer
  of which nothing was scanned is named first and then leaves the batch, as Odoo does.
- **A count is applied by the counter**, per location; what somebody moved since is counted again. Blind count is a setting of the company.
- **A transfer of another company** is not named; who may work in that company is told which one to switch to.
- **The scan counts in the unit of what was scanned** (a box, a piece). Odoo rounds units to their decimals: 17 pieces of an order in dozens leave a
  rest of 0.58 dozen.
- **Target: 100 ms** from the last key to the screen with 300 lines, on a processor 4 times slower than a laptop's.
- Chat windows of Odoo are hidden while the app is open: they lie over the buttons on a phone.

## Open

- `pan_barcode_mrp` is not built.
- Migrate (done 4): barcodes, packagings and nomenclatures are Community's own fields and stay. The settings per operation type of an Enterprise
  backup are not carried over to the `pan_barcode_` fields yet: that mapping belongs in Migrate.
- The camera was tried with a film of a label in Chromium, not on a real phone. No rugged scanner was tried either.

## Rules

Our fields on others' models carry `pan_`. Odoo Enterprise's code is never opened, copied or quoted, and neither is
the code of other vendors' apps for the same job: work from this page, the public user documentation, Community's code and
the OCA's (with its licence and credit). Public repository: no customer names. English, no em-dashes. A Python file stays under
500 lines. Standard Odoo words and widgets, no explaining sentences on the screen.
