# Scenarios

What people in a warehouse do with this app, and what goes wrong. One line is one expectation
somebody can check. `must`: a warehouse leaves over it. The last column says how each was run:

- `js`: a unit test of the screen's code (Hoot)
- `unit`: an Odoo test of what is booked
- `browser`: `tools/e2e/run.cjs`, a real browser with a scanner that types, with the number of the check.
  The stock is compared with what was scanned
- "with Open Manufacturing installed": `tools/e2e/run.cjs floor`, and `--test-tags beside_shop_floor`. Not in CI: that app is not a dependency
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
| H02 | Receiver | Scans the number on a delivery note (WH/IN/00012) | That transfer opens | must | browser H02 |
| H05 | Receiver | Scans the barcode of an operation type, on the first screen or in the list of a type | Receipts, internal transfers and picks: a new one, or the empty one of theirs; deliveries: the list * | must | browser H05, unit |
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
| R11 T18 | Receiver | Order is in dozens, scans pieces | Counted in pieces, 7 / 24; stock is right with 7 pieces too | must | browser R11 T18 |
| R12 T04 | Receiver | Scans one too many, presses Undo | One less, and the rest is asked again; the next scan does not get the lot of another product | must | browser R12 T04, unit, js |
| R13 | Receiver | Validates with nothing scanned | Never booked in silence: asked whether everything is there, or refused by the operation type | must | browser R13, unit |

## Lots and serial numbers

| Id | Who | What | Expected | Must | How |
|---|---|---|---|---|---|
| L01 L02 | Receiver | Scans a product with lots, then a new lot number, and a second one | The lot is made at validation, pieces are on it; a line for each lot | must | browser L01 |
| L03 | Receiver | Scans 5 serial numbers after the product | 5 pieces, each its own number | must | browser L03 |
| L04 | Receiver | Scans the same serial number twice | Refused, stays 1 | must | browser L04, unit, js |
| T11 | Two people | Scan one serial number on two receipts; or take or count it where Odoo does not have it | Not in stock twice: the second is refused at Validate, taking it is refused, the count asks; all say where it is | must | browser T11, unit |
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
| T05 | Picker | Scans a pallet with packages on it | Everything on it is picked, moved or refused as one; the packages stay on the pallet * | must | browser T05, unit, js |
| T31 | Picker | Takes a box off its pallet and puts products in the other box of it, on one transfer | Validated: the one box is off, the other stays on the pallet * | must | unit |
| T10 | Receiver | Scans products, a package and then a location | The package with the products goes there | must | browser T10, unit, js |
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
| M06 T19 | Picker | Pick, pack, ship: validates each step | The next one is ready with the lots and quantities scanned; at the end the stock is right | must | browser M06 T19 |
| M07 | Picker | Opens a transfer that waits for another one | Says so | | browser M07 |
| M08 | Picker | Owner's goods (consignment) and own goods of one product | The owner of what was reserved stays on the line; stock per owner is right | | browser M08 |
| M09 M10 | Picker | Picks a batch of 3 deliveries; and a product none of them asks for | Each piece says for which transfer; Validate does them all; the other product is refused * | must | browser M09 M10 M12 M13, unit |
| T02 T16 | Picker | Batch: scans a package that is for two deliveries; or presses All on the keypad | Refused, scan what is in it; or divided over the deliveries * | must | browser T02 T16b, unit, js |
| T03 | Picker | Taps the row of one location and types a quantity | Taken from that location; the keypad says from where and to where; of a package that went whole only 0 can be typed * | must | browser T03, unit, js |
| M11 | Picker | Scans the return slip of a delivery and its return code | A return, ready to scan | | browser M11 |
| P21 | Picker | Drops 3 of a delivery: Scrap, the product, the place, how many, yes | Off the stock there, once; on the transfer as scrap; the reservation is made up again; the customer gets the full number from the rest * | must | browser P21 Z01, unit, js |
| P22 | Receiver | Finds broken goods after Validate, with the Scrap code of the sheet or the barcode typed by hand; types more than there is | Off the stock where they went; refused with what there is; before Validate it says to validate first * | must | browser P22 Z01, unit, js |
| P29 | Picker | Scraps what a colleague scanned for another delivery, or what a batch has a box for | Refused; the box stays planned where Odoo reserves instead * | must | unit |

