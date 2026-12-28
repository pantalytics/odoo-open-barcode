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
| `pan_product_lookup` | Fills in a new product from its barcode. Installed apart, needs only `product` and `base_setup` | LGPL-3 |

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
- **The scan counts in the unit of what was scanned** (a box, a piece); the screen shows the product's own unit: 7 / 24. Odoo rounds the rest of an
  order in dozens to its decimals: a backorder of 17 pieces is 1.42 dozen.
- **A package goes as a whole or not at all**, with every package in it. In a batch it goes to the one transfer it fits; when it fits none it is refused.
  Products in hand and a package that is not empty: asked, put them in or take it. What goes in a package that stands somewhere goes there.
- **A box that is scanned by itself is off its pallet**, for the rest of that transfer. What is put on the pallet after that stays where the pallet is.
- **The screen knows when it does not know all that is in a package** and asks the server; without a connection that package is not taken.
- **Another quantity is not typed for a package that went whole**: a part of it cannot be somewhere else than the rest. Typing 0 takes that scan off.
- **A typed quantity is for the tapped row**: that place, lot, package and transfer, as the keypad says. Everything scanned of it before is in that total, of
  nobody any more: undo starts again after it, also for a colleague.
- **The app chooses where pieces come from** when nobody scanned that: what was reserved, then loose goods, then a package, then an owner's. It says
  which, and it asks for an owner's goods and for more than there is, each per place, lot, package and owner. Nothing comes out of an empty package.
- **A count remembers what Odoo had when it was scanned**, also without a network. When that changed it is counted again; keeping your own count is a choice.
- **A requested count is one that somebody asked for**: with Request a Count, by assigning it, or with a date that is not the yearly one, and it is due and
  of this user or of nobody. Odoo puts the yearly date on every quant, so due alone would be the whole warehouse on 31 December. A date typed by hand that
  is the yearly one, with nobody assigned, is not seen as a request. `pan_barcode_requested` on the quant says the wizard set the date; another date ends it.
- **Count Entire Location is a box in the menu of a count**, not a setting: off when the count was opened from a request, on when the location was scanned. It
  is in the address, so a reload keeps it. The server is told which of the two it was: Set to 0 is only for what the question was about.
- **The expected quantity is hidden when either says so**: Blind Count of the company hides it everywhere; otherwise it is hidden for what somebody asked to
  count while Odoo's Show Expected Quantity is off, which is how Odoo starts. Counts nobody asked for show it, as before. Odoo keeps that box once for the whole
  database, not per request. Hidden is hidden in the answers of the server too; the device gets it sealed, to tell the server what was there when it counted.
- **Who had to count stays known** (`pan_barcode_assigned_id`): Odoo writes who counted over it. Undo and Start Again give the request back.
- **What is in hand** (scans without a place, a waiting lot, codes still looked up) is kept on the device per user and document for 14 days. The answers yes
  too, and only of that user. A code is written down before it is handled. When the storage is full the screen says so.
- **A package without a location yet takes the next one that is scanned**, for all that is in it.
- **The number pad goes by what it showed when it was opened**, per transfer: when somebody changed it since, the typed total is refused.
- **The big line is about the scan that was just made.** News about an earlier one has its own red bar. Green is for what was counted: a product that
  still needs its lot is amber, and when another product is scanned instead, the line says under it which one was not counted.
- **Who leaves a document while a code is looked up scanned it all the same**: the closed screen books it, and the document opens again after that. What
  needs an answer waits on the device for who opens the document next. A button that was pressed is too late.
- **Opening a document says which of the waiting scans were booked already** (`taken`): the answer to those got lost. They are in the lines, so the
  screen does not add them again.
- **An answer at Validate or Apply is for what the question showed** (`sig`). When somebody changed the document meanwhile, it is asked again.
- **A document is opened with the scans that still wait for it**: the server sends the products, packages and places they name, as far as the user may see them.
- **Scans of another user on the same device** wait for that user and are named on the screen. Nobody sends them for somebody else.
- **A serial number is in stock once**: refused where Odoo does not have it when it has it somewhere else (the screen says where), checked again at Validate, and asked in a count when Odoo has it somewhere else. On the same
  location it is counted where Odoo has it (its package, or loose), and the screen says that.
