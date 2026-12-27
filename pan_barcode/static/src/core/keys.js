const CHAIN = 150; // longer than this between two keys: something else begins
const FAST = 50; // a scanner; somebody who types fast needs 80 ms and more
const FASTER = 30; // for a scanner that sends no Enter there has to be no doubt

/**
 * Who types in a field: a person, or a scanner that is a keyboard too. A scan in a field is meant for the
 * document, so it is taken out of the field again. Times are of the keys themselves, in milliseconds.
 */
export class Keys {
    constructor() {
        this.forget();
    }

    forget() {
        Object.assign(this, { text: "", gaps: [], last: -Infinity, before: "" });
    }

    /** A key that came in. `before`: what was in the field when it did. */
    add(text, at, before) {
        if (at - this.last > CHAIN) {
            this.forget();
            this.before = before;
        } else {
            this.gaps.push(at - this.last);
        }
        this.text += text;
        this.last = at;
    }

    isFast(gaps, limit) {
        return gaps.length > 0 && [...gaps].sort((one, two) => one - two)[Math.floor(gaps.length / 2)] <= limit;
    }

    /** Enter: {code, before} when a scanner typed it, or null. */
    end(at) {
        const { text: code, before, gaps, last } = this;
        const isScan = code.length >= 3 && at - last <= CHAIN && this.isFast([...gaps, at - last], FAST);
        this.forget();
        return isScan ? { code, before } : null;
    }

    /** Nothing came after it, no Enter either. */
    pause() {
        const { text: code, before, gaps } = this;
        const isScan = gaps.length >= 5 && this.isFast(gaps, FASTER);
        this.forget();
        return isScan ? { code, before } : null;
    }
}