## Paper, notes and signature

| Id | Who | What | Expected | Must | How |
|---|---|---|---|---|---|
| P20 | Receiver | Presses Print, while it is open and after Validate | Only what gives something on paper: operations, slip, labels of products, lots and packages; layouts in Odoo's own dialog * | | browser P20, unit |
| P23 | Driver | Has a delivery signed, after Validate or before, by the button or the sheet | The signature is on the transfer and the signed slip in its chatter; no button without Odoo's setting, or when it is signed * | | browser P23, unit |
| P24 | Receiver | Opens a transfer with a note, and a product with a text for receipts | One line that opens; the text is under the product, on 390 pixels too | | browser P24, unit |
| P25 | Picker | Scans a lot on the first screen | Its date (with Expiration Dates installed), red when it is over, and its properties; may change them with the rights for it; prints its label | | browser P25, unit |
| P26 | Picker | Opens a transfer nobody is responsible for; then scans | Is the responsible from the first scan; one that is there stays; a batch too * | | browser P26, unit |

## Manufacturing

| Id | Who | What | Expected | Must | How |
|---|---|---|---|---|---|
| W01 | Maker | Opens Manufacturing on the first screen, or scans the number of an order | The orders that wait; that order opens, components and finished product apart | must | browser W01 |
| W02 | Maker | Scans a product and presses New Manufacturing Order; or New on Manufacturing and then the product | Asked how many; an order that is confirmed and reserved opens | must | browser W02 |
| W02b | Maker | The answer of a new order is lost; presses again | Still one order | must | browser W02b, unit |
| W03 | Maker | Scans the components and the finished product, all as asked, Validate | Done; components are off the stock, the product is on it | must | browser W03, unit |
| W04 | Maker | Component with a lot or serial number: the reserved lot, another one, one nobody knows, one twice | As on a delivery: taken, asked, refused, refused | must | browser W04, unit |
| W05 | Maker | Scans a location and then a component; takes a component out of a package; scans the whole package | Taken from there; the rest stays in the package; all of it is used and the package is empty | must | browser W05, unit |
| W06 | Maker | Scans more of a component than planned; or a component that is not on the order | Asked once for that product; refused when the bill of materials blocks it | must | browser W06, unit |
| W07 | Maker | Scans the lot or serial numbers of the finished product, or presses New Number | They are on the order and on the stock; a second lot, a number twice or one that exists is refused | must | browser W07, unit |
| W08 | Maker | Types how many were made; makes less, Validate | Asked: backorder or not. The rest waits in the backorder, with its part of the components | must | browser W08, unit |
| W09 | Maker | By-product: scans it, with a lot; or forgets it | In stock with its lot; asked at Validate | must | browser W09, unit |
| W10 | Maker | Scans the finished product and then a location or a package; then a component | The product goes there, the component does not | must | browser W10, unit |
| W11 | Maker | Scans only the finished product, Validate | Asked with the names: use as planned, or not used. A lot that was not reserved has to be scanned | must | browser W11, unit |
| W12 | Maker | Validates with nothing scanned | Asked; or refused by the operation type | must | browser W12, unit |
| W13 | Maker | Undo after a component, after a finished lot | Off again and waits again; a new lot that is used nowhere is gone | must | browser W13, unit |
| W14 | Maker | Drops a component: Scrap, the component, how many | Asked, off the stock once, on the order as scrap; the reservation is made up again | must | browser W14, unit |
| W15 | Hasty | Presses Validate twice; two tabs; network lost while scanning | Made once, consumed once | must | browser W15, unit |
| W16 | Maker and office | The form or a tablet changes the quantity produced or the lot while the order is open on the scanner | Seen within seconds; one number everywhere | must | browser W16 |
| W16b | Maker and office | Update Quantity in the form while pieces are scanned; another lot number after the pieces got a location | What was scanned stays, the rest waits; the pieces stay on their location | must | browser Z01, unit |
| W17 | Employee of Inventory only | Opens an order | Refused; Manufacturing is not on the first screen | must | browser W17 |
| W18 | Maker | Open Manufacturing is there: a required quality check is open or failed | Not done: the check comes up, or it is refused. After the check it can be validated | must | browser W18 W18b, unit; both with Open Manufacturing installed |
| W19 | Maker | Open Manufacturing is there: work orders are open; the work center has allowed operators | Validate names them and does nothing; a component there is refused for who is not allowed | must | browser W19, unit; both with Open Manufacturing installed |
| W20 | Maker | Uses the scanner and the tablet, tapped, on one order | Each sees what the other booked; the order closes from either one, consumed once | must | browser W20, unit; both with Open Manufacturing installed |
| W20b | Maker | Half on the scanner, backorder on the tablet, the rest on both | Consumed once | must | browser W20b; with Open Manufacturing installed |
| W21 | Maker | Kit as component; components in another unit; an order in dozens | Its parts are scanned; the stock is right | | browser W21, unit |
| W22 | Maker | Scans the kit itself as a component | Refused: its parts are scanned | | unit |
| W23 | Maker | Two companies open: New on Manufacturing of the second one | The order is of the second company | must | unit |
| W24 | Warehouse worker | Receives goods of a subcontractor | On the stock, off the subcontracting location; the subcontractor's order is not in a list here | must | unit |
| W25 | Admin | Uninstalls Open Barcode for Manufacturing while orders are half scanned | Odoo alone finishes them with what was scanned; the shelf that was scanned is lost | must | unit; by hand on 27-12-2026 |
| W26 | Maker | Scans the barcode of Manufacturing, on the first screen | Asks for the product and how many: a new order | | browser W26, unit |

