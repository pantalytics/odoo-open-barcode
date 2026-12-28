# Parity with Enterprise's Barcode

Written by Rutger's AI agent (Pantalytics), not reviewed by a human.

What the public Odoo 19 documentation and the release notes of 16 to 19 describe for Barcode, against what this app does. Read on 27-12-2026.
There: SCENARIOS.md shows it. Order: what a small European company uses most comes first.

| Feature | Enterprise | Here | What, or why not | Order |
|---|---|---|---|---|
| Receipts, deliveries, internal transfers, each step of a route | Scan, type a quantity, validate, backorder | there | R01 to R13, M01 to M08 | |
| Transfers from scratch | New, by button | there | H07 | |
| Lots, serial numbers, packages, owners, units, packagings | Scan them | there | L, P, R10, M08 | |
| GS1 and default nomenclature, weights | As the nomenclature says | there | G01 to G07 | |
| What is where | Scan a product, lot, package or location on the first screen | there | H04 | |
| Batch and wave | One screen for all transfers | there | M09, T02; one row for a product and place over all transfers. A batch is made in Inventory, as there | |
| Filter a list | Scan a product, package or transfer on the list of an operation type | there | H11 | |
| Manufacturing orders | Components, product, by-products, new orders | there | W01 to W25 | |
| Returns | Return slip and return code | there | M11 | |
| Commands | Validate, cancel, put in pack, print, main menu | there | X06 | |
| Product picture, sounds, camera | On the screen | there | X07 | |
| Without network, two people at once | Not described | there | N01 to T25: more than Enterprise describes | |
| Counts that were requested | Number on the button, the assigned user sees what to count | there | C09 C12 C13 | 1 |
| Count Entire Locations | Off: only what was requested; on: all of the location | there | A box in the menu of the count. C10 | 1 |
| Expected quantity in a count | Hidden, shown when the request says so | there | Odoo's own, and a setting of the company that hides it always. C11 | 1 |
| Enter a barcode by hand | A field to type the code | there | E01, E02: on the first screen, in lists and in a document, commands too | |
| Add Product | Choose product, quantity and location without a barcode | there | E06 to E08 | |
| Location and lot by hand | Choose the source or destination, type the lot | there | E08, E09 | |
| Settings per operation type | What must be scanned: source, product, lot, package, destination; extra products | there | S02, S05. See For Migrate | |
| Barcode of an operation type | On a receipt or internal transfer: a new one; on deliveries: the list | there | H05, W26: also a new manufacturing order | |
| Sheet with operation types | Printed with the commands | there | S03 | |
| Print | Operations, delivery slip, labels of products, lots and packages | there | P20, P25: with the reports of Community | |
| Scrap | A command on a transfer | there | P21, P22, W14: also after Validate | |
| Several serial numbers in one code | A code with all numbers of a box | there | Q01 to Q07: all of it or nothing, on transfers, batches, counts and orders; printed for lots and for a transfer | |
| Instructions | Description of the product for receipts, deliveries and internal transfers; the note of the transfer | there | P24, with the reference of the vendor | |
| Lot details | Expiration date and properties, view and edit | there | P25 | |
| Packaging on the keypad | A button for a box of 6 | there | E10 | |
| Create a product from an unknown barcode | On a receipt, filled in by a paid lookup service | there | E11 to E13: name, barcode, unit. The lookup is apart: see Barcode Lookup | |
| Who is on it | The first one who scans is the responsible of the transfer | there | P26: a batch too | |
| Signature at delivery | Signed on the scanner | there | P23: Odoo's own signature, with its setting on | |
| Batch: a colour per transfer, the box to put it in | On each line | there | M15 | |
| Hide reserved lots | The picker has to look | there | H10 | |
| List of product barcodes | Fill in many at once | there | P27 | |
| Install as an app on a phone | From the browser | there | P28: Community's own page for it | |
| RFID and EPC | A reader reads all tags at once | not doing | Needs special readers; few small companies have them | |
| Barcode Lookup | A paid database fills in a new product: name, price, description, tax, image, weight, attributes, category, volume | partly | K01 to K13: `pan_product_lookup`, with the same service and the customer's own key, and Open Food Facts for free. By a button, you choose what to take. Color and size go in the notes, not in attributes; no tax. Not tried with the real services | |
| Demo barcodes to print | A sheet with test products | not doing | It is for trying the app out, not for work | |
| Printing straight to a printer | With the IoT box | not doing | Odoo's own hardware and subscription. The browser prints | |
| Work order commands | Start, pause, done by barcode | not doing | The shop floor of Open Manufacturing does work orders | |

## For Migrate

What a setting of an operation type means, in the words of the public documentation and release notes, and our field on `stock.picking.type`.
How Enterprise stores them is not known here, and is not looked up: that side of the mapping has to come from the database that is migrated.

| What it means | Our field | Values |
|---|---|---|
| Scan the source location: has to, before the product; or may | `pan_barcode_source` | `required`, `optional` |
| Scan the product: has to; or may also be added or typed by hand | `pan_barcode_product` | `required`, `optional` |
| Scan the lot or serial number: has to; or may also be typed or chosen | `pan_barcode_tracking` | `required`, `optional` |
| Put in a package: has to before validating; or may | `pan_barcode_pack` | `required`, `optional` |
| Scan the destination location: has to before validating; or may | `pan_barcode_destination` | `required`, `optional` |
| Products that are not on the transfer: allowed; or not | `pan_barcode_extra` | `ask`, `refuse` |
| Validate without scanning everything (nothing scanned: take all as asked): allowed; or not | `pan_barcode_all` | `True`, `False` |
| Hide the lots and serial numbers that are reserved | `pan_barcode_hide_lots` | `True`, `False` |

- Ours only, with a default that asks or allows: `pan_barcode_over` (more than asked: `ask`, `refuse`), `pan_barcode_lot` (another lot than reserved: `ask`,
  `refuse`), `pan_barcode_typing` (type quantities: `True`, `False`).
- Optional never means that it cannot be scanned, and nothing is refused because it was scanned in another order.
- A destination that is required: a location goes for all that was scanned since the last one, and validating waits for the rest.
- Less than asked is always possible: what was not scanned is asked as a backorder. `pan_barcode_all` is only about validating with nothing scanned.
- Defaults (`optional`, `ask`, `True`) are what to write when a setting is not in the backup.
