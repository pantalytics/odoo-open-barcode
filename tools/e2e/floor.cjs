// Copyright 2026 Pantalytics
// License LGPL-3.0 or later (https://www.gnu.org/licenses/lgpl).
// The warehouse floor as the workers see it: which pieces were scanned, from where, to where. It knows nothing of
// the app but what the screen says. The server only tells in which order it took the scans, and which it refused.
const round = (qty) => Math.round(qty * 100) / 100;

class Floor {
    static scans = 0;
    static refused = 0;
    static several = 0;
    static boxed = 0;
    static byHand = 0; // typed, chosen, added or with the button of a box
    static scraps = 0;

    constructor(n, mode, owner, products) {
        Object.assign(this, {n, mode, owner, products, names: [], notes: [], wrong: [], log: new Map(), refusals: new Set(), known: new Set()});
        this.stock = new Map(); // "place|lot|pack|owner" per product id
        this.packs = new Map(); // name: {place, parent}
        this.boxes = new Map(); // transfer of a batch: the box that the office put on its lines
        this.transfers = new Map(); // id: name
        this.scrapped = []; // pieces that were off the stock at once
    }
    // On a manufacturing order only what is made goes somewhere; a component is used up.
    goesSomewhere(piece) {
        return this.mode !== "mrp" || Boolean(piece.p.made);
    }
    start(who, text) {
        this.workers = new Map(who.map((worker) => [worker, {here: "", there: "", pack: "", pieces: [], done: [], whole: !this.requested}]));
        this.note(text);
    }
    note(text) {
        this.notes.push(text);
    }
    key(...parts) {
        return parts.filter(Boolean).join(" ");
    }
    put(p, lot, qty, place, pack, owner) {
        this.stock.set(p.id, [...(this.stock.get(p.id) || []), {lot, qty, place, pack, owner}]);
    }
    pack(name, place, parent = "") {
        this.packs.set(name, {place, parent});
    }
    take(p, place, qty) {
        this.stock.get(p.id).find((cell) => cell.place === place && !cell.pack && !cell.owner).qty -= qty;
        this.note(`somebody takes ${qty} of ${p.name} from ${place}`);
    }
    refuse(uid, why) {
        Floor.refused++;
        this.refusals.add(uid);
        this.note(`refused ${why}`);
    }
    uids() {
        return [...this.log.keys()];
    }
    isNamed(pack) {
        return this.packs.has(pack) || [...this.boxes.values()].includes(pack) || pack.startsWith("PACK-N");
    }
    // What a package goes with: the pallet it is on, or itself when it was taken off that. Nothing else is on it.
    goesWith(now, pack) {
        const around = [pack, this.packs.get(pack)?.parent].filter(Boolean);
        return [...now.values()].find((at) => pack !== "new" && around.includes(at.outer));
    }

    // -- what the screen said ---------------------------------------------------------------------

