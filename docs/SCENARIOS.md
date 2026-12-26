# Scenarios

What people in a warehouse do with this app, and what goes wrong. One line is one expectation
somebody can check. `must`: a warehouse leaves over it. The last column says how each was run:

- `js`: a unit test of the screen's code (Hoot)
- `unit`: an Odoo test of what is booked
- `browser`: `tools/e2e/run.cjs`, a real browser with a scanner that types, with the number of the check.
  The stock is compared with what was scanned
- `hand`: run once on a lab database, not kept as a script
- `✗`: does not do what is expected, with the reason

Where an expectation comes from: docs/DESIGN.md, the public Odoo 19 user documentation and what `stock`,
`barcodes` and `barcodes_gs1_nomenclature` do in Community. "Stock" in the last sentence of a line means: compared with `stock.quant`
after the flow. Two numbers on a line are two lines that
became one. Lines marked `*` are a choice DESIGN.md did not make; they are in its decisions now.

## Home

| Id | Who | What | Expected | Must | How |
|---|---|---|---|---|---|
| H01 | Receiver | Opens the app | The operation types with how many wait, inventory count; ready to scan | must | browser H01 |
| H02 H05 | Receiver | Scans the number on a delivery note (WH/IN/00012); or the barcode of an operation type | That transfer opens; or its transfers | must | browser H02 H05 |
| H03 | Picker | Scans the source of a transfer, such as the order number | The transfer opens; with several, a list of them | | browser H03 |
| H04 G05 | Picker | Scans a product, lot, package or location; or the SSCC (00) of a pallet | What is where, and the transfers that wait for it; the pallet is the package | | browser H04 G05 G08 |
| H06 | Picker | Scans something nobody knows | Wrong sound, the code is on the screen, nothing opens | must | browser H06 |
| H07 H08 | Receiver | Presses New on Receipts and scans; presses New ten times | An unplanned receipt; products need no question, because nothing was asked; one empty transfer, not ten * | must | browser H07 H08 |

## Receiving

| Id | Who | What | Expected | Must | How |
|---|---|---|---|---|---|
| R01 | Receiver | Scans 3 products, 10 pieces, everything as asked, Validate | Done; stock is what was scanned | must | browser R01 |
| R02 | Receiver | Scans the same product 10 times fast | 10, not 9 and not 11 | must | browser R02 |
| R03 | Receiver | Types 250 instead of scanning 250 times | 250 on the line | must | browser R03 |
| R04 | Receiver | Gets less than asked, Validate | Asked once: backorder or not. With a backorder the rest waits there | must | browser R04 R04b, unit |
| R05 | Receiver | Gets more than asked | Wrong sound and a question once for that product; No leaves it at what was asked | must | browser R05 |
| R06 | Receiver | Product is not on the receipt | A question; or refused when the operation type says so | must | browser R06 |
| R07 R08 | Receiver | Scans a location after a product; or a location first, then products | Those pieces go there; a next product does not; or they go there until another location is scanned * | must | browser R07 R08 |
| R09 | Receiver | Scans a location that is not in this warehouse | Refused, wrong sound | must | browser R09 |
| R10 | Receiver | Scans the barcode of a box of 6 | 6 pieces, one box | must | browser R10, unit, js |
| R11 | Receiver | Order is in dozens, scans pieces | 12 pieces fill 1 dozen; stock is right with 7 pieces too | must | browser R11 |
| R12 | Receiver | Scans one too many, presses Undo | One less, and the rest is asked again | must | browser R12, unit, js |
| R13 | Receiver | Validates with nothing scanned | Never booked in silence: asked whether everything is there, or refused by the operation type | must | browser R13, unit |

## Lots and serial numbers

