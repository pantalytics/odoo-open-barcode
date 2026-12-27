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
| Batch and wave | One screen for all transfers | there | M09, T02 | |
| Manufacturing orders | Components, product, by-products, new orders | there | W01 to W25 | |
| Returns | Return slip and return code | there | M11 | |
| Commands | Validate, cancel, put in pack, print, main menu | there | X06 | |
| Product picture, sounds, camera | On the screen | there | X07 | |
| Without network, two people at once | Not described | there | N01 to T25: more than Enterprise describes | |
| Counts that were requested | Number on the button, the assigned user sees what to count | missing | Open a requested count, count only that | 1 |
| Count Entire Locations | Off: only what was requested; on: all of the location | partly | Always the whole location | 1 |
| Expected quantity in a count | Hidden, shown when the request says so | partly | A setting of the company, not Odoo's own of the request | 1 |
| Enter a barcode by hand | A field to type the code | missing | A damaged label stops the work | 2 |
| Add Product | Choose product, quantity and location without a barcode | missing | Products without a barcode cannot be booked | 2 |
| Location and lot by hand | Choose the source or destination, type the lot | missing | | 2 |
| Settings per operation type | What must be scanned: source, product, lot, package, destination; extra products | partly | Product and lot are not a setting; comes with entering by hand | 3 |
| Barcode of an operation type | On a receipt or internal transfer: a new one; on deliveries: the list | there | H05, W26: also a new manufacturing order | |
| Sheet with operation types | Printed with the commands | there | S03 | |
| Print | Operations, delivery slip, labels of products, lots and packages | there | P20, P25: with the reports of Community | |
| Scrap | A command on a transfer | there | P21, P22, W14: also after Validate | |
| Several serial numbers in one code | A code with all numbers of a box | missing | | 7 |
| Instructions | Description of the product for receipts, deliveries and internal transfers; the note of the transfer | there | P24, with the reference of the vendor | |
| Lot details | Expiration date and properties, view and edit | there | P25 | |
| Packaging on the keypad | A button for a box of 6 | missing | | 9 |
| Create a product from an unknown barcode | On a receipt, filled in by a paid lookup service | missing | The product with name and barcode; the paid lookup is not built | 10 |
| Who is on it | The first one who scans is the responsible of the transfer | there | P26: a batch too | |
| Signature at delivery | Signed on the scanner | there | P23: Odoo's own signature, with its setting on | |
| Batch: a colour per transfer, the box to put it in | On each line | partly | The name of the transfer, no colour and no suggested box | 13 |
| Hide reserved lots | The picker has to look | missing | | 14 |
| List of product barcodes | Fill in many at once | there | P27 | |
| Install as an app on a phone | From the browser | there | P28: Community's own page for it | |
| RFID and EPC | A reader reads all tags at once | not doing | Needs special readers; few small companies have them | |
| Barcode Lookup | A paid database fills in a new product | not doing | American, paid, needs a contract. A lookup of our own is for later | |
| Demo barcodes to print | A sheet with test products | not doing | It is for trying the app out, not for work | |
| Printing straight to a printer | With the IoT box | not doing | Odoo's own hardware and subscription. The browser prints | |
| Work order commands | Start, pause, done by barcode | not doing | The shop floor of Open Manufacturing does work orders | |
