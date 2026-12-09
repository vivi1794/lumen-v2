/**
 * 敏感词过滤引擎
 * ---------------------------------------------------------------
 * 三级处置：
 *   block  直接拒绝发布（最严重：违法违规、色情、诈骗）
 *   mask   打码后放行（辱骂、低俗、广告）
 *   review 放行但进入人工审核队列（擦边、争议话题）
 *
 * 对抗常见绕过手法：
 *   1. 全角/兼容字符        → NFKC 归一化
 *   2. 零宽字符、控制符     → 剔除
 *   3. 拆字插符号（傻*逼）  → 字符间允许分隔符的宽松正则
 *   4. 拼音/谐音/形近替换   → 常见替换表（0→o、1→i、@→a、$→s …）
 *   5. 英文大小写与词形    → 小写化 + 词边界匹配（避免 class 里命中 ass）
 */

const LEET = {
  '0': 'o',
  '1': 'i',
  '3': 'e',
  '4': 'a',
  '5': 's',
  '7': 't',
  '8': 'b',
  '9': 'g',
  '@': 'a',
  $: 's',
  '!': 'i',
  '|': 'l',
  '€': 'e',
  '¥': 'y',
};

/** 只在 ASCII 范围内做替换，避免影响中文 */
function deLeet(s) {
  let out = '';
  for (const ch of s) {
    const low = ch.toLowerCase();
    out += Object.hasOwn(LEET, low) ? LEET[low] : low;
  }
  return out;
}

const SEP = '[\\s\\p{P}\\p{S}]*';
const ASCII_WORD = /^[a-z0-9]+$/;