## Counting

| Id | Who | What | Expected | Must | How |
|---|---|---|---|---|---|
| C01 C02 | Counter | Scans a location and counts 3 products, applies; one of them Odoo does not have there | Stock is what was counted | must | browser C01 |
| C03 | Counter | Counts lots and serial numbers | Per lot; a serial number twice is refused | must | browser C03 C03b, unit |
| C05 | Counter | Leaves out a product that should be there | Asked: 0, or not counted | must | browser C05, unit |
| C06 T06 | Counter | Somebody took goods between counting and applying, also while the counter had no network | Told, and counted again; what left is never put back in silence | must | browser C06 T06, unit |
| C07 | Counter | Blind count | The expected quantity is nowhere on the screen, also not in a question, on the first screen or on a transfer | must | browser C07, unit, js |
| C09 | Counter | The office requested a count of two products, of a third from a colleague | The number on Inventory Count, the locations, only the two on the screen; what is scanned besides is counted; only the two are asked; then the request is over | must | browser C09, unit, js, random |
| C10 | Counter | Turns Count Entire Location on and off, reloads, opens the location by scanning it | All of it, or what was requested; scanning the location is always all of it, except in the list of requests | must | browser C10, unit, js |
| C11 | Counter | A request with and without Show Expected Quantity | Without it no answer of the server has the quantity, and not the screen | must | browser C11, unit, js |
| C12 | Shopkeeper | A requested count without storage locations | The button opens the request on the stock location, or all of it when there is none | must | browser C12 (the setting only in the answer to the screen) |
| C13 | Office | A new year: every product is due by itself | Not a request, also when the company chose another day | must | unit |
| C14 | Hasty | A scan is refused, but that answer is lost; it is sent again | Refused again, and taken off the screen | must | unit, random |
| T16 | Counter | Start Again, while a colleague counted there too | Asked, with the names; No keeps their count * | must | browser T16, unit |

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
| X06 | Hasty | Uses the sheet: validate, cancel, next, print, put in pack; scrap, delivery slip and sign are P20, P22 and P23 | Does what the button does | must | browser X06 |
| X19 | Hasty | Taps OK, a choice or Validate twice | The second tap on the same spot, within 0.4 seconds, does not press what came under the finger * | must | browser X19, js |
| X20 | Hasty | Scraps a product with a long name on 390 pixels | Stop is whole on the screen | | browser X20 |
| X07 | Hasty | Has no scanner | The camera reads the code; without https or a camera the screen says why | must | browser X07 X07b, with a film of a label as camera, not a real phone |
| X08 C04 T13 T14 T15 T20 | Hasty | Reloads, or the browser is killed, half way; also in a count | Everything scanned is there, also a code that was still looked up; a location after it is for what was scanned before it; also without a network, with products the transfer did not have; the count is kept, not applied | must | browser X08 C04 T13 T14 T15 T20 |

## By hand

