(() => {
  'use strict';

  // Yellow lyric marks from the supplied 4/4 score. Positions are in sixteenth
  // notes from the start of each measure. The six chorus taps have fixed lanes.
  const highlightedMeasures = [
    [9, [[12, "WE'RE"]]],
    [10, [[0, 'STRAN-'], [6, 'LOVE', null, 2]]],
    [11, [[12, 'KNOW']]],
    [12, [[0, 'RULES'], [8, 'SO'], [12, 'DO'], [14, 'I', null, 1, true]]],
    [13, [[12, 'FULL']]],
    [14, [[0, 'MIT-'], [4, 'WHAT'], [10, 'THINK-'], [14, 'OF', null, 1]]],
    [15, [[12, 'WOULD-']]],
    [16, [[0, 'GET'], [4, 'FROM'], [8, 'AN-'], [14, 'ER']]],
    [17, [[0, 'GUY'], [8, 'I', null, 2]]],
    [18, [[4, 'WAN-'], [8, 'TELL']]],
    [19, [[0, 'FEEL-']]],
    [20, [[0, 'GOT-'], [10, 'UNDERSTAND', null, 1]]],
    [21, [[4, 'NEVER'], [8, 'GIVE', 0], [11, 'YOU', 1], [14, 'UP', 2]]],
    [22, [[4, 'NEVER'], [8, 'LET', 0], [11, 'YOU', 1], [14, 'DOWN', 2]]],
    [23, [[4, 'NEVER'], [8, 'RUN'], [12, 'AROUND']]],
    [24, [[6, 'DESERT', null, 1]]],
    [25, [[4, 'NEVER'], [8, 'MAKE'], [11, 'YOU'], [14, 'CRY']]],
    [26, [[4, 'NEVER'], [8, 'SAY'], [12, 'GOODBYE']]],
    [27, [[4, 'NEV-'], [8, 'TELL'], [12, 'A'], [14, 'LIE']]],
    [28, [[8, 'HURT'], [12, 'YOU']]],
  ];

  const lyricCues = highlightedMeasures.flatMap(([measure, marks]) =>
    marks.map(([step, label, chorusLane, holdBeats = 0, added = false]) =>
      ({ beat: (measure - 1) * 4 + step / 4, label, chorusLane, holdBeats, added })));
  const chorusDelay = .1;
  const hardTimingStart = 20;
  const rickRollStart = 5;
  const lyricLaneOrder = [0, 1, 2, 1];

  // HD taps are written on the same sixteenth-note grid as the lyric cues.
  // Each row lists measure number, step within the measure, and lane.
  const hardTapGroups = [
    {
      minGap: .18,
      positions: [
        [9, 14, 3], [11, 6, 1], [12, 10, 0],
        [13, 8, 3], [14, 6, 2], [15, 6, 1], [16, 10, 3],
        [17, 4, 2], [19, 6, 1], [20, 6, 3],
        [21, 6, 2], [22, 6, 3], [23, 10, 2], [24, 4, 1],
        [25, 6, 3], [27, 10, 0], [28, 4, 1],
      ],
    },
    {
      minGap: .15,
      // Two additional taps per sung line, in vocal order.
      positions: [
        [10, 2, 3], [11, 2, 2],
        [12, 2, 2], [13, 6, 0],
        [14, 2, 3], [15, 4, 2],
        [16, 2, 0], [17, 2, 3],
        [18, 6, 3], [19, 8, 0],
        [20, 4, 0], [21, 2, 2],
        [21, 13, 3], [22, 2, 1],
        [22, 10, 3], [23, 2, 2],
        [24, 2, 0], [25, 0, 3],
        [26, 0, 2], [26, 2, 3],
        [26, 10, 0], [27, 2, 2],
        [28, 0, 3], [28, 10, 2],
      ],
    },
  ];

  function buildIntro(duration, beat, firstBeat, firstLyric, fallProfiles) {
    const patterns = [[0, 4, 8, 12], [0, 6, 8, 12], [0, 4, 8, 12], [0, 4, 10, 14]];
    const orders = [[0, 1, 2, 3], [2, 1, 3, 0], [1, 2, 0, 3], [3, 2, 1, 0]];
    const firstPlayable = Math.min(.36, duration / 5);
    const lastPlayable = duration - Math.min(.38, duration / 5);
    const end = Math.min(lastPlayable, firstLyric - .21);
    const barLength = beat * 4;
    const firstBar = Math.floor((firstPlayable - firstBeat) / barLength);
    const availableAt = [0, 0, 0, 0];
    const notes = [];
    for (let bar = firstBar; firstBeat + bar * barLength <= end; bar++) {
      const measure = bar - firstBar;
      const pattern = measure % patterns.length;
      const steps = measure < 2 ? [0, 8, 12] : patterns[pattern];
      const order = orders[pattern];
      for (const [index, step] of steps.entries()) {
        const time = (firstBeat + bar * barLength) + step * (beat / 4);
        const previous = notes.at(-1);
        if (time < firstPlayable || time > end || (previous && time - previous.time + 1e-9 < .24)) continue;
        const rotation = index % order.length;
        const lane = order.slice(rotation).concat(order.slice(0, rotation))
          .find(candidate => candidate !== previous?.lane && availableAt[candidate] <= time);
        if (lane === undefined) continue;
        const hold = step === 8 && measure % 8 === 2 && time + beat <= end;
        const flick = step === 12 && [1, 5].includes(measure % 8) && ((steps[index + 1] ?? 16) - step) * (beat / 4) >= .18;
        const type = hold ? 'hold' : step === 4 && measure % 8 === 3 ? 'drag' : flick ? 'flick' : 'tap';
        const note = { id: notes.length, time, lane, type };
        if (fallProfiles) note.fallProfile = fallProfiles[measure % fallProfiles.length][index];
        if (hold) note.duration = beat;
        if (flick) note.direction = lane < 2 ? 1 : -1;
        notes.push(note);
        availableAt[lane] = time + (note.duration ?? 0) + .21;
      }
    }
    return notes;
  }

  function addHardTaps(notes, start, beat, duration, fallProfiles) {
    let cueIndex = 0;
    for (const { positions, minGap } of hardTapGroups) {
      for (const [measure, step, lane] of positions) {
        const fallProfile = fallProfiles?.[cueIndex];
        cueIndex++;
        const time = start + ((measure - 1) * 4 + step / 4) * beat;
        if (time < 0 || time >= duration) continue;
        const crowded = notes.some(note =>
          time >= note.time - minGap && time <= note.time + (note.duration ?? 0) + minGap);
        if (!crowded) {
          const note = { time, lane, type: 'tap', side: -1 };
          if (fallProfile) note.fallProfile = fallProfile;
          notes.push(note);
        }
      }
    }
    notes.sort((left, right) => left.time - right.time);
  }

  function hardOffset(time, beat) {
    const start = hardTimingStart;
    const end = 60;
    if (time < start || time > end) return 0;
    const progress = (time - start) / (end - start);
    const halfCycle = progress * 4;
    const direction = Math.min(3, Math.floor(halfCycle)) % 2 ? -1 : 1;
    const magnitude = Math.max(.25, Math.abs(.85 * Math.sin(Math.PI * halfCycle)));
    return beat * magnitude * direction;
  }

  function adjustHardTiming(notes, beat, duration) {
    const adjusted = [];
    for (const note of notes) {
      const delay = hardOffset(note.time, beat);
      const time = note.time + delay;
      if (time >= duration) continue;
      if (note.duration) {
        const releaseDelay = hardOffset(note.time + note.duration, beat);
        if (delay || releaseDelay) {
          note.duration = Math.max(0, Math.min(note.duration + releaseDelay - delay, duration - time));
          if (!note.duration) note.type = 'tap';
        }
      }
      note.time = time;
      adjusted.push(note);
    }
    adjusted.sort((left, right) => left.time - right.time);
    adjusted.forEach((note, index) => { note.id = index; });
    return adjusted;
  }

  function build({ duration, bpm = 113, firstBeat = 0, vocalOffset = 0 }, mode = 'EZ') {
    if (!Number.isFinite(duration) || duration <= 0) throw new RangeError('Audio duration must be positive.');
    if (!Number.isFinite(bpm) || bpm < 40 || bpm > 240) throw new RangeError('Tempo must be from 40 to 240 BPM.');
    if (!Number.isFinite(firstBeat) || firstBeat < 0 || firstBeat > duration) {
      throw new RangeError('The first beat must be within the track.');
    }

    const beat = 60 / bpm;
    const start = firstBeat + (Number.isFinite(vocalOffset) ? vocalOffset : 0);
    const fallProfiles = mode === 'IN' ? window.PrismInsaneFall : null;
    const notes = buildIntro(duration, beat, firstBeat, start + lyricCues[0].beat * beat, fallProfiles?.intro);
    let laneIndex = 0;
    for (const [cueIndex, cue] of lyricCues.entries()) {
      const chorus = cue.chorusLane != null;
      const lane = cue.added
        ? (lyricLaneOrder[(laneIndex - 1) % lyricLaneOrder.length] + 1) % 4
        : lyricLaneOrder[laneIndex++ % lyricLaneOrder.length];
      const time = start + cue.beat * beat + (chorus ? chorusDelay : 0);
      if (time < 0 || time >= duration) continue;
      const holdDuration = Math.min(cue.holdBeats * beat, duration - time);
      const note = { id: notes.length, time, lane: cue.chorusLane ?? lane,
        type: holdDuration ? 'hold' : 'tap', label: cue.label, side: -1 };
      if (fallProfiles) note.fallProfile = fallProfiles.lyrics[cueIndex];
      if (holdDuration) note.duration = holdDuration;
      notes.push(note);
    }
    if (mode === 'HD' || mode === 'IN') addHardTaps(notes, start, beat, duration, fallProfiles?.extras);
    if (mode === 'HD') {
      return { notes: adjustHardTiming(notes, beat, duration), duration, bpm, beat,
        desyncNoticeAt: hardTimingStart, lineFlashAt: 19 };
    }
    if (mode === 'IN') {
      notes.forEach((note, index) => { note.id = index; });
      return { notes, duration, bpm, beat, rickRollAt: rickRollStart };
    }
    return { notes, duration, bpm, beat };
  }

  window.PrismImportChart = { build };
})();
