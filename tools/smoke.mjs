#!/usr/bin/env node
// Super Mario Classic · 运行时冒烟测试（Node 22+，零 npm 依赖）
// 用 Node 内置 WebSocket 连接无头 Chrome / Edge 的 CDP，真实加载 index.html 并验证核心玩法。
// 本地：node tools/smoke.mjs      CI：同上（Node 22）
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const htmlUrl = pathToFileURL(join(root, 'index.html')).href;

function findChrome() {
  const env = process.env.CHROME_BIN || process.env.CHROME_PATH;
  if (env && existsSync(env)) return env;
  const candidates = process.platform === 'win32'
    ? [
        join(process.env.PROGRAMFILES || '', 'Google/Chrome/Application/chrome.exe'),
        join(process.env['PROGRAMFILES(X86)'] || '', 'Google/Chrome/Application/chrome.exe'),
        join(process.env.LOCALAPPDATA || '', 'Google/Chrome/Application/chrome.exe'),
        join(process.env['PROGRAMFILES(X86)'] || '', 'Microsoft/Edge/Application/msedge.exe'),
        join(process.env.PROGRAMFILES || '', 'Microsoft/Edge/Application/msedge.exe'),
      ]
    : process.platform === 'darwin'
      ? ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/Applications/Chromium.app/Contents/MacOS/Chromium', '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge']
      : ['/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/microsoft-edge'];
  return candidates.find((p) => p && existsSync(p)) || null;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function launchChrome() {
  const bin = findChrome();
  if (!bin) throw new Error('找不到 Chrome / Edge，可通过 CHROME_BIN 指定浏览器路径');
  const profile = mkdtempSync(join(tmpdir(), 'mario-smoke-'));
  const args = [
    '--headless=new', '--disable-gpu', '--no-sandbox', '--disable-dev-shm-usage',
    '--remote-debugging-port=0', '--user-data-dir=' + profile, '--no-first-run',
    '--no-default-browser-check', '--disable-extensions', '--disable-background-networking',
    '--mute-audio', '--window-size=1280,800', 'about:blank',
  ];
  const proc = spawn(bin, args, { stdio: 'ignore' });
  let port = null;
  for (let i = 0; i < 200; i++) {
    const portFile = join(profile, 'DevToolsActivePort');
    if (existsSync(portFile)) {
      const lines = readFileSync(portFile, 'utf8').trim().split(/\r?\n/);
      if (lines[0] && lines[1]) { port = Number(lines[0]); break; }
    }
    if (proc.exitCode !== null) break;
    await sleep(50);
  }
  if (!port) { try { proc.kill(); } catch {} throw new Error('无头浏览器启动超时（未生成 DevToolsActivePort）'); }
  let target = null;
  for (let i = 0; i < 100; i++) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/json/new?about:blank`, { method: 'PUT' });
      if (res.ok) { target = await res.json(); break; }
    } catch {}
    await sleep(60);
  }
  if (!target || !target.webSocketDebuggerUrl) { try { proc.kill(); } catch {} throw new Error('无法创建 CDP 调试页面'); }
  return { bin, proc, profile, target };
}

function connectCdp(wsUrl) {
  return new Promise((resolveConn, rejectConn) => {
    const ws = new WebSocket(wsUrl);
    let seq = 0;
    const pending = new Map();
    const pageErrors = [];
    const consoleErrors = [];
    const send = (method, params = {}) => new Promise((resolveSend, rejectSend) => {
      const id = ++seq;
      pending.set(id, { resolveSend, rejectSend, method });
      ws.send(JSON.stringify({ id, method, params }));
    });
    ws.addEventListener('message', (ev) => {
      let msg;
      try { msg = JSON.parse(String(ev.data)); } catch { return; }
      if (msg.id && pending.has(msg.id)) {
        const { resolveSend, rejectSend, method } = pending.get(msg.id);
        pending.delete(msg.id);
        if (msg.error) rejectSend(new Error(`${method}: ${msg.error.message || JSON.stringify(msg.error)}`));
        else resolveSend(msg.result);
        return;
      }
      if (msg.method === 'Runtime.exceptionThrown') {
        const d = msg.params.exceptionDetails || {};
        const text = (d.exception && (d.exception.description || d.exception.value)) || d.text || 'exception';
        pageErrors.push(String(text).split('\n')[0]);
      } else if (msg.method === 'Runtime.consoleAPICalled' && msg.params.type === 'error') {
        consoleErrors.push((msg.params.args || []).map((a) => a.value ?? a.description ?? '').join(' '));
      }
    });
    ws.addEventListener('error', (e) => rejectConn(new Error('WebSocket 连接失败：' + (e.message || e.type))));
    ws.addEventListener('open', () => resolveConn({ ws, send, pageErrors, consoleErrors }));
  });
}

function pageSuite() {
  const d = window.__MARIO__.debug;
  d.auto(false);
  const fails = [];
  const data = {};
  const ok = (cond, msg) => { if (!cond) fails.push(msg); return !!cond; };
  const click = (sel) => { const el = document.querySelector(sel); if (el) el.click(); return !!el; };
  const finish = () => {
    d.setLevel(31); d.god(true); d.clearEnemies(); d.teleport(205 * 16, 180);
    for (let t = 0; t < 14 && d.state().overlay !== 'clear'; t++) d.tick(20, false);
    d.god(false);
  };
  try { localStorage.clear(); } catch (e) {}
  d.setSettings({ difficulty: 'normal', keys: null, touchSize: 64, muted: false, gpSwap: false, touchSwap: false, colorblind: false });
  d.showTitle();
  ok(!!document.getElementById('overlay'), '标题覆盖层存在');

  // 1) 基础启动与主循环
  d.start();
  d.tick(30, false);
  let s = d.state();
  ok(s.mode === 'play' && s.level === 0 && s.lives === 3, '开始普通难度 1-1（3 命）');
  data.start = { mode: s.mode, world: s.world, lives: s.lives };

  // 2) 下蹲：大马里奥缩小碰撞箱、蹲下不能跳、松开恢复
  d.setLevel(0);
  d.applyPower('fireflower');
  d.tick(2, false);
  const bigH = d.state().h;
  d.input({ down: true });
  d.tick(3, false);
  const duck = d.state();
  d.input({ jump: true });
  d.tick(2, false);
  const duckJump = d.state();
  d.input({ down: false, jump: false });
  d.tick(3, false);
  const stand = d.state();
  ok(bigH > 16 && duck.h === 16 && duck.ducking === true, `下蹲碰撞箱 16px（实际 h=${duck.h} ducking=${duck.ducking}）`);
  ok(Math.abs(duckJump.y - duck.y) < 1, '下蹲时不能起跳');
  ok(stand.h === bigH && !stand.ducking, '松开下蹲恢复大马里奥碰撞箱');
  data.crouch = { bigH, duckH: duck.h, standH: stand.h };

  // 3) 水管密室：进入、计时冻结、离开、同一根管只能进一次
  const p0 = d.pipes()[0];
  d.teleport(p0.x + 10, p0.top - d.state().h);
  d.tick(4, false);
  const t0 = d.state();
  d.input({ down: true });
  d.tick(30, false);
  const inB = d.state();
  const bInfo = d.bonus();
  d.tick(70, false);
  const t1 = d.state();
  d.input({ down: false });
  ok(inB.inBonusRoom === true, '水管密室：按住下进入');
  ok(inB.time === t1.time && inB.rtaFrames === t1.rtaFrames, '水管密室：关卡时间与速通计时冻结');
  d.teleport(34 * 16 + 10, 10 * 16 - d.state().h);
  d.tick(4, false);
  d.input({ down: true });
  d.tick(30, false);
  const back = d.state();
  d.input({ down: false });
  d.tick(60, false);
  ok(back.inBonusRoom === false && back.world === '1-1', '水管密室：出口水管返回原关卡');
  d.teleport(p0.x + 10, p0.top - d.state().h);
  d.tick(2, false);
  d.input({ down: true });
  d.tick(30, false);
  const again = d.state();
  d.input({ down: false });
  ok(again.inBonusRoom === false, '水管密室：同一根水管每关只探索一次');
  data.pipe = { pipes: d.pipes().length, coins: bInfo.coins, reenter: again.inBonusRoom };

  // 4) 水下按 ↓ 加速下沉
  d.setLevel(8);
  d.teleport(20 * 16, 70, 0, 0);
  d.tick(3, false);
  const w0 = d.state();
  d.input({ down: true });
  d.tick(25, false);
  const w1 = d.state();
  d.input({ down: false });
  ok(w0.theme === 'water' && w1.y > w0.y + 5 && w1.vy > 1.2, `水下下潜加速（dy=${(w1.y - w0.y).toFixed(1)} vy=${w1.vy.toFixed(2)}）`);

  // 5) 32 关真实差异：32 个不同 layoutHash + 每世界机关 + 城堡平台
  const hashes = new Set();
  const missing = [];
  for (let i = 0; i < 32; i++) {
    d.setLevel(i);
    const m = d.meta();
    const st = d.state();
    const w = st.world;
    const castle = w.endsWith('-4');
    hashes.add(st.layoutHash);
    if (w.startsWith('2-') && !castle && m.theme !== 'water' && !(m.winds > 0)) missing.push(w + ':wind');
    if (w.startsWith('4-') && !castle && !(m.springs > 0)) missing.push(w + ':spring');
    if (m.theme === 'ice' && !(m.springs > 0)) missing.push(w + ':ice-spring');
    if ((w.startsWith('7-') || w.startsWith('8-')) && !castle && !(m.firebars > 0 && m.cannons > 0)) missing.push(w + ':hazard');
    if (castle && !(m.platforms > 0)) missing.push(w + ':castle-platform');
  }
  ok(hashes.size === 32, `32 关 layoutHash 应互不相同（实际 ${hashes.size}）`);
  ok(missing.length === 0, '每世界机关缺失：' + missing.join(', '));
  d.showTitle(); d.setSettings({ difficulty: 'easy' }); d.start(); d.setLevel(0);
  const easyHaz = d.meta().firebars;
  d.showTitle(); d.setSettings({ difficulty: 'hard' }); d.start(); d.setLevel(0);
  const hardHaz = d.meta().firebars;
  ok(easyHaz === 0 && hardHaz >= 1, `困难场地火棒（easy=${easyHaz} hard=${hardHaz}）`);
  data.signature = { hashes: hashes.size, missing, easyHaz, hardHaz };

  // 6) 难度每局锁定：简单开局切困难，本局仍简单，不通关困难成就
  d.showTitle(); d.setSettings({ difficulty: 'easy' }); d.start();
  d.setSettings({ difficulty: 'hard' });
  const locked = d.state();
  ok(locked.runDifficulty === 'easy' && locked.runLocked === true, '中途切难度不影响当前局');
  finish();
  ok(!d.achvList().includes('hard'), '简单开局中途切困难不能解锁困难成就');
  data.diffLock = { run: locked.runDifficulty, hardAchv: d.achvList().includes('hard') };

  // 7) BOSS RUSH 全程计时、中场补给、最终最佳、失败保留模式
  try { localStorage.removeItem('super-mario-classic-bossrush'); localStorage.removeItem('super-mario-classic-run'); } catch (e) {}
  d.setSettings({ difficulty: 'normal' });
  d.showTitle(); d.startBossRush();
  d.applyPower('fireflower'); d.setForm('fire', 1, 0);
  d.tick(60, false);
  const rs0 = d.state();
  d.god(true);
  let rewardText = false, midLives = 0, midCharge = 0;
  const rushBaseLives = rs0.lives;
  for (let k = 0; k < 8; k++) {
    d.clearEnemies(); d.teleport(205 * 16, 180);
    for (let t = 0; t < 14 && d.state().overlay !== 'clear'; t++) d.tick(20, false);
    if (k === 0) rewardText = (document.getElementById('overlay').textContent || '').includes('中场补给');
    if (k < 7) {
      click('#overlay [data-action="next"]');
      if (k === 0) { const a = d.state(); midLives = a.lives - rushBaseLives; midCharge = a.atkLv > 1 || a.atkCharge > 0 ? 1 : 0; }
    }
  }
  d.god(false);
  const rsEnd = d.state();
  const rushBestRaw = JSON.parse(localStorage.getItem('super-mario-classic-bossrush') || 'null');
  const rushBest = rushBestRaw && rushBestRaw.normal ? rushBestRaw.normal : null;
  ok(rs0.bossRush === true && rs0.bossRushFrames >= 60, 'BOSS RUSH 启动并累加全程帧');
  ok(rewardText, 'BOSS RUSH 中场补给文案');
  ok(midLives >= 1 && midCharge >= 1, `BOSS RUSH 中场 +1 命 +1 充能（lives+${midLives}）`);
  ok(!!rushBest && rushBest.ms > 1000, `BOSS RUSH 最佳为全程用时（实际 ${rushBest && rushBest.ms}ms）`);
  ok(rsEnd.bossRushFrames >= 60, 'BOSS RUSH 8 场全程累计帧');
  ok(!!document.querySelector('#overlay [data-action="back-title"]'), 'BOSS RUSH 最终结算有返回标题');
  data.rush = { frames: rsEnd.bossRushFrames, ms: rushBest && rushBest.ms, midLives, midCharge, byDiff: rushBestRaw };

  d.startBossRush();
  for (let k = 0; k < 40 && d.state().overlay !== 'gameover'; k++) { d.hurt(); d.tick(150, false); }
  const go1 = d.state();
  const btn1 = document.querySelector('#overlay [data-action="retry-mode"]');
  ok(go1.overlay === 'gameover' && btn1 && btn1.dataset.mode === 'bossrush', 'BOSS RUSH 失败保留重新挑战按钮');
  if (btn1) btn1.click();
  const go1a = d.state();
  ok(go1a.bossRush === true && go1a.level === 3 && go1a.mode === 'play', '重新挑战 BOSS RUSH 保持模式');
  d.grantAchv('all_clear');
  d.startNgPlus();
  for (let k = 0; k < 3; k++) { d.hurt(); d.tick(150, false); }
  const btn2 = document.querySelector('#overlay [data-action="retry-mode"]');
  ok(btn2 && btn2.dataset.mode === 'ngplus', 'NG+ 失败保留重新挑战按钮');
  if (btn2) btn2.click();
  const go2a = d.state();
  ok(go2a.ngPlus === true && go2a.level === 0 && go2a.mode === 'play', '重新挑战 NG+ 保持模式');
  data.gameover = { bossRush: btn1 ? btn1.dataset.mode : null, ng: btn2 ? btn2.dataset.mode : null };

  // 8) 当前局自动存档：标题页恢复上局（含 Boss Rush 计时）
  try { localStorage.removeItem('super-mario-classic-run'); } catch (e) {}
  d.setSettings({ difficulty: 'normal' }); d.showTitle();
  d.start(); d.applyPower('fireflower'); d.setForm('fire', 3, 1);
  d.saveRun();
  ok(!!localStorage.getItem('super-mario-classic-run'), '当前局写入 localStorage');
  d.showTitle();
  ok(!!document.querySelector('#overlay [data-action="resume-run"]'), '标题页出现恢复上局按钮');
  click('#overlay [data-action="resume-run"]');
  const rr = d.state();
  ok(rr.power === 'fire' && rr.atkLv === 3 && rr.atkCharge === 1 && rr.runLocked === true && rr.overlay === null, '恢复上局：形态 / 等级 / 充能 / 难度锁');
  d.startBossRush(); d.tick(60, false); d.saveRun(); d.showTitle();
  click('#overlay [data-action="resume-run"]');
  const rrush = d.state();
  ok(rrush.bossRush === true && rrush.level === 3 && rrush.bossRushFrames >= 60, '恢复上局：BOSS RUSH 及全程计时保留');
  data.resume = { power: rr.power, lv: rr.atkLv, rushFrames: rrush.bossRushFrames };

  // 9) 分难度排行榜 + 独立 NG+ 榜 + NG+ Boss 血量
  d.showTitle(); d.setSettings({ difficulty: 'hard' }); d.start(); finish();
  const lbH = d.leaderboard();
  ok(lbH.some((e) => e.diff === 'hard'), '困难成绩写入 hard 榜');
  d.showTitle(); d.setSettings({ difficulty: 'easy' }); d.start(); finish();
  const lbE = d.leaderboard();
  ok(lbE.some((e) => e.diff === 'easy') && lbE.some((e) => e.diff === 'hard'), '简单与困难分榜保存');
  d.setSettings({ difficulty: 'normal' }); d.showTitle();
  d.setLevel(3);
  const bossNormalHp = d.meta().boss[0] && d.meta().boss[0].maxHp;
  d.showTitle(); d.startNgPlus();
  d.setLevel(3);
  const bossNgHp = d.meta().boss[0] && d.meta().boss[0].maxHp;
  ok(bossNgHp === bossNormalHp + 1, `NG+ Boss 血量 +1（普通 ${bossNormalHp} / NG+ ${bossNgHp}）`);
  finish();
  ok(d.ngBoard().some((e) => e.diff === 'normal'), 'NG+ 成绩写入独立 ng 榜（按当前难度）');
  ok(!d.leaderboard().some((e) => e.diff === 'ngplus'), 'NG+ 不污染普通榜');
  data.boards = { lb: d.leaderboard().map((e) => e.diff), ng: d.ngBoard().map((e) => e.diff), bossNormalHp, bossNgHp };

  // 10) 存档净化器与实际数据结构一致
  const sp = JSON.parse(d.sanitize('super-mario-classic-settings', JSON.stringify({ keys: { jump: ['KeyA', 'Escape'], left: ['Escape'] }, muted: true })) || 'null');
  ok(sp && sp.muted === true && sp.keys && sp.keys.jump && sp.keys.jump.length === 1 && sp.keys.jump[0] === 'KeyA' && !sp.keys.left, '净化：键位数组剔除固定 Esc，静音保留');
  const spg = JSON.parse(d.sanitize('super-mario-classic-progress', JSON.stringify({ unlocked: 99, cleared: ['1-1', 'bogus', '2-3'] })) || 'null');
  ok(spg && spg.unlocked === 31 && spg.cleared.join(',') === '1-1,2-3', '净化：进度白名单世界名');
  const sach = JSON.parse(d.sanitize('super-mario-classic-achv', JSON.stringify({ unlocked: ['w1', 'bogus'], stomps: 'x' })) || 'null');
  ok(sach && sach.unlocked.join(',') === 'w1' && sach.stomps === 0, '净化：成就对象结构');
  const stop = JSON.parse(d.sanitize('super-mario-classic-top', JSON.stringify([{ score: 100, diff: 'weird' }, { score: 200, diff: 'hard' }])) || 'null');
  ok(stop && stop[0].diff === 'normal' && stop[1].diff === 'hard', '净化：排行榜难度字段');
  const srun7 = JSON.parse(d.sanitize('super-mario-classic-run', JSON.stringify({ levelIndex: 7, power: 'fire', atkLv: 99, bossRush: true, bossRushFrames: 50, runDifficulty: 'zzz' })) || 'null');
  ok(srun7 && srun7.levelIndex === 7 && srun7.atkLv === 9 && srun7.bossRush === true && srun7.bossRushFrames === 50 && srun7.runDifficulty === 'normal', '净化：当前局（Boss Rush）');
  const srun5 = JSON.parse(d.sanitize('super-mario-classic-run', JSON.stringify({ levelIndex: 5, ngPlus: true, runDifficulty: 'hard' })) || 'null');
  ok(srun5 && srun5.ngPlus === true && srun5.bossRush === false && srun5.runDifficulty === 'hard', '净化：当前局（NG+）');
  const sprac = JSON.parse(d.sanitize('super-mario-classic-practice', JSON.stringify({ '1': { ms: 5000, date: 'old' }, '2|hard': { ms: 1234, date: 'new' }, '3|weird': { ms: 1 }, 'x|normal': { ms: 2 } })) || 'null');
  ok(sprac && sprac['1|normal'] && sprac['1|normal'].ms === 5000 && sprac['2|hard'] && sprac['2|hard'].ms === 1234 && !sprac['3|weird'] && !sprac['1'], '净化：单练记录迁移旧键并保留 世界|难度 键');
  data.sanitize = { progress: spg, run7: srun7 };

  // 11) 失焦自动暂停、Esc 恢复
  try { localStorage.removeItem('super-mario-classic-run'); } catch (e) {}
  d.setSettings({ difficulty: 'normal' }); d.showTitle(); d.start();
  window.dispatchEvent(new Event('blur'));
  const blurred = d.state();
  window.dispatchEvent(new KeyboardEvent('keydown', { code: 'Escape', bubbles: true, cancelable: true }));
  const resumed = d.state();
  ok(blurred.paused === true && blurred.overlay === 'pause', '窗口失焦自动暂停');
  ok(!resumed.paused && !resumed.overlay, 'Esc 恢复（固定键，不可改）');
  data.blur = { paused: blurred.paused, resumed: !resumed.paused };

  // 12) 手柄：菜单焦点导航、A 确认、Start 暂停、B 返回、A/B 互换
  const pad = { connected: true, id: 'mock-pad', buttons: Array.from({ length: 17 }, () => ({ pressed: false })), axes: [0, 0] };
  let padOk = false;
  try { Object.defineProperty(navigator, 'getGamepads', { value: () => [pad], configurable: true }); padOk = true; } catch (e) {}
  if (padOk) {
    localStorage.removeItem('super-mario-classic-run');
    d.showTitle(); d.pollPad();
    const press = (i, v) => { pad.buttons[i].pressed = v; d.pollPad(); };
    press(13, true); press(13, false);
    const f1 = document.querySelector('#overlay .focus');
    ok(!!f1, '手柄方向键在标题页建立焦点');
    press(0, true); press(0, false);
    const started = d.state();
    ok(started.mode === 'play' && !started.overlay, '手柄 A 确认开始游戏');
    press(9, true); press(9, false);
    const pausedByStart = d.state();
    press(1, true); press(1, false);
    const resumedByB = d.state();
    ok(pausedByStart.paused && !resumedByB.paused && !resumedByB.overlay, '手柄 Start 暂停 / B 返回');
    d.setLevel(0); d.god(true); d.tick(10, false);
    d.setSettings({ gpSwap: true });
    const y0 = d.state().y;
    press(1, true); d.tick(4, false); press(1, false); d.tick(4, false);
    const ySwap = d.state().y;
    d.tick(60, false);
    d.setSettings({ gpSwap: false });
    const y1 = d.state().y;
    press(0, true); d.tick(4, false); press(0, false); d.tick(4, false);
    const yDef = d.state().y;
    d.tick(60, false); d.god(false);
    ok(ySwap < y0 - 5 && yDef < y1 - 5, `手柄 A/B 互换（B跳 ${y0.toFixed(0)}→${ySwap.toFixed(0)} / A跳 ${y1.toFixed(0)}→${yDef.toFixed(0)}）`);
    data.gamepad = { focus: f1 ? f1.textContent.trim().slice(0, 24) : null, started: started.mode };
  } else data.gamepad = { skipped: true };

  // 13) 第五轮复审修复抽查
  if (padOk) {
    try { localStorage.removeItem('super-mario-classic-run'); } catch (e) {}
    d.setSettings({ difficulty: 'normal', touchUi: 'auto', colorblind: false, bgm: true, keys: null, gpSwap: false });
    d.showTitle(); d.start(); d.setLevel(0);
    const p0 = d.pipes()[0];
    d.teleport(p0.x + 10, p0.top - d.state().h); d.tick(3, false);
    d.input({ down: true }); d.tick(30, false); d.input({ down: false });
    const bi = d.bonusInfo(), bin = d.state().inBonusRoom;
    ok(bin && bi.c === 5 && bi.m === 0, '水管密室受控奖励（5 金币 / 无 M）');
    d.exitBonus();
    const tr = d.enemies().filter((e) => e.trial);
    ok(tr.length === 1, '非城堡关技能试炼目标存在');
    d.applyPower('fireflower'); d.setForm('fire', 8, 1); d.applyPower('iceflower');
    ok(d.state().formCharge.ice === 1 && d.state().formLv.ice === 1, '跨形态追赶只补 1 格充能');
    d.showTitle(); d.start(); d.setLevel(0); d.tick(3, false);
    d.setBgmStep(42);
    window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyP', bubbles: true, cancelable: true }));
    window.dispatchEvent(new KeyboardEvent('keydown', { code: 'Escape', bubbles: true, cancelable: true }));
    const bg = d.bgmState();
    ok(!d.state().paused && bg.on && bg.step === 42, '暂停恢复后 BGM 续播当前步');
    d.showTitle();
    const pracBtn = click('#overlay [data-action="open-practice"]');
    const pBtns = document.querySelectorAll('#overlay [data-action="practice-boss"]').length;
    const w1 = document.querySelector('#overlay [data-action="practice-boss"][data-world="1"]'); if (w1) w1.click();
    const pr = d.practiceState();
    ok(pracBtn && pBtns === 8 && pr.active && pr.world === 1, 'Boss 单练入口与 8 世界直选');
    d.returnToTitle();
    d.setSettings({ touchUi: 'on' }); const touchOn = document.body.classList.contains('touch-ui');
    d.setSettings({ touchUi: 'off' }); const touchOff = document.body.classList.contains('touch-ui');
    d.setSettings({ touchUi: 'auto' });
    ok(touchOn && !touchOff, '触屏按键显示开关生效');
    const spKeys = JSON.parse(d.sanitize('super-mario-classic-settings', JSON.stringify({ difficulty: '__proto__', keys: { jump: ['KeyA', 'KeyA', 'Escape', 'NumpadEnter', 'KeyB'], left: ['KeyA'] } })) || 'null');
    ok(spKeys && !Object.prototype.hasOwnProperty.call(spKeys, 'difficulty') && spKeys.keys.left.join(',') === 'KeyA' && spKeys.keys.jump.join(',') === 'KeyB', '键位净化：固定键 / 重复键 / 跨动作冲突剔除 / 非法难度丢弃');
    d.showTitle();
    const lbCount = click('#overlay [data-action="open-leaderboard"]') ? document.querySelectorAll('#overlay .lb-title').length : 0;
    ok(lbCount >= 6, '完整排行榜含六榜+BOSS RUSH 分难度最佳+32 关速通');
    const lbText = document.querySelector('#overlay') ? document.querySelector('#overlay').textContent : '';
    ok(/BOSS RUSH/.test(lbText) && /单关速通/.test(lbText) && !!document.querySelector('#overlay [data-action="clear-boards"]') && !!document.querySelector('#overlay [data-action="clear-speedrun"]'), '完整排行榜入口与清空按钮齐全');
    data.v5 = { trial: tr.length, touchOn, touchOff, lbCount, practice: pr.world };
    // 14) 第六轮 14 项改造抽查
    const v6 = {};
    try {
      d.returnToTitle(); d.setSettings({ difficulty: 'easy', touchUi: 'auto', colorblind: false, keys: null, bgm: false, sfx: false });
      d.startBossPractice(1); const hpE = d.meta().boss[0].maxHp;
      d.showTitle(); d.setSettings({ difficulty: 'hard' }); d.startBossPractice(1);
      const hpH = d.meta().boss[0].maxHp; d.showTitle(); d.setSettings({ difficulty: 'normal' }); d.startBossPractice(1);
      const hpN = d.meta().boss[0].maxHp; d.showTitle();
      ok(hpE < hpN && hpN < hpH, `Boss 血量随难度变化（简单 ${hpE} < 普通 ${hpN} < 困难 ${hpH}）`);
      v6.bossHp = [hpE, hpN, hpH];

      // 试炼：1-1 技能击杀记录，1-2 踩死不算；24 关各 1 个
      d.resetTrials(); d.start(); d.god(true); d.setLevel(0);
      let et = d.enemies(); let ti = et.findIndex((e) => e.trial);
      const sc0 = d.state().score;
      ok(ti >= 0 && d.hitEnemy(ti, 99, 'fire') && d.trials().includes('1-1') && d.state().score - sc0 >= 500, '技能试炼：技能击杀 +500 并记录');
      d.setLevel(1); et = d.enemies(); ti = et.findIndex((e) => e.trial);
      d.killEnemy(ti, 'stomp');
      ok(!d.trials().includes('1-2'), '技能试炼：踩死不计完成');
      let trialOk = 0; let trialBad = 0;
      for (let i = 0; i < 32; i++) { d.setLevel(i); const lv = d.level(i); const ts = d.enemies().filter((e) => e.trial); if (lv.world.endsWith('-4')) { if (ts.length) trialBad++; } else if (ts.length === 1) trialOk++; else trialBad++; }
      ok(trialOk === 24 && trialBad === 0, `技能试炼覆盖 24/24 非城堡关（实际 ${trialOk}，异常 ${trialBad}）`);
      v6.trials = trialOk;

      // NG+：3 名精英 + 安全平台
      d.grantAchv('all_clear'); d.startNgPlus(); d.god(true); d.setLevel(0); d.tick(2, false);
      const ngEl = d.enemies().filter((e) => e.elite).length; const ngPl = d.platforms().length;
      ok(ngEl === 3 && ngPl >= 1, `NG+ 1-1 有 3 名精英与安全移动平台（精英 ${ngEl} / 平台 ${ngPl}）`);
      v6.ng = { elites: ngEl, plats: ngPl };

      // 快照校验
      d.showTitle(); d.start(); d.setLevel(0);
      const snap = d.snapMake(); const badSnap = JSON.parse(JSON.stringify(snap)); badSnap.levelIndex = 5;
      ok(d.snapValidate(snap, 0) && !d.snapValidate(snap, 1) && !d.snapValidate(badSnap, 0), '快照校验：绑定关卡编号，跨关/错关拒绝');

      // Boss 二阶段新招表 & 单练命数
      d.showTitle(); d.setSettings({ difficulty: 'hard' }); d.startBossPractice(1);
      const prs = d.practiceState(); const bi2 = d.bossInfo();
      ok(prs.lives === 2 && bi2.p2.length === 8 && bi2.moves.length === 8, 'Boss 单练沿用困难 2 命 + 8 个二阶段新招表');
      v6.practiceLives = prs.lives;

      // 覆盖层：档案/制作名单/完整排行榜/色弱无滤镜/单层滚动/弹窗隐藏触控
      d.showTitle();
      ok(click('#overlay [data-action="open-archive"]') && d.overlayKind() === 'archive' && document.querySelectorAll('#overlay .archive-cell').length === 32, '冒险档案 32 关明细');
      ok(click('#overlay [data-action="open-credits"]') && d.overlayKind() === 'credits' && document.querySelector('#overlay').textContent.includes('pixelfx'), '制作名单覆盖层');
      d.showTitle(); click('#overlay [data-action="open-practice"]');
      ok(document.querySelectorAll('#overlay .practice-info > div').length === 8, 'Boss 单练显示 8 位 Boss 招式表');
      d.showTitle(); d.setSettings({ touchUi: 'on', colorblind: true }); d.overlay('settings');
      const modalCls = document.body.classList.contains('ui-modal'); const modalDisp = getComputedStyle(document.getElementById('touch')).display;
      const spOv = getComputedStyle(document.querySelector('#overlay .set-panel')).overflowY;
      d.start(); d.tick(2, false);
      const playDisp = getComputedStyle(document.getElementById('touch')).display;
      ok(modalCls && modalDisp === 'none' && playDisp !== 'none', '弹窗时隐藏触控键、开局恢复');
      ok(getComputedStyle(document.getElementById('game')).filter === 'none' && spOv !== 'auto', '色弱不使用整屏滤镜 / 面板不嵌套滚动');
      d.setSettings({ touchUi: 'auto', colorblind: false });
      v6.extra = { lb: lbCount, archive: 32, modalDisp, playDisp };
    } catch (e) { ok(false, '第六轮抽查异常：' + (e && e.message ? e.message : String(e))); }
    data.v6 = v6;
  }

  // 15) 第八轮 8 项修复抽查：模式隔离 / 竞技场封口 / 试炼掉坑重生 / 结算文案
  const v8 = {};
  try {
    const bestPre = localStorage.getItem('super-mario-classic-best');
    d.setSettings({ difficulty: 'normal', bgm: false, sfx: false, colorblind: false, keys: null });
    d.showTitle(); d.resetAchv(); d.resetProfile(); d.startBossPractice(1);
    d.bossHp(1); const pKill = d.hitEnemy(0, 1, 'skill'); d.teleport(205 * 16, 180);
    for (let k = 0; k < 40 && d.state().overlay !== 'clear'; k++) d.tick(10, false);
    const prClear = d.state();
    ok(pKill && prClear.overlay === 'clear' && d.achvList().length === 0 && localStorage.getItem('super-mario-classic-best') === bestPre && d.profile().deaths === 0 && prClear.score === 10400, '单练击杀 Boss 不解锁成就 / 不写最高分 / 无跳关时间奖励');
    v8.practice = { ach: d.achvList().length, score: prClear.score, best: localStorage.getItem('super-mario-classic-best') };

    d.showTitle(); d.resetAchv(); d.grantAchv('w1'); d.resetProfile(); d.resetProgress();
    d.startBossRush(); d.god(true);
    let rush1 = null; let rush3 = null;
    for (let r = 0; r < 3; r++) {
      d.bossHp(1); d.hitEnemy(0, 1, 'skill'); d.teleport(205 * 16, 180);
      for (let k = 0; k < 40 && d.state().overlay !== 'clear'; k++) d.tick(10, false);
      if (r === 0) rush1 = { ach: d.achvList().slice(), best: localStorage.getItem('super-mario-classic-best'), score: d.state().score, overlay: d.state().overlay, bonus: /剩余时间奖励[^0-9]*0/.test((document.getElementById('overlay') || {}).textContent || '') };
      if (r === 2) rush3 = { ach: d.achvList().slice(), lv: d.state().atkLv, best: localStorage.getItem('super-mario-classic-best') };
      if (r < 2) d.nextLevel();
    }
    ok(rush1 && rush1.overlay === 'clear' && rush1.ach.join(',') === 'w1' && rush1.best === bestPre && rush1.score < 15000 && rush1.bonus, 'Boss Rush 单场不写最高分 / 无跳关时间奖励 / 不漏成就');
    ok(rush3 && rush3.ach.join(',') === 'w1' && rush3.lv === 6 && rush3.best === bestPre, 'Boss Rush 三场升级仍只保留连战成就口径');
    d.showTitle(); d.resetProfile(); d.startBossRush(); d.god(false);
    let rg = 0; while (d.state().overlay !== 'gameover' && rg < 80) { d.hurt(); d.tick(140, false); rg++; }
    ok(d.state().overlay === 'gameover' && d.profile().deaths === 0, 'Boss Rush 阵亡不计入主线累计阵亡');
    d.god(false);
    v8.rush = { first: rush1, third: rush3, deaths: d.profile().deaths };

    d.showTitle(); d.grantAchv('w1'); d.startBossRush(); d.teleport(184 * 16, 180); d.tick(3, false);
    const aR = d.state(); const aB = d.meta().boss[0];
    d.showTitle(); d.startBossPractice(1); d.teleport(184 * 16, 180); d.tick(3, false);
    const aP = d.state(); const aPB = d.meta().boss[0];
    ok(aR.x === 186 * 16 && aR.cam === 186 * 16 - 12 && aB.active === true && aP.x === 186 * 16 && aP.cam === 186 * 16 - 12 && aPB.active === true, 'Boss Rush / 单练竞技场左边界封口（Boss 不脱战）');
    v8.arena = { xR: aR.x, camR: aR.cam, xP: aP.x, camP: aP.cam };

    d.showTitle(); d.resetTrials(); d.start(); d.god(true); d.setLevel(0); d.tick(2, false);
    const tt0 = d.trialState(); const te = tt0.enemies.find((x) => x.type === 'flykoopa');
    let dropOk = false; let dropInfo = null;
    if (te) {
      d.setEnemy(te.idx, { state: 'shell', y: 320, vy: 2, vx: 0, active: true, trial: true, dead: false });
      d.tick(4, false);
      const mid = d.trialState();
      d.tick(100, false);
      const end = d.trialState();
      const re = end.enemies.find((x) => x.type === 'flykoopa' && !x.dead);
      dropOk = mid.respawns.length === 1 && mid.enemies.length === 0 && !!re;
      dropInfo = { midRespawns: mid.respawns.length, midEnemies: mid.enemies.length, respawn: !!re };
    }
    ok(dropOk, '试炼目标壳掉坑判死并 90 帧后重生');
    v8.trialDrop = dropInfo;
    d.god(false);

    d.showTitle(); d.resetProfile(); d.start(); d.god(true); d.setLevel(31); d.clearEnemies(); d.teleport(205 * 16, 180);
    for (let k = 0; k < 40 && d.state().overlay !== 'clear'; k++) d.tick(10, false);
    const finTxt = (document.getElementById('overlay') || {}).textContent || '';
    ok(d.state().overlay === 'clear' && finTxt.includes('完整通关（8-4） / 累计阵亡') && !finTxt.includes('累计通关 / 阵亡'), '终章结算文案同步完整通关口径');
    d.god(false);
    v8.label = { clear: d.state().overlay };
  } catch (e) { ok(false, '第八轮抽查异常：' + (e && e.message ? e.message : String(e))); }
  data.v8 = v8;

  // 16) 第九轮 8 项修复抽查：单练暂停 / 回标题 / 形态保留 / 试炼快照 / 分难度 NG+ 榜 / 锁定按钮
  const v9 = {};
  try {
    const ovText = () => ((document.getElementById('overlay') || {}).textContent || '').replace(/\s+/g, ' ').trim();
    const die = (n) => { for (let k = 0; k < (n || 6) && d.state().overlay !== 'gameover'; k++) { d.setTime(0.01); d.tick(160, false); } };
    d.setSettings({ difficulty: 'normal', bgm: false, sfx: false, colorblind: false, keys: null });
    d.showTitle(); d.resetAchv(); d.resetProfile(); d.resetTrials(); d.setSpeedrun('1-4', 5000);
    d.startBossPractice(1); d.tick(2, false); d.pause(true);
    const pText = ovText();
    ok(pText.includes('PAUSED · BOSS PRACTICE · 1-4') && !pText.includes('00:05.00') && !!document.querySelector('#overlay [data-action="retry-mode"][data-mode="practice"]') && !!document.querySelector('#overlay [data-action="pause-quit"]') && !document.querySelector('#overlay [data-action="restart"]'), '单练暂停显示专属标题/最佳，不串主线速通，提供单练重开与返回标题');
    click('#overlay [data-action="retry-mode"][data-mode="practice"]'); d.tick(2, false);
    const prAfter = d.state();
    ok(d.practiceState().active === true && prAfter.overlay === null && prAfter.world === '1-4' && prAfter.power === 'fire' && prAfter.atkLv === 5 && prAfter.x >= 2975, '单练暂停重开仍留在单练并回到竞技场入口');
    v9.practicePause = { active: d.practiceState().active, world: prAfter.world, lv: prAfter.atkLv };

    d.showTitle(); d.startBossRush(); d.tick(1, false); d.setForm('fire', 1, 0); d.setTime(0.01); d.tick(140, false);
    const rd = d.state();
    ok(rd.power === 'small' && rd.atkLv === 1 && rd.lives === 2 && rd.overlay === null, 'Boss Rush Lv.1 阵亡只退回小马里奥，不免费补回 Lv.5');
    d.showTitle(); d.startBossRush(); d.power('big'); d.nextLevel(); d.tick(1, false);
    ok(d.state().world === '2-4' && d.state().power === 'big' && d.state().atkLv === 1, 'Boss Rush 下一场保留无形态（大马里奥不再补 Lv.5）');
    v9.form = { rushDeath: rd.power, nextBig: d.state().power };

    d.showTitle(); d.resetTrials(); d.start(); d.god(true); d.setLevel(0); d.tick(2, false);
    const tt = d.trialState(); const te = tt.enemies.find((x) => x.type === 'flykoopa');
    let snapOk = false;
    if (te) {
      d.setEnemy(te.idx, { state: 'shell', y: 320, vy: 2, vx: 0, active: true, trial: true, dead: false }); d.tick(4, false);
      d.saveRun(); const sr = d.savedRun(); const so = JSON.parse(sr.snap);
      const hasQueue = Array.isArray(so.trialRespawns) && so.trialRespawns.length === 1;
      d.showTitle(); d.restoreSavedRun(); d.tick(100, false);
      const after = d.trialState();
      snapOk = hasQueue && after.respawns.length === 0 && after.enemies.some((x) => !x.dead);
      if (snapOk) { d.hitEnemy(after.enemies.find((x) => !x.dead).idx, 99, 'skill'); d.tick(2, false); snapOk = d.trials().includes('1-1'); }
    }
    ok(snapOk, '试炼目标重生队列进快照，恢复后按时重生且可用技能完成');
    v9.trialSnap = snapOk;
    d.god(false);

    d.showTitle(); d.resetAchv(); d.resetProfile(); d.start(); d.god(true); d.setLevel(31); d.clearEnemies(); d.teleport(205 * 16, 200);
    for (let k = 0; k < 40 && d.state().overlay !== 'clear'; k++) d.tick(10, false);
    const best0 = localStorage.getItem('super-mario-classic-best');
    d.showTitle(); d.grantAchv('w1'); d.startBossRush(); d.god(true);
    for (let r = 0; r < 8; r++) { d.bossHp(1); d.hitEnemy(0, 1, 'skill'); d.teleport(205 * 16, 200); for (let k = 0; k < 40 && d.state().overlay !== 'clear'; k++) d.tick(10, false); if (r < 7) d.nextLevel(); }
    const rt = ovText();
    ok(best0 && d.state().score === 86100 && !rt.includes('最高分') && rt.includes('总分086100') && rt.includes('BOSS RUSH 完成'), 'Boss Rush 终章不再显示主线最高分，总分与连战口径一致');
    d.showTitle(); d.startBossRush(); d.god(false); die(6);
    ok(d.state().overlay === 'gameover' && !ovText().includes('最高分') && ovText().includes('连战最佳全程'), 'Boss Rush 失败面板显示连战最佳用时，不串主线最高分');
    d.showTitle(); d.grantAchv('all_clear'); d.setSettings({ difficulty: 'easy', bgm: false, sfx: false }); d.startNgPlus(); d.god(true); d.setLevel(31); d.clearEnemies(); d.teleport(205 * 16, 200);
    for (let k = 0; k < 40 && d.state().overlay !== 'clear'; k++) d.tick(10, false);
    const ngTxt = ovText(); const ngB = d.ngBoard();
    ok(d.state().overlay === 'clear' && ngTxt.includes('二周目 NG+ 排行榜 · 简单') && !ngTxt.includes('最高分') && ngB.some((e) => e.diff === 'easy') && ngB.every((e) => ['easy', 'normal', 'hard'].includes(e.diff)), 'NG+ 结算按简单难度榜单展示并记录难度');
    v9.ng = { diffs: ngB.map((e) => e.diff) };

    d.showTitle(); d.setSettings({ difficulty: 'normal' }); d.resetAchv(); d.showTitle();
    const lockBtn = document.querySelector('#overlay [data-action="boss-rush"]');
    ok(!!lockBtn && lockBtn.classList.contains('locked') && lockBtn.getAttribute('aria-disabled') === 'true' && /未解锁/.test(lockBtn.textContent || ''), '未通关 1-4 时 BOSS RUSH 按钮呈锁定态');
    d.grantAchv('w1'); d.showTitle();
    const openBtn = document.querySelector('#overlay [data-action="boss-rush"]');
    ok(!!openBtn && !openBtn.classList.contains('locked') && openBtn.getAttribute('aria-disabled') === 'false', '通关 1-4 后 BOSS RUSH 按钮解锁');

    const oldConfirm = window.confirm; window.confirm = () => true;
    d.god(false); d.showTitle(); d.start(); d.tick(2, false); d.pause(true);
    click('#overlay [data-action="pause-quit"]'); d.tick(1, false);
    window.confirm = oldConfirm;
    const sq = d.savedRun();
    ok(d.state().mode === 'title' && d.state().overlay === 'title' && !!sq && sq.levelIndex === 0 && sq.bossRush === false, '暂停返回标题保留当前局自动存档');
    v9.quit = { saved: !!sq };
  } catch (e) { ok(false, '第九轮抽查异常：' + (e && e.message ? e.message : String(e))); }
  data.v9 = v9;

  // 17) 第十轮 8 项修复抽查
  const v10 = {};
  try {
    const txt10 = () => ((document.getElementById('overlay') || {}).textContent || '').replace(/\s+/g, ' ').trim();
    const tick10 = (cond, max, n) => { for (let k = 0; k < max && !cond(); k++) d.tick(n || 1, false); };
    const fresh10 = (diff) => { d.god(false); d.setSettings({ difficulty: diff || 'normal', bgm: false, sfx: false, colorblind: false, keys: null, gpSwap: false }); d.showTitle(); d.resetAchv(); d.resetProfile(); d.resetTrials(); };
    const clearFirst = () => { d.clearEnemies(); d.teleport(195 * 16, 190); d.input({ right: true, run: true }); tick10(() => d.state().overlay === 'clear', 120, 5); d.input({ right: false, run: false }); };
    const oldConfirm10 = window.confirm;

    // 17.1 NG+ 不写主线最高分
    fresh10('normal'); try { d.resetBest(); localStorage.removeItem('super-mario-classic-best'); } catch (e) {}
    d.start(); d.god(true); d.setLevel(31); d.setTime(1); d.clearEnemies(); d.teleport(205 * 16, 200);
    tick10(() => d.state().overlay === 'clear', 60, 10);
    const normalBest = localStorage.getItem('super-mario-classic-best');
    d.showTitle(); d.grantAchv('all_clear'); d.startNgPlus(); d.god(true); d.setLevel(31); d.setTime(400); d.clearEnemies(); d.teleport(205 * 16, 200);
    tick10(() => d.state().overlay === 'clear', 60, 10);
    ok(!!normalBest && Number(normalBest) < 15000 && localStorage.getItem('super-mario-classic-best') === normalBest, `NG+ 过关不写主线最高分（普通 ${normalBest} / NG+ 后 ${localStorage.getItem('super-mario-classic-best')}）`);
    d.showTitle(); d.startNgPlus(); d.god(false);
    for (let k = 0; k < 6 && d.state().overlay !== 'gameover'; k++) { d.setTime(0.01); d.tick(160, false); }
    ok(d.state().overlay === 'gameover' && localStorage.getItem('super-mario-classic-best') === normalBest, 'NG+ 阵亡 / 结束不写主线最高分');
    v10.ngBest = { normalBest, after: localStorage.getItem('super-mario-classic-best') };

    // 17.2 速通 / 无伤资格：仅普通主线且未用开发者
    fresh10('normal'); d.resetSpeedrun(); d.start(); d.god(true); clearFirst();
    const spN = d.speedrun()['1-1'];
    ok(!!spN && spN.diff === 'normal' && d.achvList().includes('speedrun') && d.achvList().includes('no_damage'), '普通主线有效通关写 1-1 速通并授予无伤');
    fresh10('easy'); d.resetSpeedrun(); d.setSpeedrun('1-1', 5000); d.start(); d.god(true); clearFirst();
    const txtEasy = txt10();
    ok(d.speedrun()['1-1'] && d.speedrun()['1-1'].ms === 5000 && !d.achvList().includes('speedrun') && !txtEasy.includes('最佳用时'), '简单难度不写速通 / 不显示最佳用时行');
    fresh10('hard'); d.resetSpeedrun(); d.start(); d.god(true); clearFirst();
    ok(!d.speedrun()['1-1'], '困难难度不写单关速通');
    fresh10('normal'); d.resetSpeedrun(); d.resetAchv(); d.start(); d.god(true); d.setLevel(0);
    d.devToggle('infTime'); d.setDev(false); d.god(true); clearFirst();
    const devS = d.state(); const devA = d.achvList();
    ok(devS.devUsed === true && devS.speedrunValid === false && !d.speedrun()['1-1'] && !devA.includes('speedrun') && !devA.includes('no_damage'), '开发者作弊后本局速通 / 无伤资格作废');
    const oldSp = d.sanitize('super-mario-classic-speedrun', JSON.stringify({ '1-1': { ms: 1234, date: 'old' } }));
    ok(oldSp === '{}' || Object.keys(JSON.parse(oldSp || '{}')).length === 0, '旧版无难度标记速通记录作废');
    fresh10('normal'); d.start(); d.tick(2, false); d.devToggle('infFire'); d.setDev(false); d.god(true); d.saveRun();
    const srDev = d.savedRun();
    d.showTitle(); d.restoreSavedRun();
    ok(srDev && srDev.devUsed === true && d.state().devUsed === true && d.state().speedrunValid === false, 'devUsed 随当前局存档保存 / 恢复');
    d.god(false);
    v10.speed = { spN: spN && spN.diff, devUsed: devS.devUsed };

    // 17.3 进入水管密室前先写入口快照；返回标题可从入口恢复
    fresh10('normal'); d.start(); d.tick(1, false);
    const p0 = d.pipes()[0];
    d.teleport(p0.x + 10, p0.top - d.state().h); d.tick(4, false);
    const preP = d.state();
    d.input({ down: true }); d.tick(30, false); d.input({ down: false });
    const inP = d.state();
    const srP = JSON.parse(localStorage.getItem('super-mario-classic-run') || 'null');
    const soP = srP && srP.snap ? JSON.parse(srP.snap) : null;
    ok(inP.inBonusRoom && !!srP && !!soP && Math.abs(srP.timeLeft - inP.time) <= 1.1 && srP.rtaFrames === inP.rtaFrames && srP.rtaFrames >= preP.rtaFrames + 300 && soP.bonusVisits === 1 && soP.usedPipes.length === 1, '水管密室入口自动存档（扣 5 秒 / +300 帧 / 已用与次数）');
    d.showTitle();
    const rbtn = document.querySelector('#overlay [data-action="resume-run"]');
    if (rbtn) rbtn.click();
    const afterR = d.state(); const biR = d.bonusInfo();
    ok(!!rbtn && /恢复上局 · 1-1 · 普通/.test(rbtn.textContent || '') && afterR.mode === 'play' && afterR.inBonusRoom === false && Math.abs(afterR.time - srP.timeLeft) <= 1.1 && afterR.rtaFrames === srP.rtaFrames && biR.used === 1 && biR.bonusVisits === 1, '密室内返回标题后恢复到入口快照而非更早检查点');
    v10.pipe = { saveTime: srP && srP.timeLeft, saveRta: srP && srP.rtaFrames, visits: soP && soP.bonusVisits };

    // 17.4 NG+ 结算隐藏主线最佳用时；17.5 BOSS RUSH 仅终章显示最佳行
    fresh10('normal'); d.grantAchv('all_clear'); d.setSpeedrun('1-1', 5000); d.startNgPlus(); d.god(true); clearFirst();
    let tx10 = txt10();
    ok(d.state().overlay === 'clear' && !tx10.includes('最佳用时') && !tx10.includes('00:05.00') && tx10.includes('通关用时'), 'NG+ 过关隐藏主线最佳用时行');
    fresh10('normal'); d.grantAchv('w1'); d.startBossRush(); d.god(true); d.bossHp(1); d.hitEnemy(0, 1, 'skill'); d.teleport(205 * 16, 200);
    tick10(() => d.state().overlay === 'clear', 50, 10);
    const midTx = txt10();
    ok(d.state().overlay === 'clear' && midTx.includes('中场补给') && !midTx.includes('连战最佳全程'), 'BOSS RUSH 中场结算不显示空最佳行');
    for (let r = 1; r < 8; r++) { d.nextLevel(); d.tick(1, false); d.god(true); d.bossHp(1); d.hitEnemy(0, 1, 'skill'); d.teleport(205 * 16, 200); tick10(() => d.state().overlay === 'clear', 50, 10); }
    const finTx = txt10();
    ok(d.state().overlay === 'clear' && finTx.includes('连战最佳全程') && finTx.includes('BOSS RUSH 完成'), 'BOSS RUSH 终章显示连战最佳全程');
    v10.clearRows = { ngNoBest: !tx10.includes('最佳用时'), rushMid: midTx.slice(0, 80) };

    // 17.6 结算 Enter / 手柄 A 跟随高亮主按钮
    fresh10('normal'); d.startBossPractice(1); d.tick(1, false); d.god(true); d.bossHp(1); d.hitEnemy(0, 1, 'skill'); d.teleport(205 * 16, 200);
    tick10(() => d.state().overlay === 'clear', 50, 10);
    const primP = document.querySelector('#overlay .panel .btn-row .btn.primary');
    window.dispatchEvent(new KeyboardEvent('keydown', { code: 'Enter', bubbles: true, cancelable: true })); d.tick(1, false);
    let st10 = d.state();
    ok(primP && primP.dataset.action === 'practice-again' && st10.mode === 'play' && st10.overlay === null && d.practiceState().active === true, '单练结算 Enter 执行高亮主按钮「再练一次」');
    fresh10('normal'); d.start(); d.god(true); d.setLevel(31); d.clearEnemies(); d.teleport(205 * 16, 200);
    tick10(() => d.state().overlay === 'clear', 60, 10);
    const primF = document.querySelector('#overlay .panel .btn-row .btn.primary');
    window.dispatchEvent(new KeyboardEvent('keydown', { code: 'Enter', bubbles: true, cancelable: true })); d.tick(1, false);
    st10 = d.state();
    ok(primF && primF.dataset.action === 'replay' && /从 1-1 再战/.test(primF.textContent || '') && st10.mode === 'play' && st10.overlay === null && st10.level === 0 && st10.score === 0, '终章结算 Enter 执行高亮主按钮「从 1-1 再战」');
    d.god(false);
    v10.enter = { practice: primP && primP.dataset.action, final: primF && primF.dataset.action };

    // 17.7 排行榜 / 帮助 / 清空确认口径统一
    fresh10('normal'); d.showTitle(); d.overlay('leaderboard');
    const lb10 = txt10();
    ok(lb10.includes('共 6 榜') && !lb10.includes('NG+ 单独 TOP 8') && lb10.includes('仅记录普通难度、不死亡且未用开发者'), '完整排行榜底部为 6 榜 + 普通难度速通口径');
    let cmsg10 = ''; window.confirm = (m) => { cmsg10 = String(m); return false; };
    const cb10 = document.querySelector('#overlay [data-action="clear-boards"]'); if (cb10) cb10.click();
    window.confirm = oldConfirm10;
    ok(cmsg10.includes('共 6 榜'), '清空排行榜确认提示 6 榜全部清除');
    d.showTitle(); d.overlay('help');
    const hp10 = txt10();
    ok(hp10.includes('主线最高分只由普通主线写入') && hp10.includes('进入水管密室前自动写入入口快照') && hp10.includes('共 6 榜') && hp10.includes('旧版无难度标记记录自动作废'), '玩法说明同步第十轮口径');
    v10.text = { confirm: cmsg10 };

    // 17.8 标题恢复标签与锁定按钮不进入焦点
    fresh10('normal'); d.grantAchv('all_clear'); d.startNgPlus(); d.tick(2, false); d.saveRun(); d.showTitle();
    let rb10 = document.querySelector('#overlay [data-action="resume-run"]');
    ok(!!rb10 && /· NG\+/.test(rb10.textContent || ''), '标题恢复标签追加 · NG+');
    d.startBossRush(); d.tick(2, false); d.saveRun(); d.showTitle();
    rb10 = document.querySelector('#overlay [data-action="resume-run"]');
    ok(!!rb10 && /· BOSS RUSH/.test(rb10.textContent || ''), '标题恢复标签追加 · BOSS RUSH');
    fresh10('normal'); d.showTitle();
    const lockB10 = document.querySelector('#overlay [data-action="boss-rush"]');
    ok(!!lockB10 && lockB10.getAttribute('aria-disabled') === 'true' && lockB10.tabIndex === -1, '未解锁 BOSS RUSH 按钮 aria-disabled + tabindex=-1');
    let gp10Ok = false;
    try {
      const pad10 = { connected: true, id: 'mock-pad-10', buttons: Array.from({ length: 17 }, () => ({ pressed: false })), axes: [0, 0] };
      Object.defineProperty(navigator, 'getGamepads', { value: () => [pad10], configurable: true }); gp10Ok = true;
      const seen10 = [];
      for (let k = 0; k < 16; k++) { pad10.buttons[13].pressed = true; d.pollPad(); pad10.buttons[13].pressed = false; d.pollPad(); const f = document.querySelector('#overlay .focus'); if (f) seen10.push(f.dataset.action || '?'); }
      ok(!seen10.includes('boss-rush'), '手柄 / 方向键导航跳过未解锁 BOSS RUSH 按钮');
    } catch (e) { ok(false, '锁定按钮焦点抽查异常：' + (e && e.message ? e.message : String(e))); }
    v10.title = { lockTabIndex: lockB10 && lockB10.tabIndex };
    d.showTitle();
  } catch (e) { ok(false, '第十轮抽查异常：' + (e && e.message ? e.message : String(e))); }
  data.v10 = v10;

  // 18) 第十一轮 7 项修复抽查
  const v11 = {};
  try {
    const txt11 = () => ((document.getElementById('overlay') || {}).textContent || '').replace(/\s+/g, ' ').trim();
    const tick11 = (cond, max, n) => { for (let k = 0; k < max && !cond(); k++) d.tick(n || 1, false); };
    const fresh11 = (diff) => { d.god(false); d.setSavedRun(null); d.setSettings({ difficulty: diff || 'normal', bgm: false, sfx: false, colorblind: false, devMode: false, keys: null, gpSwap: false }); d.resetProgress(); d.resetAchv(); d.resetSpeedrun(); d.resetTrials(); d.resetProfile(); d.resetBest(); try { d.clearLeaderboard(); } catch (e) {} d.showTitle(); };
    const clear11 = () => { d.clearEnemies(); d.teleport(195 * 16, 190); d.input({ right: true, run: true }); tick11(() => d.state().overlay === 'clear', 120, 5); d.input({ right: false, run: false }); };
    const key11 = (el, code) => { const e = new KeyboardEvent('keydown', { code, bubbles: true, cancelable: true }); (el || window).dispatchEvent(e); return e; };

    // 18.1 返回标题清空开发者状态；暂停重开 / 带作弊开局保留 devUsed 且不写记录
    fresh11('normal'); d.start(); d.setDev(true); d.devToggle('god'); d.showTitle();
    const td11 = d.dev();
    ok(!td11.on && !td11.god && !td11.godMode && d.settings().devMode === false, '返回标题清空开发者开关与作弊状态');
    fresh11('normal'); d.start(); d.setDev(true); d.devToggle('god'); d.pause(true); click('#overlay [data-action="restart"]');
    const sr11 = d.state(); const dr11 = d.dev(); d.setDev(false); d.god(true); clear11();
    const ov11 = txt11();
    ok(sr11.mode === 'play' && sr11.devUsed === true && dr11.on === true && dr11.godMode === true && d.state().devUsed === true && !d.speedrun()['1-1'] && !d.achvList().includes('no_damage') && !document.querySelector('#overlay .rta-best'), '暂停重开保留 devUsed，关闭开发者后通关不写速通 / 无伤 / 最佳行');
    fresh11('normal'); d.showTitle(); d.setDev(true); d.devToggle('god'); d.start(); d.setDev(false); d.god(true); clear11();
    ok(d.state().devUsed === true && d.state().speedrunValid === false && !d.speedrun()['1-1'] && !document.querySelector('#overlay .rta-best'), '标题带开发者状态开局的本局不计速通 / 不显示最佳行');
    v11.devCarry = { restartDevUsed: sr11.devUsed, startDevUsed: d.state().devUsed };

    // 18.2 开发者局不写最高分 / 排行榜 / Boss Rush 最佳 / 单练最佳 / 成就
    fresh11('normal'); d.start(); d.setDev(true); d.devToggle('infTime'); d.devAction('clear-level'); tick11(() => d.state().overlay === 'clear', 60, 10);
    d.setLevel(31); d.tick(1, false); d.devAction('clear-level'); tick11(() => d.state().overlay === 'clear', 60, 10);
    const chk11 = { best: localStorage.getItem('super-mario-classic-best'), lb: d.leaderboard(), ng: d.ngBoard(), achv: d.achvList(), row: !!document.querySelector('#overlay .rta-best'), tip: txt11().includes('开发者模式 / 本局使用过作弊') };
    v11.devCheck = chk11;
    ok(chk11.best === null && chk11.lb.length === 0 && chk11.ng.length === 0 && chk11.achv.length === 0 && !chk11.row && chk11.tip, '开发者清关不写最高分 / 排行榜 / 成就，隐藏最佳行并提示');
    const brPreDev = d.bossRushAll();
    d.showTitle(); d.grantAchv('w1'); d.startBossRush(); d.setDev(true); d.devToggle('god');
    for (let k = 0; k < 8; k++) { d.devAction('clear-level'); tick11(() => d.state().overlay === 'clear', 60, 10); if (k < 7) { d.nextLevel(); d.tick(1, false); } }
    const brDev11 = d.bossRushAll();
    ok(JSON.stringify(brDev11) === JSON.stringify(brPreDev) && !d.achvList().includes('bossrush') && !document.querySelector('#overlay .rta-best') && txt11().includes('开发者模式'), '开发者 Boss Rush 不写连战最佳 / 成就，也不显示最佳行');
    fresh11('normal'); d.startBossPractice(1); d.tick(1, false);
    const pPre = JSON.stringify(d.practiceBest());
    d.setDev(true); d.devToggle('god'); d.devAction('clear-level'); tick11(() => d.state().overlay === 'clear', 60, 10);
    ok(JSON.stringify(d.practiceBest()) === pPre && txt11().includes('开发者作弊局不计入单练最佳'), '开发者单练不写单练最佳并提示');
    d.showTitle();
    v11.devIsolation = { brKept: JSON.stringify(brDev11) === JSON.stringify(brPreDev) };

    // 18.3 键盘菜单：Enter 执行焦点按钮不劫持；方向键建立焦点；设置内确认不误退；档案 / 制作名单可确认返回
    fresh11('normal');
    const lb11 = document.querySelector('#overlay [data-action="open-leaderboard"]'); if (lb11) lb11.focus();
    const en11 = key11(lb11, 'Enter'); const stLb11 = d.state();
    key11(window, 'Escape');
    const ea11 = key11(window, 'ArrowDown'); const fa11 = document.querySelector('#overlay .focus');
    d.overlay('settings');
    const segT11 = Array.from(document.querySelectorAll('#overlay [data-action="set-bgm"]')).find((b) => b.dataset.val === 'true'); if (segT11) segT11.focus();
    const es11 = key11(segT11, 'Enter');
    const set11 = { bgm: d.settings().bgm, kind: d.overlayKind() };
    d.overlay('archive'); const eArc11 = key11(window, 'Enter'); const arc11 = d.overlayKind();
    d.overlay('archive');
    const credBtn11 = document.querySelector('#overlay [data-action="open-credits"]'); if (credBtn11) credBtn11.click();
    const eCre11 = key11(window, 'Space'); const cre11 = d.overlayKind();
    d.setSettings({ bgm: false });
    ok(!!lb11 && en11.defaultPrevented && stLb11.overlay === 'leaderboard' && ea11.defaultPrevented && !!fa11 && es11.defaultPrevented && set11.kind === 'settings' && set11.bgm === true && eArc11.defaultPrevented && arc11 === 'title' && eCre11.defaultPrevented && cre11 === 'archive', '键盘菜单：焦点 Enter 打开对应弹窗 / 方向键导航 / 设置确认不误退 / 档案与制作名单确认返回');
    v11.keyboard = { titleOverlay: stLb11.overlay, settingsKind: set11.kind, archive: arc11, credits: cre11 };

    // 18.4 BOSS RUSH 最佳按难度分存（简单通关不覆盖普通，旧版记录迁移普通）
    const brPre11 = d.bossRushAll();
    fresh11('easy'); d.grantAchv('w1'); d.startBossRush(); d.god(true);
    for (let r = 0; r < 8; r++) {
      if (r === 7) d.setBossRushFrames(60);
      d.bossHp(1); d.hitEnemy(0, 1, 'skill'); d.teleport(205 * 16, 200); tick11(() => d.state().overlay === 'clear', 50, 10);
      if (r < 7) { d.nextLevel(); d.tick(1, false); }
    }
    d.god(false);
    const brPost11 = d.bossRushAll();
    const easyOk11 = !!brPost11.easy && brPost11.easy.ms < 3000 && brPost11.normal && brPre11.normal && brPost11.normal.ms === brPre11.normal.ms && brPost11.hard === null;
    d.overlay('leaderboard'); const lbTxt11 = txt11();
    d.overlay('archive'); const arTxt11 = txt11();
    const leg11 = JSON.parse(d.sanitize('super-mario-classic-bossrush', JSON.stringify({ ms: 1234, date: 'old' })) || 'null');
    ok(easyOk11 && lbTxt11.includes('简 / 普 / 困') && arTxt11.includes('BOSS RUSH 最佳（简 / 普 / 困）') && leg11 && leg11.normal && leg11.normal.ms === 1234 && leg11.easy === null, 'BOSS RUSH 最佳按 简 / 普 / 困 分存，简单不覆盖普通，旧版记录迁移到普通');
    d.showTitle();
    v11.rush = { easyMs: brPost11.easy && brPost11.easy.ms, normalMs: brPost11.normal && brPost11.normal.ms };

    // 18.5 开发者面板在标题 / 弹窗上方隐藏，恢复游戏后显示
    fresh11('normal'); d.showTitle(); d.setDev(true); d.devToggle('god');
    const dp11 = document.getElementById('devPanel');
    const dTitle11 = getComputedStyle(dp11).display;
    d.start(); d.pause(true); const dPause11 = getComputedStyle(dp11).display;
    d.pause(false); const dPlay11 = getComputedStyle(dp11).display;
    d.setDev(false);
    ok(dTitle11 === 'none' && dPause11 === 'none' && dPlay11 !== 'none', '开发者面板在标题 / 暂停弹窗打开时隐藏，回到游戏后恢复');
    v11.devPanel = { title: dTitle11, pause: dPause11, play: dPlay11 };

    // 18.6 devUsed 存档净化与快照恢复校正
    fresh11('normal'); d.start(); d.tick(2, false); d.saveRun();
    const srUnsafe11 = JSON.parse(JSON.stringify(d.savedRun()));
    srUnsafe11.devUsed = true; srUnsafe11.speedrunValid = true;
    if (srUnsafe11.snap) { const so11 = JSON.parse(srUnsafe11.snap); so11.speedrunValid = true; srUnsafe11.snap = JSON.stringify(so11); }
    d.setSavedRun(srUnsafe11); d.restoreSavedRun();
    const stUnsafe11 = d.state();
    const sanUnsafe11 = JSON.parse(d.sanitize('super-mario-classic-run', JSON.stringify({ levelIndex: 0, devUsed: true, speedrunValid: true })) || 'null');
    ok(stUnsafe11.devUsed === true && stUnsafe11.speedrunValid === false && sanUnsafe11 && sanUnsafe11.speedrunValid === false, 'devUsed 存档净化 speedrunValid，恢复后仍为不计速通');
    d.showTitle();
    v11.runSanitize = { devUsed: stUnsafe11.devUsed, speedrunValid: stUnsafe11.speedrunValid };
  } catch (e) { ok(false, '第十一轮抽查异常：' + (e && e.message ? e.message : String(e))); }
  data.v11 = v11;

  d.showTitle();
  return { ok: fails.length === 0, fails, data };
}

let launch = null;
let cdp = null;
const failures = [];
try {
  launch = await launchChrome();
  cdp = await connectCdp(launch.target.webSocketDebuggerUrl);
  await cdp.send('Runtime.enable');
  await cdp.send('Page.enable');
  await cdp.send('Log.enable');
  await cdp.send('Page.navigate', { url: htmlUrl });
  let ready = false;
  for (let i = 0; i < 120; i++) {
    await sleep(100);
    try {
      const r = await cdp.send('Runtime.evaluate', { expression: '!!(window.__MARIO__ && window.__MARIO__.debug)', returnByValue: true });
      if (r && r.result && r.result.value === true) { ready = true; break; }
    } catch {}
  }
  if (!ready) throw new Error('页面加载后未找到 window.__MARIO__.debug');
  const res = await cdp.send('Runtime.evaluate', {
    expression: '(' + pageSuite.toString() + ')()',
    awaitPromise: true, returnByValue: true,
  });
  if (res.exceptionDetails) {
    const d = res.exceptionDetails;
    throw new Error('页面测试脚本异常：' + ((d.exception && (d.exception.description || d.exception.value)) || d.text));
  }
  const report = res.result.value;
  if (!report || typeof report !== 'object') throw new Error('冒烟测试未返回结果');
  await sleep(120);
  if (report.fails && report.fails.length) failures.push(...report.fails);
  if (cdp.pageErrors.length) failures.push('页面未捕获异常：' + cdp.pageErrors.join(' | '));
  if (cdp.consoleErrors.length) failures.push('console.error：' + cdp.consoleErrors.join(' | '));
  console.log('SMOKE RESULT: ' + JSON.stringify({ checksOk: report.ok, data: report.data }));
  if (failures.length) {
    console.error('SMOKE FAILED');
    for (const f of failures) console.error(' - ' + f);
    process.exitCode = 1;
  } else {
    console.log('SMOKE PASS · 18 组运行时检查 · 0 page errors · 0 console errors');
  }
} catch (err) {
  console.error('SMOKE ERROR: ' + (err && err.stack || err));
  process.exitCode = 1;
} finally {
  try { if (cdp) { await cdp.send('Browser.close').catch(() => {}); cdp.ws.close(); } } catch {}
  if (launch) {
    try { launch.proc.kill(); } catch {}
    await sleep(250);
    for (let i = 0; i < 6; i++) {
      try { rmSync(launch.profile, { recursive: true, force: true }); break; } catch { await sleep(200); }
    }
  }
}