| Id | Who | What | Expected | Must | How |
|---|---|---|---|---|---|
| E01 E02 | Everybody | The label is damaged: types the code, on the first screen, in a list or in a document; a command too | Exactly what a scan of it does | must | browser E01 E02, js |
| E03 E04 E05 | Picker | Scans while a field to type in is open, with or without Enter from the scanner; or after it was closed | Counted, each once; nothing in the field; the sheet closes | must | browser E03 E04 E05: a scanner of 2 and of 5 ms a key; js: up to 40 ms a key, and people from 80 ms |
| E06 E07 | Receiver | Adds a product by name, reference or barcode, also one without a barcode, and how many | Counted as so many scans, with the same questions: not asked, too many, not in stock. On a batch only what is asked there. Stock | must | browser E06 E07, js, unit |
| E08 | Picker | Chooses the lot instead of scanning it; types a new one on a receipt | The lots in stock there, with how many; a new one only where the type allows it. Stock | must | browser E08, js, unit |
| E09 | Picker | Chooses where it comes from or goes to | Only locations of this transfer; the same as the scan of it. Stock | must | browser E09, js, unit |
| E10 | Receiver | Presses + Box of 6 on the number pad | 6 more, in the unit of the product. Stock | | browser E10, js |
| E11 E12 E13 | Receiver | Scans a barcode nobody knows on a receipt or a move, and may create products | Create Product with name, barcode and unit, then counted; the answer lost and pressed again: one product. Others and other documents: unknown, as before | | browser E11 E12 E13, unit |
| E15 | Receiver | Creates a product with the barcode of one that is archived | That one is named, there is no second * | must | unit |
| E14 | Receiver | Adds and types while the network is away | What the device knows can be chosen and is booked later; the rest says Not connected | | browser E14 |

## Bad network, two people, large

| Id | Who | What | Expected | Must | How |
|---|---|---|---|---|---|
| N01 | Receiver | Network drops in the middle of a receipt, scans on | Counted on the device, says how many wait; sent when it is back, nothing lost | must | browser N01 |
| N02 | Receiver | Answer of the server is lost after it booked | Sent again, counted once, whoever sends it | must | browser N02, unit |
| N03 | Receiver | Closes the browser while offline, opens it later | What waited is still sent | must | browser N03 |
| N04 | Receiver | Validates while offline | Not possible yet, says so; nothing half | must | browser N04 N04b |
| N05 | Receiver | Session ended | Scans stay on the device until signed in again | must | browser N05 N05b |
| N06 | Two people | Scan the same transfer at the same time | Both count; each sees the other's within seconds | must | browser N06 |
| N07 T01 T07 T21 | Two people | Both take the last piece asked | The second is told it is one too many and not booked; OK takes that away; Undo leaves the piece of the other; the next scan still says what it did | must | browser N07 T01 T21, unit, js |
| N08 | Two people | One types a quantity on a line the other just changed | Told, not overwritten; the scans before it stand as they were | must | browser N08, unit, js |
| N09 | Receiver | Transfer was validated or cancelled by somebody else | Told; the scan is not booked and stays readable until OK | must | browser N09 |
| T08 | Two people | Log in after each other on one device while scans wait | The next one sees whose scans wait; they are booked once, when their own user is back | must | browser T08, unit, js |
| T09 | Receiver | Scans of one company wait, goes on in another | Each goes to its own company; one document that fails does not hold up another | must | browser T09, unit, js |
| T17 | Receiver | The storage of the device is full | Said; the scans are still sent while the page is open | | browser T17, js |
| T22 T23 | Receiver | Goes back while a scan is still looked up or booked, with or without opening the transfer again | Counted once; the screen shows what was booked | must | browser T22 T23 |
| T25 | Receiver | Validates while the screen looks whether somebody else changed something | It says this is done, not that somebody else did it | | browser T25 |
| T24 | Receiver | The server booked a scan, the answer got lost, and the transfer is opened again | The screen counts it once | must | browser T24, unit |
| | Two people | One answers "Set to 0", "No Backorder" or "Take Everything" while the other changed the document | Asked again with what is there now | must | unit |
| | Receiver | Scans a product with a lot or serial number, forgets the number and scans the next product | Amber, not green; then it says which product was not counted | | browser L06, js, looked at on 360 and 390 px |
| N10 | Receiver | 300 lines, scans on | Under 100 ms from the last key to the screen * | must | browser N10: with the processor slowed 4 times the middle of 60 scans is 51 to 61 ms in six runs and 100 ms in one, on a busy machine; on 27-12-2026 84 to 108 ms, over the 100 in seven of nine runs. In turns with it 19.0.1.3.1 gave 81 to 90 ms in three, and 110 in one with a profiler on; the profile shows no more work of our own per scan, so it may be a few ms slower but not where we can see it. The slowest single scan 166 to 418 ms |