| Id | Who | What | Expected | Must | How |
|---|---|---|---|---|---|
| L01 L02 | Receiver | Scans a product with lots, then a new lot number, and a second one | The lot is made at validation, pieces are on it; a line for each lot | must | browser L01 |
| L03 | Receiver | Scans 5 serial numbers after the product | 5 pieces, each its own number | must | browser L03 |
| L04 | Receiver | Scans the same serial number twice | Refused, stays 1 | must | browser L04, unit, js |
| L05 | Receiver | Validates while a lot number is missing | Not booked, says which product | must | browser L05, unit |
| L06 | Receiver | Waits for a lot and scans a product by mistake | Seen as the product, never made into a lot number | must | browser L06 |
| L08 L07 | Picker | Scans another lot than reserved, in stock; or the reserved one | A question; Yes takes that lot and frees the other; the reserved one needs no question and no product first | must | browser L08 L07 |
| L09 | Picker | Scans a lot nobody knows, on a delivery | Refused | must | browser L09, unit, js |
| L10 | Picker | Same lot number on two products | The product scanned last decides; without one, asked for the product * | | browser L10 |
| L11 | Receiver | Product expires, the barcode has the date | The date is on the lot | | hand |

## Packages

| Id | Who | What | Expected | Must | How |
|---|---|---|---|---|---|
| P01 | Receiver | Scans products and then a new package number | They are in that package; the next products are not | must | browser P01 |
| P02 | Packer | Put in Pack without a package barcode | A new package with Odoo's own number | must | browser P02 |
| P03 P04 | Picker | Scans a package with goods that were asked; scans it again | Everything in it is picked in one scan, the package stays whole; the second time refused | must | browser P03 |
| P05 | Picker | Scans a package that is somewhere else | Refused, says where it is | must | browser P05 |
| P06 | Picker | Takes 2 out of a package of 10 | 8 stay in the package | | browser P06 |
| P08 P07 | Packer | Packing is required and something is not in a package, Validate; the type asks for a package type | Not booked, says so; the package types to choose from | | browser P08 |

## Picking and moving

| Id | Who | What | Expected | Must | How |
|---|---|---|---|---|---|
| M01 | Picker | Picks a delivery over two locations | Lines per location, in the order of the locations; stock per location is right | must | browser M01 |
| M02 | Picker | Operation type requires the location first, scans a product | Not counted: scan the location first | must | browser M02 |
| M03 | Picker | Takes from another location than reserved | Seen; taken from there, the reservation at the other one is free | must | browser M03, unit |
| M04 | Picker | Product is not in stock at the location scanned | A question before it counts | must | browser M04 |
| M05 | Mover | Scans location, products, location | Moved from the first to the second | must | browser M05, js |
| M06 | Picker | Pick, pack, ship: validates the pick | The pack is ready with the lots and quantities picked | must | browser M06 |
| M07 | Picker | Opens a transfer that waits for another one | Says so | | browser M07 |
| M08 | Picker | Owner's goods (consignment) and own goods of one product | The owner of what was reserved stays on the line; stock per owner is right | | browser M08 |
| M09 M10 | Picker | Picks a batch of 3 deliveries; and a product none of them asks for | Each piece says for which transfer; Validate does them all; the other product is refused * | must | browser M09 M10 M12 M13, unit |
| M11 | Picker | Scans the return slip of a delivery and its return code | A return, ready to scan | | browser M11 |

## Counting

| Id | Who | What | Expected | Must | How |
|---|---|---|---|---|---|
| C01 C02 | Counter | Scans a location and counts 3 products, applies; one of them Odoo does not have there | Stock is what was counted | must | browser C01 |
| C03 | Counter | Counts lots and serial numbers | Per lot; a serial number twice is refused | must | browser C03 C03b, unit |
| C05 | Counter | Leaves out a product that should be there | Asked: 0, or not counted | must | browser C05, unit |
| C06 | Counter | Somebody took goods between counting and applying | Told; nothing is overwritten in silence | must | browser C06, unit |

## GS1 and nomenclature

| Id | Who | What | Expected | Must | How |
|---|---|---|---|---|---|
| G01 G03 | Receiver | Scans (01) product (10) lot (17) date (37) 24 in one go; the scanner sends another character between the parts | 24 pieces of that lot, one scan; the separator is that of the nomenclature | must | browser G01, js |
| G02 | Receiver | Weight in the code (3102) | In the unit of the product, also when that is grams | must | browser G02 |
| G04 | Receiver | Code with a wrong check digit | Refused, never half taken over | must | browser G04 |
| G06 | Receiver | Product has 13 digits, the label 14 with a zero | The same product | must | browser G06, js |
| G07 | Shopkeeper | Barcode of the scale with the weight in it (21.....) | The product with that weight | | browser G07, js |

