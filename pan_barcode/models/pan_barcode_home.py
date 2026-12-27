# Copyright 2026 Pantalytics B.V.
# License LGPL-3.0 or later (https://www.gnu.org/licenses/lgpl).
from odoo import _, api, models
from odoo.fields import Domain
from odoo.tools import format_datetime

WAITING = ("draft", "waiting", "confirmed", "assigned")
PAGE = 40


class PanBarcode(models.AbstractModel):
    """The first screen: what waits, and what a code is."""

    _inherit = "pan.barcode"

    @api.model
    def _type_codes(self):
        return ["incoming", "outgoing", "internal"]

    @api.model
    def _type_counts(self, picking_type):
        """How many documents of an operation type are ready, wait and are late."""
        return {
            "ready": picking_type.count_picking_ready,
            "waiting": picking_type.count_picking_waiting,
            "late": picking_type.count_picking_late,
        }

    @api.model
    def home(self):
        self._check_user()
        types = self.env["stock.picking.type"].search(
            [("code", "in", self._type_codes())]
        )
        return {
            "types": [
                {
                    "id": picking_type.id,
                    "name": picking_type.name,
                    "warehouse": picking_type.warehouse_id.name or "",
                    "code": picking_type.code,
                    **self._type_counts(picking_type),
                }
                for picking_type in types
            ],
            "warehouses": len(types.warehouse_id),
            "companies": len(self.env.companies),
            "locations": self.env.user.has_group("stock.group_stock_multi_locations"),
            "stock_location": self.env["stock.warehouse"]
            .search([("company_id", "=", self.env.company.id)], limit=1)
            .lot_stock_id.id,
            "counting": self._counting(),
            "requests": self._count_requests(),
            "nomenclature": self._nomenclature(),
        }

    @api.model
    def _counting(self):
        """Locations with a count that was not applied yet."""
        groups = self.env["stock.quant"]._read_group(
            [("inventory_quantity_set", "=", True)],
            ["location_id"],
            ["__count"],
            limit=20,
        )
        return [
            {"id": location.id, "name": location.complete_name, "count": count}
            for location, count in groups
            if location
        ]

    # -- lists ---------------------------------------------------------------------------------

    @api.model
    def transfers(self, type_id, offset=0):
        """What waits for an operation type, what is ready first."""
        self._check_user()
        domain = Domain("picking_type_id", "=", type_id) & Domain(
            "state", "in", WAITING
        )
        ready = self.env["stock.picking"].search(
            domain & Domain("state", "=", "assigned")
        )
        others = self.env["stock.picking"].search(
            domain & Domain("state", "!=", "assigned")
        )
        found = ready + others
        return {
            "total": len(found),
            "transfers": self._transfer_values(found[offset : offset + PAGE]),
        }

    @api.model
    def _transfer_values(self, pickings):
        states = dict(
            self.env["stock.picking"]._fields["state"]._description_selection(self.env)
        )
        return [
            {
                "model": picking._name,
                "id": picking.id,
                "name": picking.name,
                "partner": picking.partner_id.display_name or "",
                "origin": picking.origin or "",
                "state": picking.state,
                "state_name": states[picking.state],
                "date": format_datetime(
                    self.env, picking.scheduled_date, dt_format="short"
                )
                if picking.scheduled_date
                else "",
                "lines": len(self._all_moves(picking)),
                "started": any(line.picked for line in self._all_lines(picking))
                and picking.state != "done",
                "user": picking.user_id.name or "",
                "type": picking.picking_type_id.name,
            }
            for picking in pickings
        ]

    @api.model
    def new_transfer(self, type_id):
        """An empty transfer. The one this user left empty before is used again."""
        self._check_user()
        picking_type = self.env["stock.picking.type"].browse(type_id)
        picking_type.check_access("read")
        Picking = self.env["stock.picking"]
        empty = Picking.search(
            [
                ("picking_type_id", "=", type_id),
                ("state", "=", "draft"),
                ("create_uid", "=", self.env.uid),
                ("move_ids", "=", False),
            ]
            + [("origin", "=", False), ("partner_id", "=", False)],
            limit=1,
        )
        picking = empty or Picking.create(
            {
                "picking_type_id": picking_type.id,
                "location_id": picking_type.default_location_src_id.id,
                "location_dest_id": picking_type.default_location_dest_id.id,
                "company_id": picking_type.company_id.id,
            }
        )
        return {"model": picking._name, "id": picking.id}

    # -- what is this code ---------------------------------------------------------------------

    @api.model
    def scan(self, codes, type_id=None):
        """What a code is, from the most to the least specific. `codes`: the code itself, and what
        the nomenclature made of it. On the list of an operation type (`type_id`) first what waits
        there with it."""
        self._check_user()
        codes = [code for code in codes if isinstance(code, str) and code][:10]
        if type_id and (cards := self._waiting_with(codes, type_id)):
            if len(cards) == 1:
                return {"kind": "document", **{k: cards[0][k] for k in ("model", "id")}}
            return {"kind": "list", "name": codes[0], "transfers": cards}
        for look in (
            self._scan_document,
            self._scan_type,
            self._scan_place,
            self._scan_origin,
        ):
            if found := look(codes):
                return found
        return self._scan_elsewhere(codes) or {"kind": "none"}

    @api.model
    def _scan_document(self, codes):
        pickings = self.env["stock.picking"].search([("name", "in", codes)], limit=2)
        if len(pickings) == 1:
            return {"kind": "document", "model": pickings._name, "id": pickings.id}

    @api.model
    def _scan_type(self, codes):
        # Two companies can have the same one: that of the company somebody works in goes first.
        company = self.env.company
        picking_type = (
            self.env["stock.picking.type"]
            .search([("barcode", "in", codes)])
            .sorted(lambda one: one.company_id != company)[:1]
        )
        return picking_type and {
            "kind": "type",
            "id": picking_type.id,
            "name": picking_type.name,
            "code": picking_type.code,
            "new": picking_type.code in self._new_codes(),
        }

    @api.model
    def _new_codes(self):
        """The kinds of operation of which the barcode opens a new one. A delivery is made for
        somebody: that one opens the list."""
        return ["incoming", "internal"]

    @api.model
    def _scan_origin(self, codes):
        pickings = self.env["stock.picking"].search(
            [("origin", "in", codes), ("state", "in", WAITING)], limit=PAGE
        )
        if len(pickings) == 1:
            return {"kind": "document", "model": pickings._name, "id": pickings.id}
        return pickings and {
            "kind": "list",
            "name": codes[0],
            "transfers": self._transfer_values(pickings),
        }

    @api.model
    def _scan_place(self, codes):
        """A product, lot, package or location: what is where, and what waits for it."""
        company = self.env.company
        own = Domain("company_id", "in", [False, *self.env.companies.ids])
        inside = Domain("quantity", "!=", 0) & Domain(
            "location_id.usage", "in", ("internal", "transit")
        )
        location = self.env["stock.location"].search(
            Domain("barcode", "in", codes) & own, limit=1
        )
        if location:
            waiting = Domain(
                "move_line_ids.location_id", "child_of", location.id
            ) | Domain("move_line_ids.location_dest_id", "child_of", location.id)
            return self._info(
                location,
                location.complete_name,
                inside & Domain("location_id", "child_of", location.id),
                waiting,
                count=location.id,
            )
        package = self.env["stock.package"].search(
            Domain("name", "in", codes) & own, limit=1
        )
        if package:
            waiting = Domain("move_line_ids.package_id", "=", package.id) | Domain(
                "move_line_ids.result_package_id", "=", package.id
            )
            return self._info(
                package,
                package.name,
                inside & Domain("package_id", "child_of", package.id),
                waiting,
            )
        product = self._find_products(codes, company)[:1]
        if product:
            return self._info(
                product,
                product.display_name,
                inside & Domain("product_id", "=", product.id),
                Domain("move_ids.product_id", "=", product.id),
            )
        lots = self._find_lots(codes, company)
        if lots:
            waiting = Domain(
                "move_line_ids",
                "any",
                self._telling()
                & (Domain("lot_id", "in", lots.ids) | Domain("lot_name", "in", codes)),
            )
            return self._info(
                lots[:1],
                lots[:1].name,
                inside & Domain("lot_id", "in", lots.ids),
                waiting,
            )

    @api.model
    def _info(self, record, name, stock_domain, waiting_domain, count=False):
        quants = self.env["stock.quant"].search(
            stock_domain, limit=100, order="location_id, id"
        )
        waiting = self.env["stock.picking"].search(
            waiting_domain & Domain("state", "in", WAITING), limit=PAGE
        )
        # A location is scanned to count it: no quantities before a blind count.
        hidden = quants.browse()
        if record._name == "stock.location":
            hidden = self._count_hidden(quants)
        return {
            "kind": "info",
            "what": record._description,
            "name": name,
            "count": count
            if count and record.usage in ("internal", "transit")
            else False,
            "stock": [
                {
                    "id": quant.id,
                    "product": quant.product_id.display_name,
                    "location": quant.location_id.complete_name,
                    "lot": quant.lot_id.name or "",
                    "package": quant.package_id.name or "",
                    "owner": quant.owner_id.display_name or "",
                    "qty": False if quant in hidden else quant.quantity,
                    "free": False if quant in hidden else quant.available_quantity,
                    "uom": quant.product_uom_id.name,
                }
                for quant in quants
            ],
            "transfers": self._transfer_values(waiting),
        }

    @api.model
    def _scan_elsewhere(self, codes):
        """A transfer of a company the user may work in, but is not working in now. Of other
        companies nothing is said."""
        others = self.env.user.company_ids - self.env.companies
        picking = others and self.env["stock.picking"].sudo().search(
            [("name", "in", codes), ("company_id", "in", others.ids)], limit=1
        )
        if picking:
            return {
                "kind": "company",
                "message": _(
                    "This is a transfer of %s. Switch to that company first.",
                    picking.company_id.name,
                ),
            }
