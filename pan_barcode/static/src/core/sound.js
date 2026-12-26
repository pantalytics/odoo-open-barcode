/** Short sounds and a buzz: in a warehouse nobody looks at the screen for every scan. */
const NOTES = {
    ok: [[1200, 0.07]],
    done: [
        [1200, 0.07],
        [1600, 0.12],
    ],
    wrong: [
        [220, 0.18],
        [160, 0.3],
    ],
    ask: [
        [700, 0.12],
        [700, 0.12],
    ],
};
const BUZZ = { ok: 30, done: [30, 40, 60], wrong: [200, 80, 200], ask: [100, 60, 100] };

export class Sound {
    constructor(storage) {
        this.storage = storage;
        this.muted = storage.getItem("pan_barcode.muted") === "1";
    }

    toggle() {
        this.muted = !this.muted;
        this.storage.setItem("pan_barcode.muted", this.muted ? "1" : "0");
    }

    /** Making the first one takes a phone a tenth of a second: not while somebody waits for a scan. */
    prepare() {
        try {
            this.context ||= window.AudioContext && new window.AudioContext();
        } catch {
            this.context = null;
        }
    }

    play(name) {
        this.last = name;
        navigator.vibrate?.(BUZZ[name]);
        const Audio = window.AudioContext;
        if (this.muted || !Audio) {
            return;
        }
        try {
            this.context ||= new Audio();
            // A browser starts sound only after a touch or a key; a scan is a key.
            this.context.resume?.();
            let at = this.context.currentTime;
            for (const [pitch, seconds] of NOTES[name]) {
                const tone = this.context.createOscillator();
                const volume = this.context.createGain();
                tone.type = name === "wrong" ? "sawtooth" : "sine";
                tone.frequency.value = pitch;
                volume.gain.value = 0.25;
                tone.connect(volume).connect(this.context.destination);
                tone.start(at);
                tone.stop(at + seconds);
                at += seconds + 0.03;
            }
        } catch {
            this.context = null;
        }
    }
}
