import { Work } from "./work";

// What makes two picked pieces the same, but for their unit. The server has the same list.
export const SAME = ["product", "lot_name", "package", "owner", "location", "result", "dest", "picking"];
export const same = (one, two, names = SAME) => names.every((name) => (one[name] || false) === (two[name] || false));
export const only = (line) => Object.fromEntries(SAME.map((name) => [name, line[name] || false]));
export const sum = (items, name) => items.reduce((total, item) => total + item[name], 0);

/** The lines of a transfer or batch, with the scans on top that the server did not answer yet. */
export class Lines extends Work {
    get takesFromStock() {
        return this.isStock(this.document.location);
    }

    get putsInStock() {
        return this.isStock(this.document.dest);
    }

    // What an order for manufacturing has two of: goods that are used up, and goods that are made.

    takes(product) {
        return this.takesFromStock;
    }

    /** Goods from a subcontractor do not start where the transfer does, but where their move does. */
    startOf(product) {
        const move = !this.takesFromStock && this.moves.find((one) => one.product === product);
        return move?.location || this.document.location;
    }

    endOf(product) {
        return this.document.dest;
    }

    /** The headings the rows are under, in their order; none on a transfer. */
    get parts() {
        return [];
    }

    partOf(product) {
        return "";
    }

    /** Whether it can get another location or a package. */
    canPut(product) {
        return true;
    }

    isStock(id) {
        return ["internal", "transit", "view"].includes(this.records.locations.get(id)?.usage);
    }

    /**
     * Those of one product out of `lines` or `moves`. Looked up once until there is another list: a code with two
     * hundred numbers asks it thousands of times. Not for changing.
     */
    of(name, product, picking) {
        const all = this[name];
        if (this.found[name]?.all !== all) {
            this.found[name] = { all, by: new Map() };
        }
        const { by } = this.found[name];
        if (!by.has(product)) {
            by.set(product, all.filter((one) => one.product === product));
        }
        const own = by.get(product);
        return picking ? own.filter((one) => one.picking === picking) : own;
    }

    linesOf(product, picking) {
        return this.of("lines", product, picking);
    }

    demand(product, picking) {
        return this.round(sum(this.of("moves", product, picking), "demand"));
    }

    picked(product, picking) {
        return this.round(sum(this.linesOf(product, picking).filter((line) => line.picked), "base"));
    }

    /** A package, or what it is on, that goes with this transfer. A box that was taken off its pallet goes without it. */
    goesWith(pack) {
        const around = [pack.id, ...(pack.path || "").split("/").map(Number)];
        return this.lines.find((line) => line.picked && line.outer && around.includes(line.outer));
    }

    /** Whether something was put in this package, or in one that is in it. */
    isFilled(pack) {
        return this.lines.some((line) => line.picked && line.result && this.records.isIn(line.result, pack));
    }

    /** Whether the location of a package was scanned, or it stands there already. */
    isSettled(pack) {
        const inside = this.goesWith(pack);
        return inside ? inside.placed : this.isStock(pack.location);
    }

    /** Where a package goes with this transfer, or else where it stands: what is put in it goes there too. */
    homeOf(pack) {
        const inside = this.goesWith(pack);
        return inside ? inside.dest : this.isStock(pack.location) ? pack.location : false;
    }

    // -- the lines while the server has not answered -------------------------------------------