## Rights and companies

| Id | Who | What | Expected | Must | How |
|---|---|---|---|---|---|
| A01 A02 | Employee without Inventory | Opens the app or calls it over RPC; a portal user too | No menu; refused | must | browser A01 A02, unit (each method, also over RPC) |
| A03 | Inventory user | Receives, picks, counts | Can, without being Administrator; settings are for managers | must | browser (every check is done as an Inventory user), unit |
| A04 | User of company A | Scans a transfer of company B | Not opened, and not told what it is; who may work in B is told to switch * | must | unit |
| A05 | Attacker | Sends a line, lot or location of another transfer with the scan; endless quantities, made-up numbers and ids | Refused, one by one | must | unit |

## Product lookup

`browser` here is `tools/e2e/lookup.cjs`, with both services on the same machine, in the shape of their public documentation. The real ones were not asked.

| Id | Who | What | Expected | Must | How |
|---|---|---|---|---|---|
| K01 | Buyer | Scans a barcode on a new product, applies, saves | Name, image, notes, weight and volume are filled in; no product before Save | must | browser K01, unit, js |
| K02 | Buyer | The barcode is on another product, archived or not, on a packaging, or written with other zeros | Said, with a link; nothing is sent | must | browser K02, unit |
| | Buyer | The barcode is on a product of another company | Said without its name; the product can be made for this company | | unit |
| K03 | Buyer | The price is in another currency, or the product is sold per kilo | Shown, cannot be taken. A price in our currency is not ticked | must | browser K03, js, unit |
| K04 | Buyer | Looks up food | Open Food Facts is named with its licences; a weight without packaging is not ticked | must | browser K04, unit, js |
| K05 | Buyer | Has filled in a name already | Not ticked, the current value is named; replaced only when ticked | must | browser K05, js |
| K06 | Buyer | Nobody knows the barcode | Said; the barcode itself can be used | must | browser K06, unit |
| K07 | Buyer | Wrong check digit; a number of the shop itself, or with a weight in it | Said, and nothing is sent | must | browser K07, unit |
| K08 | Buyer | Scans twice, or something else after it | Asked once; the next answer replaces the first | | browser K08 |
| K09 | Buyer | The key is wrong, the plan is used up, a service is down, slow or answers nonsense | Said which one and why; the other source is still asked | must | browser K09 (the key), unit |
| K10 | Buyers | More than 15 products a minute at Open Food Facts | Not sent; told how many seconds to wait | must | browser K10, unit |
| K11 | Employee | May not create products | No button, refused over RPC | must | browser K11, unit |
| K12 | Administrator | Sets the key | Shown as dots; other users cannot read it; not in logs, errors or answers | must | browser K12, unit |
| K13 | Attacker | A service sends scripts, a redirect, an image from elsewhere, a file that is no image or a huge one | Text only, not followed, not fetched, no image | must | unit |
| | Administrator | Turns Open Food Facts off and updates; uninstalls | Stays off; the products stay, the key goes | | unit (the key), hand |

## Settings, coming from Enterprise

