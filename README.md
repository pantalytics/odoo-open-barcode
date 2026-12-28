# Open Barcode for Odoo Community

Receive, pick, move and count with a barcode scanner or the camera of a phone, on Odoo 19 Community.

**In development.** Nothing here is released yet. What the app has to do is in [docs/DESIGN.md](docs/DESIGN.md). What was tried and
how is in [docs/SCENARIOS.md](docs/SCENARIOS.md).

| Module | What | Needs |
|---|---|---|
| `pan_barcode` | The app | `stock`, `barcodes`, `barcodes_gs1_nomenclature` |
| `pan_barcode_mrp` | Manufacturing orders; installs itself with Manufacturing | `pan_barcode`, `mrp` |
| `pan_barcode_batch` | Batches and waves; installs itself with Batch Transfers | `pan_barcode`, `stock_picking_batch` |
| `pan_product_lookup` | Fills in a new product from its barcode. Installed apart, also without the app | `product`, `base_setup` |

All modules are LGPL-3.

![A receipt](docs/screens/receipt-390.png) ![A batch](docs/screens/batch-390.png) ![A manufacturing order](docs/screens/order-390.png)

## What it does

- Scan anything on the first screen: a transfer, batch, order number, product, lot, package or location.
- Receipts, deliveries, internal moves and each step of a route: products, boxes, lots, serial numbers, packages, locations and owners.
- Too many, a wrong product, lot or location: a red bar, a sound, and nothing is counted without a yes.
- Counting a location, or only what was requested in Physical Inventory, with a blind count as a setting.
- Manufacturing orders: components, the finished product with its lot, by-products, scrap and a backorder. New orders too.
- GS1 codes with lot, date and quantity, and barcodes with a weight, as set in the nomenclature.
- Without a network it scans on. The scans wait on the device and are booked once, for whoever made them.
- Two people on one transfer see each other's scans.
- A sheet with barcodes for Validate, Put in Pack, Undo and others.
- With Product Lookup: Look Up Barcode on a new product, and choose what to take of what Barcode Lookup or Open Food Facts has.

It books through Odoo's own transfers, manufacturing orders and inventory adjustments. Users need the rights of Inventory, and of
Manufacturing for its orders. Next to the shop floor tablets of Open Manufacturing, its quality checks and allowed operators hold for a
scanner too.

## Installing

1. Put this folder on `addons_path`, next to Odoo's own.
2. Restart Odoo, choose Update Apps List, and install Open Barcode.
3. The menu Barcode is there for users of Inventory. Settings are on each operation type, tab Barcode.

Product Lookup is installed by itself. Under Settings > General Settings > Integrations you enter your own key of Barcode Lookup, a paid
service, and turn Open Food Facts (free, food only) on or off. Only the barcode is sent, and to Open Food Facts your language, when
somebody presses Look Up. It was tried with fake services that answer as their documentation says, not with the real ones.

A scanner has to type like a keyboard and end with Enter or Tab. The camera needs https. The sheet with commands is under
Inventory > Configuration > Settings.
