# Scenarios

What people in a warehouse do with this app, and what goes wrong. One line is one expectation
somebody can check. `must`: a warehouse leaves over it. The last column says how each was run:

- `todo`: not run yet
- `js`: a unit test of the screen's code (Hoot)
- `unit`: an Odoo test of what is booked
- `browser`: `tools/e2e/run.cjs`, a real browser with a scanner that types, with the number of the check
- `hand`: run once on a lab database, not kept as a script
- `✗`: does not do what is expected, with the reason

Where an expectation comes from: docs/DESIGN.md, the public Odoo 19 user documentation and what `stock`,
`barcodes` and `barcodes_gs1_nomenclature` do in Community. "Stock" in the last sentence of a line means: compared with `stock.quant`
after the flow. Lines marked `*` are a choice DESIGN.md did not make; they are in its decisions now.

## Home

| Id | Who | What | Expected | Must | How |
|---|---|---|---|---|---|
| H01 | Receiver | Opens the app | The operation types with how many wait, inventory count; ready to scan | must | todo |
| H02 | Receiver | Scans the number on a delivery note (WH/IN/00012) | That transfer opens | must | todo |
| H03 | Picker | Scans the source of a transfer, such as the order number | The transfer opens; with several, a list of them | | todo |
| H04 | Picker | Scans a product, lot, package or location | What is where, and the transfers that wait for it | | todo |
| H05 | Picker | Scans the barcode of an operation type | Its transfers | | todo |
| H06 | Picker | Scans something nobody knows | Wrong sound, the code is on the screen, nothing opens | must | todo |
| H07 | Receiver | Presses New on Receipts and scans | An unplanned receipt; products need no question, because nothing was asked * | must | todo |
| H08 | Receiver | Presses New ten times | One empty transfer, not ten * | | todo |

## Receiving

| Id | Who | What | Expected | Must | How |
|---|---|---|---|---|---|
| R01 | Receiver | Scans 3 products, 10 pieces, everything as asked, Validate | Done; stock is what was scanned | must | todo |
| R02 | Receiver | Scans the same product 10 times fast | 10, not 9 and not 11 | must | todo |
| R03 | Receiver | Types 250 instead of scanning 250 times | 250 on the line | must | todo |
| R04 | Receiver | Gets less than asked, Validate | Asked once: backorder or not. With a backorder the rest waits there | must | todo |
| R05 | Receiver | Gets more than asked | Wrong sound and a question once for that product; No leaves it at what was asked | must | todo |
| R06 | Receiver | Product is not on the receipt | A question; or refused when the operation type says so | must | todo |
| R07 | Receiver | Scans a location after a product | Those pieces go there; a next product does not | must | todo |
| R08 | Receiver | Scans a location first, then products | They go there until another location is scanned * | | todo |
| R09 | Receiver | Scans a location that is not in this warehouse | Refused, wrong sound | must | todo |
| R10 | Receiver | Scans the barcode of a box of 6 | 6 pieces, one box | must | todo |
| R11 | Receiver | Order is in dozens, scans pieces | 12 pieces fill 1 dozen; stock is right with 7 pieces too | must | todo |
| R12 | Receiver | Scans one too many, presses Undo | One less, and the rest is asked again | must | todo |
| R13 | Receiver | Validates with nothing scanned | Never booked in silence: asked whether everything is there, or refused by the operation type | must | todo |

## Lots and serial numbers

