/**
 * 段位表与段位判定
 * ---------------------------------------------------------------
 * 单独成模块的原因：lib/db.js 也要按赛道算段位（作品卡上的段位牌），
 * 而 lib/arena.js 依赖 lib/db.js —— db.js 直接 import arena.js 会形成循环依赖。
 * 把纯数据的段位表抽出来，db.js 与 arena.js 都从这里取。
 *
 * lib/arena.js 仍然 re-export TIERS 与 tierOf，老的引用路径一行不用改。
 */

export const TIERS = [
  { key: 'bronze', name: '青铜', min: 0, max: 1099, color: '#b0754f', desc: '刚从取景器里抬起头' },
  { key: 'silver', name: '白银', min: 1100, max: 1249, color: '#a8adb4', desc: '开始有自己的判断' },
  { key: 'gold', name: '黄金', min: 1250, max: 1399, color: '#d9a441', desc: '稳定出片' },
  { key: 'platinum', name: '铂金', min: 1400, max: 1549, color: '#6fb7c9', desc: '有辨识度' },
  { key: 'diamond', name: '钻石', min: 1550, max: 1699, color: '#8f7ee0', desc: '一眼认得出' },
  { key: 'master', name: '大师', min: 1700, max: 1849, color: '#e2603f', desc: '擂台常客' },
  { key: 'grandmaster', name: '宗师', min: 1850, max: Infinity, color: '#f0c96a', desc: '别人来挑战你' },
];

export function tierOf(rating = 1000) {
  const r = Number(rating) || 1000;
  return TIERS.find((t) => r >= t.min && r <= t.max) || TIERS[0];
}

/** 段位全信息（名字 + 颜色）—— 界面上的段位牌要用 */
export function tierInfo(rating = 1000) {
  const t = tierOf(rating);
  return { name: t.name, color: t.color, key: t.key };
}
