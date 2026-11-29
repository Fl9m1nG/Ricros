(() => {
  'use strict';

  const importedAudio = window.PrismImportedAudio;
  const { build: buildImportedChart } = window.PrismImportChart;
  const { Game } = window.RhythmGame;
  const get = id => document.getElementById(id);
  const track = { id: 'never-gonna-give-you-up', title: 'Never Gonna Give You Up', artist: 'Rick Astley',
    genre: 'Dance-pop', bpm: 113, difficulties: { EZ: 3, HD: 7, IN: 10 }, color: '#ff9bd4', maxDuration: 60 };
  const difficultyNames = { EZ: 'Easy', HD: 'Hard', IN: 'Expert' };
  const difficultySummaries = {
    EZ: 'Follow the original beat.',
    HD: 'The judgment line fades and the chart drifts off beat.',
    IN: 'Two tracks drift apart. Press Space to slow the second.',
  };
  const easyBScore = 760000;
  const easyRanks = [[950000, 'S'], [880000, 'A'], [easyBScore, 'B'], [650000, 'C']];
  const hardAndInsaneRanks = [[800000, 'S'], [700000, 'A'], [600000, 'B'], [500000, 'C']];
  const defaults = { volume: 70, speed: 1, offset: 0, hits: true, difficulty: 'EZ' };

  function load(key, fallback) {
    try { return JSON.parse(localStorage.getItem(key)) ?? fallback; } catch { return fallback; }
  }

  function save(key, value) {
    try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* Continue in this session. */ }
  }

  const settingsKey = 'prism-beat.settings.v1';
  const recordsKey = 'prism-beat.records.v1';
  let preferences = { ...defaults, ...load(settingsKey, {}) };
  const records = { ...load(recordsKey, {}) };
  let difficulty = Object.hasOwn(difficultyNames, preferences.difficulty) &&
    (preferences.difficulty === 'EZ' || harderDifficultiesUnlocked()) ? preferences.difficulty : 'EZ';
  let preview = null;
  let previewVersion = 0;
  let previewTimer;
  let starting = false;
  let loadingRecording = false;
  let recording = null;
  let session = null;
  let hud = {};

  const masthead = document.querySelector('.masthead');
  const library = get('library');
  const feature = get('feature');
  const difficultyList = get('difficulties');
  const previewButton = get('preview-button');
  const startButton = get('start-button');
  const gameView = get('game-view');
  const timingNotice = get('timing-notice');
  const syncNotice = get('sync-notice');
  const backgroundVideo = get('game-background');
  backgroundVideo.muted = true;
  const canvas = get('game-canvas');
  const pauseDialog = get('pause-dialog');
  const resultDialog = get('result-dialog');
  const game = new Game(canvas, { backgroundVideo, onStage: updateTimingNotice, onUpdate: updateHud, onFinish: showResults });
  const launchButtons = [startButton, get('restart-pause'), get('restart-result')];

  function formatTime(seconds) {
    const total = Math.round(seconds);
    return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`;
  }

  function scoreText(score) { return String(score).padStart(7, '0'); }

  function harderDifficultiesUnlocked() {
    const prefix = `${track.id}.EZ.`;
    return Object.entries(records).some(([key, score]) =>
      key.startsWith(prefix) && Number.isFinite(score) && score >= easyBScore);
  }

  function recordingDuration(buffer) { return Math.min(buffer.duration, track.maxDuration); }

  function applyAccent(color) {
    const rgb = [1, 3, 5].map(index => Number.parseInt(color.slice(index, index + 2), 16));
    document.documentElement.style.setProperty('--accent', color);
    document.documentElement.style.setProperty('--accent-rgb', rgb.join(', '));
  }

  function recordKey(mode, currentRecording) {
    const { buffer, key, bpm, firstBeat, vocalOffset } = currentRecording;
    const duration = recordingDuration(buffer);
    const lengthKey = duration < buffer.duration ? `.${duration}s` : '';
    const base = `${track.id}.${mode}.${key}.${bpm}.${firstBeat}${lengthKey}`;
    return vocalOffset ? `${base}.vocals.${vocalOffset}` : base;
  }

  function renderTrack() {
    get('track-bpm').textContent = recording?.bpm ?? track.bpm;
    get('track-duration').textContent = formatTime(recording ? recordingDuration(recording.buffer) : track.maxDuration);
    renderDifficulty();
    renderRecording();
  }

  function renderRecording() {
    get('recording-sync').hidden = !recording;
    if (recording) {
      get('recording-bpm').value = String(recording.bpm);
      get('recording-phase').value = String(Math.round(recording.firstBeat * 1000));
      get('recording-phase').max = String(maxBeatOffset(recording.buffer));
      get('recording-vocal-offset').value = String(Math.round(recording.vocalOffset * 1000));
    }
    previewButton.disabled = !recording;
    startButton.disabled = starting || loadingRecording;
    get('start-label').textContent = starting || loadingRecording ? 'Loading Audio…' : 'Play';
  }

  function renderDifficulty() {
    document.body.dataset.difficulty = difficulty.toLowerCase();
    const summary = get('difficulty-summary');
    const harderLocked = !harderDifficultiesUnlocked();
    const description = difficultySummaries[difficulty] +
      (harderLocked ? ' Get a B or higher on EZ to unlock HD and IN.' : '');
    if (summary.textContent !== description) summary.textContent = description;
    for (const button of difficultyList.children) {
      const mode = button.dataset.mode;
      button.disabled = harderLocked && mode !== 'EZ';
      button.setAttribute('aria-pressed', String(mode === difficulty));
      const lockLabel = button.disabled ? ', locked' : '';
      button.setAttribute('aria-label', `${mode} ${track.difficulties[mode]}, ${difficultyNames[mode]}${lockLabel}`);
      button.querySelector('strong').textContent = track.difficulties[mode];
    }
    const best = recording ? records[recordKey(difficulty, recording)] : 0;
    get('track-best').textContent = best > 0 ? scoreText(best) : '—';
  }

  function clearNotice() { get('notice').hidden = true; }

  function report(message) {
    const notice = get('notice');
    notice.textContent = message;
    notice.hidden = false;
  }

  for (const mode of Object.keys(difficultyNames)) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'difficulty-option';
    button.dataset.mode = mode;
    const label = document.createElement('span');
    label.textContent = mode;
    const lock = document.createElement('span');
    lock.className = 'difficulty-lock';
    lock.setAttribute('aria-hidden', 'true');
    button.append(label, document.createElement('strong'), lock);
    button.addEventListener('click', () => {
      if (button.disabled) return;
      difficulty = mode;
      preferences.difficulty = mode;
      save(settingsKey, preferences);
      renderDifficulty();
    });
    difficultyList.append(button);
  }

  function maxBeatOffset(buffer) { return Math.max(0, Math.floor((recordingDuration(buffer) - 0.1) * 1000)); }

  function setBeatTiming(bpm, firstBeat) {
    if (!recording) return;
    const nextBpm = Number.isFinite(bpm) ? Math.max(60, Math.min(200, bpm)) : recording.bpm;
    const nextOffset = Number.isFinite(firstBeat) ? Math.max(0, Math.min(maxBeatOffset(recording.buffer) / 1000, firstBeat)) : recording.firstBeat;
    recording = { ...recording, bpm: Math.round(nextBpm * 100) / 100, firstBeat: Math.round(nextOffset * 1000) / 1000 };
    renderTrack();
  }

  get('recording-bpm').addEventListener('change', event => setBeatTiming(event.target.valueAsNumber, recording?.firstBeat));
  get('recording-phase').addEventListener('change', event => setBeatTiming(recording?.bpm, event.target.valueAsNumber / 1000));
  get('recording-vocal-offset').addEventListener('change', event => {
    if (!recording) return;
    const milliseconds = event.target.valueAsNumber;
    if (Number.isFinite(milliseconds)) {
      const vocalOffset = Math.round(Math.max(-240000, Math.min(240000, milliseconds))) / 1000;
      recording = { ...recording, vocalOffset };
    }
    renderTrack();
  });
  async function prepareRecording() {
    if (recording || loadingRecording) return;
    loadingRecording = true;
    clearNotice();
    renderRecording();
    try {
      const { base64, key } = window.PrismTrackAudio;
      const buffer = await importedAudio.load(base64);
      const timing = importedAudio.estimateTiming(buffer, track.bpm);
      recording = { buffer, key, bpm: track.bpm, firstBeat: 0, vocalOffset: 0 };
      setBeatTiming(timing.bpm, timing.firstBeat);
    } catch {
      report('The built-in audio couldn’t be loaded. Press Play to try again.');
    } finally {
      loadingRecording = false;
      renderTrack();
    }
  }

  function recordingChart(currentRecording, mode) {
    const { buffer, bpm, firstBeat, vocalOffset } = currentRecording;
    return buildImportedChart({ duration: recordingDuration(buffer), bpm, firstBeat, vocalOffset }, mode);
  }

  function startTrackAudio(currentRecording, options) {
    const { buffer } = currentRecording;
    const maxDuration = recordingDuration(buffer);
    let previewStart = 18;
    if (options.preview) {
      const { notes } = recordingChart(currentRecording, difficulty);
      const cue = notes.find(note => note.label === 'GIVE') ?? notes[0];
      if (cue) previewStart = Math.max(0, cue.time - 2);
    }
    return importedAudio.start(buffer, { ...options, maxDuration, previewStart });
  }

  function showPreview(active) {
    previewButton.setAttribute('aria-pressed', String(active));
    get('preview-label').textContent = active ? 'Stop Preview' : 'Preview';
    previewButton.querySelector('.icon').className = active ? 'icon icon-pause' : 'icon icon-play';
    feature.classList.toggle('is-previewing', active);
  }

  function stopPreview() {
    previewVersion += 1;
    clearTimeout(previewTimer);
    preview?.stop();
    preview = null;
    showPreview(false);
  }

  previewButton.addEventListener('click', async () => {
    if (previewButton.getAttribute('aria-pressed') === 'true') { stopPreview(); return; }
    if (starting || !recording) return;
    clearNotice();
    const version = ++previewVersion;
    const currentRecording = recording;
    showPreview(true);
    try {
      const audio = await startTrackAudio(currentRecording, { volume: preferences.volume / 100, preview: true });
      if (version !== previewVersion) { audio.stop(); return; }
      preview = audio;
      const previewLength = Math.min(9, recordingDuration(currentRecording.buffer));
      previewTimer = setTimeout(stopPreview, previewLength * 1000 + 230);
    } catch {
      if (version !== previewVersion) return;
      stopPreview();
      report('The preview couldn’t play. Try again or open the game in a browser that supports Web Audio.');
    }
  });

  function syncSettings() {
    get('volume-input').value = preferences.volume;
    get('speed-input').value = preferences.speed;
    get('offset-input').value = preferences.offset;
    get('hits-input').checked = preferences.hits;
    get('volume-value').textContent = `${preferences.volume}%`;
    get('speed-value').textContent = `${Number(preferences.speed).toFixed(2)}×`;
    get('offset-value').textContent = `${preferences.offset > 0 ? '+' : ''}${preferences.offset} ms`;
    preview?.setVolume(preferences.volume / 100);
  }

  get('help-open').addEventListener('click', () => get('help-dialog').showModal());
  get('settings-open').addEventListener('click', () => { syncSettings(); get('settings-dialog').showModal(); });
  for (const field of ['volume', 'speed', 'offset', 'hits']) {
    get(`${field}-input`).addEventListener('input', event => {
      preferences[field] = field === 'hits' ? event.target.checked : event.target.valueAsNumber;
      syncSettings();
      save(settingsKey, preferences);
    });
  }
  get('settings-reset').addEventListener('click', () => {
    preferences = { ...defaults, difficulty };
    syncSettings();
    save(settingsKey, preferences);
  });

  function syncBackground({ elapsed, countdown }) {
    const current = session;
    if (backgroundVideo.hidden || current?.phase !== 'playing' || countdown ||
        backgroundVideo.error || backgroundVideo.ended || !(elapsed < backgroundVideo.duration)) return;
    if (!backgroundVideo.seeking && Math.abs(backgroundVideo.currentTime - elapsed) > .18) {
      backgroundVideo.currentTime = elapsed;
    }
    if (!backgroundVideo.paused || current.backgroundStarting) return;
    current.backgroundStarting = true;
    void backgroundVideo.play().catch(error => {
      if (session === current && error.name !== 'AbortError') backgroundVideo.hidden = true;
    }).finally(() => { current.backgroundStarting = false; });
  }

  function updateTimingNotice(elapsed, stage) {
    const startsAt = session?.noticeAt;
    const age = elapsed - startsAt;
    const remaining = 3 - age;
    const visible = Number.isFinite(startsAt) && age >= 0 && remaining > 0;
    if (timingNotice.hidden === visible) timingNotice.hidden = !visible;
    const showSync = visible && session.mode === 'IN';
    if (syncNotice.hidden === showSync) syncNotice.hidden = !showSync;
    if (!visible) return false;
    const opacity = .7 * Math.min(1, age / .25, remaining / .3);
    timingNotice.style.opacity = opacity;
    if (showSync) syncNotice.style.opacity = opacity;
    const lineNotice = showSync ? syncNotice : timingNotice;
    lineNotice.style.setProperty('--line-x', `${stage.x}px`);
    lineNotice.style.setProperty('--line-y', `${stage.y}px`);
    lineNotice.style.setProperty('--line-rotation', `${stage.rotation}rad`);
    return true;
  }

  function displayedScore({ score, finished }) {
    return finished && session?.mode === 'IN' ? hud.score ?? score : score;
  }

  function updateHud(state) {
    syncBackground(state);
    const score = displayedScore(state);
    if (score !== hud.score) get('game-score').textContent = scoreText(score);
    const accuracy = state.accuracy.toFixed(2);
    if (accuracy !== hud.accuracy) get('game-accuracy').textContent = `${accuracy}%`;
    if (state.combo !== hud.combo) {
      get('game-combo').textContent = state.combo;
      get('combo-group').hidden = state.combo < 3;
    }
    get('progress-fill').style.transform = `scaleX(${state.progress})`;
    const progress = Math.round(state.progress * 100);
    if (progress !== hud.progress) get('play-progress').setAttribute('aria-valuenow', String(progress));
    hud = { score, combo: state.combo, progress, accuracy };
  }

  function describeRun({ mode }) { return `${track.title} · ${mode} ${track.difficulties[mode]}`; }

  function stopRun() {
    game.stop();
    session?.audio.stop();
    session = null;
    timingNotice.hidden = true;
    syncNotice.hidden = true;
    backgroundVideo.pause();
    backgroundVideo.hidden = true;
    if (backgroundVideo.readyState >= 1) backgroundVideo.currentTime = 0;
    if (pauseDialog.open) pauseDialog.close();
    if (resultDialog.open) resultDialog.close();
  }

  function showLibrary(restoreFocus = true) {
    stopRun();
    gameView.hidden = true;
    library.hidden = false;
    masthead.hidden = false;
    document.body.classList.remove('playing');
    renderDifficulty();
    if (restoreFocus) startButton.focus({ preventScroll: true });
  }

  async function startRun() {
    if (starting) return;
    const mode = session?.mode ?? difficulty;
    if (mode !== 'EZ' && !harderDifficultiesUnlocked()) return;
    const currentRecording = session?.recording ?? recording;
    if (!currentRecording) { void prepareRecording(); return; }
    starting = true;
    for (const button of launchButtons) button.disabled = true;
    renderRecording();
    clearNotice();
    stopPreview();
    let audio;
    let returnToLibrary = false;
    try {
      const chart = recordingChart(currentRecording, mode);
      const rickRoll = Number.isFinite(chart.rickRollAt) ? { startAt: chart.rickRollAt, bpm: chart.bpm } : undefined;
      audio = await startTrackAudio(currentRecording, { volume: preferences.volume / 100, rickRoll });
      stopRun();
      session = { mode, recording: currentRecording, audio, phase: 'playing', noticeAt: chart.rickRollAt ?? chart.desyncNoticeAt };
      timingNotice.textContent = rickRoll ? 'TIME FOR RICK ROLL!' : 'Rick adds some desyncronization and robs your line';
      timingNotice.classList.toggle('timing-notice--line', mode === 'HD');
      if (!backgroundVideo.hasAttribute('src')) backgroundVideo.src = backgroundVideo.dataset.src;
      backgroundVideo.hidden = false;
      hud = {};
      get('game-title').textContent = track.title;
      get('game-difficulty').textContent = `${mode} ${track.difficulties[mode]}`;
      gameView.hidden = false;
      library.hidden = true;
      masthead.hidden = true;
      document.body.classList.add('playing');
      game.start(chart, audio.time, {
        getEndTime: audio.endTime,
        speed: preferences.speed,
        offset: preferences.offset / 1000,
        judgmentScale: mode === 'HD' || mode === 'IN' ? .8 : 1,
        color: track.color,
        hitSound: preferences.hits ? audio.hit : undefined,
      });
      canvas.focus({ preventScroll: true });
      if (document.hidden) pauseRun();
    } catch {
      audio?.stop();
      showLibrary(false);
      returnToLibrary = true;
      report('The track couldn’t start. Try again or open the game in a browser that supports Web Audio.');
    } finally {
      starting = false;
      for (const button of launchButtons) button.disabled = false;
      renderRecording();
      if (returnToLibrary) startButton.focus({ preventScroll: true });
    }
  }

  function pauseRun() {
    if (session?.phase !== 'playing') return;
    const current = session;
    current.phase = 'paused';
    backgroundVideo.pause();
    game.pause();
    current.pausePromise = current.audio.pause().catch(() => {});
    get('pause-track').textContent = describeRun(current);
    pauseDialog.showModal();
  }

  async function resumeRun() {
    if (session?.phase !== 'paused' || starting) return;
    const current = session;
    current.phase = 'resuming';
    try {
      await current.pausePromise;
      if (session !== current) return;
      await current.audio.resume();
      if (session !== current) return;
      if (document.hidden) {
        current.phase = 'paused';
        current.pausePromise = current.audio.pause().catch(() => {});
        return;
      }
      pauseDialog.close();
      current.phase = 'playing';
      game.resume();
      canvas.focus({ preventScroll: true });
    } catch {
      if (session !== current) return;
      current.phase = 'paused';
      get('pause-track').textContent = 'Audio couldn’t resume. Try again.';
    }
  }

  function rankFor(state, mode) {
    if (mode === 'EZ' && state.total > 0 && state.perfect === state.total) return 'AP';
    const ranks = mode === 'EZ' ? easyRanks : hardAndInsaneRanks;
    return ranks.find(([minScore]) => state.score >= minScore)?.[1] ?? 'D';
  }

  function showResults(state) {
    if (!session) return;
    const result = { ...state, score: displayedScore(state) };
    session.phase = 'result';
    backgroundVideo.pause();
    session.audio.stop();
    const key = recordKey(session.mode, session.recording);
    const unlocked = session.mode === 'EZ' && result.score >= easyBScore && !harderDifficultiesUnlocked();
    const newRecord = result.score > (records[key] || 0);
    if (newRecord) { records[key] = result.score; save(recordsKey, records); }
    get('result-track').textContent = describeRun(session);
    get('result-record').hidden = !newRecord;
    get('result-unlock').hidden = !unlocked;
    get('result-score').textContent = scoreText(result.score);
    const rank = rankFor(result, session.mode);
    get('result-rank').textContent = rank;
    get('result-rank').setAttribute('aria-label', `Rank ${rank}`);
    get('result-accuracy').textContent = `${result.accuracy.toFixed(2)}%`;
    get('result-combo').textContent = `${result.maxCombo} / ${result.total}`;
    for (const rating of ['perfect', 'good', 'miss']) get(`result-${rating}`).textContent = result[rating];
    resultDialog.showModal();
  }

  for (const button of launchButtons) button.addEventListener('click', startRun);
  get('pause-button').addEventListener('click', pauseRun);
  get('continue-button').addEventListener('click', resumeRun);
  get('exit-pause').addEventListener('click', () => showLibrary());
  get('exit-result').addEventListener('click', () => showLibrary());
  pauseDialog.addEventListener('cancel', event => { event.preventDefault(); void resumeRun(); });
  resultDialog.addEventListener('cancel', event => { event.preventDefault(); showLibrary(); });
  function handleGameShortcut(event) {
    if (!session || event.repeat || event.ctrlKey || event.altKey || event.metaKey) return;
    if (event.code === 'Space' && session.mode === 'IN' && session.phase === 'playing') {
      event.preventDefault();
      session.audio.slowRickRoll();
      return;
    }
    if (event.code !== 'Escape' && event.code !== 'KeyP') return;
    if (session.phase === 'playing') { event.preventDefault(); pauseRun(); }
    else if (session.phase === 'paused') { event.preventDefault(); void resumeRun(); }
  }
  window.addEventListener('keydown', handleGameShortcut);
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) return;
    stopPreview();
    pauseRun();
  });

  applyAccent(track.color);
  get('track-type').textContent = track.genre;
  get('track-title').textContent = track.title;
  get('track-artist').textContent = track.artist;
  renderTrack();
  void prepareRecording();
})();
