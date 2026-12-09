/**
 * 命题（主题挑战 / 练习场命题）。
 * 从 server.js 拆分而来：每个模块导出 register(add)。
 */
import { db } from '../lib/db.js';
import { HttpError, clampInt } from '../lib/util.js';
import {
  THEME_CHAMPION_POINTS, autoJoinByTag, closeBrief, createBrief, getBrief, joinBrief, listBriefs, settleBrief,
} from '../lib/brief.js';

export function register(add) {
  /** 命题列表：kind=theme 只看主题挑战 */
  add('GET', '/api/briefs', async (ctx) => {
    const kind = ctx.query.get('kind') || '';
    const items = listBriefs({ kind, limit: 30 });
    return { items };
  });

  /** 单个命题：含参赛作品与榜单 */
  add('GET', '/api/briefs/:id', async (ctx) => {
    const id = clampInt(ctx.params.id, 1, 1e9, 0);
    return { brief: getBrief(id) };
  });

  /** 管理员创建命题 */
  add('POST', '/api/admin/briefs', async (ctx) => {
    const id = createBrief({
      kind: ctx.body.kind === 'advice' ? 'advice' : 'theme',
      title: ctx.body.title,
      brief: ctx.body.brief,
      tag: ctx.body.tag,
      startsAt: Number(ctx.body.startsAt) || 0,
      endsAt: Number(ctx.body.endsAt) || 0,
      createdBy: ctx.user.id,
    });
    return { id, message: '命题已发布' };
  }, { auth: 'admin', limit: 8 * 1024 });

  /** 关闭命题 */
  add('POST', '/api/admin/briefs/:id/close', async (ctx) => {
    const id = clampInt(ctx.params.id, 1, 1e9, 0);
    closeBrief(id);
    return { message: '命题已关闭' };
  }, { auth: 'admin', limit: 8 * 1024 });

  /** 结算主题挑战：按点赞第一名单独 +200 积分 */
  add('POST', '/api/admin/briefs/:id/settle', async (ctx) => {
    const id = clampInt(ctx.params.id, 1, 1e9, 0);
    const r = settleBrief(id);
    return {
      ...r,
      message: r.points ? `冠军已获得 ${r.points} 积分` : r.alreadyPaid ? '该命题已结算过' : '还没有人参赛',
    };
  }, { auth: 'admin', limit: 8 * 1024 });

  /** 手动把作品挂到命题下（练习场命题用；主题挑战发布时自动参赛） */
  add('POST', '/api/briefs/:id/join', async (ctx) => {
    const id = clampInt(ctx.params.id, 1, 1e9, 0);
    const workId = clampInt(ctx.body.workId, 1, 1e9, 0);
    if (!workId) throw new HttpError(400, '请选择作品');
    joinBrief(id, workId, ctx.user.id, ctx.body.note);
    return { message: '已加入命题' };
  }, { auth: 'user', limit: 8 * 1024 });
}