## The hasty one, with gloves

| Id | Who | What | Expected | Must | How |
|---|---|---|---|---|---|
| X01 | Hasty | Scans the next piece while a question is open | Does not answer the question; alarm, not counted | must | browser X01 |
| X02 | Hasty | Presses Validate twice, fast | Booked once | must | browser X02, unit |
| X03 | Hasty | Same transfer in two tabs, validates in both | Booked once; the second one says it is done | must | browser X03 |
| X04 | Hasty | Presses a button and scans on | The scan does not press the button again | must | browser X04 |
| X05 | Hasty | Works with gloves on a phone of 390 pixels | Every button at least 48 pixels high, nothing off the screen | must | browser X05 |
| X06 | Hasty | Uses the sheet: validate, cancel, next, print, put in pack | Does what the button does | must | browser X06 |
| X07 | Hasty | Has no scanner | The camera reads the code; without https or a camera the screen says why | must | browser X07 X07b, with a film of a label as camera, not a real phone |
| X08 C04 | Hasty | Reloads or closes the browser half way, also in a count | Everything scanned is there; the count is kept, not applied | must | browser X08 C04 |

## Bad network, two people, large

| Id | Who | What | Expected | Must | How |
|---|---|---|---|---|---|
| N01 | Receiver | Network drops in the middle of a receipt, scans on | Counted on the device, says how many wait; sent when it is back, nothing lost | must | browser N01 |
| N02 | Receiver | Answer of the server is lost after it booked | Sent again, counted once | must | browser N02, unit |
| N03 | Receiver | Closes the browser while offline, opens it later | What waited is still sent | must | browser N03 |
| N04 | Receiver | Validates while offline | Not possible yet, says so; nothing half | must | browser N04 N04b |
| N05 | Receiver | Session ended | Scans stay on the device until signed in again | must | browser N05 N05b |
| N06 | Two people | Scan the same transfer at the same time | Both count; each sees the other's within seconds | must | browser N06 |
| N07 | Two people | Both take the last piece asked | The second is asked: it is one too many | must | browser N07 |
| N08 | Two people | One types a quantity on a line the other just changed | Told, not overwritten | must | browser N08, unit, js |
| N09 | Receiver | Transfer was validated or cancelled by somebody else | Told; the scan is not booked and stays readable | must | browser N09 |
| N10 | Receiver | 300 lines, scans on | Under 100 ms from the last key to the screen * | must | browser N10: the middle of 60 scans 57 and 86 ms in two runs with the processor slowed 4 times, the slowest 387 ms |

## Rights and companies

| Id | Who | What | Expected | Must | How |
|---|---|---|---|---|---|
| A01 A02 | Employee without Inventory | Opens the app or calls it over RPC; a portal user too | No menu; refused | must | browser A01 A02, unit (each method, also over RPC) |
| A03 | Inventory user | Receives, picks, counts | Can, without being Administrator; settings are for managers | must | browser (every check is done as an Inventory user), unit |
| A04 | User of company A | Scans a transfer of company B | Not opened, and not told what it is; who may work in B is told to switch * | must | unit |
| A05 | Attacker | Sends a line, lot or location of another transfer with the scan | Refused | must | unit |

## Settings, coming from Enterprise

| Id | Who | What | Expected | Must | How |
|---|---|---|---|---|---|
| S01 | Warehouse manager | Changes nothing | Works; safe defaults | must | hand, on a new database with nothing set |
| S02 C07 | Warehouse manager | Sets the order of scanning, extra products, too many, packing per operation type, blind count | Does it on the next open; a blind count hides the expected quantity | must | browser S02 S02b C07 |
| S03 | Warehouse manager | Prints the command sheet | One page with the codes | | browser S03, looked at the PDF; not scanned from paper |
| S04 | Warehouse manager | Comes from Enterprise with barcodes and nomenclatures | They are standard fields, and work | must | browser (all checks use the standard fields); no Enterprise backup tried |
| S05 | Warehouse manager | Comes with settings per operation type | They do what they did | | ✗: not mapped yet, see DESIGN.md |
| S06 | Administrator | Uninstalls | Transfers, lots and stock stay | | hand: transfers, quants and lines the same before and after |