| Id | Who | What | Expected | Must | How |
|---|---|---|---|---|---|
| L01 | Receiver | Scans a product with lots, then a new lot number | The lot is made at validation, pieces are on it | must | todo |
| L02 | Receiver | Scans a second lot of the same product | A line of its own | must | todo |
| L03 | Receiver | Scans 5 serial numbers after the product | 5 pieces, each its own number | must | todo |
| L04 | Receiver | Scans the same serial number twice | Refused, stays 1 | must | todo |
| L05 | Receiver | Validates while a lot number is missing | Not booked, says which product | must | todo |
| L06 | Receiver | Waits for a lot and scans a product by mistake | Seen as the product, never made into a lot number | must | todo |
| L07 | Picker | Scans the reserved lot | On the line, without the product first | must | todo |
| L08 | Picker | Scans another lot than reserved, in stock | A question; Yes takes that lot and frees the other | must | todo |
| L09 | Picker | Scans a lot nobody knows, on a delivery | Refused | must | todo |
| L10 | Picker | Same lot number on two products | The product scanned last decides; without one, asked for the product * | | todo |
| L11 | Receiver | Product expires, the barcode has the date | The date is on the lot | | todo |

## Packages

| Id | Who | What | Expected | Must | How |
|---|---|---|---|---|---|
| P01 | Receiver | Scans products and then a new package number | They are in that package; the next products are not | must | todo |
| P02 | Packer | Put in Pack without a package barcode | A new package with Odoo's own number | must | todo |
| P03 | Picker | Scans a package with goods that were asked | Everything in it is picked in one scan, the package stays whole | must | todo |
| P04 | Picker | Scans that package again | Refused, not counted twice | must | todo |
| P05 | Picker | Scans a package that is somewhere else | Refused, says where it is | must | todo |
| P06 | Picker | Takes 2 out of a package of 10 | 8 stay in the package | | todo |
| P07 | Packer | Operation type asks for a package type | The types to choose from, not an error | | todo |
| P08 | Packer | Packing is required and something is not in a package, Validate | Not booked, says so | | todo |

## Picking and moving

| Id | Who | What | Expected | Must | How |
|---|---|---|---|---|---|
| M01 | Picker | Picks a delivery over two locations | Lines per location, in the order of the locations; stock per location is right | must | todo |
| M02 | Picker | Operation type requires the location first, scans a product | Not counted: scan the location first | must | todo |
| M03 | Picker | Takes from another location than reserved | Seen; taken from there, the reservation at the other one is free | must | todo |
| M04 | Picker | Product is not in stock at the location scanned | A question before it counts | must | todo |
| M05 | Mover | Scans location, products, location | Moved from the first to the second | must | todo |
| M06 | Picker | Pick, pack, ship: validates the pick | The pack is ready with the lots and quantities picked | must | todo |
| M07 | Picker | Opens a transfer that waits for another one | Says so | | todo |
| M08 | Picker | Owner's goods (consignment) and own goods of one product | The owner of what was reserved stays on the line; stock per owner is right | | todo |
| M09 | Picker | Picks a batch of 3 deliveries | Each piece says for which transfer; Validate does them all | must | todo |
| M10 | Picker | Scans a product no transfer of the batch asks for | Refused * | must | todo |
| M11 | Picker | Scans the return slip of a delivery and its return code | A return, ready to scan | | todo |

## Counting

| Id | Who | What | Expected | Must | How |
|---|---|---|---|---|---|
| C01 | Counter | Scans a location and counts 3 products, applies | Stock is what was counted | must | todo |
| C02 | Counter | Finds a product Odoo does not have there | Counted; stock has it after applying | must | todo |
| C03 | Counter | Counts lots and serial numbers | Per lot; a serial number twice is refused | must | todo |
| C04 | Counter | Closes the screen half way | The count is kept, not applied | must | todo |
| C05 | Counter | Leaves out a product that should be there | Asked: 0, or not counted | must | todo |
| C06 | Counter | Somebody took goods between counting and applying | Told; nothing is overwritten in silence | must | todo |
| C07 | Manager | Wants a blind count | A setting hides the expected quantity | | todo |

## GS1 and nomenclature