    fail(text) {
        this.wrong.push(text);
    }
    // Red, or a place for what comes: that sends nothing.
    nothing({text, ops}) {
        if (ops.length) {
            this.fail(`"${text}" and still sent ${ops.map((op) => op.kind)}`);
        }
    }
    // "Shelf A, PACK-1, Owner" as the screen writes it.
    where(text = "") {
        const names = text.split(", ").filter(Boolean).map((name) => (name.includes("/") ? name.split("/").at(-1) : name));
        const place = names.find((name) => /^(Shelf|Stock)/.test(name)) || "";
        const owner = names.find((name) => name === this.owner) || "";
        const pack = names.find((name) => name !== place && name !== owner) || "";
        return {place, pack, owner};
    }
    // The box the screen says it goes to, when that is the one of this transfer.
    boxOf(text, transfer) {
        const said = text.split(" · ").find((part) => part.startsWith("To PACK")) || "";
        const box = this.boxes.get(transfer);
        return box && said.slice(3).split(", ").includes(box) ? box : "";
    }
    add(who, ops, pieces) {
        const worker = this.workers.get(who);
        // On with another box: the last one is closed.
        const boxes = pieces.map((piece) => piece.planned).filter(Boolean);
        for (const uid of new Set(worker.pieces.map((piece) => piece.uid))) {
            const before = worker.pieces.filter((piece) => piece.uid === uid && piece.planned);
            if (!before.some((piece) => boxes.includes(piece.planned))) {
                before.forEach((piece) => (piece.closed = true));
            }
        }
        for (const op of ops) {
            this.log.set(op.uid, {worker, kind: "add", pieces: pieces.filter((piece) => piece.uid === op.uid)});
        }
        worker.pieces.push(...pieces);
        worker.done.push(ops.map((op) => op.uid));
    }
    // `more`: another scan came right after it, the text is about that one.
    item(who, p, qty, {text, ops, good}, more = false) {
        Floor.scans++;
        if (!good) {
            return this.nothing({text, ops});
        }
        const worker = this.workers.get(who);
        const parts = text.split(" · ");
        const at = parts.findIndex((part) => part.startsWith(p.name));
        if (at < 0 || !ops.length) {
            return this.fail(`scanned ${p.name}, "${text}" (${ops.length} sent)`);
        }
        const lot = parts[at].slice(p.name.length).split(":")[0].trim();
        if (lot ? !p.lots.includes(lot) : p.lots.length) {
            return this.fail(`${p.name} has no lot "${lot}"`);
        }
        const from = this.where(parts.slice(at + 1).find((part) => !part.startsWith("To PACK")));
        from.pack = from.pack === "Not in a package" ? "" : from.pack || worker.pack;
        from.place ||= this.mode === "in" || p.made ? "" : this.mode === "count" ? "Shelf A" : worker.here || "Stock";
        const whom = at ? parts[0].split(", ") : [];
        // One scan for two transfers of a batch: how much for each is for the app to say, together it is this.
        if (ops.length > 1 && round(ops.reduce((sum, op) => sum + op.qty, 0)) !== qty) {
            this.fail(`${qty} of ${p.name} went out as ${ops.map((op) => op.qty)}`);
        }
        const piece = (op) => {
            const transfer = this.transferOf(whom, op, ops);
            const box = this.boxOf(text, transfer);
            return {uid: op.uid, p, lot, qty: ops.length > 1 ? op.qty : qty, from, dest: worker.there, result: box, planned: box, picking: op.picking, transfer};
        };
        this.add(who, ops, ops.map(piece));
        // "Bolt: 3 / 5 Units": alone and with nothing refused, a worker can count along.
        const count = /: ([\d.]+)/.exec(parts[at]);
        if (!more && count && this.workers.size === 1 && !this.known.size && !this.refusals.size) {
            const total = round(this.open(worker).filter((item) => item.piece.p === p).reduce((sum, item) => sum + item.qty, 0));
            if (Number(count[1]) !== total) {
                this.fail(`"${text}", and ${total} were scanned`);
            }
        }
    }
    // Whose a counted piece is: nobody's, unless all that is known there of this lot is of the owner.
    ownerHere(p, lot, pack) {
        const cells = (this.stock.get(p.id) || []).filter((cell) => cell.place === "Shelf A" && cell.qty && cell.lot === lot && cell.pack === pack);
        const counted = [...this.workers.values()].flatMap((one) => one.pieces).some((piece) => piece.p === p && piece.lot === lot && piece.from.pack === pack && !piece.from.owner);
        return cells.length && !counted && cells.every((cell) => cell.owner) ? this.owner : "";
    }
    // In which package it is counted: the one that was scanned, or the only place it is known, and then the screen says so.
    packHere(p, lot, worker, text) {
        const cells = (this.stock.get(p.id) || []).filter((cell) => cell.place === "Shelf A" && cell.qty && cell.lot === lot);
        const counted = [...this.workers.values()].flatMap((one) => one.pieces).some((piece) => piece.p === p && piece.lot === lot && !piece.from.pack);
        if (worker.pack || counted || !cells.length || cells.some((cell) => !cell.pack)) {
            return worker.pack;
        }
        const said = (text.split(" · ").find((part) => part.startsWith("In PACK")) || "").slice(3).split(", ");
        const pack = cells.find((cell) => said.includes(cell.pack))?.pack;
        return pack || this.fail(`"${text}" does not say in which package ${p.name} ${lot} was counted`) || "";
    }
    // One code with several in it, items: [[product, lot], ...], one of each. A serial number is in one place.
    several(who, items, {text, ops, good}) {
        Floor.scans++;
        Floor.several++;
        if (!good) {
            return this.nothing({text, ops});
        }
        if (ops.length !== 1 || ops[0].kind !== "many" || ops[0].scans.length !== items.length) {
            return this.fail(`one code with ${items.length} in it, sent ${ops.map((op) => `${op.kind} ${op.scans?.length}`)}`);
        }
        const worker = this.workers.get(who);
        const [{uid, scans}] = ops;
        const pieces = items.map(([p, lot], at) => {
            const cell = (this.stock.get(p.id) || []).find((other) => other.lot === lot);
            const isNew = this.mode === "in" || p.made;
            const pack = this.mode === "count" ? this.packHere(p, lot, worker, text) : "";
            const from = this.mode === "count" ? {place: "Shelf A", pack, owner: this.ownerHere(p, lot, pack)} : {place: isNew ? "" : cell.place, pack: "", owner: ""};
            const transfer = this.transfers.get(scans[at].picking) || "";
            const box = scans[at].box ? this.boxOf(text, transfer) : "";
            return {uid, p, lot, qty: 1, from, dest: worker.there, result: box, planned: box, picking: scans[at].picking, transfer};
        });
        this.add(who, ops, pieces);
        this.log.get(uid).several = true;
    }
    transferOf(whom, op, ops) {
        return whom.length === 1 ? whom[0] : whom[ops.indexOf(op)] || "";
    }
    // Counting: the package that is counted, or the shelf again.
    counting(who, {text, ops}) {
        this.nothing({text, ops});
        this.workers.get(who).pack = text.startsWith("Count in ") ? text.slice(9) : "";
    }
    alive(uid) {
        return !this.refusals.has(uid) && !this.known.has(uid);
    }
    // Scanned and still to be put somewhere, as this worker knows.
    open(worker) {
        const own = [...this.log].filter(([uid, op]) => op.worker === worker && this.alive(uid));
        const state = this.state(own.map(([uid]) => ({uid})));
        return worker.pieces.filter((piece) => state.has(piece)).map((piece) => ({piece, ...state.get(piece)}));
    }
    location(who, place, {text, ops, good}) {
        Floor.scans++;
        const worker = this.workers.get(who);
        if (!good || /^(Take from|Put in)/.test(text)) {
            this.nothing({text, ops});
            if (good) {
                worker[text.startsWith("Take") ? "here" : "there"] = place;
            }
            return;
        }
        const targets = this.open(worker).filter((item) => !item.placed && this.goesSomewhere(item.piece)).map((item) => item.piece.uid);
        const said = Number(text.split(" ")[0]);
        if (said !== new Set(targets).size && !this.known.size && !this.refusals.size && this.workers.size === 1) {
            this.fail(`"${text}", but ${new Set(targets).size} scans had no place`);
        }
        this.log.set(ops[0].uid, {worker, kind: "place", targets, place});
    }
    // What was scrapped from exactly there: the package that goes after that has so much less.
    offOf(p, cell) {
        const gone = [...this.log].filter(([uid]) => this.alive(uid)).flatMap(([, op]) => op.scrapped || []);
        const at = ({place, pack, owner}, lot) => this.key(place, lot, pack, owner);
        return gone.filter((piece) => piece.p === p && at(piece.from, piece.lot) === at(cell, cell.lot)).reduce((all, piece) => all + piece.qty, 0);
    }
    package(who, code, {text, ops, good}) {
        Floor.scans++;
        const worker = this.workers.get(who);
        if (!good) {
            return this.nothing({text, ops});
        }
        if (/everything in it$/.test(text)) {
            const [op] = ops;
            const whom = text.includes(" · ") ? text.split(" · ")[0] : "";
            const pieces = [];
            for (const p of this.products) {
                for (const cell of this.stock.get(p.id) || []) {
                    const qty = round(cell.qty - this.offOf(p, cell));
                    if (qty > 0 && cell.pack && (cell.pack === code || this.packs.get(cell.pack).parent === code)) {
                        pieces.push({uid: op.uid, p, lot: cell.lot, qty, from: cell, dest: worker.there, result: this.mode === "mrp" ? "" : cell.pack, picking: op.picking, transfer: whom});
                    }
                }
            }
            this.add(who, ops, pieces);
            Object.assign(this.log.get(op.uid), {pallet: !this.packs.get(code).parent, took: code});
            return;
        }
        if (!/^Packed/.test(text)) {
            return this.fail(`scanned ${code}, "${text}"`);
        }
        // A box that was planned is not chosen yet: another one takes its place. Itself, it takes what was for it.
        const open = this.open(worker).filter((item) => !item.packed && (!item.result || !item.piece.closed) && this.goesSomewhere(item.piece));
        const own = (uid) => open.filter((item) => item.piece.uid === uid && item.piece.planned).map((item) => item.piece.planned);
        const isPlanned = open.some((item) => item.piece.planned === code);
        const targets = open.map((item) => item.piece.uid).filter((uid) => !isPlanned || !own(uid).length || own(uid).includes(code));
        const [{uid, of}] = ops;
        if (Boolean(of) !== Boolean(targets.length) && !this.known.size && !this.refusals.size && this.workers.size === 1) {
            this.fail(`"${text}": ${of ? "nothing new was scanned" : "it took everything, not what was scanned"}`);
        }
        this.log.set(uid, {worker, kind: "pack", targets: of ? targets : [], name: code === "OBTPACK" ? "new" : code});
        worker.done = [];
    }
    undo(who, {text, ops, good}) {
        Floor.scans++;
        const worker = this.workers.get(who);
        if (!good || text === "Undone") {
            return this.nothing({text, ops});
        }
        const there = new Set(this.open(worker).map((item) => item.piece.uid));
        while (worker.done.length && !worker.done.at(-1).some((uid) => there.has(uid))) {
            worker.done.pop();
        }
        const last = worker.done.pop() || [];
        const of = ops[0].of;
        // With two people the screen can be a few seconds behind; then the server refuses.
        if (this.workers.size === 1 && !this.known.size && !this.refusals.size && String(last) !== String(of)) {
            this.fail(`"${text}": that is not the last scan`);
        }
        const [piece] = worker.pieces.filter((other) => of.includes(other.uid));
        const about = piece && this.log.get(piece.uid);
        const kinds = about?.several ? new Set(about.pieces.map((other) => other.p)).size : 0;
        const names = piece && (about.took ? [about.took] : kinds ? [kinds > 1 ? `${kinds} products` : `${about.pieces.length} × ${piece.p.name}`] : [piece.p.name, piece.lot]);
        if (!names?.every((name) => text.includes(name))) {
            this.fail(`"${text}" is about another scan`);
        }
        worker.done = worker.done.filter((uids) => !uids.some((uid) => of.includes(uid)));
        this.log.set(ops[0].uid, {worker, kind: "undo", targets: of});
    }
    // The pieces a number pad is about, from its own words.
    cell(name, place) {
        const p = this.products.find((product) => name.startsWith(product.name));
        if (!p) {
            return null;
        }
        const from = this.where(/From ([^·]*)/.exec(place)?.[1].trim());
        const to = this.where(/To ([^·]*)/.exec(place)?.[1].trim());
        const inside = /In ([^·]*)/.exec(place)?.[1].trim();
        const unnamed = [...this.log.values()].filter((op) => op.kind === "pack" && op.name === "new");
        if (to.pack === "a new package" && unnamed.length === 1) {
            to.pack = "new";
        } else if (to.pack && !this.isNamed(to.pack)) {
            return null; // which of them, the worker cannot see
        }
        if (this.mode === "count") {
            const owner = place.includes(this.owner) ? this.owner : "";
            return {p, lot: name.slice(p.name.length).trim(), from: {place: "Shelf A", pack: inside || "", owner}, dest: "", result: ""};
        }
        return {p, lot: name.slice(p.name.length).trim(), from, dest: to.place, result: to.pack};
    }
    typed(who, cell, qty, shown, {text, ops, good}) {
        Floor.scans++;
        if (!good) {
            return this.nothing({text, ops});
        }
        if (ops[0]?.kind === "undo") {
            return this.takenOff(who, cell, qty, ops[0]);
        }
        const worker = this.workers.get(who);
        for (const op of ops) {
            const transfer = this.transfers.get(op.picking) || "";
            const planned = cell.result ? "" : this.boxOf(text, transfer);
            const into = {...cell, result: cell.result || planned};
            const piece = {uid: op.uid, ...into, planned, qty: ops.length === 1 && this.mode !== "batch" ? qty : op.qty, picking: op.picking, transfer};
            this.log.set(op.uid, {worker, kind: "set", cell: into, like: op.like, picking: op.picking, pieces: [piece]});
            worker.pieces.push(piece);
        }
        if (this.mode === "batch" && ops.length && round(ops.reduce((sum, op) => sum + op.qty - op.base, 0)) !== round(qty - shown)) {
            this.fail(`typed ${qty} over ${shown}, sent ${ops.map((op) => `${op.qty} over ${op.base}`)}`);
        }
        worker.done = [];
    }