    apply(op, products) {
        if (!this.knows(op)) {
            return;
        }
        const mine = (piece) => !products || products.has(piece.product);
        const move = (uids, change) => {
            for (const uid of uids) {
                const pieces = this.now.get(uid) || [];
                const after = pieces.map((piece) => ({ ...piece, ...change(piece) }));
                pieces.forEach((piece, at) => {
                    if (mine(piece)) {
                        this.applyAdd(piece, -piece.qty, false);
                        this.applyAdd(after[at], piece.qty, false);
                    }
                });
                this.now.set(uid, after);
            }
        };
        switch (op.kind) {
            case "add":
            case "many":
            case "take": {
                const pieces = op.show || (op.scans || [op]).map((one) => ({ ...only(one), lot_name: one.lot_name || "", uom: one.uom, qty: one.qty, placed: one.placed, box: one.box, outer: one.outer }));
                this.now.set(op.uid, pieces);
                return pieces.filter(mine).forEach((piece) => this.applyAdd(piece, piece.qty));
            }
            case "set":
                return this.applySet(op, mine);
            case "undo":
                for (const piece of this.piecesOf(op.of).filter(mine)) {
                    this.applyAdd(piece, -piece.qty);
                }
                return op.of.forEach((uid) => this.now.set(uid, []));
            case "place":
                return move(op.of, () => ({ dest: op.dest, placed: true }));
            case "pack": {
                const pack = this.records.packages.get(op.package);
                const outer = pack && (this.goesWith(pack)?.outer || parseInt(pack.path) || pack.id);
                const change = { result: op.package || op.name || true, outer, ...(op.home ? { dest: op.home } : {}), ...(op.settled ? { placed: true } : {}) };
                if (op.of) {
                    return move(op.of, (piece) => (piece.result && piece.result !== piece.box ? {} : change));
                }
                this.lines = this.lines.map((line) => (line.picked && !line.result && this.canPut(line.product) && mine(line) ? { ...line, ...change } : line));
                for (const [uid, pieces] of this.now) {
                    this.now.set(uid, pieces.map((piece) => (piece.result || !this.canPut(piece.product) ? piece : { ...piece, ...change })));
                }
            }
        }
    }

    /** Which package it is, the server can have told by now: a scan that is in it (`like`) knows. */
    whereIs(piece, like) {
        const alike = (other) => other.product === piece.product && other.lot_name === piece.lot_name;
        const now = like && this.piecesOf([like]).find(alike);
        return now ? { result: now.result, dest: now.dest } : {};
    }

    /** A typed quantity: all pieces of one place, lot, package and transfer are of this scan from now on. */
    applySet(op, mine) {
        const typed = { ...only(op), lot_name: op.lot_name || "", uom: this.product(op.product).uom, placed: op.placed, outer: op.outer };
        const piece = { ...typed, ...this.whereIs(typed, op.like) };
        for (const [uid, pieces] of this.now) {
            if (pieces.some((other) => same(other, piece))) {
                this.now.set(uid, pieces.filter((other) => !same(other, piece)));
            }
        }
        this.now.set(op.uid, op.qty ? [{ ...piece, qty: op.qty, box: op.box }] : []);
        if (mine(piece)) {
            const more = this.round(op.qty - op.base);
            this.free(piece, more);
            this.lines = this.lines.filter((line) => !line.picked || !same(line, piece));
            this.applyAdd(piece, op.qty, false);
        }
    }

    applyAdd(piece, qty, frees = true) {
        const product = this.product(piece.product);
        const base = this.round(this.records.convert(qty, piece.uom, product.uom) ?? qty);
        if (frees) {
            this.free(piece, base);
        }
        const line = this.linesOf(piece.product).find((other) => other.picked && other.uom === piece.uom && same(other, piece));
        if (line) {
            const changed = { ...line, qty: this.round(line.qty + qty), base: this.round(line.base + base) };
            this.lines = this.lines.flatMap((other) => (other !== line ? [other] : changed.qty > 0 ? [changed] : []));
        } else if (qty > 0) {
            const fresh = { ...only(piece), lot_name: piece.lot_name || "", uom: piece.uom, outer: piece.outer, placed: Boolean(piece.placed) };
            this.lines = [...this.lines, { ...fresh, id: this.newId(), qty, base, picked: true }];
        }
    }

    /** Take scanned pieces off what still waits, or put them back. The server does it exactly. */
    free(piece, base) {
        const fits = (line) =>
            Number(Boolean(piece.box) && line.result === piece.box) * 4 + Number(line.location === piece.location) * 2 + Number(!line.lot_name || line.lot_name === (piece.lot_name || ""));
        const waiting = this.linesOf(piece.product, piece.picking)
            .filter((line) => !line.picked)
            .sort((one, two) => fits(two) - fits(one));
        if (base < 0) {
            if (waiting.length && this.demand(piece.product) > this.picked(piece.product) + base) {
                this.swap(waiting[0], this.round(waiting[0].base - base));
            }
            return;
        }
        for (const line of waiting) {
            const part = Math.min(base, line.base);
            this.swap(line, this.round(line.base - part));
            base = this.round(base - part);
            if (base <= 0) {
                return;
            }
        }
    }

    swap(line, base) {
        const qty = this.round((line.qty * base) / line.base);
        this.lines = base > 0 ? this.lines.map((other) => (other === line ? { ...line, base, qty } : other)) : this.lines.filter((other) => other !== line);
    }
}