| Id | Who | What | Expected | Must | How |
|---|---|---|---|---|---|
| S01 | Warehouse manager | Changes nothing | Works; safe defaults | must | hand, on a new database with nothing set |
| S02 C07 | Warehouse manager | Sets the order of scanning, extra products, too many, packing per operation type, blind count | Does it on the next open; a blind count hides the expected quantity | must | browser S02 S02b C07 |
| S03 | Warehouse manager | Prints the command sheet | A page with the codes and one with the operation types of the company that have a barcode | | browser S03, looked at the PDF; not scanned from paper |
| P28 | Picker | Presses Install App on the first screen | Odoo's own page installs it; the app starts at Barcode and stays there after a reload; no button without https or in the app | | browser P28, in a window of Chromium without a browser around it; not on a real phone |
| P27 | Warehouse manager | Presses Configure Product Barcodes in Settings | A list of products; barcodes are typed in it | | browser P27 |
| S04 | Warehouse manager | Comes from Enterprise with barcodes and nomenclatures | They are standard fields, and work | must | browser (all checks use the standard fields); no Enterprise backup tried |
| S05 | Warehouse manager | Sets per operation type what has to be scanned (source, product, lot, package, destination), extra products, too many, other lots, typing, validating without a scan | On receipts, deliveries, moves, batches and manufacturing orders each one does what it says, on the screen and on the server. Values of an Enterprise backup: PARITY.md, For Migrate; no backup tried | must | browser S05-in S05-out S05-int S05-batch S05-mrp, S02 S02b P08, js, unit |
| S06 | Administrator | Uninstalls, also while scans wait on a device | Transfers, lots and stock stay; the scans stay on the device and are booked once when the app is back | | hand: transfers, quants and lines the same before and after; two scans waited, and were booked after installing again |
| S07 | Administrator | Updates while scans of the version before wait on a device, with Scan Source Location: Required | Booked after a reload * | must | js; the refusal without it by hand on 27-12-2026 |

## Several in one code, boxes and hidden lots

| Id | Who | What | Expected | Must | How |
|---|---|---|---|---|---|
| Q01 | Receiver | Scans a code with a product and 20 new serial numbers, without a network; undoes it; scans it again | One scan: 20 booked once, all off at once * | must | browser Q01, unit |
| Q02 | Receiver | One number in it was scanned before, or is twice in it | It is named; nothing of the code counts * | must | browser Q02, unit |
| Q03 Q04 | Picker, counter | A code with serial numbers from two shelves; a count with new numbers; a manufacturing order | Each from where it is; what is new is asked once; a count says in which package it was counted | must | browser Q03 Q04, unit (also orders) |
| Q05 | Office | Prints the lots of a transfer or a selection in one code | Scanned on the next delivery it is the same lots; what cannot be in a code is named * | | browser Q05 (the text of the codes, not from paper), unit |
| Q06 | Receiver | A product or lot with the separator in it; GS1 codes with their own separator | Stays one code * | must | unit |
| Q07 | Receiver | A lot is in hand and a code starts with that product | Only what is in the code counts | must | unit; found by Z01, clean in it since |
| N15 | Receiver | 200 serial numbers in one code on 300 lines | On the screen within a second * | must | browser N15: the processor slowed 4 times, 795 to 1188 ms on a busy machine, over the second in 3 of 14 runs. The check makes the reader wait longer between keys |
| M15 | Picker | A batch of which the lines have a box; scans another box for the last | The box is on the row and the products go in it; the scanned one takes its place; each transfer its colour and name, complete in green * | must | browser M15, looked at on 390, unit |
| H10 | Picker | Hide Reserved Lots; takes another lot than reserved | The reserved one is nowhere on the screen; no question * | must | browser H10, unit (also refused, first screen, orders) |
| H11 | Picker | Scans a product, package or transfer on the list of an operation type | One match opens, more are listed, batches first * | | browser H11, unit |

## All of it at once

| Id | Who | What | Expected | Must | How |
|---|---|---|---|---|---|
| Z01 | One or two people | Random work: scans, codes typed and products, lots and locations chosen by hand, boxes, lots, packages in packages, owners, typed quantities, locations, undo, reloads, a dead or slow network, answers lost after booking, scans in a row, leaving and coming back; on receipts, deliveries, moves, batches, counts, manufacturing orders and in two companies; scrap before and after Validate | Stock, the rows, the big line and what an order used and made per lot are what was scanned, counted by a program that only knows what the worker did and what the screen said | must | browser Z01: 25 documents each time, on 27-12-2026 with 86 steps by hand in them, no difference; on 26-12-2026 also 1,035 in three parts (seeds 1101, 1301, 1401), over 10,000 scans, no difference; on 27-12-2026 200 manufacturing orders (seeds 2 to 5), about 2,300 scans, no difference; and 85 (seeds 4101, 4201) in which the office also changes the quantity to make and the backorder is checked, no difference; and 310 with scrap (seeds 21, 57, 77), about 3,900 scans and over 200 scraps, no difference; at last 360 (seeds 51, 52, 61, 62, 71, 72) with several numbers in one code, no difference |
