const MOMENT = 400; // ms: how long after a tap the finger still taps the same thing
const FINGER = 24; // pixels

/**
 * A second tap on the same spot that hits something else was meant for what was there before: the number pad closed
 * and Validate is under it. Another key of the pad is somewhere else, and + twice hits the same button.
 */
export class Taps {
    constructor() {
        this.last = null;
    }

    /** Whether to forget this tap: where it was, when (ms), and what it hits. */
    isStray({ x, y, at, on }) {
        const { last } = this;
        const again = last && at - last.at < MOMENT && Math.hypot(x - last.x, y - last.y) < FINGER;
        const isStray = Boolean(again && on !== last.on);
        this.last = { x, y, at, on: isStray ? last.on : on };
        return isStray;
    }
}
