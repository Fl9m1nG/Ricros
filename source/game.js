(() => {
  'use strict';

  const KEYS = ['KeyD', 'KeyF', 'KeyJ', 'KeyK'];
  const LANE_POSITIONS = [-.36, -.12, .12, .36];
  const GOOD_WINDOW = .145;
  const PERFECT_WINDOW = .058;
  const JUDGMENT_FEEDBACK_DURATION = .65;
  const EARLY_FEEDBACK_WINDOW = .35;
  const BAD_MISS_PROBABILITY = .30;
  const HOLD_RELEASE = .085;
  const HOLD_RESUME_GRACE = .23;
  const DRAG_LOOKAHEAD = .027;
  const TAP_WIDTH = .62;
  const NOTE_HEAD_OPACITY = .7;
  const HOLD_TAIL_OPACITY = .5;
  const NOTE_SPEED_MULTIPLIER = 1.25;
  const WHITE = '#edfaff';
  const FEEDBACK_COLORS = { good: '#91deff', perfect: '#ffd460', bro: '#ff596a', bad: '#ff596a' };
  const NOTE_COLORS = {
    tap: '98, 233, 255',
    hold: '255, 220, 132',
    drag: '122, 251, 188',
    flick: '242, 137, 255',
  };
  const clamp = (value, minimum, maximum) => Math.max(minimum, Math.min(maximum, value));
  const rgba = (rgb, alpha) => 'rgba(' + rgb + ',' + alpha + ')';

  function makeStars() {
    let seed = 982901;
    const next = () => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return seed / 4294967296;
    };
    return Array.from({ length: 94 }, () => ({
      x: next(), y: next(), size: .4 + next() * 1.2, phase: next() * Math.PI * 2,
    }));
  }

  function rgbChannels(hex) {
    if (typeof hex !== 'string' || !/^#[0-9a-f]{6}$/i.test(hex)) return NOTE_COLORS.tap;
    return [1, 3, 5].map(index => parseInt(hex.slice(index, index + 2), 16)).join(', ');
  }

  function noteWidth(span, label) {
    const breadth = clamp(span * .24 * TAP_WIDTH, 27, 102);
    return label ? Math.max(breadth, Math.min(span * .22, label.length * 6 + 8)) : breadth;
  }

  function labelFontSize(label, width) {
    return clamp(Math.min(width / 3.5, (width - 6) / (label.length * .62)), 9, 15);
  }

  function fallDistance(remaining, speed, pathLength, profile) {
    if (!profile || !Number.isFinite(pathLength)) return remaining * speed;
    const [openingShare, openingScale, closingScale] = profile;
    const closingDistance = pathLength * (1 - openingShare);
    const closingSpeed = speed * closingScale;
    const closingTime = closingDistance / closingSpeed;
    if (remaining <= closingTime) return remaining * closingSpeed;
    return closingDistance + (remaining - closingTime) * speed * openingScale;
  }

  class Game {
    constructor(canvas, options = {}) {
      this.canvas = canvas;
      this.ctx = canvas.getContext('2d');
      this.backgroundVideo = options.backgroundVideo;
      this.onStage = options.onStage;
      this.onUpdate = options.onUpdate;
      this.onJudge = options.onJudge;
      this.onFinish = options.onFinish;
      this.keysDown = new Set();
      this.pointers = new Map();
      this.stars = makeStars();
      this.raw = 0;
      this.offset = 0;
      this.speed = 1;
      this.accent = NOTE_COLORS.tap;
      this.notes = [];
      this.impact = [];
      this.judgmentFeedback = [];
      this.phase = 'idle';
      this.frameId = 0;
      this.finePointer = !window.matchMedia('(pointer: coarse)').matches;
      this.canvas.style.touchAction = 'none';
      this.frame = () => {
        this.frameId = 0;
        if (this.phase !== 'playing') return;
        this.raw = this.getTime();
        const endTime = this.roundEndTime();
        if (endTime < this.duration && this.raw >= endTime) {
          this.raw = endTime;
          this.finish(endTime);
          return;
        }
        this.updateNotes();
        this.draw();
        this.onUpdate?.(this.snapshot());
        if (this.raw >= this.duration && this.phase === 'playing') {
          this.finish();
        } else if (this.phase === 'playing') {
          this.scheduleFrame();
        }
      };
      this.listeners = [
        [window, 'keydown', event => this.keyDown(event)],
        [window, 'keyup', event => this.keyUp(event)],
        [window, 'blur', () => this.clearInputs()],
        [canvas, 'pointerdown', event => this.pointerDown(event)],
        [canvas, 'pointermove', event => this.pointerMove(event)],
        [canvas, 'pointerup', event => this.pointerUp(event)],
        [canvas, 'pointercancel', event => this.pointerUp(event)],
        [canvas, 'lostpointercapture', event => this.pointerUp(event)],
        [canvas, 'contextmenu', event => event.preventDefault()],
      ];
      for (const [target, name, listener] of this.listeners) {
        target.addEventListener(name, listener);
      }
      this.resizeObserver = new ResizeObserver(() => this.resize());
      this.resizeObserver.observe(canvas);
      this.resize();
    }

    start(chart, getTime, options = {}) {
      this.stop();
      this.getTime = getTime;
      this.getEndTime = options.getEndTime;
      this.duration = chart.duration;
      this.beat = chart.beat || 60 / (chart.bpm || 120);
      this.lineFlashAt = chart.lineFlashAt;
      this.speed = clamp(Number(options.speed) || 1, .4, 3);
      this.offset = clamp(Number(options.offset) || 0, -.5, .5);
      const judgmentScale = options.judgmentScale ?? 1;
      this.goodWindow = GOOD_WINDOW * judgmentScale;
      this.perfectWindow = PERFECT_WINDOW * judgmentScale;
      this.accent = rgbChannels(options.color);
      this.hitSound = options.hitSound;
      this.notes = chart.notes.map((note, index) => ({
        ...note,
        id: note.id ?? index,
        tail: note.time + (note.duration || 0),
        side: note.side || (Math.floor(note.time / (this.beat * 8)) % 4 === 2 ? 1 : -1),
        status: 'pending',
      })).sort((left, right) => left.time - right.time);
      this.lanes = LANE_POSITIONS.map((_, lane) => this.notes.filter(note => note.lane === lane));
      this.perfect = 0;
      this.good = 0;
      this.miss = 0;
      this.judgmentFeedback = [];
      this.combo = 0;
      this.maxCombo = 0;
      this.raw = getTime();
      this.regrabUntil = Number.NEGATIVE_INFINITY;
      this.impact = [];
      this.phase = 'playing';
      this.resize();
      this.onUpdate?.(this.snapshot());
      this.scheduleFrame();
    }

    scheduleFrame() {
      if (!this.frameId) this.frameId = requestAnimationFrame(this.frame);
    }

    stopFrame() {
      if (this.frameId) cancelAnimationFrame(this.frameId);
      this.frameId = 0;
    }

    stop() {
      this.stopFrame();
      this.clearInputs();
      this.phase = 'idle';
    }

    pause() {
      if (this.phase !== 'playing') return;
      this.raw = this.getTime();
      this.stopFrame();
      this.phase = 'paused';
      this.clearInputs();
      this.draw();
      this.onUpdate?.(this.snapshot());
    }

    resume() {
      if (this.phase !== 'paused') return;
      this.regrabUntil = this.getTime() - this.offset + HOLD_RESUME_GRACE;
      this.phase = 'playing';
      this.scheduleFrame();
    }

    destroy() {
      this.stop();
      this.resizeObserver.disconnect();
      for (const [target, name, listener] of this.listeners) {
        target.removeEventListener(name, listener);
      }
    }

    roundEndTime() {
      return Math.min(this.duration, this.getEndTime?.() ?? this.duration);
    }

    finish(endTime = this.duration) {
      const endedEarly = endTime < this.duration;
      const cutoff = endTime - this.offset;
      if (endedEarly) this.notes = this.notes.filter(note => note.time <= cutoff);
      for (const note of this.notes) {
        if (note.status === 'pending') this.judge(note, 'miss');
        else if (note.status === 'holding') this.judge(note, endedEarly ? note.headJudgment : 'miss');
      }
      if (endedEarly) {
        // Early hits on cues beyond the audio cutoff don't enter the final score or combo.
        this.perfect = this.good = this.miss = this.combo = this.maxCombo = 0;
        for (const note of [...this.notes].sort((left, right) => left.judgmentOrder - right.judgmentOrder)) {
          this.addJudgmentToScore(note.status);
        }
        this.duration = endTime;
      }
      this.phase = 'finished';
      this.clearInputs();
      const result = this.snapshot();
      if (endedEarly) this.onUpdate?.(result);
      this.onFinish?.(result);
    }

    snapshot() {
      const total = this.notes.length;
      const judged = this.perfect + this.good + this.miss;
      const value = this.perfect + this.good * .65;
      const elapsed = clamp(this.raw, 0, this.duration);
      return {
        score: total ? Math.round((.9 * value + .1 * this.maxCombo) / total * 1000000) : 0,
        combo: this.combo,
        maxCombo: this.maxCombo,
        accuracy: judged ? value / judged * 100 : 100,
        perfect: this.perfect,
        good: this.good,
        miss: this.miss,
        elapsed,
        countdown: this.raw < 0 ? Math.ceil(-this.raw) : 0,
        duration: this.duration,
        progress: this.duration ? elapsed / this.duration : 0,
        total,
        finished: this.phase === 'finished',
      };
    }

    clearInputs() {
      this.keysDown.clear();
      this.pointers.clear();
    }

    keyDown(event) {
      const lane = KEYS.indexOf(event.code);
      if (lane < 0 || this.phase !== 'playing' || event.altKey || event.ctrlKey || event.metaKey) return;
      event.preventDefault();
      if (event.repeat || this.keysDown.has(lane)) return;
      this.keysDown.add(lane);
      this.press(lane, 'key');
    }

    keyUp(event) {
      const lane = KEYS.indexOf(event.code);
      if (lane < 0 || !this.keysDown.delete(lane) || this.phase !== 'playing') return;
      this.release(lane);
    }

    pointerLocation(event) {
      const rect = this.canvas.getBoundingClientRect();
      return {
        x: event.clientX - rect.left,
        y: event.clientY - rect.top,
      };
    }

    pointerLane(point, raw) {
      const stage = this.stage(raw);
      const projectedX = (point.x - stage.x) * Math.cos(stage.rotation) +
        (point.y - stage.y) * Math.sin(stage.rotation);
      return clamp(Math.round((projectedX / stage.span - LANE_POSITIONS[0]) / .24), 0, 3);
    }

    pointerDown(event) {
      if (this.phase !== 'playing' || event.button !== 0) return;
      event.preventDefault();
      const point = this.pointerLocation(event);
      const lane = this.pointerLane(point, this.getTime());
      this.pointers.set(event.pointerId, { lane, anchorLane: lane, anchorX: point.x, anchorY: point.y });
      this.canvas.setPointerCapture(event.pointerId);
      this.press(lane, 'pointer');
    }

    pointerMove(event) {
      const pointer = this.pointers.get(event.pointerId);
      if (!pointer || this.phase !== 'playing') return;
      const point = this.pointerLocation(event);
      const lane = this.pointerLane(point, this.getTime());
      const previousLane = pointer.lane;
      pointer.lane = lane;
      if (lane !== previousLane) this.release(previousLane);
      const dx = point.x - pointer.anchorX;
      const dy = point.y - pointer.anchorY;
      if (Math.abs(dx) >= 20 && Math.abs(dx) > Math.abs(dy) * .55) {
        const hit = this.press(pointer.anchorLane, 'flick');
        if (!hit && lane !== pointer.anchorLane) this.press(lane, 'flick');
        pointer.anchorX = point.x;
        pointer.anchorY = point.y;
        pointer.anchorLane = lane;
      }
    }

    pointerUp(event) {
      const pointer = this.pointers.get(event.pointerId);
      if (!pointer) return;
      this.pointers.delete(event.pointerId);
      if (this.phase === 'playing') this.release(pointer.lane);
    }

    laneHeld(lane) {
      if (this.keysDown.has(lane)) return true;
      for (const pointer of this.pointers.values()) {
        if (pointer.lane === lane) return true;
      }
      return false;
    }

    press(lane, input) {
      const raw = this.getTime();
      if (raw < 0 || raw >= this.roundEndTime()) return false;
      const now = raw - this.offset;
      const isFlick = input === 'flick';
      let bestDistance = this.goodWindow + Number.EPSILON;
      let chosen = null;
      let early = null;
      for (const note of this.lanes[lane]) {
        const delta = note.time - now;
        if (delta > EARLY_FEEDBACK_WINDOW) break;
        if (note.status !== 'pending') continue;
        if (isFlick && note.type !== 'flick') continue;
        if (input === 'pointer' && note.type === 'flick') continue;
        if (note.type === 'drag' && delta > DRAG_LOOKAHEAD) continue;
        if (delta > this.goodWindow) { early = note; break; }
        const distance = Math.abs(delta);
        if (distance < bestDistance) {
          bestDistance = distance;
          chosen = note;
        }
      }
      if (!chosen) {
        if (early) this.addJudgmentFeedback(early, 'bad', now);
        return false;
      }
      const judgment = bestDistance <= this.perfectWindow ? 'perfect' : 'good';
      if (chosen.type === 'hold') {
        chosen.status = 'holding';
        chosen.headJudgment = judgment;
        this.addJudgmentFeedback(chosen, judgment, now);
        this.addImpact(chosen, judgment, now);
        this.hitSound?.(judgment);
      } else {
        this.judge(chosen, judgment, now);
      }
      return true;
    }

    release(lane) {
      if (this.laneHeld(lane)) return;
      const raw = this.getTime();
      if (raw >= this.roundEndTime()) return;
      const now = raw - this.offset;
      for (const note of this.lanes[lane]) {
        if (note.status !== 'holding') continue;
        if (now >= note.tail - HOLD_RELEASE) {
          this.judge(note, note.headJudgment, now);
        } else if (now >= this.regrabUntil) {
          this.judge(note, 'miss', now);
        }
      }
    }

    updateNotes() {
      if (this.raw < 0) return;
      const now = this.raw - this.offset;
      for (const note of this.notes) {
        if (note.status === 'holding') {
          const held = this.laneHeld(note.lane);
          if (now >= note.tail) {
            this.judge(note, held ? note.headJudgment : 'miss', now);
          } else if (!held && now >= this.regrabUntil) {
            this.judge(note, 'miss', now);
          }
        } else if (note.status === 'pending') {
          if (now > note.time + this.goodWindow) {
            this.judge(note, 'miss', now);
          } else if (note.type === 'drag' && now >= note.time - DRAG_LOOKAHEAD && this.laneHeld(note.lane)) {
            this.judge(note, Math.abs(now - note.time) <= this.perfectWindow ? 'perfect' : 'good', now);
          }
        }
      }
    }

    addJudgmentToScore(judgment) {
      this[judgment] += 1;
      this.combo = judgment === 'miss' ? 0 : this.combo + 1;
      this.maxCombo = Math.max(this.maxCombo, this.combo);
    }

    judge(note, judgment, now = this.raw - this.offset) {
      const wasHolding = note.status === 'holding';
      note.status = judgment;
      note.judgmentOrder = this.perfect + this.good + this.miss;
      this.addJudgmentToScore(judgment);
      if (judgment === 'miss') {
        const feedback = Math.random() < BAD_MISS_PROBABILITY ? 'bad' : 'bro';
        this.addJudgmentFeedback(note, feedback, now, wasHolding ? now : note.time);
      } else {
        if (!wasHolding) this.addJudgmentFeedback(note, judgment, now);
        this.addImpact(note, judgment, now);
        this.hitSound?.(judgment);
      }
      this.onJudge?.(judgment, this.snapshot());
    }

    addJudgmentFeedback(note, label, time, noteTime = note.time) {
      const { lane, side, approachDistance, fallProfile, label: noteLabel } = note;
      this.judgmentFeedback[lane] = { time, noteTime, lane, side, approachDistance, fallProfile, noteLabel, label };
    }

    addImpact(note, judgment, now) {
      this.impact.push({ lane: note.lane, time: now, type: note.type, good: judgment === 'good' });
    }

    resize() {
      const rect = this.canvas.getBoundingClientRect();
      if (!rect.width || !rect.height) return;
      this.width = rect.width;
      this.height = rect.height;
      this.dpr = Math.min(window.devicePixelRatio || 1, 2);
      const width = Math.round(rect.width * this.dpr);
      const height = Math.round(rect.height * this.dpr);
      if (this.canvas.width !== width || this.canvas.height !== height) {
        this.canvas.width = width;
        this.canvas.height = height;
      }
      const speed = this.noteTravelSpeed();
      for (const note of this.notes) {
        if (note.fallProfile) note.approachDistance = this.measureApproach(note, speed);
      }
      this.draw();
    }

    stage(time) {
      const t = Math.max(0, time);
      const w = this.width;
      const h = this.height;
      const landscape = w / h > 1.1;
      return {
        x: w * (.50 + .042 * Math.sin(t * .64)),
        y: h * ((landscape ? .61 : .62) + .051 * Math.sin(t * .72)),
        span: Math.min(w * (landscape ? .84 : .91), h * 1.82, 1050),
        rotation: Math.sin(t * .77) * .19 + Math.sin(t * .29) * .135,
      };
    }

    noteTravelSpeed() {
      return Math.min(this.height * .58, 490) * this.speed * NOTE_SPEED_MULTIPLIER / 1.6;
    }

    measureApproach(note, speed) {
      const [openingShare, openingScale, closingScale] = note.fallProfile;
      const secondsPerPixel = (openingShare / openingScale + (1 - openingShare) / closingScale) / speed;
      const hitTime = note.time + this.offset;
      let near = 0;
      let far = Math.hypot(this.width, this.height);
      // Find the edge at the time the note enters, accounting for the moving line.
      for (let step = 0; step < 15; step++) {
        const distance = (near + far) / 2;
        const stage = this.stage(hitTime - distance * secondsPerPixel);
        const sine = Math.sin(stage.rotation);
        const cosine = Math.cos(stage.rotation);
        const laneX = LANE_POSITIONS[note.lane] * stage.span;
        const x = stage.x + laneX * cosine;
        const y = stage.y + laneX * sine;
        const dx = -sine * note.side;
        const dy = cosine * note.side;
        const horizontal = dx === 0 ? Infinity : ((dx > 0 ? this.width : 0) - x) / dx;
        const vertical = ((dy > 0 ? this.height : 0) - y) / dy;
        if (distance < Math.min(horizontal, vertical)) near = distance;
        else far = distance;
      }
      return (near + far) / 2;
    }

    judgmentLineOpacity(time) {
      if (!Number.isFinite(this.lineFlashAt) || time < this.lineFlashAt) return 1;
      const elapsed = time - this.lineFlashAt;
      if (elapsed < 2) return .28 + .72 * (.5 + .5 * Math.cos(elapsed * 4 * Math.PI));
      return clamp(1 - (elapsed - 2) / .6, 0, 1);
    }

    draw() {
      if (!this.width || !this.height) return;
      const ctx = this.ctx;
      const stage = this.stage(this.raw);
      const lineNoticeVisible = this.onStage?.(this.raw, stage);
      const now = this.raw - this.offset;
      const travel = this.noteTravelSpeed();
      const pulse = this.raw > 0 && this.beat ? Math.exp(-(this.raw % this.beat) / .16) : 0;
      ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
      this.drawBackground(stage, pulse);
      ctx.save();
      ctx.translate(stage.x, stage.y);
      ctx.rotate(stage.rotation);
      const lineOpacity = this.judgmentLineOpacity(this.raw);
      if (lineOpacity > 0) {
        ctx.save();
        ctx.globalAlpha = lineOpacity;
        this.drawStage(stage.span, pulse, lineNoticeVisible);
        ctx.restore();
      }
      this.drawNotes(stage.span, now, travel);
      this.drawImpacts(stage.span, now);
      this.drawJudgmentFeedback(stage.span, now, travel);
      ctx.restore();
    }

    drawBackground(stage, pulse) {
      const ctx = this.ctx;
      const w = this.width;
      const h = this.height;
      const video = this.backgroundVideo;
      if (video && !video.hidden && !video.error && video.readyState >= 2) {
        ctx.clearRect(0, 0, w, h);
        ctx.fillStyle = 'rgba(6, 11, 23, .26)';
        ctx.fillRect(0, 0, w, h);
        return;
      }
      ctx.fillStyle = '#060b17';
      ctx.fillRect(0, 0, w, h);
      let glow = ctx.createRadialGradient(stage.x, h * .44, 0, stage.x, h * .46, Math.max(w, h) * .71);
      glow.addColorStop(0, rgba(this.accent, .12 + pulse * .026));
      glow.addColorStop(.36, 'rgba(45, 58, 133, .16)');
      glow.addColorStop(1, 'rgba(7, 11, 22, 0)');
      ctx.fillStyle = glow;
      ctx.fillRect(0, 0, w, h);

      const radius = Math.min(w, h) * .48;
      ctx.lineWidth = 1;
      ctx.strokeStyle = rgba(this.accent, .095);
      ctx.beginPath();
      ctx.ellipse(w * .5, h * .405, radius, radius * .72, -.34, Math.PI * .87, Math.PI * 1.86);
      ctx.stroke();
      ctx.beginPath();
      ctx.ellipse(w * .5, h * .405, radius * 1.045, radius * .75, -.34, Math.PI * .94, Math.PI * 1.72);
      ctx.stroke();

      for (const star of this.stars) {
        const x = star.x * w;
        const y = star.y * h;
        const flash = .19 + .15 * (1 + Math.sin(this.raw * .85 + star.phase));
        ctx.fillStyle = rgba('181, 226, 255', flash);
        ctx.fillRect(x, y, star.size, star.size);
      }

      const vignette = ctx.createLinearGradient(0, 0, 0, h);
      vignette.addColorStop(0, 'rgba(4, 7, 16, .24)');
      vignette.addColorStop(.48, 'rgba(4, 7, 16, 0)');
      vignette.addColorStop(1, 'rgba(4, 7, 16, .72)');
      ctx.fillStyle = vignette;
      ctx.fillRect(0, 0, w, h);
    }

    drawStage(span, pulse, lineNoticeVisible) {
      const ctx = this.ctx;
      const line = ctx.createLinearGradient(-span * .56, 0, span * .56, 0);
      line.addColorStop(0, `rgb(${this.accent})`);
      line.addColorStop(.5, WHITE);
      line.addColorStop(1, `rgb(${this.accent})`);
      const horizon = ctx.createLinearGradient(0, -25, 0, 29);
      horizon.addColorStop(0, rgba(this.accent, 0));
      horizon.addColorStop(.49, rgba(this.accent, .12 + pulse * .07));
      horizon.addColorStop(1, rgba(this.accent, 0));
      ctx.fillStyle = horizon;
      ctx.fillRect(-span * .50, -25, span, 54);

      ctx.strokeStyle = line;
      ctx.lineWidth = 1.1 + pulse * .45;
      ctx.shadowBlur = 12 + pulse * 8;
      ctx.shadowColor = rgba(this.accent, .75);
      ctx.beginPath();
      ctx.moveTo(-span * .56, 0);
      ctx.lineTo(span * .56, 0);
      ctx.stroke();
      ctx.shadowBlur = 0;

      for (let lane = 0; lane < LANE_POSITIONS.length; lane++) {
        const x = LANE_POSITIONS[lane] * span;
        const held = this.laneHeld(lane);
        const laneWidth = span * .18;
        ctx.fillStyle = rgba(this.accent, held ? .23 : .07);
        ctx.fillRect(x - laneWidth / 2, -8, laneWidth, 16);
        ctx.fillStyle = rgba(this.accent, held ? .94 : .49);
        for (const side of [-1, 1]) {
          ctx.fillRect(x + side * laneWidth / 2 - 1, -6, 2, 12);
        }
        if (this.finePointer) {
          const size = clamp(span / 43, 10, 14);
          ctx.font = '600 ' + size + 'px ui-monospace, Consolas, monospace';
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillText(KEYS[lane].slice(-1), x, lineNoticeVisible ? -22 : 25);
        }
      }
    }

    drawNotes(span, now, travel) {
      for (let index = this.notes.length - 1; index >= 0; index--) {
        const note = this.notes[index];
        if (note.status !== 'pending' && note.status !== 'holding') continue;
        const path = note.approachDistance;
        const headDistance = note.status === 'holding' ? 0 : fallDistance(note.time - now, travel, path, note.fallProfile);
        const tailDistance = fallDistance(note.tail - now, travel, path, note.fallProfile);
        if (path !== undefined) {
          if (headDistance > path) continue;
        } else if (Math.abs(headDistance) > this.height * .92 && Math.abs(tailDistance) > this.height * .92) continue;
        const x = LANE_POSITIONS[note.lane] * span;
        const width = noteWidth(span, note.label);
        this.drawNote(note, x, headDistance * note.side, tailDistance * note.side, width);
      }
    }

    drawNote(note, x, y, tail, breadth) {
      const approachDistance = note.approachDistance;
      const headOpacity = approachDistance > 0
        ? NOTE_HEAD_OPACITY * clamp(y * note.side / approachDistance, 0, 1)
        : NOTE_HEAD_OPACITY;
      if (note.type === 'tap' && note.label) {
        this.drawLabeledTap(note.label, x, y, breadth, headOpacity);
        return;
      }
      const ctx = this.ctx;
      const color = NOTE_COLORS[note.type];
      const size = clamp(breadth * .13, 5, 10);
      const width = note.type === 'drag' ? breadth * .68 : breadth;
      ctx.save();
      if (note.type === 'hold') {
        const direction = tail >= y ? 1 : -1;
        const headHeight = note.label ? labelFontSize(note.label, width) + 8 : size;
        const tailStart = y + direction * headHeight / 2;
        const tailEnd = tail + direction * 1.5;
        if ((tailEnd - tailStart) * direction > 0) {
          if (approachDistance > 0) {
            const fade = ctx.createLinearGradient(0, 0, 0, approachDistance * note.side);
            fade.addColorStop(0, rgba(color, 0));
            fade.addColorStop(1, rgba(color, HOLD_TAIL_OPACITY));
            ctx.fillStyle = fade;
          } else {
            ctx.globalAlpha = HOLD_TAIL_OPACITY;
            ctx.fillStyle = `rgb(${color})`;
          }
          ctx.fillRect(x - width * .37, Math.min(tailStart, tailEnd), width * .74, Math.abs(tailEnd - tailStart));
        }
        if (note.label) {
          ctx.restore();
          this.drawLabeledTap(note.label, x, y, width, headOpacity);
          return;
        }
      }
      ctx.globalAlpha = headOpacity;
      ctx.shadowColor = rgba(color, .58);
      ctx.shadowBlur = 10;
      ctx.beginPath();
      if (note.type === 'flick') {
        const direction = note.direction === -1 ? -1 : 1;
        ctx.moveTo(x - direction * width / 2, y - size * .65);
        ctx.lineTo(x + direction * width * .41, y - size * .65);
        ctx.lineTo(x + direction * width * .55, y);
        ctx.lineTo(x + direction * width * .41, y + size * .65);
        ctx.lineTo(x - direction * width / 2, y + size * .65);
        ctx.lineTo(x - direction * width * .36, y);
        ctx.closePath();
      } else {
        ctx.roundRect(x - width / 2, y - size / 2, width, size, note.type === 'drag' ? size / 2 : 1.7);
      }
      ctx.fillStyle = `rgb(${color})`;
      ctx.fill();
      ctx.shadowBlur = 0;
      const light = ctx.createLinearGradient(x - width / 2, 0, x + width / 2, 0);
      light.addColorStop(0, rgba('255, 255, 255', .12));
      light.addColorStop(.5, rgba('255, 255, 255', .76));
      light.addColorStop(1, rgba('255, 255, 255', .14));
      ctx.strokeStyle = light;
      ctx.lineWidth = 1;
      ctx.stroke();

      if (note.type === 'flick') {
        const direction = note.direction === -1 ? -1 : 1;
        ctx.strokeStyle = '#542165';
        ctx.lineWidth = 1.2;
        ctx.beginPath();
        for (const shift of [-size * .39, size * .13]) {
          ctx.moveTo(x + direction * shift - direction * size * .18, y - size * .23);
          ctx.lineTo(x + direction * shift + direction * size * .11, y);
          ctx.lineTo(x + direction * shift - direction * size * .18, y + size * .23);
        }
        ctx.stroke();
      }
      ctx.restore();
    }

    drawLabeledTap(label, x, y, width, opacity) {
      const ctx = this.ctx;
      const fontSize = labelFontSize(label, width);
      const height = fontSize + 8;
      const edge = width / 2;
      ctx.save();
      ctx.globalAlpha = opacity;
      ctx.shadowBlur = 10;
      ctx.shadowColor = rgba(this.accent, .68);
      ctx.beginPath();
      ctx.roundRect(x - edge, y - height / 2, width, height, 4);
      ctx.fillStyle = '#18152a';
      ctx.fill();
      ctx.shadowBlur = 0;
      ctx.lineWidth = 1.4;
      ctx.strokeStyle = rgba(this.accent, .94);
      ctx.stroke();
      ctx.fillStyle = ctx.strokeStyle;
      ctx.fillRect(x - edge - 3, y - .75, 4, 1.5);
      ctx.fillRect(x + edge - 1, y - .75, 4, 1.5);
      ctx.fillStyle = WHITE;
      ctx.font = `700 ${fontSize}px ui-monospace, Consolas, monospace`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(label, x, y, width - 6);
      ctx.restore();
    }

    drawImpacts(span, now) {
      const ctx = this.ctx;
      this.impact = this.impact.filter(effect => now - effect.time < .45);
      for (const effect of this.impact) {
        const t = clamp((now - effect.time) / .45, 0, 1);
        const x = LANE_POSITIONS[effect.lane] * span;
        const color = NOTE_COLORS[effect.type];
        const burst = (24 + span * .046) * t;
        ctx.strokeStyle = rgba(color, (1 - t) * .79);
        ctx.lineWidth = 1.6 - t;
        ctx.beginPath();
        ctx.ellipse(x, 0, 6 + burst, 4 + burst * .72, 0, 0, Math.PI * 2);
        ctx.stroke();
        const flash = ctx.createRadialGradient(x, 0, 0, x, 0, 34 + burst * .5);
        flash.addColorStop(0, rgba(color, (1 - t) * (effect.good ? .27 : .52)));
        flash.addColorStop(1, rgba(color, 0));
        ctx.fillStyle = flash;
        ctx.fillRect(x - 64, -64, 128, 128);
        for (let particle = 0; particle < 8; particle++) {
          const angle = (particle / 8 + effect.lane * .086) * Math.PI * 2;
          const particleX = x + Math.cos(angle) * (burst * 1.16 + 5);
          const particleY = Math.sin(angle) * (burst * .83 + 4);
          ctx.fillStyle = rgba('223, 250, 255', (1 - t) * .84);
          ctx.fillRect(particleX - 1, particleY - 1, 2, 2);
        }
      }
    }

    drawJudgmentFeedback(span, now, travel) {
      if (!this.judgmentFeedback.length) return;
      const ctx = this.ctx;
      const size = clamp(this.width * .025, 11, 15);
      ctx.save();
      ctx.textBaseline = 'middle';
      ctx.font = `700 ${size}px ui-sans-serif, system-ui, sans-serif`;
      ctx.strokeStyle = 'rgba(12, 10, 22, .95)';
      ctx.lineWidth = 2.5;
      ctx.lineJoin = 'round';
      for (const feedback of this.judgmentFeedback) {
        if (!feedback) continue;
        const age = now - feedback.time;
        if (age < 0 || age >= JUDGMENT_FEEDBACK_DURATION) continue;
        const hit = feedback.label === 'good' || feedback.label === 'perfect';
        const direction = feedback.lane < 2 ? 1 : -1;
        const x = LANE_POSITIONS[feedback.lane] * span;
        const y = fallDistance(feedback.noteTime - feedback.time, travel, feedback.approachDistance, feedback.fallProfile) * feedback.side;
        ctx.globalAlpha = Math.min(1, (JUDGMENT_FEEDBACK_DURATION - age) / .22);
        ctx.fillStyle = FEEDBACK_COLORS[feedback.label];
        if (hit) {
          const rise = 13 + 23 * (1 - Math.exp(-age * 12));
          const text = feedback.label.toUpperCase();
          ctx.textAlign = 'center';
          ctx.strokeText(text, x, y - rise, span * .22);
          ctx.fillText(text, x, y - rise, span * .22);
        } else {
          const sideX = x + direction * (noteWidth(span, feedback.noteLabel) / 2 + 5);
          ctx.textAlign = direction > 0 ? 'left' : 'right';
          ctx.strokeText(feedback.label, sideX, y);
          ctx.fillText(feedback.label, sideX, y);
        }
      }
      ctx.restore();
    }
  }

  window.RhythmGame = { Game };
})();
