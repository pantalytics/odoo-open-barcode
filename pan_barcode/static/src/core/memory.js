const KEEP = 14 * 24 * 3600 * 1000;

/**
 * What a screen needs to go on after a reload or a crash of the browser: per database, user and document.
 * `codes` are the raw codes that were scanned and not handled yet.
 */
export class Memory {
    constructor(storage, prefix, now = () => Date.now()) {
        Object.assign(this, { storage, prefix, now });
    }

    key(kind, model, id) {
        return `${this.prefix}${kind}|${model}|${id}`;
    }

    read(kind, model, id) {
        try {
            return JSON.parse(this.storage.getItem(this.key(kind, model, id)))?.value ?? null;
        } catch {
            return null;
        }
    }

    write(kind, model, id, value) {
        try {
            this.storage.setItem(this.key(kind, model, id), JSON.stringify({ at: this.now(), value }));
        } catch {
            // No room. What was booked is safe; the queue says that the storage is full.
        }
    }

    forget(kind, model, id) {
        this.storage.removeItem(this.key(kind, model, id));
    }

    /** Documents nobody came back to. */
    clean() {
        const keys = Array.from({ length: this.storage.length }, (_, at) => this.storage.key(at));
        for (const key of keys.filter((name) => name?.startsWith(this.prefix))) {
            let at = 0;
            try {
                at = JSON.parse(this.storage.getItem(key)).at;
            } catch {
                // Not ours any more.
            }
            if (!(at > this.now() - KEEP)) {
                this.storage.removeItem(key);
            }
        }
    }
}