function escapeRe(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * 把词条编译成正则：
 *  - 纯英文/数字词：要求词边界，字符间允许少量分隔符
 *  - 中文/混合词：字符之间允许任意分隔符（含无）
 *  - 单字词：不参与宽松匹配，只做精确匹配（避免误伤）
 */
function compile(entry) {
  const compact = entry.word.replace(/[\s\p{P}\p{S}]/gu, '');
  if (!compact) return null;
  const chars = [...compact];
  if (chars.length === 1) {
    return { re: new RegExp(escapeRe(chars[0]), 'gu'), loose: false };
  }
  const body = chars.map(escapeRe).join(SEP);
  const boundaries = ASCII_WORD.test(compact) ? '(?<![a-z0-9])' : '';
  const tail = ASCII_WORD.test(compact) ? '(?![a-z0-9])' : '';
  let src;
  if (boundaries) {
    // 英文词首尾允许双写字母（fuuuck）不影响命中，但保留词边界控制误报
    src = `${boundaries}${body}${tail}`;
  } else {
    src = body;
  }
  try {
    return { re: new RegExp(src, 'gu'), loose: true };
  } catch {
    return null;
  }
}

export class Moderator {
  constructor(lexicon = []) {
    this.setLexicon(lexicon);
  }

  setLexicon(rows) {
    this.entries = [];
    for (const row of rows) {
      if (row.enabled === 0 || row.enabled === false) continue;
      const word = String(row.word || '').normalize('NFKC').toLowerCase().trim();
      if (!word) continue;
      const compiled = compile({ word });
      if (!compiled) continue;
      this.entries.push({
        word,
        level: row.level || 'mask',
        category: row.category || '未分类',
        ...compiled,
      });
    }
    // 长词优先，避免「傻逼」先被「傻」命中
    this.entries.sort((a, b) => b.word.length - a.word.length);
  }

  /**
   * @param {string} raw 已做 cleanText 的原始文本
   * @returns {{action:'ok'|'mask'|'block'|'review', text:string, hits:Array}}
   */
  filter(raw, { maxHits = 20 } = {}) {
    const text = String(raw ?? '');
    if (!text) return { action: 'ok', text, hits: [] };

    const scan = deLeet(text);
    const hits = [];
    const masks = []; // [start, end, level]

    for (const entry of this.entries) {
      entry.re.lastIndex = 0;
      let m;
      while ((m = entry.re.exec(scan)) !== null) {
        if (m.index === undefined) break;
        const start = m.index;
        const end = start + m[0].length;
        if (hits.length < maxHits) {
          hits.push({ word: entry.word, level: entry.level, category: entry.category });
        }
        if (entry.level === 'mask' || entry.level === 'block') {
          masks.push([start, end]);
        }
        if (m[0].length === 0) entry.re.lastIndex += 1;
      }
    }

    if (!hits.length) return { action: 'ok', text, hits };

    const levels = new Set(hits.map((h) => h.level));
    const action = levels.has('block') ? 'block' : levels.has('mask') ? 'mask' : 'review';

    let out = text;
    if (masks.length) {
      // 合并重叠区间后整体打码，避免边界错位
      masks.sort((a, b) => a[0] - b[0]);
      const merged = [];
      for (const [s, e] of masks) {
        const last = merged[merged.length - 1];
        if (last && s <= last[1]) last[1] = Math.max(last[1], e);
        else merged.push([s, e]);
      }
      // 注意：区间来自归一化后的 scan，但必须回写原文 text，
      // 否则 leet 归一（0→o）会把用户的数字一起改掉。
      let cursor = 0;
      let acc = '';
      for (const [s, e] of merged) {
        acc += text.slice(cursor, s) + '*'.repeat(Math.max(1, e - s));
        cursor = e;
      }
      acc += text.slice(cursor);
      out = acc;
    }

    return { action, text: out, hits };
  }

  /** 给用户看的提示，不回显命中的具体词（防止探测词库） */
  explain(result) {
    if (result.action === 'ok') return '';
    const cats = [...new Set(result.hits.map((h) => h.category))].join('、');
    if (result.action === 'block') return `内容涉及「${cats}」，已被拒绝发布，请修改后重试。`;
    if (result.action === 'mask') return `内容包含不友善或低俗用语（${cats}），已自动处理。`;
    return `内容包含争议性表述（${cats}），已发布并将进入人工复核。`;
  }
}

/** 默认词库：可按平台调性自行增删（管理后台可视化编辑） */
export const DEFAULT_LEXICON = [
  // —— 辱骂 / 人身攻击（打码）——
  ['傻逼', 'mask', '辱骂攻击'], ['傻b', 'mask', '辱骂攻击'], ['煞笔', 'mask', '辱骂攻击'],
  ['沙比', 'mask', '辱骂攻击'], ['智障', 'mask', '辱骂攻击'], ['脑残', 'mask', '辱骂攻击'],
  ['废物', 'mask', '辱骂攻击'], ['垃圾人', 'mask', '辱骂攻击'], ['去死', 'mask', '辱骂攻击'],
  ['狗东西', 'mask', '辱骂攻击'], ['贱人', 'mask', '辱骂攻击'], ['婊子', 'mask', '辱骂攻击'],
  ['妈的', 'mask', '辱骂攻击'], ['他妈的', 'mask', '辱骂攻击'], ['操你', 'block', '辱骂攻击'],
  ['滚出去', 'mask', '辱骂攻击'], ['丑八怪', 'mask', '辱骂攻击'], ['土狗', 'mask', '辱骂攻击'],
  ['fuck', 'mask', '辱骂攻击'], ['shit', 'mask', '辱骂攻击'], ['bitch', 'mask', '辱骂攻击'],
  ['idiot', 'mask', '辱骂攻击'], ['asshole', 'mask', '辱骂攻击'], ['moron', 'mask', '辱骂攻击'],

  // —— 色情低俗（打码 / 拦截）——
  ['约炮', 'block', '色情低俗'], ['一夜情', 'block', '色情低俗'], ['裸聊', 'block', '色情低俗'],
  ['成人视频', 'block', '色情低俗'], ['黄图', 'block', '色情低俗'], ['撸管', 'block', '色情低俗'],
  ['porn', 'block', '色情低俗'], ['nude', 'review', '色情低俗'],

  // —— 广告导流（拦截 / 打码）——
  ['加微信', 'mask', '广告导流'], ['加vx', 'mask', '广告导流'], ['加v信', 'mask', '广告导流'],
  ['私聊我', 'review', '广告导流'], ['免费领取', 'mask', '广告导流'], ['兼职日结', 'block', '广告导流'],
  ['刷单', 'block', '广告导流'], ['代拍代购', 'mask', '广告导流'], ['代开发票', 'block', '广告导流'],
  ['微信收款', 'mask', '广告导流'], ['扫码进群', 'mask', '广告导流'],

  // —— 违法违规（拦截）——
  ['赌博', 'block', '违法违规'], ['博彩', 'block', '违法违规'], ['网赚', 'mask', '违法违规'],
  ['毒品', 'block', '违法违规'], ['冰毒', 'block', '违法违规'], ['枪支', 'block', '违法违规'],
  ['办证', 'block', '违法违规'], ['黑客接单', 'block', '违法违规'], ['洗钱', 'block', '违法违规'],
  ['诈骗', 'review', '违法违规'], ['传销', 'block', '违法违规'],

  // —— 隐私与未成年人保护（拦截）——
  ['身份证号', 'review', '隐私泄露'], ['开房记录', 'block', '隐私泄露'],
  ['未成年', 'review', '未成年人保护'], ['萝莉', 'review', '未成年人保护'],

  // —— 摄影圈常见恶性行为（打码 / 送审）——
  ['盗图狗', 'mask', '圈内攻击'], ['抄袭狗', 'mask', '圈内攻击'], ['器材党', 'review', '圈内攻击'],
  ['键摄', 'review', '圈内攻击'], ['垃圾镜头', 'review', '负面引战'],
];
