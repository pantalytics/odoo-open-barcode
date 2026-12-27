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
| Enter a barcode by hand | A field to type the code | missing | A damaged label stops the work | 2 |
| Add Product | Choose product, quantity and location without a barcode | missing | Products without a barcode cannot be booked | 2 |
| Location and lot by hand | Choose the source or destination, type the lot | missing | | 2 |
| Settings per operation type | What must be scanned: source, product, lot, package, destination; extra products | partly | Product and lot are not a setting; comes with entering by hand | 3 |
| Barcode of an operation type | On a receipt or internal transfer: a new one; on deliveries: the list | partly | Always the list | 4 |
| Sheet with operation types | Printed with the commands | missing | | 4 |
| Print | Operations, delivery slip, labels of products, lots and packages | partly | One report | 5 |
| Scrap | A command on a transfer | partly | On manufacturing orders only | 6 |
| Several serial numbers in one code | A code with all numbers of a box | there | Q01 to Q07: all of it or nothing, on transfers, batches, counts and orders; printed for lots and for a transfer | |
| Instructions | Description of the product for receipts, deliveries and internal transfers; the note of the transfer | missing | | 8 |
| Lot details | Expiration date and properties, view and edit | partly | Date is taken from the code, not shown | 8 |
| Packaging on the keypad | A button for a box of 6 | missing | | 9 |
| Create a product from an unknown barcode | On a receipt, filled in by a paid lookup service | missing | The product with name and barcode; the paid lookup is not built | 10 |
| Who is on it | The first one who scans is the responsible of the transfer | missing | | 11 |
| Signature at delivery | Signed on the scanner | missing | Odoo's own signature field | 12 |
| Batch: a colour per transfer, the box to put it in | On each line | there | M15 | |
| Hide reserved lots | The picker has to look | there | H10 | |
| List of product barcodes | Fill in many at once | missing | | 15 |
| Install as an app on a phone | From the browser | missing | | 16 |
| RFID and EPC | A reader reads all tags at once | not doing | Needs special readers; few small companies have them | |
| Barcode Lookup | A paid database fills in a new product: name, price, description, tax, image, weight, attributes, category, volume | partly | Q01 to Q13: `pan_product_lookup`, with the same service and the customer's own key, and Open Food Facts for free. By a button, you choose what to take. Color and size go in the notes, not in attributes; no tax. Not tried with the real services | |
| Demo barcodes to print | A sheet with test products | not doing | It is for trying the app out, not for work | |
| Printing straight to a printer | With the IoT box | not doing | Odoo's own hardware and subscription. The browser prints | |
| Work order commands | Start, pause, done by barcode | not doing | The shop floor of Open Manufacturing does work orders | |
