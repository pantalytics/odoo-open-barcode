# Open Barcode for Odoo Community

Receive, pick, move and count with a barcode scanner or the camera of a phone, on Odoo 19 Community.

**In development.** Nothing here is released yet. What the app has to do is in [docs/DESIGN.md](docs/DESIGN.md). What was tried and
how is in [docs/SCENARIOS.md](docs/SCENARIOS.md).

| Module | What | Needs |
|---|---|---|
| `pan_barcode` | The app | `stock`, `barcodes`, `barcodes_gs1_nomenclature` |
| `pan_barcode_batch` | Batches and waves; installs itself with Batch Transfers | `pan_barcode`, `stock_picking_batch` |

Manufacturing orders (`pan_barcode_mrp`) are not built yet. All modules are LGPL-3.

![A receipt](docs/screens/receipt-390.png) ![A batch](docs/screens/batch-390.png)

## What it does

- Scan anything on the first screen: a transfer, batch, order number, product, lot, package or location.
- Receipts, deliveries, internal moves and each step of a route: products, boxes, lots, serial numbers, packages, locations and owners.
- Too many, a wrong product, lot or location: a red bar, a sound, and nothing is counted without a yes.
- Counting a location, with a blind count as a setting.
- GS1 codes with lot, date and quantity, and barcodes with a weight, as set in the nomenclature.
- Without a network it scans on. The scans wait on the device and are booked once, for whoever made them.
- Two people on one transfer see each other's scans.
- A sheet with barcodes for Validate, Put in Pack, Undo and others.

It books through Odoo's own transfers and inventory adjustments. Users need the rights of Inventory, nothing more.

## Installing

1. Put this folder on `addons_path`, next to Odoo's own.
2. Restart Odoo, choose Update Apps List, and install Open Barcode.
3. The menu Barcode is there for users of Inventory. Settings are on each operation type, tab Barcode.

A scanner has to type like a keyboard and end with Enter or Tab. The camera needs https. The sheet with commands is under
Inventory > Configuration > Settings.
