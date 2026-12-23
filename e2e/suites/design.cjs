// Designing by touch at iPhone size: one finger works, two fingers move the map, and everything needed is on screen.
module.exports = async ({ browser, base, freshCourse, touch, ok, waitCamera, withClubhouse }) => {
  for (const kind of ['phone', 'narrow']) {
    const { page, ctx, errors } = await freshCourse(browser, base, kind);
    const t = await touch(page);
    const g = (fn, a) => page.evaluate(fn, a);
    await withClubhouse(page);
    await g(() => { const s = window.scg; s.game.cash = 90000; s.game.clubLevel = 1; s.ui.tab = 'build'; s.ui.refresh(true); s.ui.onInsets(); });
    await page.waitForTimeout(800);
    const state = () => g(() => { const e = window.scg.editor, p = e.proposal; return { tool: e.tool, tiles: p ? p.tiles.length : 0, cost: p ? p.cost : 0, cash: window.scg.game.cash, holes: window.scg.game.world.holes.length, bends: e.shapingBends.length }; });
    const cam = () => g(() => ({ ...window.scg.renderer.cam }));
    /** Tap a control the way a thumb does: it must be on screen, uncovered, and big enough. */
    const press = async (sel) => {
      const r = await g((sel) => { const e = [...document.querySelectorAll(sel)].find((x) => x.getClientRects().length); if (!e) return null; const b = e.getBoundingClientRect(), x = b.x + b.width / 2, y = b.y + b.height / 2, top = document.elementFromPoint(x, y); return { x, y, hit: !!top && (e === top || e.contains(top)) }; }, sel);
      if (!r || !r.hit) { ok(`${kind}: ${sel} can be tapped`, false, JSON.stringify(r)); return; }
      await t.tap(r); await page.waitForTimeout(450);
    };
    const small = (sel) => g((sel) => [...document.querySelectorAll(sel)].filter((e) => e.getClientRects().length).map((e) => { const r = e.getBoundingClientRect(); return { n: e.getAttribute('aria-label') || e.textContent.trim(), w: r.width, h: r.height, off: r.left < -0.5 || r.right > innerWidth + 0.5 || r.bottom > innerHeight + 0.5, cut: e.scrollWidth > e.clientWidth + 1 }; }).filter((r) => r.w < 36 || r.h < 36 || r.off || r.cut), sel);

    let bad = await small('#tools .ph-course .tool, #tools .ph-mode button');
    ok(`${kind}: every course tool is on screen at once, uncut and big enough`, !bad.length, JSON.stringify(bad));

    // ---- a hole: ask for one, then shape it
    await press('[data-tool="build"]');
    await press('#cfIdea'); await page.waitForTimeout(900); await waitCamera(page); await page.waitForTimeout(400);
    let s = await state();
    ok(`${kind}: Suggest a hole lays one out`, s.tiles > 20 && s.cost > 0, JSON.stringify(s));
    bad = await small('#confirm button');
    ok(`${kind}: every button on the hole card is on screen, uncut and big enough`, !bad.length, JSON.stringify(bad));
    ok(`${kind}: the hole is rated before it is built`, await g(() => /Rating\s*\d+/.test(document.getElementById('confirm').innerText)));
    ok(`${kind}: the ground shows the hole, the world is untouched`, await g(() => { const r = window.scg.renderer, w = window.scg.game.world; return !!r.shown && r.shown.plan.tiles.some((e) => w.terrain[e.i] !== e.after.t) && w.holes.length === 1; }));
    const cost0 = s.cost;
    await press('[data-width="wide"]'); s = await state();
    ok(`${kind}: a wider fairway costs more`, s.cost > cost0, `${cost0} -> ${s.cost}`);
    await press('#cfUndo'); s = await state();
    ok(`${kind}: Undo takes back one step, not everything`, s.cost === cost0);
    await press('#cfRedo'); await press('#cfUndo');

    // a plus sign: dragging from it only moves the map, a tap makes a bend, and then the bend can be dragged
    await press('[data-shape="straight"]'); await waitCamera(page); await page.waitForTimeout(500);
    const midAt = () => g(() => { const m = window.scg.editor.overlay.bendUi.mids[0], b = document.getElementById('view').getBoundingClientRect(), p = window.scg.renderer.toScreen(m.at.x, m.at.y); return { x: p.x + b.left, y: p.y + b.top }; });
    const pinAt = (kind) => g((kind) => { const { renderer: r, editor } = window.scg, u = editor.overlay.bendUi, b = document.getElementById('view').getBoundingClientRect(), q = kind === 'bend' ? u.bends[0] : u[kind], p = r.pinGeom({ x: q.x + 0.5, y: q.y + 0.5 }).head; return { x: p.x + b.left, y: p.y + b.top }; }, kind);
    let mid = await midAt(), plan0 = await state(), camA = await cam();
    await t.start(mid); await t.drag(mid, { x: mid.x + 20, y: mid.y - 6 }, 10, 25); await t.end(); await page.waitForTimeout(400);
    s = await state();
    ok(`${kind}: dragging from a plus sign moves the map, not the hole`, s.bends === 0 && s.cost === plan0.cost && Math.abs((await cam()).x - camA.x) > 1, JSON.stringify(s));
    mid = await midAt(); await t.tap(mid);
    s = await state();
    ok(`${kind}: tapping a plus sign adds a bend, picked up`, s.bends === 1 && await g(() => window.scg.editor.held?.kind === 'bend'), JSON.stringify(s));
    await waitCamera(page); await page.waitForTimeout(500);
    const bp = await pinAt('bend'), b0 = await g(() => ({ ...window.scg.editor.shapingBends[0] }));
    camA = await cam();
    await t.start(bp); await t.drag(bp, { x: bp.x + 40, y: bp.y }, 12, 25); await t.end(); await page.waitForTimeout(400);
    const camB = await cam();
    ok(`${kind}: a picked-up pin drags, and the map stays put meanwhile`, await g((q) => { const n = window.scg.editor.shapingBends[0]; return n.x !== q.x || n.y !== q.y; }, b0) && Math.abs(camA.x - camB.x) < 0.01);
    const cash0 = s.cash;
    await press('#cfOk'); await page.waitForTimeout(700);
    let after = await state();
    ok(`${kind}: Build charges the price on the button and brings the tools back`, after.holes === 2 && cash0 - after.cash >= 0 && after.tool === 'pan' && await g(() => document.getElementById('tools').getClientRects().length > 0));

    // ---- painting
    await page.waitForTimeout(800); await waitCamera(page);
    await press('[data-tool="bunker"]');
    ok(`${kind}: painting is off until it is switched on`, !(await g(() => window.scg.editor.pen)));
    const c9 = await cam(), mid9 = { x: page.viewportSize().width / 2, y: 260 };
    await t.start(mid9); await t.drag(mid9, { x: mid9.x + 40, y: mid9.y + 20 }, 8, 20); await t.end(); await t.tap(mid9); await page.waitForTimeout(300);
    ok(`${kind}: with Paint off, a drag moves the map and nothing is painted`, (await state()).tiles === 0 && Math.abs((await cam()).x - c9.x) > 5);
    await press('[data-pen="1"]');
    await press('[data-brush="1"]');
    ok(`${kind}: all four brush sizes show`, await g(() => [...document.querySelectorAll('#brushbar [data-brush]')].filter((b) => b.getClientRects().length).length === 4));
    const spot = await g(() => { // open rough well inside the free part of the map
      const { renderer: r, game } = window.scg, w = game.world, b = document.getElementById('view').getBoundingClientRect();
      for (let y = r.insets.t + 90; y < r.ch - r.insets.b - 170; y += 12) for (let x = 60; x < r.cw - 130; x += 12) {
        const run = [0, 20, 40, 60].every((d) => { const q = r.toWorld(x + d, y + d * 0.2), i = Math.floor(q.y) * w.w + Math.floor(q.x); return w.terrain[i] === 0 && document.elementFromPoint(x + d + b.left, y + d * 0.2 + b.top)?.id === 'view'; });
        if (run) return { x: x + b.left, y: y + b.top };
      }
      return null;
    });
    ok(`${kind}: there is rough to paint on`, !!spot);
    if (spot) {
      const c0 = await cam();
      await t.start(spot); await t.drag(spot, { x: spot.x + 60, y: spot.y + 12 }, 10, 20);
      ok(`${kind}: a magnified view shows what the finger hides`, await g(() => !!window.scg.editor.overlay.loupe));
      ok(`${kind}: messages step aside while a finger is on the map`, await g(() => document.body.classList.contains('map-touched')));
      await t.end(); await page.waitForTimeout(500);
      ok(`${kind}: and come back when it lifts`, await g(() => !document.body.classList.contains('map-touched')));
      const c1 = await cam(); s = await state();
      ok(`${kind}: with Paint on, one finger paints and does not move the map`, s.tiles > 5 && Math.abs(c0.x - c1.x) < 0.01, JSON.stringify(s));
      ok(`${kind}: the tools stay out while there is unbuilt work`, await g(() => document.querySelector('[data-tool="water"]').getClientRects().length > 0));
      const one = s.tiles;
      const work = () => g(() => JSON.stringify((window.scg.editor.proposal?.tiles ?? []).map((e) => [e.i, e.after.t, e.after.tr]).sort((p, q) => p[0] - q[0])));
      const sand = await work();
      await press('[data-tool="water"]');
      await t.tap({ x: spot.x + 30, y: spot.y + 6 }); await page.waitForTimeout(300);
      const wet = await work();
      await press('#tools [data-undo]');
      ok(`${kind}: Undo takes back the last stroke only`, wet !== sand && (await work()) === sand);
      // two fingers: move, never paint
      const a = { x: spot.x, y: spot.y }, b = { x: spot.x + 80, y: spot.y + 30 };
      const c2 = await cam();
      await t.start(a, b); for (let k = 1; k <= 8; k++) { await t.move({ x: a.x + k * 5, y: a.y + k * 4 }, { x: b.x + k * 5, y: b.y + k * 4 }); await page.waitForTimeout(20); } await t.end(); await page.waitForTimeout(400);
      const c3 = await cam(); s = await state();
      ok(`${kind}: two fingers move the map and paint nothing`, Math.abs(c2.x - c3.x) > 5 && s.tiles === one, JSON.stringify(s));
      await t.start(a, b); await page.waitForTimeout(60); await t.end(); await page.waitForTimeout(400);
      ok(`${kind}: a two-finger tap changes nothing`, (await state()).tiles === one);
      const before = await state();
      await press('#cfOk'); await page.waitForTimeout(500);
      after = await state();
      ok(`${kind}: painting charges exactly the price shown`, before.cash - after.cash === before.cost && before.cost > 0, `${before.cash - after.cash} vs ${before.cost}`);
      ok(`${kind}: Build switches painting off again`, !(await g(() => window.scg.editor.pen)));
      const terr = await g(() => { let h = 0; for (const v of window.scg.game.world.terrain) h = (h * 31 + v) | 0; return h; });
      await press('#tools [data-undo]'); await press('#tools [data-redo]');
      ok(`${kind}: built work can be undone and redone too`, terr === await g(() => { let h = 0; for (const v of window.scg.game.world.terrain) h = (h * 31 + v) | 0; return h; }));
    }

    // ---- an existing hole: tap it with the hand, then drag its green
    await press('[data-tool="pan"]');
    await g(() => { const s = window.scg; s.editor.selectHole(2); s.editor.focusHole(); }); await page.waitForTimeout(700); await waitCamera(page);
    const on = await g(() => { const { renderer: r, game } = window.scg, h = game.hole(2), b = document.getElementById('view').getBoundingClientRect(); const p = r.toScreen(h.cup.x + 0.5, h.cup.y + 0.5); return { x: p.x + b.left, y: p.y + b.top }; });
    const framed = await g(() => { const { renderer: r, game } = window.scg, h = game.hole(2); return [h.tee, h.cup, ...(h.bends ?? []), h.bend].filter(Boolean).map((q) => r.toScreen(q.x + 0.5, q.y + 0.5)).every((p) => p.x > 24 && p.x < r.cw - 24 && p.y > r.insets.t && p.y < r.ch - r.insets.b); });
    ok(`${kind}: focusing a hole brings all of it on screen`, framed);
    const under = await g((q) => { const e = document.elementFromPoint(q.x, q.y); return e ? e.id || e.className || e.tagName : null; }, on);
    await t.tap(on); await page.waitForTimeout(700); await waitCamera(page); await page.waitForTimeout(500);
    ok(`${kind}: tapping a hole with the hand picks it up to shape`, (await state()).tool === 'bend', JSON.stringify({ on, under, ...(await state()) }));
    await t.tap(await pinAt('cup')); await page.waitForTimeout(400);
    ok(`${kind}: tapping a pin picks it up and changes nothing`, (await state()).tiles === 0 && await g(() => window.scg.editor.held?.kind === 'cup'));
    const pin = await pinAt('cup');
    const cupWas = await g(() => ({ ...window.scg.game.hole(2).cup }));
    const dx = pin.x > page.viewportSize().width / 2 ? -26 : 26;
    await t.start(pin); await t.drag(pin, { x: pin.x + dx, y: pin.y + 40 }, 12, 25); await t.end(); await page.waitForTimeout(500);
    s = await state();
    ok(`${kind}: the green of a standing hole can be dragged`, s.tiles > 5 && s.cost > 0, JSON.stringify({ ...s, said: await g(() => document.getElementById('toasts').innerText) }));
    ok(`${kind}: nothing moves until Build`, await g((c) => { const h = window.scg.game.hole(2).cup; return h.x === c.x && h.y === c.y; }, cupWas));
    await press('#cfOk'); await page.waitForTimeout(400);
    ok(`${kind}: Build moves it`, await g((c) => { const h = window.scg.game.hole(2).cup; return h.x !== c.x || h.y !== c.y; }, cupWas));
    // zooming out: as far as the whole property, and it stays there
    for (let i = 0; i < 10; i++) { await press('[data-zoom="out"]'); await waitCamera(page); }
    ok(`${kind}: zooming out shows the whole map`, await g(() => { const { renderer: r, game } = window.scg, w = game.world; return [[0, 0], [w.w, 0], [0, w.h], [w.w, w.h]].map(([x, y]) => r.toScreen(x, y)).every((p) => p.x > -2 && p.x < r.cw + 2 && p.y > -2 && p.y < r.ch + 2); }));
    await press('.tray-done'); await page.waitForTimeout(500);
    ok(`${kind}: Done closes the tools`, await g(() => window.scg.ui.tab === 'none'));
    ok(`${kind}: no page errors`, errors.length === 0, errors.join(' | '));
    await ctx.close();
  }
};