    // 0 typed for something in a package that went whole: all of that scan is off.
    takenOff(who, cell, qty, {uid, of}) {
        const worker = this.workers.get(who);
        const pieces = worker.pieces.filter((piece) => of.includes(piece.uid));
        if (qty || !cell.from.pack || !pieces.some((piece) => piece.p === cell.p && piece.from.pack === cell.from.pack)) {
            this.fail(`typed ${qty} of ${cell.p.name}, and ${of} was taken off`);
        }
        worker.done = worker.done.filter((uids) => !uids.some((one) => of.includes(one)));
        this.log.set(uid, {worker, kind: "undo", targets: of});
    }

    // -- the end ----------------------------------------------------------------------------------

    // Where every piece is after these scans: Map piece -> {qty, place, result, placed, packed}
    state(order) {
        const now = new Map();
        const isIn = (piece, cell, picking) => {
            const at = now.get(piece);
            const from = ["place", "pack", "owner"].every((name) => (piece.from[name] || "") === (cell.from[name] || "") || ((this.mode === "in" || piece.p.made) && name === "place"));
            return piece.p === cell.p && piece.lot === cell.lot && from && at.place === cell.dest && at.result === cell.result && (!picking || !piece.picking || piece.picking === picking);
        };
        for (const {uid} of order) {
            const op = this.log.get(uid);
            const targets = new Set(op.targets);
            const mine = [...now.keys()].filter((piece) => targets.has(piece.uid));
            if (op.kind === "add") {
                // A box off its pallet: what was packed in it goes with the box from now on.
                [...now].filter(([, at]) => op.took && at.result === op.took).forEach(([piece, at]) => now.set(piece, {...at, outer: op.took}));
                op.pieces.forEach((piece) => now.set(piece, {qty: piece.qty, place: piece.dest, result: piece.result, placed: Boolean(piece.dest), packed: Boolean(piece.result && !piece.planned), outer: this.goesSomewhere(piece) ? op.took || piece.planned || undefined : undefined}));
            } else if (op.kind === "undo") {
                mine.forEach((piece) => now.delete(piece));
            } else if (op.kind === "place") {
                const packs = new Set(mine.map((piece) => now.get(piece).outer).filter((pack) => pack && pack !== "new"));
                for (const [piece, at] of now) {
                    if (targets.has(piece.uid) || packs.has(at.outer)) {
                        now.set(piece, {...at, place: op.place, placed: true});
                    }
                }
            } else if (op.kind === "pack") {
                const inside = this.goesWith(now, op.name);
                const outer = inside ? inside.outer : this.packs.get(op.name)?.parent || op.name;
                const home = inside ? inside.place : this.packs.get(op.name)?.place;
                const loose = targets.size ? mine : [...now.keys()];
                for (const piece of loose.filter((other) => (!now.get(other).result || (targets.size && now.get(other).result === other.planned)) && this.goesSomewhere(other))) {
                    const at = now.get(piece);
                    now.set(piece, {...at, result: op.name, outer, packed: true, place: home ?? at.place, placed: at.placed || (inside ? inside.placed : home !== undefined)});
                }
            } else if (op.kind === "set") {
                // Of a scan they name: a colleague can have packed that before them, in another box.
                const [, own] = [...now].find(([piece]) => op.like && piece.uid === op.like && piece.p === op.cell.p && piece.lot === op.cell.lot) || [];
                const cell = own ? {...op.cell, dest: own.place, result: own.result} : op.cell;
                [...now.keys()].filter((piece) => isIn(piece, cell, op.picking)).forEach((piece) => now.delete(piece));
                const [piece] = op.pieces;
                const outer = cell.result && (this.goesWith(now, cell.result)?.outer || cell.result);
                if (piece.qty || this.mode === "count") {
                    now.set(piece, {qty: piece.qty, place: cell.dest, result: cell.result, placed: Boolean(cell.dest), packed: Boolean(cell.result && !piece.planned), typed: true, outer});
                }
            }
        }
        return now;
    }
    replay(order) {
        const lost = [...this.log.keys()].filter((uid) => !order.some((scan) => scan.uid === uid));
        if (lost.length) {
            this.fail(`${lost.length} scans never came in`);
        }
        for (const {uid, result} of order) {
            if (!result.ok && !this.refusals.has(uid)) {
                this.fail(`refused and not told: ${result.message}`);
            }
        }
        this.now = this.state(order.filter((scan) => scan.result.ok));
        this.scrapped = order.filter((scan) => scan.result.ok).flatMap((scan) => this.log.get(scan.uid).scrapped || []);
    }
    scrap(who, cell, qty, {text, ops, good}) {
        Floor.scans++;
        if (!good) {
            return this.nothing({text, ops});
        }
        if (ops.length !== 1 || ops[0].kind !== "scrap") {
            return this.fail(`scrapped ${qty} of ${cell.p.name}, sent ${ops.map((op) => op.kind)}`);
        }
        Floor.scraps++;
        this.log.set(ops[0].uid, {worker: this.workers.get(who), kind: "scrap", scrapped: [{...cell, qty}]});
    }
    // Per lot: what of these pieces is in the books when the order is done.
    lotsOf(test) {
        const all = {};
        for (const [piece, at] of this.now) {
            if (at.qty && test(piece.p)) {
                const key = this.key(piece.p.id, piece.lot);
                all[key] = round((all[key] || 0) + at.qty);
            }
        }
        return all;
    }
    // Per product, what was scanned.
    done() {
        const all = {};
        for (const [piece, at] of this.now) {
            all[piece.p.id] = round((all[piece.p.id] || 0) + at.qty);
        }
        return Object.fromEntries(Object.entries(all).filter(([, qty]) => qty));
    }
    hasWork() {
        return [...this.now.values()].some((at) => at.qty || (this.mode === "count" && at.typed));
    }
    // -- counts that were requested -----------------------------------------------------------------

