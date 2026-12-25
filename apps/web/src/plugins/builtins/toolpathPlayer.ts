/**
 * N-43: the toolpath playback in the Sheet Nesting panel. A panel is a sandboxed iframe that cannot import anything,
 * so this is source text for its `<script>` (as in panelTranslate.ts); toolpathPlayer.test.ts runs it.
 *
 * The plugin sends `{ w, h, steps: [[kind, contour, seconds, [x, y, …]], …], total, start }` - `toolpathPlayback` in
 * plugin-gcode, whose seconds add up to the quoted cutting time. It defines:
 *
 * - `tpClock(seconds)`: "4:05" or "1:02:07";
 * - `tpAt(play, t)`: which step the program is in at `t`, how much of it is done, and where the head is;
 * - `toolpathPlayer({ canvas, play, reduced, colors, onTick, now, frame })`: draws and runs it.
 *
 * With reduced motion the head does not glide: a contour appears whole when it is finished, and the clock still runs.
 */
export const TOOLPATH_PLAYER_JS = String.raw`
      function tpClock(sec) {
        const s = Math.max(0, Math.floor(sec + 1e-6)), two = (n) => String(n).padStart(2, "0");
        return s >= 3600 ? Math.floor(s / 3600) + ":" + two(Math.floor(s / 60) % 60) + ":" + two(s % 60) : Math.floor(s / 60) + ":" + two(s % 60);
      }
      /** Fills in each step's start time once; the last one ends on play.total. */
      function tpPrepare(play) {
        let t = 0;
        play.from = play.steps.map((s) => { const a = t; t += s[2]; return a; });
        play.end = t;
        // The part of the sheet the program visits: a few parts on a big sheet would be specks if all of it were shown.
        const box = [0, 0, 0, 0];
        for (const s of play.steps) for (let i = 0; i < s[3].length; i += 2) {
          box[0] = Math.min(box[0], s[3][i]); box[1] = Math.min(box[1], s[3][i + 1]);
          box[2] = Math.max(box[2], s[3][i]); box[3] = Math.max(box[3], s[3][i + 1]);
        }
        const m = 0.03 * Math.max(box[2], box[3], 1);
        play.box = play.steps.length ? { x: box[0] - m, y: box[1] - m, w: box[2] - box[0] + 2 * m, h: box[3] - box[1] + 2 * m } : { x: 0, y: 0, w: play.w, h: play.h };
        return play;
      }
      function tpAt(play, t) {
        const n = play.steps.length;
        if (!n) return { step: -1, part: 0, x: 0, y: 0, contour: 0 };
        let lo = 0, hi = n - 1;
        while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (play.from[mid] <= t) lo = mid; else hi = mid - 1; }
        const s = play.steps[lo], p = s[3];
        const part = s[2] > 0 ? Math.min(1, Math.max(0, (t - play.from[lo]) / s[2])) : 1;
        let len = 0;
        for (let i = 2; i < p.length; i += 2) len += Math.hypot(p[i] - p[i - 2], p[i + 1] - p[i - 1]);
        let left = len * part, x = p[0], y = p[1], at = 0;
        for (let i = 2; i < p.length; i += 2) {
          const d = Math.hypot(p[i] - p[i - 2], p[i + 1] - p[i - 1]);
          if (left > d && i + 2 < p.length) { left -= d; at = i / 2; continue; }
          const k = d > 0 ? Math.min(1, left / d) : 1;
          x = p[i - 2] + (p[i] - p[i - 2]) * k; y = p[i - 1] + (p[i + 1] - p[i - 1]) * k; at = i / 2 - 1;
          break;
        }
        return { step: lo, part: part, x: x, y: y, seg: at, contour: s[1] };
      }
      function toolpathPlayer(o) {
        const play = o.play.box ? o.play : tpPrepare(o.play), canvas = o.canvas, ctx = canvas.getContext ? canvas.getContext("2d") : null;
        const now = o.now || (() => performance.now()), frame = o.frame || ((f) => requestAnimationFrame(f));
        const C = o.colors;
        let t = Math.min(play.end, play.start || 0), rate = 1, playing = false, last = 0, dead = false;
        // Finished steps are stamped on their own canvas, so a frame draws one step however long the program is.
        const done = ctx ? document.createElement("canvas") : null;
        let stamped = 0;
        const W = canvas.width, H = canvas.height, B = play.box;
        const k = Math.min(W / B.w, H / B.h);
        const X = (x) => (W - B.w * k) / 2 + (x - B.x) * k, Y = (y) => H - (H - B.h * k) / 2 - (y - B.y) * k;
        if (done) { done.width = W; done.height = H; }
        function stroke(g, p, upTo, color, width, dash) {
          g.beginPath();
          g.moveTo(X(p[0]), Y(p[1]));
          const n = upTo ? upTo.seg * 2 + 2 : p.length;
          for (let i = 2; i < n; i += 2) g.lineTo(X(p[i]), Y(p[i + 1]));
          if (upTo) g.lineTo(X(upTo.x), Y(upTo.y));
          g.strokeStyle = color; g.lineWidth = width; g.setLineDash(dash || []); g.stroke(); g.setLineDash([]);
        }
        function step(g, s, upTo) {
          if (s[0] === "cut") stroke(g, s[3], upTo, C.cut, 2.5);
          else if (s[0] === "rapid") stroke(g, s[3], upTo, C.rapid, 1, [4, 4]);
        }
        let base = null;
        function draw() {
          if (!ctx) return;
          let at = tpAt(play, t);
          let whole = t >= play.end ? play.steps.length : Math.max(0, at.step);
          // Reduced motion: only whole contours, the head waiting at the start of the next one.
          if (o.reduced && whole < play.steps.length) {
            while (whole > 0 && play.steps[whole - 1][1] === at.contour) whole--;
            const p = play.steps[whole][3];
            at = { step: whole, x: p[0], y: p[1], seg: 0, contour: at.contour };
          }
          const d = done.getContext("2d");
          if (whole < stamped) { d.clearRect(0, 0, W, H); stamped = 0; }
          for (; stamped < whole; stamped++) step(d, play.steps[stamped]);
          if (!base) {
            base = document.createElement("canvas"); base.width = W; base.height = H;
            const b = base.getContext("2d");
            b.strokeStyle = C.sheet; b.lineWidth = 1.5; b.strokeRect(X(0), Y(play.h), play.w * k, play.h * k);
            for (const s of play.steps) if (s[0] === "cut") stroke(b, s[3], null, C.todo, 1);
          }
          ctx.clearRect(0, 0, W, H);
          ctx.drawImage(base, 0, 0);
          ctx.drawImage(done, 0, 0);
          if (whole < play.steps.length && !o.reduced) step(ctx, play.steps[at.step], at);
          if (play.steps.length) {
            ctx.beginPath(); ctx.arc(X(at.x), Y(at.y), 5, 0, Math.PI * 2);
            ctx.fillStyle = C.head; ctx.fill();
          }
        }
        function show() { draw(); o.onTick({ t: t, total: play.end, playing: playing, contour: play.steps.length ? tpAt(play, t).contour : 0, kind: play.steps.length ? play.steps[tpAt(play, t).step][0] : "" }); }
        function tick() {
          if (!playing || dead) return;
          const n = now();
          t = Math.min(play.end, t + ((n - last) / 1000) * rate);
          last = n;
          if (t >= play.end) playing = false;
          show();
          if (playing) frame(tick);
        }
        show();
        return {
          toggle() {
            if (playing) { playing = false; show(); return; }
            if (t >= play.end) t = play.start || 0;
            playing = play.steps.length > 0; last = now(); show();
            if (playing) frame(tick);
          },
          seek(v) { t = Math.min(play.end, Math.max(0, v)); last = now(); show(); },
          rate(v) { rate = v > 0 ? v : 1; },
          close() { dead = true; playing = false; },
        };
      }
`;
