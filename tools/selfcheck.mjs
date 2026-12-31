#!/usr/bin/env node
// Super Mario Classic · 静态自检（零依赖，CI 与本地均可运行：node tools/selfcheck.mjs）
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import vm from 'node:vm';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const htmlPath = join(root, 'index.html');
const html = readFileSync(htmlPath, 'utf8');
const errors = [];
const ok = (cond, msg) => { if (!cond) errors.push(msg); };

ok(html.length > 500000, 'index.html 体积异常（应包含内联像素图集）');
ok((html.match(/<script>/g) || []).length === 1, '应只有 1 个内联 <script>');
ok((html.match(/<style>/g) || []).length === 1, '应只有 1 个内联 <style>');
ok(!/<script[^>]+\bsrc\s*=/i.test(html), '禁止外链 <script src>');
ok(!/<link[^>]+\bhref\s*=\s*["']https?:/i.test(html), '禁止外链样式/字体');
ok(!/url\(\s*["']?https?:/i.test(html), '禁止 CSS 外链资源');
ok(!/\b(?:TODO|FIXME)\b/.test(html), '源码不应遗留 TODO/FIXME');

const scriptStart = html.indexOf('<script>') + '<script>'.length;
const scriptEnd = html.lastIndexOf('</script>');
const js = html.slice(scriptStart, scriptEnd);

// 语法检查（与浏览器一致的经典脚本解析，不执行）
try {
  new vm.Script(js, { filename: 'index.html#script' });
} catch (err) {
  errors.push('内联脚本语法错误：' + err.message);
}

// 重复顶层函数声明检查（同名函数后者会覆盖前者，曾导致 Boss AI 被旧实现覆盖）
const fnNames = [...js.matchAll(/^function\s+([A-Za-z0-9_$]+)\s*\(/gm)].map((m) => m[1]);
const seen = new Map();
for (const name of fnNames) seen.set(name, (seen.get(name) || 0) + 1);
const dup = [...seen.entries()].filter(([, n]) => n > 1).map(([k, n]) => `${k}×${n}`);
ok(dup.length === 0, '存在重复顶层函数声明：' + dup.join(', '));

// 关键机制/内容回归标记（对应多轮专家审查与复审修复，含第十一轮）
const markers = [
  ['32 关独立 Remix 地形', ['function remixLevel', 'layoutHash', 'SECRET_EXIT_LEVELS']],
  ['8 套 Boss AI 与预警', ['BOSS_TAGS', 'function bossTelegraph', 'function executeBossAttack', 'rainCd', 'slamPending']],
  ['技能击伤回报与元素克制', ['function elemInfo', 'function skillKillReward', 'function grantSkillCharge']],
  ['四形态独立成长', ['formLv', 'formCharge', 'saveFormProgress', 'loadFormProgress', 'getFormLv']],
  ['成长曲线与世界上限', ['ATK_UP_NEED', 'function atkLevelCap', 'Math.min(9, 4 + Math.floor']],
  ['深化难度选项', ['bossCd', 'bossShots', 'checkpoint2', 'supply', 'hpMul']],
  ['镜头前瞻/有限回退/第二检查点', ['look', 'checkpoint2']],
  ['重玩内容 Boss Rush / NG+', ['function startBossRush', 'function startNgPlus', 'bossrush', 'ngplus', 'BOSS RUSH', '二周目']],
  ['视听统一与三段长 BGM', ['BGM_TRACKS', '1.122', 'bgmTick']],
  ['1-1 教学 / 触屏横屏 / 改键 / 按键大小', ['function updateTutorial', 'DEFAULT_KEYS', 'rebindAction', '--tsize', 'set-touchSize', 'touchSize', 'pointer: coarse']],
  ['存档校验与导出', ['super-mario-classic-top', 'function saveChecksum', 'function sanitizeSaveEntry', 'version: 2', 'checksum']],
  ['Boss Rush 最佳与成就定义', ['super-mario-classic-bossrush', 'bossrush', 'ngplus', 'ACHV_DEFS']],
  ['15 项复审修复：下蹲/水管密室/手柄/改键', ['p.ducking', 'inBonusRoom', 'function tryEnterPipe', 'function exitBonusRoom', 'data-key="down"', 'gpSwap', 'rebindAction', 'DEFAULT_KEYS']],
  ['15 项复审修复：Boss Rush 全程计时/失败保留模式/难度锁定', ['bossRushFrames', 'runDifficulty', 'runLocked', 'retry-mode', 'function returnToTitle']],
  ['15 项复审修复：每世界机关/追赶/动态克制', ['function applyLevelSignature', 'applyLevelSignature(lv', '跨形态追赶', 'function elemInfo', 'ngPlus ? 1 : 0']],
  ['15 项复审修复：当前局恢复/分难度与 NG+ 排行榜/净化', ['super-mario-classic-run', 'super-mario-classic-top-ng', 'function captureRun', 'function saveRun', 'function restoreSavedRun', 'function ngLeaderboardHtml', 'runDifficulty']],
  ['15 项复审修复：失焦暂停/静音持久化/触屏布局', ['visibilitychange', 'autoPauseOnBlur', 'settings.muted', 'touch-ui', 'const side = touchVisible', 'touchSwap']],
  ['第五轮复审：水管密室受控/快照存档/分难度榜', ['PIPE_ROOM_MAX', 'bonusVisits', 'roomTimePenalty', 'function camLimit', 'function snapshotApply', 'function snapshotValidate', 'speedrunValid', 'function normalizeTopEntries', 'data-action="open-leaderboard"']],
  ['第五轮复审：净化加固/轻量追赶/试炼与Boss单练', ['function normalizeKeyBindings', 'BINDABLE_KEY_RE', 'touchUi', 'function startBossPractice', 'data-action="open-practice"', 'Boss 单练', 'e.trial = true', 'leaderboardReturn']],
  ['第五轮复审：BGM续播/色弱徽标/焦点滚动', ['startBgm(true)', 'CB_COLORS', 'function drawCbBadge', 'function focusMenuEl', 'align-items: safe center']],
  ['第六轮：NG+ 安全移动平台与 3 名精英真实化', ['const platClear', 'const pickElite', 'placedPlat', 'lv.coinRowHint', 'e.elite = true', 'function noteEliteKill', 'function drawEliteMark', 'ngplus_clear', 'elite_hunter']],
  ['第六轮：技能试炼可见/分级/奖励', ['TRIAL_WORLDS', 'function completeTrial', 'function drawTrialMark', 'TRIAL 0/1', 'TRIAL OK', 'TRIAL --', 'super-mario-classic-trials', '试炼需用技能', '试炼大师']],
  ['第六轮：全端单层滚动 / 320 触控 / 弹窗隐藏触控 / CRT 回退', ['唯一纵向滚动容器', 'body.ui-modal #touch', 'ui-modal', 'min(calc(var(--tsize, 64px) * 0.86)', 'max-width: 380px', 'align-items: safe center']],
  ['第六轮：色弱无滤镜 + 全敌人/道具/砖块字母徽标 + 熔岩气流纹理', ['CB_ENEMY_TAG', 'CB_ITEM_TAG', 'CB_TILE_TAG', 'function drawCbTag', 'function drawCbHpBar', '色弱标记图例', 'drawWinds', 'drawLava']],
  ['第六轮：存档整体导入校验/备份回滚/二次确认清理', ['SAVE_DATA_KEYS', 'BACKUP_KEY', 'hasImportBackup', 'restore-backup', 'checksum-missing', 'reset-progress', 'reset-all', 'data-action="export-save"']],
  ['第六轮：快照关卡绑定与实体上限校验', ['levelIndex,', 'function snapshotValidate', 'snapshotValidate(s, levelIndex)', 'caps = { enemies: 300', 'expectedLevel', 'p.vx = clamp(Number(p.vx), -32, 32)']],
  ['第六轮：Boss 单练难度/命数/最佳与完整排行榜', ['DIFF[runDifficulty].lives', 'function savePracticeBest', 'function practiceRec', 'function fmtRta', 'practiceBest', 'practice-info', 'clear-boards', 'clear-speedrun', 'clear-best', 'speed-grid', 'practice-again']],
  ['第七轮：W4 震地冷却与落地保护 / 二阶段显式交替', ['kind === \'slam\'', 'e.fireCd = Math.max(46', '!e.tele && e.dashT <= 0 && e.grounded', 'e.alt = (e.alt | 0) ^ 1', 'alt: 0']],
  ['第七轮：Boss 单练/RUSH 直达竞技场与单练形态', ['const arenaEntry = bossPractice || bossRush', '186 * TILE', 'practice-form', 'PRACTICE_FORM_NAMES', 'enemies = enemies.filter((e) => e.type === \'bowser\')']],
  ['第七轮：设置难度同步/完整通关口径/Rush 不刷剧情', ['if (!runLocked) runDifficulty = settings.difficulty', 'if (bossRush) return;', "if (!bossPractice && w === '8-4')"]],
  ['第七轮：试炼目标重生与 HUD', ['let trialRespawns = []', 'function updateTrialRespawns', 'TRIAL RETRY', 'function trialOriginOf', '试炼目标重生', 'inBonusRoom || !trialRespawns.length']],
  ['第七轮：长弹窗悬浮返回/色弱分层/城堡无试炼/记录分难度', ['PANEL_BACK_MAP', '.panel-back', 'let stackBottom', '城堡关无技能试炼', 'function practiceKey', 'function savePracticeBest(world, ms, diff)', '—无试炼']],
  ['第八轮：Boss Rush/单练模式隔离、竞技场封口与血条/试炼加固', ['if (bossPractice) return;', "if (bossRush && id !== 'bossrush') return;", 'if (bossPractice || bossRush || ngPlus) return;', 'if (!bossPractice && !bossRush)', 'timeBonus = (bossPractice || bossRush) ? 0 :', 'p.x < 186 * TILE', 'platforms = lv.platforms;', 'e.y > VIEW_H + 40 || (!e.trial && e.x + e.w < camera.x - 64)', "const hasHpBar = visible && e.type !== 'bowser'", '完整通关（8-4） / 累计阵亡', 'setEnemy(i, patch)']],
  ['第九轮：单练暂停/回标题/形态不重置/试炼快照/分难度 NG 榜/锁定按钮', ['PAUSED · BOSS PRACTICE · ', 'data-action="pause-quit"', 'arenaEntry && !keepPower && !ATK_DEFS[player.power]', 'trialRespawns: snapshotClone(trialRespawns)', 's.trialRespawns !== undefined', 'function ensureRestoredTrialTarget()', 'ensureRestoredTrialTarget();', 'diff: runDifficulty', 'function ngLeaderboardHtml(limit = 3, diff)', '二周目 NG+ 排行榜 · ', 'goBestRow', 'pauseBest', 'rushUnlocked', ' · 未解锁', "if (action === 'pause-quit')", "if (action === 'restart' && bossPractice) startBossPractice(bossPracticeWorld);"]],
  ['第六轮：8 个 Boss 二阶段新招', ['BOSS_P2_TAGS', 'BOSS_MOVES', "kind === 'fan3'", "kind === 'tide'", "kind === 'frostRing'", '三向火预警', '潮涌预警', '冰环预警', '终章狂暴']],
  ['第六轮：冒险档案/长期统计/制作名单/标题 meta', ['profile = { deaths', 'function saveProfile', 'profile.deaths', 'profile.clears', 'overlayKind === \'archive\'', 'archive-grid', 'credits-panel', 'open-archive', 'lv-meta']],
  ['第六轮：Boss 血量随难度变化', ["const bmul = runDifficulty === 'easy' ? 0.8", 'Math.round((w === 8 ? 16 : 4 + w) * bmul)']],
  ['第十轮：NG+ 不污染主线最高分 / 速通与无伤资格 / 密室入口存档 / NG+ 结算 / BOSS RUSH 中场 / Enter 主按钮 / 文档口径 / 标题恢复标签与锁定焦点', ['if (bossPractice || bossRush || ngPlus) return;', "function recordSpeedrun(world, ms) {", "runDifficulty !== 'normal' || dev.on || speedrunDevUsed", 'function markDevCheat() { speedrunDevUsed = true; speedrunValid = false; }', 'if (!runStats.damaged && !dev.on && !speedrunDevUsed) unlockAchv(\'no_damage\');', 'speedrunValid = !speedrunDevUsed;', 'devUsed: !!speedrunDevUsed', "r.diff === 'normal'", "diff: 'normal'", '进入密室前写入“入口状态”自动存档', 'rtaShowBest', "rtaShowBest: showBestRow", "data.rtaShowBest !== false", "const primary = document.querySelector('#overlay .panel .btn-row .btn.primary')", '共 6 榜', '主线最高分只由普通主线写入', "savedRun.bossRush ? ' · BOSS RUSH' : (savedRun.ngPlus ? ' · NG+' : '')", "b.getAttribute('aria-disabled') !== 'true'"]],
  ['第十一轮：开发者作弊隔离 / 菜单键盘导航与焦点确认 / BOSS RUSH 分难度最佳 / 开发者面板避让 / devUsed 存档净化', ['function devCheatsActive() { return !!(dev.on || dev.god || dev.infTime || dev.multiJump || dev.infFire); }', 'if (dev.on || speedrunDevUsed) return;', 'speedrunDevUsed = devCheatsActive();', 'body.ui-modal #devPanel { display: none !important; }', 'function overlayFocusButton()', 'const dir = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[code];', 'function blankBossRushBest()', 'function normalizeBossRushBest(raw)', 'function saveBossRushBest(ms, diff)', 'RUSH_DIFFS.map((k) => {', 'speedrunValid: !v.devUsed && v.speedrunValid !== false,', 'if (speedrunDevUsed || dev.on) { speedrunDevUsed = true; speedrunValid = false; }']],
];
for (const [label, list] of markers) {
  for (const m of list) ok(html.includes(m), `缺少标记（${label}）：${m}`);
}

// 成就数量与定义一致性
const achvBlock = js.slice(js.indexOf('const ACHV_DEFS = ['), js.indexOf('];', js.indexOf('const ACHV_DEFS = [')));
const achvCount = [...achvBlock.matchAll(/\bid:\s*'[a-z0-9_]+'/g)].length;
ok(achvCount >= 30, `成就定义数量异常：${achvCount}（应 ≥ 30）`);

if (errors.length) {
  console.error('SELF-CHECK FAILED');
  for (const e of errors) console.error(' - ' + e);
  process.exit(1);
}
console.log(`SELF-CHECK PASS · ${(html.length / 1024).toFixed(0)} KB · ${fnNames.length} functions · ${achvCount} achievements · 0 duplicate declarations · 0 external resources`);
