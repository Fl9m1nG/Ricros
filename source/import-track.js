(() => {
  'use strict';

  const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
  const audioContextClass = () => window.AudioContext || window.webkitAudioContext;

  function close(context) {
    if (context.close && context.state !== 'closed') void context.close().catch(() => {});
  }

  async function load(encodedAudio) {
    if (!encodedAudio) throw new Error('The track audio is empty.');
    const Decoder = window.OfflineAudioContext || window.webkitOfflineAudioContext;
    const Audio = audioContextClass();
    if (!Decoder && !Audio) throw new Error('Web Audio is unavailable.');
    const binary = atob(encodedAudio);
    const input = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) input[i] = binary.charCodeAt(i);
    const context = Decoder ? new Decoder(1, 1, 44100) : new Audio();
    try {
      const buffer = await context.decodeAudioData(input.buffer);
      if (!Number.isFinite(buffer.duration) || buffer.duration <= 0) throw new Error('The track audio is empty.');
      return buffer;
    } finally {
      if (!Decoder) close(context);
    }
  }

  function measureOnsets(buffer) {
    const sampleRate = buffer.sampleRate;
    const mono = buffer.getChannelData(0);
    const right = buffer.numberOfChannels > 1 ? buffer.getChannelData(1) : mono;
    const frameLength = Math.round(sampleRate / 100);
    const stride = Math.max(1, Math.round(sampleRate / 8000));
    const frameCount = Math.floor(Math.min(mono.length, sampleRate * 64) / frameLength);
    const filter = 1 - Math.exp(-2 * Math.PI * 130 * stride / sampleRate);
    const lowOnsets = new Float32Array(frameCount);
    const highOnsets = new Float32Array(frameCount);
    let filtered = 0;
    let previousLow = 0;
    let previousHigh = 0;
    let lowTotal = 0;
    let highTotal = 0;

    for (let frame = 0; frame < frameCount; frame += 1) {
      const start = frame * frameLength;
      const end = start + frameLength;
      let lowPower = 0;
      let highPower = 0;

      for (let i = start; i < end; i += stride) {
        const sample = (mono[i] + right[i]) / 2;
        filtered += filter * (sample - filtered);
        const high = sample - filtered;
        lowPower += filtered * filtered;
        highPower += high * high;
      }

      const low = Math.sqrt(lowPower);
      const high = Math.sqrt(highPower);
      lowOnsets[frame] = Math.max(0, low - previousLow);
      highOnsets[frame] = Math.max(0, high - previousHigh);
      lowTotal += lowOnsets[frame];
      highTotal += highOnsets[frame];
      previousLow = low;
      previousHigh = high;
    }

    const lowMean = lowTotal / frameCount || 1;
    const highMean = highTotal / frameCount || 1;
    const transients = [];
    let total = 0;
    for (let frame = 0; frame < frameCount; frame += 1) {
      const lowStrength = clamp(lowOnsets[frame] / lowMean - 1, 0, 7);
      const highStrength = clamp(highOnsets[frame] / highMean - 1, 0, 7);
      const strength = lowStrength * .8 + highStrength * .2;
      if (!strength) continue;
      transients.push({ time: (frame + .5) * frameLength / sampleRate, strength });
      total += strength;
    }
    return { transients, total };
  }

  function estimateTiming(buffer, expectedBpm = 113) {
    const nominal = Number.isFinite(expectedBpm) && expectedBpm > 2 ? expectedBpm : 113;
    const fallback = { bpm: nominal, firstBeat: 0 };
    if (buffer.duration < 8) return fallback;
    const { transients, total } = measureOnsets(buffer);
    if (!total) return fallback;

    // Measure how tightly the transients cluster within a beat over a narrow tempo range.
    let best = { bpm: nominal, score: 0, angle: 0 };
    for (let step = -65; step <= 65; step += 1) {
      const bpm = nominal + step * .02;
      const radiansPerSecond = bpm * Math.PI / 30;
      let real = 0;
      let imaginary = 0;
      for (const { time, strength } of transients) {
        const phase = time * radiansPerSecond;
        real += strength * Math.cos(phase);
        imaginary += strength * Math.sin(phase);
      }
      const score = Math.hypot(real, imaginary) / total;
      if (score > best.score) best = { bpm, score, angle: Math.atan2(imaginary, real) };
    }

    if (best.score < .14) return fallback;
    const beatLength = 60 / best.bpm;
    const phase = best.angle * beatLength / (2 * Math.PI) - .003;
    const firstBeat = (phase + beatLength) % beatLength;
    return { bpm: Number(best.bpm.toFixed(2)), firstBeat: firstBeat > beatLength - .012 ? 0 : firstBeat };
  }

  async function start(buffer, {
    volume = .7, preview = false, countdown = 2.35, previewStart = 15, previewLength = 9, maxDuration = Infinity, rickRoll,
  } = {}) {
    if (!Number.isFinite(buffer?.duration) || buffer.duration <= 0) throw new Error('The track audio is unavailable.');
    const Audio = audioContextClass();
    if (!Audio) throw new Error('Web Audio is unavailable.');
    const context = new Audio({ latencyHint: 'interactive' });
    try {
      // Resume before yielding so the action can use the user gesture that started playback.
      await context.resume();

      const source = context.createBufferSource();
      const master = context.createGain();
      const bus = context.createGain();
      const delay = preview ? .095 : Math.max(.09, Number(countdown) || 0);
      const startAt = context.currentTime + delay;
      const latency = clamp((context.baseLatency || 0) + (context.outputLatency || 0), 0, .15);
      const playbackDuration = clamp(maxDuration, .01, buffer.duration);
      const duration = preview ? clamp(Number(previewLength) || 9, .01, playbackDuration) : playbackDuration;
      const offset = preview ? clamp(Number(previewStart) || 0, 0, playbackDuration - duration) : 0;
      const finishAt = startAt + duration;
      let stopped = false;
      let endTime = duration;
      let previewTimer;
      let slowRickRoll = () => false;

      source.buffer = buffer;
      master.gain.value = clamp(Number(volume) || 0, 0, 1);
      source.connect(bus).connect(master).connect(context.destination);

      function stop() {
        if (stopped) return;
        stopped = true;
        window.clearTimeout(previewTimer);
        source.onended = null;
        close(context);
      }

      if (preview) {
        const fade = Math.min(.18, duration / 3);
        bus.gain.setValueAtTime(.001, startAt);
        bus.gain.exponentialRampToValueAtTime(1, startAt + fade);
        bus.gain.setValueAtTime(1, finishAt - fade);
        bus.gain.exponentialRampToValueAtTime(.001, finishAt);
        source.onended = () => { previewTimer = window.setTimeout(stop, (latency + .03) * 1000); };
      }

      if (!preview && Number.isFinite(rickRoll?.startAt) && rickRoll.startAt >= 0 &&
          Number.isFinite(rickRoll.bpm) && rickRoll.bpm > 0) {
        let layer = context.createBufferSource();
        let layerGain = context.createGain();
        const rateStartsAt = startAt + rickRoll.startAt;
        const rateIncrease = .7 / rickRoll.bpm;
        const rateDecrease = .2 / rickRoll.bpm;
        let rateAnchor = 1;
        let rateAnchorAt = rateStartsAt;
        let settlingUntil = 0;
        let layerEnded = false;

        // Both copies start together and share the player's music volume.
        const mainMix = .3;
        const acceleratingMix = .7;
        bus.gain.setValueAtTime(mainMix, startAt);
        layerGain.gain.setValueAtTime(acceleratingMix, startAt);
        layer.buffer = buffer;
        layer.connect(layerGain).connect(master);

        function rampLayerRate(time, rate) {
          rateAnchor = rate;
          rateAnchorAt = time;
          layer.playbackRate.setValueAtTime(rate, time);
          layer.playbackRate.linearRampToValueAtTime(rate + (finishAt - time) * rateIncrease, finishAt);
        }

        function startLayer(playingLayer, when, position) {
          playingLayer.onended = () => {
            if (stopped || layerEnded || layer !== playingLayer) return;
            layerEnded = true;
            const endedAt = context.currentTime;
            if (endedAt < finishAt) {
              endTime = Math.max(0, endedAt - startAt);
              source.stop(endedAt);
            }
          };
          // The duration is in buffer seconds, so a faster layer reaches the same ending sooner.
          playingLayer.start(when, position, duration - position);
          playingLayer.stop(finishAt);
        }

        function resyncLayer(now) {
          const syncAt = now + Math.min(.01, (finishAt - now) / 2);
          const fadeEnd = Math.min(syncAt + .012, finishAt);
          const fadingLayer = layer;
          const fadingGain = layerGain;
          const syncedLayer = context.createBufferSource();
          const syncedGain = context.createGain();
          syncedLayer.buffer = buffer;
          syncedLayer.connect(syncedGain).connect(master);

          // Buffer sources cannot seek. Start a replacement at the main track's position.
          syncedGain.gain.setValueAtTime(0, syncAt);
          syncedGain.gain.linearRampToValueAtTime(acceleratingMix, fadeEnd);
          fadingGain.gain.setValueAtTime(acceleratingMix, syncAt);
          fadingGain.gain.linearRampToValueAtTime(0, fadeEnd);
          fadingLayer.onended = () => {
            fadingLayer.disconnect();
            fadingGain.disconnect();
          };
          fadingLayer.stop(fadeEnd);

          layer = syncedLayer;
          layerGain = syncedGain;
          rampLayerRate(syncAt, 1);
          startLayer(layer, syncAt, syncAt - startAt);
          settlingUntil = fadeEnd;
        }

        if (rateStartsAt < finishAt) rampLayerRate(rateStartsAt, 1);
        startLayer(layer, startAt, 0);
        slowRickRoll = () => {
          const now = context.currentTime;
          if (stopped || layerEnded || now < settlingUntil || context.state !== 'running' || now - latency < rateStartsAt || now >= finishAt) return false;
          const rate = rateAnchor + (now - rateAnchorAt) * rateIncrease;
          const nextRate = rate - rateDecrease;
          if (nextRate < 1 - 1e-12) {
            resyncLayer(now);
          } else {
            layer.playbackRate.cancelScheduledValues(now);
            rampLayerRate(now, Math.max(1, nextRate));
          }
          return true;
        };
      }
      source.start(startAt, offset, duration);

      return {
        time: () => context.currentTime - startAt - latency,
        endTime: () => endTime,
        async pause() {
          if (!stopped && context.state === 'running') await context.suspend();
        },
        async resume() {
          if (!stopped && context.state !== 'running' && context.state !== 'closed') await context.resume();
        },
        stop,
        slowRickRoll,
        setVolume(value) {
          if (!stopped) master.gain.setTargetAtTime(clamp(Number(value) || 0, 0, 1), context.currentTime, .028);
        },
        hit(judgment) {
          if (stopped || preview || context.state !== 'running') return;
          const rating = String(judgment).toLowerCase();
          if (rating === 'miss' || rating === 'bad') return;

          const when = context.currentTime + .006;
          const click = context.createOscillator();
          const envelope = context.createGain();
          click.type = 'sine';
          click.frequency.setValueAtTime(rating === 'good' ? 580 : 780, when);
          click.frequency.exponentialRampToValueAtTime(340, when + .026);
          envelope.gain.setValueAtTime(.047, when);
          envelope.gain.exponentialRampToValueAtTime(.0001, when + .042);
          click.connect(envelope).connect(master);
          click.start(when);
          click.stop(when + .047);
        },
      };
    } catch (error) {
      close(context);
      throw error;
    }
  }

  window.PrismImportedAudio = { load, estimateTiming, start };
})();
