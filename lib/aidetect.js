/**
 * AIGC 作品的自动检测接入位
 * ---------------------------------------------------------------
 * 为什么要单独一个模块：AIGC 赛道是**独立**的，赛道归属来自作品自述的
 * 「AI 生成」声明。自述会有人不老实 —— 有人把 AI 作品当实拍发进实拍赛道刷段位。
 *
 * 所以这条赛道的合规有两条腿：
 *   ① 举报（人工）   —— 有人举报，就有人去看
 *   ② 自动检测（机器）—— 这个模块
 *
 * 和 lib/imagecheck.js 同一套纪律：
 *
 *   **没有账号就不假装接上了。** 默认 provider 是 `off`，
 *   `aiDetect()` 明确返回 `{ action: 'unchecked', reason: '未配置 AI 生成检测服务' }`
 *   —— 意思是「**没审**」，不是「查过了，没问题」。
 *
 * 这个结论会写进作品的审核备注（works.moderation_note），
 * 管理员在裁定后台一眼能看出「这件作品没跑过机器检测」，
 * 而不是把「没跑检测」误读成「检测通过」。
 */

/** AI 检测结论 */
export const AI_CHECK = {
  /** 明确没检 —— 人工裁定的依据之一，但不能单独定性 */
  UNCHECKED: 'unchecked',
  /** 判定为 AI 生成 */
  AI: 'ai',
  /** 判定为实拍 */
  REAL: 'real',
  /** 拿不准，转人审 */
  REVIEW: 'review',
};

export function readAiDetectConfig(env = process.env) {
  const kind = String(env.GUANGYU_AI_DETECT || '').trim().toLowerCase();
  if (!kind || kind === 'off') return null;
  return { kind };
}

/**
 * 造一个 AI 检测器。没配置时返回 null —— 调用方据此知道「没有机器检测这回事」。
 */
export function createAiDetector(env = process.env) {
  const cfg = readAiDetectConfig(env);
  if (!cfg) return null;
  // 骨架：接入真实服务前，这里必须先跑通一次线上请求，
  // 否则宁可留在 off —— 把没验证过的判断写进裁定依据，比不写更危险。
  return {
    kind: cfg.kind,
    async check() {
      return { action: AI_CHECK.UNCHECKED, reason: 'AI 生成检测尚未接入线上验证，先走人审' };
    },
  };
}

/**
 * 对一件作品做 AI 生成检测。
 * 返回 { action, reason }，action 见 AI_CHECK。
 *
 * **unchecked ≠ real**：unchecked 表示「没检」，不能当成「是实拍」。
 */
export async function aiDetect(url, detector = createAiDetector()) {
  if (!detector) return { action: AI_CHECK.UNCHECKED, reason: '未配置 AI 生成检测服务' };
  try {
    return await detector.check(url);
  } catch (err) {
    // 检测服务自己出错时，不能当成「是实拍」
    return { action: AI_CHECK.UNCHECKED, reason: `AI 生成检测服务异常：${err.message}` };
  }
}