| Id | Who | What | Expected | Must | How |
|---|---|---|---|---|---|
| G01 | Receiver | Scans (01) product (10) lot (17) date (37) 24 in one go | 24 pieces of that lot, one scan | must | todo |
| G02 | Receiver | Weight in the code (3102) | In the unit of the product, also when that is grams | must | todo |
| G03 | Receiver | Scanner sends another character between the parts | As set in the nomenclature | | todo |
| G04 | Receiver | Code with a wrong check digit | Refused, never half taken over | must | todo |
| G05 | Receiver | SSCC (00) of a pallet | Is the package | | todo |
| G06 | Receiver | Product has 13 digits, the label 14 with a zero | The same product | must | todo |
| G07 | Shopkeeper | Barcode of the scale with the weight in it (21.....) | The product with that weight | | todo |

## The hasty one, with gloves

| Id | Who | What | Expected | Must | How |
|---|---|---|---|---|---|
| X01 | Hasty | Scans the next piece while a question is open | Does not answer the question; alarm, not counted | must | todo |
| X02 | Hasty | Presses Validate twice, fast | Booked once | must | todo |
| X03 | Hasty | Same transfer in two tabs, validates in both | Booked once; the second one says it is done | must | todo |
| X04 | Hasty | Presses a button and scans on | The scan does not press the button again | must | todo |
| X05 | Hasty | Works with gloves on a phone of 390 pixels | Every button at least 48 pixels high, nothing off the screen | must | todo |
| X06 | Hasty | Uses the sheet: validate, cancel, next, print, put in pack | Does what the button does | must | todo |
| X07 | Hasty | Has no scanner | The camera reads the code; without https or a camera the screen says why | must | todo |
| X08 | Hasty | Reloads or closes the browser half way | Everything scanned is there | must | todo |

## Bad network, two people, large

| Id | Who | What | Expected | Must | How |
|---|---|---|---|---|---|
| N01 | Receiver | Network drops in the middle of a receipt, scans on | Counted on the device, says how many wait; sent when it is back, nothing lost | must | todo |
| N02 | Receiver | Answer of the server is lost after it booked | Sent again, counted once | must | todo |
| N03 | Receiver | Closes the browser while offline, opens it later | What waited is still sent | must | todo |
| N04 | Receiver | Validates while offline | Not possible yet, says so; nothing half | must | todo |
| N05 | Receiver | Session ended | Scans stay on the device until signed in again | must | todo |
| N06 | Two people | Scan the same transfer at the same time | Both count; each sees the other's within seconds | must | todo |
| N07 | Two people | Both take the last piece asked | The second is asked: it is one too many | must | todo |
| N08 | Two people | One types a quantity on a line the other just changed | Told, not overwritten | must | todo |
| N09 | Receiver | Transfer was validated or cancelled by somebody else | Told; the scan is not booked and stays readable | must | todo |
| N10 | Receiver | 300 lines, scans on | Under 100 ms from the last key to the screen * | must | todo |

## Rights and companies

| Id | Who | What | Expected | Must | How |
|---|---|---|---|---|---|
| A01 | Employee without Inventory | Opens the app or calls it over RPC | No menu; refused | must | todo |
| A02 | Portal user | Calls it over RPC | Refused | must | todo |
| A03 | Inventory user | Receives, picks, counts | Can, without being Administrator; settings are for managers | must | todo |
| A04 | User of company A | Scans a transfer of company B | Not opened, and not told what it is; who may work in B is told to switch * | must | todo |
| A05 | Attacker | Sends a line, lot or location of another transfer with the scan | Refused | must | todo |

## Settings, coming from Enterprise

| Id | Who | What | Expected | Must | How |
|---|---|---|---|---|---|
| S01 | Warehouse manager | Changes nothing | Works; safe defaults | must | todo |
| S02 | Warehouse manager | Sets the order of scanning, extra products, too many, packing per operation type | Does it on the next open | must | todo |
| S03 | Warehouse manager | Prints the command sheet | One page with the codes | | todo |
| S04 | Warehouse manager | Comes from Enterprise with barcodes and nomenclatures | They are standard fields, and work | must | todo |
| S05 | Warehouse manager | Comes with settings per operation type | They do what they did | | todo |
| S06 | Administrator | Uninstalls | Transfers, lots and stock stay | | todo |