- **One code with several in it** (Odoo's setting Separator) is one scan: all of it is booked or nothing, once, and it is undone in one go. What is wrong
  is named, at most three of them. Only products, lots, quantities and dates can be in it: a package, location or command in it refuses the code.
- **A separator can be part of an ordinary barcode.** What is a product, lot, package or location as a whole stays that, and so does one GS1 code. A new
  number with a comma for a product in hand: one lot, or a question once when the product has serial numbers.
- **Odoo prints the contents of a package in one code**; ours prints the lots of a transfer or a selection. Every code starts with the product, so it can be
  scanned by itself. A number that would be read as something else is printed next to it.
- **The box that is on the lines before picking** gets what is scanned, for its own transfer. It is only a proposal: another package that is scanned takes its
  place, until the picker goes on with the next box. Undo brings the proposal back.
- **A batch shows one row for a product and place**, with a line under it for each transfer in its own colour. That is what grouping a batch by product
  does in Enterprise, so there is no setting. The colours are no green, amber or red, and the name is always there; a check says a transfer has all of it.
- **Hide Reserved Lots** leaves the reserved lot out of what the server sends. Another lot is then no question. When other lots are refused the server says so
  without naming the right one; in a batch a lot is refused until it is the turn of the transfer it was reserved for.
- **Target: 100 ms** from the last key to the screen with 300 lines, on a processor 4 times slower than a laptop's.
  Not always met on a busy machine: see N10. Our own part of a scan is about 20 ms of that; the slowest scans are the browser that draws (the first one) or cleans its memory.
- **The barcode of an operation type** opens a new receipt, internal transfer, pick or order, and the empty one of yours when there is one. Of deliveries it opens
  the list: those come from an order.
- **Scrap is not a scan of the document:** it asks what, where, how many and yes, cannot be undone, and is Odoo's own scrap, linked to the transfer. On an open
  document it is about goods that were not taken yet; on one that is done about where they went. A receipt is validated first. Never more than there is, where Odoo's form only warns.
  Its moves are not lines of the document. How many there are is not said of what a count hides.
- **What was scanned for another document is not there to scrap.** The server knows that, the screen does not: it is refused after yes.
- **A second tap on the same spot** within 0.4 seconds that hits something else is not taken: the number pad closed, and Validate was under OK.
- **Print offers only what gives something on paper.** The Print command of the sheet keeps printing Picking Operations at once.
- **The first who scans is the responsible** of a transfer or batch without one. Opening is only looking.
- **A signature is never replaced** from the scanner.
- **Properties of a lot** are changed in Odoo's own form, by who may write lots.
- Chat windows of Odoo are hidden while the app is open: they lie over the buttons on a phone.
- **By hand is a scan of the same thing**: typed or chosen, it goes the same way, with the same questions. The device says what nobody scanned (`hand`), and
  the server refuses that where the operation type says Required. A typed code and a choice from a list are both by hand; a row that is tapped is a product
  by hand, with the lot Odoo planned. What was counted already may be typed over. A number that New Number gives is Odoo's own, not by hand.
- **A scanner that types in a field is still a scanner.** It is known by its speed: half of its keys within 50 ms of the one before. The field gets back what
  was in it, and the code goes to the document. Without Enter at the end it takes 6 keys within 30 ms. While a product is created a scan sounds the alarm.
- **Scan Source Location: Required** means that the pieces come from the location that was scanned, or one in it. The server checks it too, also for a whole
  package, a tapped row and scrap.
- **Validate Without Scanning** is its own setting: Take Everything needs no scan of a product or lot, also where those are required.
- **The lists** come from the device at once and then from the server. Without a connection there is only what the device knows: a new product cannot be
  created, and one that is not on the document only when it was scanned here before.
- **Create Product** gives name, barcode and unit, for who may create products in Odoo. The same barcode again is the same product. Undo takes the scan
  off, not the product.

## Manufacturing orders (`pan_barcode_mrp`)

**Goal:** somebody at a workbench makes an order with a scanner only: takes the components, says what came out, puts it away and is done, without
a component, lot or quantity in the books that was not scanned or answered.

**Done:** everything under Manufacturing in SCENARIOS.md marked `must` works in a browser on 390 and 1280 px, on Community's `mrp` alone and
next to Open Manufacturing; what the random run counted by itself is what Odoo has, components and finished lots included.

1. **An order is one document with two sides.** Components go from stock to production, the finished product and by-products from production
   to stock. Which side a scan is on follows from the product. What nobody asked for is a component, after a question. A product that is on both sides is refused.
2. **Everything is a move line, picked when it was scanned**, as on a transfer. So numbers per scan, undo, typing, locations, packages and two people at a
   time are the core's. The quantity produced and the lot on the order follow the finished lines, and the lines follow the order when a
   tablet or the form changed it: one truth, seen by all.
3. **Odoo counts a picked finished line as produced already.** For an order that is open it is not: `qty_produced` counts what is done. That is the one
   compute that is overridden; without it Odoo's own form takes the components of a scanned order twice off.
   For the same reason Update Quantity on an order that is scanned changes what is asked and not what was made: Odoo alone would book the
   whole new quantity as made, with its components.
4. **A component that was scanned is by hand from then on** (Odoo's Manual Consumption): a later quantity produced does not overwrite it.
5. **A location after finished goods is where they go; otherwise it is where components come from.** A package takes finished goods; a package with
   components in it is used up, all of it. Components have no destination to scan.
6. **The finished product needs its lot** like any other. One lot per order, as Odoo has it; a second one is refused. New Number gives the next one of
   Odoo's sequence. The lot is made at once and not at Validate, because a quality check can be about it; undo takes a lot away that is used nowhere.
7. **Validate asks, in this order:** nothing or no finished product scanned: take all? Components or by-products of which less was scanned than
   goes with what was made: use as planned, or only what was scanned? More used than the bill of materials says, when it says Warning. Less made
   than asked: backorder? The operation type can answer that last one. Blocked consumption is refused, at the scan already.
   A component with a lot is never filled in unless Odoo reserved that lot.
8. **Then Odoo's own Produce All closes the order**, with whatever other apps have to say to that. A quality check that is open comes as its own dialog;
   a failed one refuses.
9. **Next to a shop floor tablet the work orders are the tablet's:** while one is open or has steps to do, Validate is refused and names it. A component of
   a work center with allowed operators is refused for anybody else, by the employee of the user, and so is Validate at the last work center. What the tablet
   said was used is not asked again. Without a shop floor Odoo finishes the work orders, as its own button does.
10. **New order:** New on Manufacturing, or New Manufacturing Order under a scanned product, asks how many, confirms and reserves. Odoo picks the bill of materials.
    With several warehouses that can make it, there is a button for each: nobody guesses where. The order is of the company of its operation type.
    The screen gives each new order a number, as it does a scan: asked again after a lost answer it is the same order.
11. **Scrap** on an open order is for a component, with the same questions and rules as on a transfer.
12. **Rights** are those of Manufacturing and Inventory together.
13. **Orders of a subcontractor** are not in the lists: their receipt closes them. Goods on that receipt come from the location on their move, not
    from the vendor of the transfer.

## Product lookup (`pan_product_lookup`)

**Goal:** somebody scans the barcode of a new product and does not have to type what others know already, without a double product or a wrong value.

1. **A button, never by itself.** What was found is shown, somebody chooses, it goes in the form and is saved with it. Ticked is what the product does
   not have yet. Not ticked: what it has, a price, and a weight without packaging. A price in another currency or for another unit cannot be taken.
2. **Barcode Lookup first, then Open Food Facts:** who pays for the one expects its answer. The other is asked when the first has nothing or fails.
3. **What goes out:** the barcode, the key to Barcode Lookup, the user's language to Open Food Facts for the names. Nothing for a wrong check digit, a
   number for use inside a shop, or a barcode Odoo has already. The app is named, not who uses it.
4. **What comes in is not trusted:** fixed hosts over https, no redirects, a time and size limit; text without tags; an image is drawn again from its pixels.
5. **No new categories or attributes.** A category of that name that is there already is taken; color and size go in the internal notes. No tax: a rate of a
   shop in America is not ours.
6. **Open Food Facts allows 15 products a minute** for one address: counted per database, for all users. It is named with its licences in the window, and by
   name on the product. Our users only read, so there are no changes to share back.
7. **Rights:** who may create products. The key is a system parameter, for administrators.
8. **For another app:** `pan.product.lookup._find(barcode)` and `_create_values(found)`. Tests and the lab use a service on the same machine.

## Open

- The product lookup was not tried with the real services: that needs a key. One look-up per variant is not there, only on a product without variants.
- Finished goods are scrapped in Manufacturing, after Validate. Unbuild is not in the app.
- Migrate (done 4): barcodes, packagings and nomenclatures are Community's own fields and stay. What the settings per operation type mean here is in
  PARITY.md under For Migrate; carrying them over from a backup belongs in Migrate.
- The camera was tried with a film of a label in Chromium, not on a real phone. No rugged scanner was tried either.
- Known and left, small:
  - A device that stands still for more than 150 ms in the middle of a scan makes two codes of it: that is Odoo's own reader. A long code with
    several in it can then be cut inside a number; the app asks about the rest. `barcode.max_time_between_keys_in_ms` in the system parameters makes it wait longer.
  - Undo right after a scrap takes back the scan before the scrap. The message names the product. A scrap itself has no undo, as in Odoo.
  - Print and Return on a transfer that was deleted meanwhile end in an error of Odoo, not in "does not exist any more".
  - A blind count hides amounts on every screen; what the browser receives still has them, for who opens the developer tools.
  - A blind count can still say that Odoo has 0 of a product in a place where there is none. Read in the code, not tried.
  - A tab that stays open on the old version during an update has to be reloaded before it scans where the source location is required.

## Rules

Our fields on others' models carry `pan_`. Odoo Enterprise's code is never opened, copied or quoted, and neither is
the code of other vendors' apps for the same job: work from this page, the public user documentation, Community's code and
the OCA's (with its licence and credit). Public repository: no customer names. English, no em-dashes. A Python file stays under
500 lines. Standard Odoo words and widgets, no explaining sentences on the screen.
