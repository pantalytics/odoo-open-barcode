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
| `pan_barcode_batch`, `pan_barcode_mrp` | Install themselves: batches; components and finished products of a manufacturing order | LGPL-3 |

## Decisions

1. **Standard stock underneath.** The app writes `stock.move.line` and `stock.quant` through Odoo's own methods and validates with Odoo's
   own button, with its own questions (backorder, lots). No stock logic of our own, no override of how Odoo reserves.
2. **One screen, in Owl:** a list of lines, the one you are on, big buttons, a clear sign and sound for right and wrong. Made for a
   390 px phone and a rugged scanner first; works with gloves and in the sun: large, high contrast.
3. **What a scan means** is decided in one place on the client from data loaded at the start (product, lot, package, location, GS1 with its
   parts, command), so it works at scanning speed. Unknown ones go to the server once.
4. **More than asked** is never silent: a clear question once per line. A product that is not on the document: a question too, or
   refused when the operation type says so.
5. **Saving:** every scan is kept on the device first and sent in order with its own number; the server takes each number once. Two people on one
   document see each other's lines; a conflict is shown, never overwritten in silence.
6. **Settings per operation type** (order of scanning, location required, extra products allowed, allow full reservation, ...), with safe defaults that need no setup.
7. **Rights** are those of Inventory; the app opens nothing extra, also not over RPC.
8. Barcodes for commands (validate, cancel, next, print) can be printed on one sheet.
9. The camera uses what Odoo Community already ships; if it does not work on a browser, say so.

## Rules

Our fields on others' models carry `pan_`. Odoo Enterprise's code is never opened, copied or quoted, and neither is
the code of other vendors' apps for the same job: work from this page, the public user documentation, Community's code and
the OCA's (with its licence and credit). Public repository: no customer names. English, no em-dashes. A Python file stays under
500 lines. Standard Odoo words and widgets, no explaining sentences on the screen.
