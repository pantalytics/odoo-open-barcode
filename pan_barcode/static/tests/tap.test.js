import { expect, test } from "@odoo/hoot";
import { Taps } from "@pan_barcode/core/tap";

test("a second tap on the same spot that hits something else is not one", () => {
    const taps = new Taps();
    const tap = (on, at, x = 200, y = 800) => taps.isStray({ on, at, x, y });
    // OK closes the number pad: Apply is under it.
    expect([tap("ok", 0), tap("apply", 130), tap("apply", 260)]).toEqual([false, true, true]);
    expect(tap("apply", 1000)).toBe(false);
    // The same button twice, another key at once.
    expect([tap("plus", 2000), tap("plus", 2100), tap("7", 2200, 60)]).toEqual([false, false, false]);
});