    request(p, whom) {
        this.requested ||= new Map();
        this.requested.set(p.id, whom);
        this.note(`requested: ${p.name} of ${whom ? whom.name : "anybody"}`);
    }
    isAsked(p, who) {
        return Boolean(this.requested?.has(p.id)) && [null, who].includes(this.requested.get(p.id));
    }
    onShelf(p) {
        return (this.stock.get(p.id) || []).filter((cell) => cell.place === "Shelf A" && cell.qty).map((cell) => this.key(cell.place, cell.lot, cell.pack, cell.owner));
    }
    counted(p) {
        return [...this.now].filter(([piece]) => piece.p === p).map(([piece]) => this.key(piece.from.place, piece.lot, piece.from.pack, piece.from.owner));
    }
    toSee(who) {
        const {whole} = this.workers.get(who);
        return this.products.filter((p) => this.counted(p).length || (this.onShelf(p).length && (whole || this.isAsked(p, who)))).map((p) => p.id);
    }
    // Products with something that was asked and that nobody counted or set to 0.
    left(who, zeroed) {
        return zeroed ? 0 : this.products.filter((p) => this.isAsked(p, who) && this.onShelf(p).some((key) => !this.counted(p).includes(key))).length;
    }
    expected(p, zeroed, who) {
        const all = {};
        const add = (key, qty) => (all[key] = round((all[key] || 0) + qty));
        for (const cell of this.stock.get(p.id) || []) {
            add(this.key(cell.place, cell.lot, cell.pack, cell.owner), cell.qty);
        }
        for (const {from, lot, qty} of this.scrapped.filter((piece) => piece.p === p)) {
            add(this.key(from.place, lot, from.pack, from.owner), -qty);
        }
        const counted = new Map();
        for (const [piece, at] of this.now) {
            if (piece.p !== p) {
                continue;
            }
            const from = this.key(piece.from.place, piece.lot, piece.from.pack, piece.from.owner);
            if (this.mode === "count") {
                counted.set(from, (counted.get(from) || 0) + at.qty);
                continue;
            }
            if (this.mode !== "in" && !p.made) {
                add(from, -at.qty);
            }
            if (this.mode === "in" || this.mode === "int" || p.made) {
                add(this.key(at.place || "Stock", piece.lot, at.result, piece.from.owner), at.qty);
            }
        }
        if (this.mode === "count") {
            // "Set to 0" is for what the question was about.
            if (zeroed && (!this.requested || this.workers.get(who).whole || this.isAsked(p, who))) {
                Object.keys(all).filter((key) => key.startsWith("Shelf A")).forEach((key) => delete all[key]);
            }
            counted.forEach((qty, key) => (all[key] = round(qty)));
        }
        return Object.fromEntries(Object.entries(all).filter(([, qty]) => qty));
    }
    // What each transfer of a batch should have got, when the screen said for which every piece was.
    perTransfer() {
        if (this.mode !== "batch" || [...this.now].some(([piece, at]) => at.typed || !piece.transfer)) {
            return {};
        }
        const all = {};
        for (const [piece, at] of this.now) {
            all[piece.transfer] = round((all[piece.transfer] || 0) + at.qty);
        }
        return all;
    }
    // What each transfer of a batch sent, per lot and per box: "WH/OUT/1 product lot box".
    perBox() {
        if (this.mode !== "batch" || [...this.now.keys()].some((piece) => !piece.transfer)) {
            return null;
        }
        const all = {};
        for (const [piece, at] of this.now) {
            const key = this.key(piece.transfer, piece.p.id, piece.lot, at.result);
            all[key] = round((all[key] || 0) + at.qty);
        }
        return Object.fromEntries(Object.entries(all).filter(([, qty]) => qty));
    }
    // Boxes that went along with their pallet: they are still on it.
    nested() {
        const whole = [...this.now.keys()].filter((piece) => piece.result && this.packs.get(piece.result)?.parent);
        const both = new Set(whole.map((piece) => piece.result));
        return [...both].filter((name) => this.log.get(whole.find((piece) => piece.result === name).uid).pallet).map((name) => [name, this.packs.get(name).parent]);
    }
}

module.exports = {Floor};
