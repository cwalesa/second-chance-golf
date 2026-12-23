// A new player follows the coach alone, with real taps on a phone and clicks on a desktop: open land, a par 3, a par 4 with a
// dogleg, a par 5 and its bunker, then the clubhouse and opening day. A reload partway keeps the place; Skip and Replay work.
module.exports = async ({ browser, base, freshCourse, touch, ok, coachText, waitCamera }) => {
  // E2E_KINDS picks parts to run (phone, narrow, desktop, skip), so they can go side by side on different ports
  for (const kind of (process.env.E2E_KINDS || 'phone,narrow,desktop').split(',').filter((k) => k !== 'skip')) {
    console.log(` ${kind}`);
    const { page, ctx, errors } = await freshCourse(browser, base, kind);
    const t = kind === 'desktop' ? null : await touch(page);
    const g = (fn, a) => page.evaluate(fn, a);
    const shot = async (n) => { if (process.env.E2E_SHOTS) { await page.waitForTimeout(500); await page.screenshot({ path: `${process.env.E2E_SHOTS}/${kind}-${n}.png` }); } };
    // a tap where a person would put it: only if nothing else is on top of the target there
    const tapAt = async (p) => { await page.waitForTimeout(450); if (t) await t.tap(p); else { await page.mouse.click(p.x, p.y); await page.waitForTimeout(300); } await waitCamera(page); };
    const tapOn = async (sel) => {
      for (let i = 0; i < 30; i++) {
        const p = await g((sel) => { for (const e of document.querySelectorAll(sel)) { if (!e.getClientRects().length || e.disabled) continue; const r = e.getBoundingClientRect(), x = r.x + r.width / 2, y = r.y + r.height / 2, top = document.elementFromPoint(x, y); if (top && (e === top || e.contains(top))) return { x, y }; } return null; }, sel);
        if (p) { await tapAt(p); return true; }
        await page.waitForTimeout(150);
      }
      return false;
    };
    const say = async (re) => { for (let i = 0; i < 40; i++) { const s = await coachText(page); if (re.test(s || '')) return s; await page.waitForTimeout(100); } return null; };
    const said = async (what, re) => { const s = await say(re); ok(`${kind}: ${what}`, !!s, s || (await coachText(page))); return !!s; };
    /** Tap the glowing spot (tee or green), which must be on open map, not under a panel. */
    const glow = async (what) => {
      await waitCamera(page);
      const p = await g(() => { const s = window.scg, h = s.editor.overlay.hint, at = h && (h.tee || h.cup || (h.marks && { x: h.marks[0].at.x - 0.5, y: h.marks[0].at.y - 0.5 })); if (!at) return null; const q = s.renderer.toScreen(at.x + 0.5, at.y + 0.5), b = document.getElementById('view').getBoundingClientRect(), x = q.x + b.left, y = q.y + b.top; return { x, y, open: document.elementFromPoint(x, y)?.id === 'view' }; });
      ok(`${kind}: the glowing ${what} is on open map`, !!p && p.open, JSON.stringify(p));
      if (p) await tapAt(p);
      return p;
    };
    const holes = () => g(() => import('/src/terrain.ts').then(({ holeBends }) => window.scg.game.world.holes.map((h) => ({ par: h.par, bent: holeBends(h).length > 0, open: h.open }))));

    await said('the coach starts by looking around the land', /yours to design/);
    ok(`${kind}: a new course is open land: no clubhouse, no holes`, await g(() => !window.scg.game.world.clubhouse && !window.scg.game.world.holes.length));
    ok(`${kind}: nothing offers to play a hole`, await g(() => !/play it yourself|play golf|swing/i.test(document.body.innerText) && !document.querySelector('#owner-hud, #golfBtn')));
    ok(`${kind}: Skip tutorial is offered`, await g(() => !!document.querySelector('#coach [data-coach="exit"]')));
    await shot('1-look');
    await tapOn('#coach .coach-next');

    // par 3
    await said('lesson one is a par 3', /par 3: a short hole/);
    await tapOn('#tools [data-tool="build"]');
    await said('it asks for the tee', /glowing spot for the tee/);
    await shot('2-tee');
    await glow('par 3 tee');
    await said('then the green', /glowing spot for the green/);
    await glow('par 3 green');
    await said('the preview shows a rating', /rates \d+ out of 100/);
    ok(`${kind}: the preview is a par 3`, (await g(() => window.scg.editor.par)) === 3);
    await shot('3-par3');
    const cash = await g(() => window.scg.game.cash);
    await tapOn('#cfOk');
    ok(`${kind}: the par 3 is built and paid for`, (await holes()).map((h) => h.par).join() === '3' && (await g(() => window.scg.game.cash)) < cash);

    // a reload keeps the player's place
    await said('lesson two is a par 4', /par 4: a drive/);
    await g(() => window.dispatchEvent(new Event('pagehide')));
    await page.reload(); await page.waitForTimeout(3000);
    await g(() => { const m = document.getElementById('modal'); if (m && !m.hidden) window.scg.ui.closeModal(); });
    await said('after a reload the coach carries on at the par 4', /par 4: a drive/);
    await tapOn('#tools [data-tool="build"]');
    await glow('par 4 tee');
    await say(/glowing spot for the green/);
    await glow('par 4 green');
    await said('the par 4 gets a dogleg', /dogleg beside Shape/);
    await shot('4-shape');
    ok(`${kind}: the dogleg button is ringed`, await g(() => !!document.querySelector('.coach-target')?.dataset.shape));
    await tapOn('#confirm .coach-target');
    await said('then fairway width', /wide is forgiving/);
    await tapOn('#confirm [data-width="wide"]');
    await shot('5-par4');
    await tapOn('#cfOk');
    ok(`${kind}: a bent par 4 is built`, await (async () => { const h = (await holes())[1]; return h && h.par === 4 && h.bent; })(), JSON.stringify(await holes()));

    // par 5 and its bunker
    await said('lesson three is a par 5', /par 5: a long hole/);
    await tapOn('#tools [data-tool="build"]');
    await glow('par 5 tee');
    await say(/glowing spot for the green/);
    await glow('par 5 green');
    await say(/rates \d+/);
    await page.waitForTimeout(300); await waitCamera(page);
    if (kind !== 'narrow') ok(`${kind}: both ends of the par 5 are in view`, await g(() => { const s = window.scg, r = s.renderer, h = s.editor.proposal.newHole, i = r.insets; return [h.tee, h.cup].every((q) => { const p = r.toScreen(q.x + 0.5, q.y + 0.5); return p.x > 0 && p.x < r.cw && p.y > i.t - 10 && p.y < r.ch - i.b + 10; }); }));
    await shot('6-par5');
    await tapOn('#cfOk');
    ok(`${kind}: the par 5 is built`, (await holes()).map((h) => h.par).join() === '3,4,5', JSON.stringify(await holes()));
    await said('hazards come next', /Bunker to add some sand/);
    await tapOn('#tools [data-tool="bunker"]');
    if (t) { await said('by touch, Paint has to be switched on', /Tap Paint/); await shot('7-paint'); await tapOn('#brushbar [data-pen="1"]'); }
    await said('then it asks for sand by the green', /in the glowing ring/);
    await glow('sand ring');
    await said('sand is drawn, not yet built', /Build to keep it/);
    await shot('8-sand');
    await tapOn('#cfOk');

    // the clubhouse, then opening day
    await said('the clubhouse comes after the holes', /Now your clubhouse/);
    ok(`${kind}: the suggested spot is good, and near the first tee`, await g(() => { const s = window.scg, c = s.editor.clubSpot, h = s.game.world.holes[0]; return !!c && !c.problem && Math.hypot(c.x + 3 - h.tee.x, c.y + 3 - h.tee.y) < 45; }));
    await waitCamera(page);
    await shot('9-club');
    await tapOn('#clubOk');
    ok(`${kind}: the clubhouse is built and no hole lost a tile to it or its road`, await g(() => { const w = window.scg.game.world; return !!w.clubhouse && w.holes.every((h) => window.scg.game.validate(h.id).ok); }));
    await said('the last step opens for business', /Your course is ready/);
    await shot('10-ready');
    await tapOn('#coach .coach-next');
    ok(`${kind}: the course is open with all three holes, and time runs`, await g(() => { const s = window.scg.game; return s.settings.open && s.businessRunning && s.openHoles.length === 3 && s.tutorial.done; }));
    await page.waitForTimeout(1500);
    await shot('11-open');

    // Replay: the lessons again, and the course comes back untouched
    await g(() => { window.scg.game.cheers = []; document.getElementById('goalpop')?.remove(); window.scg.ui.closeModal(); });
    const before = await g(() => ({ cash: window.scg.game.cash, holes: window.scg.game.world.holes.length, ground: window.scg.game.world.terrain.join('') }));
    await g(() => window.scg.tutorial.replay());
    await tapOn('#coach .coach-next');
    for (const par of [3, 4, 5]) {
      if (await say(/New hole\./)) await tapOn('#tools [data-tool="build"]');
      const s = await say(/tee/);
      if (/glowing/.test(s || '')) { await glow(`replay par ${par} tee`); await say(/green/); await glow(`replay par ${par} green`); } else await tapOn('#cfIdea');
      if (par === 4 && (await say(/dogleg|forgiving/)) && /dogleg/.test(await coachText(page))) await tapOn('#confirm .coach-target');
      await say(/\w+ Next/);
      await tapOn('#coach .coach-next');
    }
    await say(/Bunker/);
    await tapOn('#tools [data-tool="bunker"]');
    if (t) await tapOn('#brushbar [data-pen="1"]');
    await glow('replay sand');
    await tapOn('#coach .coach-next');
    await page.waitForTimeout(300);
    const after = await g(() => ({ done: window.scg.game.tutorial.done, holes: window.scg.game.world.holes.length, ground: window.scg.game.world.terrain.join(''), prop: !!window.scg.editor.proposal, running: window.scg.game.businessRunning }));
    ok(`${kind}: a replay teaches without changing the course, and time runs again`, after.done && !after.prop && after.running && after.holes === before.holes && after.ground === before.ground, JSON.stringify({ ...after, ground: after.ground === before.ground, text: await coachText(page) }));
    ok(`${kind}: no page errors`, errors.length === 0, errors[0]);
    await ctx.close();
  }

  if (process.env.E2E_KINDS && !process.env.E2E_KINDS.includes('skip')) return;
  console.log(' skipping');
  const { page, ctx, errors } = await freshCourse(browser, base, 'phone');
  const g = (fn, a) => page.evaluate(fn, a);
  await g(() => document.querySelector('#coach [data-coach="exit"]').click());
  await page.waitForTimeout(500);
  ok('skip: the coach leaves and the clock bar offers the clubhouse', await g(() => document.getElementById('coach').hidden && /Place clubhouse/.test(document.getElementById('tstate').innerText)), await g(() => document.getElementById('tstate').innerText));
  ok('skip: holes can be designed before the clubhouse', await g(async () => { const s = window.scg; s.ui.tab = 'build'; s.ui.refresh(true); s.editor.setTool('build'); s.editor.suggest(); const had = !!s.editor.proposal; s.editor.confirm(); return had && s.game.world.holes.length === 1; }));
  await g(() => { window.scg.ui.tab = 'none'; window.scg.ui.refresh(true); document.querySelector('#tstate button').click(); });
  await page.waitForTimeout(600);
  ok('skip: Place clubhouse suggests a spot', await g(() => !!window.scg.editor.clubSpot && !window.scg.editor.clubSpot.problem && !!document.getElementById('clubOk')));
  await g(() => document.getElementById('clubNo').click());
  ok('skip: and can be cancelled', await g(() => !window.scg.editor.placingClub));
  await g(() => { window.scg.ui.placeClubhouse(); window.scg.editor.confirmClub(); });
  await page.waitForTimeout(600);
  await g(() => document.querySelector('#tstate button').click());
  ok('skip: Open for business opens the finished hole too', await g(() => window.scg.game.businessRunning && window.scg.game.openHoles.length === 1), await g(() => JSON.stringify({ chip: document.getElementById('tstate').innerText, club: !!window.scg.game.world.clubhouse, hold: window.scg.game.timeHold, tool: window.scg.editor.tool, siting: window.scg.editor.siting, v: window.scg.game.world.holes.map((h) => [h.open, window.scg.game.validate(h.id).problems]) })));
  ok('skip: no page errors', errors.length === 0, errors[0]);
  await ctx.close();
};
