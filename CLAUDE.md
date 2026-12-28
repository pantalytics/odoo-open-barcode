# Open Barcode

Scanning for Odoo 19 Community. [docs/DESIGN.md](docs/DESIGN.md) is the goal and the decisions; read it first.

## Layout

| Path | What |
|---|---|
| `pan_barcode/models/` | `pan.barcode` is what the screen calls: open (`_payload`), take scans (`_save`, `_place`, `_undo`), validate, count, first screen (`_home`) |
| `pan_barcode/models/pan_barcode_scan.py` | Every scan the server took, by its number: never booked twice |
| `pan_barcode/static/src/core/` | No Owl, no network: `meaning.js` (what a code is), `transfer.js` and `count.js` (what a scan does), `queue.js` (kept on the device, sent in order), `rows.js` |
| `pan_barcode/static/src/app/` | The screens |
| `pan_barcode_batch/` | A batch as a document, installs itself with `stock_picking_batch` |
| `pan_product_lookup/` | Fills in a new product from its barcode, apart from the app. `services/` is the only way out; tests and lab use `tests/fake.py`, never the real services |
| `docs/SCENARIOS.md` | One line per expectation, with how it was run |
| `tools/` | The checks below |

## Checks

```bash
tools/ci_test.sh                                  # Docker: official odoo:19.0 image, with Chrome added
MODULES=pan_barcode tools/ci_test.sh              # one module
BASE_REF=origin/main tools/ci_version_bump.sh
ruff check . && ruff format --check .             # the version in .github/workflows/ci.yml
BASE=http://127.0.0.1:8069 DB=barcode node tools/e2e/run.cjs [transfer] [count] [trouble] [large] [batch] [camera]
tools/e2e/lookup_lab.sh FOLDER                    # addons path for node tools/e2e/lookup.cjs, with fake services
```

The e2e checks need a running Odoo with both modules and admin/admin, and write to its database. CI does not run them: run them by hand.
`ONLY="R01 N10"` runs just those, `SHOTS=folder` saves screenshots.

## Rules

- The screen and the server each decide what a scan does: a change to one (`transfer.js`, `count.js`) is a change to the other (`pan_barcode_save.py`).
- Odoo's own methods book. `quantity` is reserved or done, `picked` says which: always write `picked` yourself on a new line.
- Every public method of `pan.barcode` starts with `_check_user()`: any employee can write move lines in Odoo. A new one has to be in `test_rights.py`.
- What comes from a device is checked: a record of another transfer, product or location is refused.
- Do not call a public method `new` or `load`: Odoo's models have those.
- Fields on others' models start with `pan_`. A Python file stays under 500 lines.
- Bump `version` in a module's `__manifest__.py` on every change to it.
- A test proves behaviour: it fails without the change. Never weaken or skip one to get green. README.md promises nothing docs/SCENARIOS.md does not show.
- English. Short, standard Odoo words on the screen, no explaining sentences, no em-dashes. No customer names, hosts, personal data or secrets.

## Odoo Enterprise's code

Odoo Enterprise's code is confidential: never open, search, copy, quote or
summarize it, even if you can reach it. That covers `odoo/enterprise`, `+e`
source archives, the files of an Enterprise database or container, and pieces
of it in a chat, issue or search result. The same goes for another vendor's
app for the same job.

Work from Odoo's public documentation (note the page and the date in
`docs/PARITY.md`), Community's code, OCA code within its licence and with
credit, and what users say they need. Names and types of fields in a database
that is migrated are for the migration only.

If you did see some of it: stop, change nothing in this repository, and report
what you saw. Never remove a `Claude-Session` line from a commit.
