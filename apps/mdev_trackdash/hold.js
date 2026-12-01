'use strict';
/**
 * hold.js - press and hold (0.1.29): hold a finger on an area for HOLD_MS and the action fires once, while the finger
 * is still down. Lifting early or sliding more than SLOP px cancels it, so a brush of the screen while driving does
 * nothing. Fed from the kit's ctx.onTouch (1 down, 2 move, 3 up; page px).
 *
 *   const h = new Hold({ ms: 2000 });
 *   ctx.onTouch((phase, x, y) => h.touch(phase, x, y, Date.now(), rectNow));   // true on a down inside: gesture taken
 *   if (h.tick(Date.now()) === 'fired') clearTrail();                             // in the frame loop
 *   draw ring from h.view(Date.now()) -> null | { frac, done }
 */
const HOLD_MS = 2000, SLOP = 30, DONE_MS = 1200;

class Hold {
    constructor(opts) { const o = opts || {}; this.ms = o.ms || HOLD_MS; this.slop = o.slop || SLOP; this.down = null; this.doneAt = 0; }

    /** A touch. rect: where a hold counts now ({ x, y, w, h }), or null (nowhere: nothing taken). */
    touch(phase, x, y, now, rect) {
        if (phase === 1) {
            const inside = rect && x >= rect.x && x <= rect.x + rect.w && y >= rect.y && y <= rect.y + rect.h;
            this.down = inside ? { x, y, at: now, fired: false } : null;
            return !!inside;
        }
        if (!this.down) return false;
        if (phase === 2 && Math.hypot(x - this.down.x, y - this.down.y) > this.slop) this.down = null;   // a slide: not a hold
        if (phase === 3) this.down = null;
        return true;
    }

    /** Call every frame: 'fired' once when the hold reaches its time. */
    tick(now) {
        if (this.down && !this.down.fired && now - this.down.at >= this.ms) { this.down.fired = true; this.doneAt = now; return 'fired'; }
        return null;
    }

    /** What to draw: { frac 0..1, done } while held or just done; null otherwise (a short tap shows nothing). */
    view(now) {
        if (this.doneAt && now - this.doneAt < DONE_MS) return { frac: 1, done: true };
        if (!this.down || this.down.fired) return null;
        const held = now - this.down.at;
        return held < 250 ? null : { frac: Math.min(1, held / this.ms), done: false };
    }
}

module.exports = { Hold, HOLD_MS };
