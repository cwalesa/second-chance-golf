import { FeedbackPlayer } from './feedback';
import { Studio } from './studio';
import { Tutorial } from './tutorial';
import './fonts';
import './style.css';
import { CFG } from './config';
import { Game } from './game';
import { Renderer } from './render';
import { Editor } from './input';
import { UI } from './ui';
import { clearSave, loadGame, restoreParked, saveGame, serialize, importSave } from './save';
import { startScreen } from './start';
import { suggestClubhouse } from './wilderness';
import { Snapshot, returnSummary, worthSummary } from './returns';

async function boot() {
  const canvas = document.getElementById('view') as HTMLCanvasElement;
  let loaded = loadGame();
  let startNote = '';
  // The old disposable practice course is gone. If a real course was set aside for it, bring that back; otherwise start fresh.
  if (loaded?.game.practice) {
    clearSave();
    loaded = restoreParked() ? loadGame() : null;
    startNote = loaded ? 'The practice course is closed. Your own course is back.' : '';
  }
  let game: Game;
  let away: { days: number; net: number } | null = null;
  let seen: Snapshot | null = null;
  if (loaded) {
    game = loaded.game;
    seen = game.seen;
    away = game.applyAway((Date.now() - loaded.savedAt) / 1000);
  } else {
    const opts = await startScreen();
    // A short loading card while the land is laid out, so the tap on Start answers at once.
    const splash = document.createElement('div');
    splash.id = 'splash';
    splash.innerHTML = '<div class="sp-flag"><svg viewBox="0 0 24 24" fill="none" stroke="#2f6424" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M7 21V3l11 4-11 4"/><ellipse cx="7" cy="21" rx="4" ry="1"/></svg></div><b>Laying out the land</b><small>Trees, water and meadows are on their way</small>';
    document.body.append(splash);
    await new Promise((r) => requestAnimationFrame(() => setTimeout(r, 30)));
    game = new Game(undefined, Math.floor(Math.random() * 1e9), opts);
    // every new course starts with its clubhouse and the designed opening par 4 (opening.ts)
    game.setUpNewCourse();
    window.setTimeout(() => { splash.classList.add('out'); window.setTimeout(() => splash.remove(), 400); }, 350);
  }
  game.applyRegion();
  // the original, smaller map was always owned outright; a bigger one starts with its middle block and buys the rest
  if (game.legacyMap) game.openProperty();

  const renderer = new Renderer(canvas);
  renderer.resize();
  const editor = new Editor(canvas, game, renderer);
  const ui = new UI(game, editor);
  const feedback = new FeedbackPlayer(game);
  const studio = new Studio(game, editor, renderer, ui);
  const tutorial = new Tutorial(game, editor, renderer, ui);
  let resetting = false;
  // The timed autosave writes only when something moved since the last one; leaving, hiding and Save now always write.
  let savedKey = '';
  const stateKey = () => `${game.sim.now.toFixed(2)}|${game.world.version}|${Math.round(game.cash)}|${game.total}`;
  const persist = (periodic?: unknown) => {
    if (resetting) return;
    const key = stateKey();
    if (periodic === true && key === savedKey && !game.dirtySave) return;
    if (saveGame(game)) { ui.markSaved(); savedKey = key; game.dirtySave = false; }
  };
  ui.onReset = () => {
    resetting = true;
    clearSave();
    location.reload();
  };
  ui.onSaveNow = () => persist();
  ui.onExport = () => {
    persist();
    const blob = new Blob([serialize(game)], { type: 'application/json' });
    const url = URL.createObjectURL(blob), link = document.createElement('a');
    link.href = url; link.download = 'Little-Links-Save.json'; link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    ui.toast('Save backup exported.', 'good');
  };
  ui.onImport = () => {
    const input = document.createElement('input'); input.type = 'file'; input.accept = '.json,application/json';
    input.onchange = async () => {
      const file = input.files?.[0]; if (!file) return;
      if (file.size > 3000000) { ui.toast('That file is too large for a game save.', 'bad'); return; }
      const text = await file.text();
      if (!confirm('Replace this device’s current course with the selected backup?')) return;
      if (importSave(text)) { resetting = true; location.reload(); }
      else ui.toast('That file is not a compatible game save.', 'bad');
    };
    input.click();
  };
  const place = () => {
    renderer.resize();
    renderer.insets = ui.insets();
    renderer.clampCam(game.world);
  };
  ui.onInsets = place;
  window.addEventListener('resize', place);
  window.addEventListener('orientationchange', () => setTimeout(place, 200));
  window.addEventListener('pagehide', () => persist());
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) persist();
  });
  window.setInterval(() => persist(true), 6000);

  ui.refresh(true);
  renderer.resize();
  renderer.insets = ui.insets();
  const club = game.world.clubhouse;
  {
    // Open on a meadow worth looking at, or on the clubhouse once it exists.
    const look = club ? { x: club.x + 8, y: club.y + 2 } : (() => { const c = suggestClubhouse(game.world); return c ? { x: c.x + 4, y: c.y + 3 } : { x: game.world.w / 2, y: game.world.h / 2 }; })();
    renderer.focus(look.x, look.y, ui.mobile ? .5 : .6, game.world, true);
  }

  // the clock was too quick for most: start at half speed, once, and leave the player's later choice alone
  if (!game.preferences.calmPace) { game.preferences.calmPace = true; game.settings.speed = 0.5; game.dirtySave = true; }
  if (startNote) ui.toast(startNote, 'info');
  if (loaded?.recovered) ui.toast('Your previous save was recovered from the automatic backup.', 'info');
  // a returning player gets a short summary of what changed and what is worth doing (returns.ts); a quick reload just a toast
  if (loaded && seen && game.tutorial.done && worthSummary(game, seen, away?.days ?? 0)) ui.showReturn(returnSummary(game, seen, away));
  else if (away) {
    ui.toast(`While you were away (${away.days} day${away.days === 1 ? '' : 's'}) your course earned ${away.net >= 0 ? '+' : ''}$${Math.round(away.net).toLocaleString('en-US')}.`, away.net >= 0 ? 'good' : 'bad');
  } else if (loaded) game.notify('info', `Welcome back. Day ${game.day}, ${game.clockText}.`);

  const STEP = CFG.sim.dt;
  let last = performance.now();
  let acc = 0;
  let uiClock = 0;
  function frame(now: number) {
    const dt = Math.min(0.1, (now - last) / 1000);
    last = now;
    studio.update(dt);
    // Every reason time can be held (pause, design, an unopened course, a practice round) lives in the game; test golfers still play when only the business is held.
    const speed = game.pendingRecap || ui.modalOpen || ui.menuOpen || ui.introOpen || document.hidden ? 0 : game.timeScale;
    acc += dt * speed;
    let steps = 0;
    while (acc >= STEP && steps < CFG.sim.maxStepsPerFrame) {
      game.advance(STEP);
      if (game.pendingRecap) { acc = 0; break; }
      acc -= STEP;
      steps++;
    }
    if (steps >= CFG.sim.maxStepsPerFrame) acc = 0;
    // render between the last two simulation steps so motion is smooth at any refresh rate
    renderer.render(game, editor.overlay, now / 1000, speed === 0 ? 1 : Math.min(1, acc / STEP));
    uiClock += dt;
    if (uiClock > 0.12) {
      uiClock = 0;
      ui.refresh();
      tutorial.update();
    }
    requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame);
  // After any tap or click, bring the interface and the tutorial up to date on the next frame, rather than on the next
  // tick of the slower interface clock, so an instruction never lags behind what the player just did.
  const settle = () => requestAnimationFrame(() => { ui.refresh(); tutorial.update(); });
  // and the moment the game or the editor changes, however it happened (a button, a key, a gesture, undo)
  game.onStateChanged = () => tutorial.poke();
  const baseChange = editor.onChange;
  editor.onChange = () => { baseChange(); tutorial.poke(); };
  document.addEventListener('pointerup', settle, true);
  document.addEventListener('keyup', settle, true);
  // iOS only shows :active (the pressed look) when a touch listener exists
  document.addEventListener('touchstart', () => {}, { passive: true });
  ui.onReplayTutorial = () => tutorial.replay();
  studio.onRetry = () => tutorial.retried();
  (window as unknown as { scg: unknown }).scg = { game, renderer, editor, ui, tutorial, feedback, studio };

  if ('serviceWorker' in navigator && import.meta.env.PROD) navigator.serviceWorker.register('./sw.js').catch(() => {});
}
boot();
