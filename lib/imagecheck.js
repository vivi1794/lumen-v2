/**
 * 图片审核接入位
 * ---------------------------------------------------------------
 * 现状：`lib/moderation.js` 是自建词库，只管文本。
 * 词库挡不住谐音、拼音、图片违规 —— 真要上线，图片得走第三方内容安全。
 *
 * 但这里有两条不能含糊的线：
 *
 * 1. **没有账号就不假装接上了。** 本轮没有第三方内容安全的账号，
 *    所以默认 provider 是 `off`，它的 `check()` 明确返回
 *    `{ action: 'skip' }` —— 意思是「**没审**」，不是「通过了」。
 *    调用方拿到 skip 必须走人审队列，不能当成放行。
 *
 * 2. **机器审不了的部分交给人。** 未审、需复核或无效结论始终进入待审队列；
 *    `GUANGYU_WORKS_REVIEW=1` 还会让明确通过的作品也先由管理员看图放行。
 *
 * 接入一个真实的 provider 时，只需要在这里加一个分支：
 *
 *   const PROVIDERS = {
 *     off: () => ({ kind: 'off', check: async () => ({ action: 'skip', reason: '未配置图片审核服务' }) }),
 *     aliyun: (cfg) => ({ kind: 'aliyun', check: (url) => callAliyun(cfg, url) }),
 *   };
 *
 * 形状照短信（lib/sms.js）与存储（lib/storage.js）那套：
 * 没配凭据就明确说没配，而不是悄悄降级成「通过」。
 */

/** 审核结论 */
export const IMAGE_CHECK = {
  /** 明确没审 —— 必须转人审 */
  SKIP: 'skip',
  /** 通过 */
  PASS: 'pass',
  /** 违规，建议拦下 */
  REJECT: 'reject',
  /** 拿不准，建议人审 */
  REVIEW: 'review',
};

export function readImageCheckConfig(env = process.env) {
  const kind = String(env.GUANGYU_IMAGE_CHECK || '').trim().toLowerCase();
  if (!kind || kind === 'off') return null;
  if (kind === 'aliyun') {
    const accessKeyId = String(env.GUANGYU_ALIYUN_ACCESS_KEY_ID || '').trim();
    const accessKeySecret = String(env.GUANGYU_ALIYUN_ACCESS_KEY_SECRET || '').trim();
    // 凭据不全就当没配 —— 与短信 provider 同一套做法
    if (!accessKeyId || !accessKeySecret) return null;
    return { kind, accessKeyId, accessKeySecret, endpoint: env.GUANGYU_ALIYUN_IMAGE_ENDPOINT || '' };
  }
  return null;
}

/**
 * 造一个图片审核器。没配置时返回 null —— 调用方据此知道「没有机器审核这回事」。
 */
export function createImageChecker(env = process.env) {
  const cfg = readImageCheckConfig(env);
  if (!cfg) return null;
  if (cfg.kind === 'aliyun') {
    // ⚠️ 骨架：本机没有阿里云账号，真实调用**未经任何线上验证**。
    // 启用前必须先跑通一次真实请求，否则宁可留在 off + 人审队列。
    return {
      kind: 'aliyun',
      async check() {
        return { action: IMAGE_CHECK.SKIP, reason: '阿里云图片审核尚未接入线上验证，先走人审' };
      },
    };
  }
  return null;
}

/**
 * 对一张图做审核。
 * 返回 { action, reason }，action 见 IMAGE_CHECK。
 *
 * **skip ≠ pass**：skip 表示「没审」，调用方必须转人审。
 */
export async function checkImage(url, checker = createImageChecker()) {
  if (!checker) return { action: IMAGE_CHECK.SKIP, reason: '未配置图片审核服务' };
  try {
    const result = await checker.check(url);
    if (!result || !Object.values(IMAGE_CHECK).includes(result.action)) {
      return { action: IMAGE_CHECK.REVIEW, reason: '图片审核服务返回了无效结论' };
    }
    return result;
  } catch (err) {
    // 审核服务自己出错时，不能当成「通过」
    return { action: IMAGE_CHECK.SKIP, reason: `图片审核服务异常：${err.message}` };
  }
}

/** Decide whether a machine verdict may publish or must wait for human review. */
export function imageReviewDecision(verdict, reviewOn = worksReviewOn()) {
  const action = Object.values(IMAGE_CHECK).includes(verdict?.action)
    ? verdict.action
    : IMAGE_CHECK.REVIEW;
  if (action === IMAGE_CHECK.REJECT) {
    return { action, moderationStatus: 'rejected', pendingReview: false };
  }
  const moderationStatus = reviewOn || action !== IMAGE_CHECK.PASS ? 'pending' : 'ok';
  return { action, moderationStatus, pendingReview: moderationStatus === 'pending' };
}

/** 是否开启「先审后发」 */
export function worksReviewOn(env = process.env) {
  return env.GUANGYU_WORKS_REVIEW === '1';
}
