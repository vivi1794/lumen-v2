/**
 * 路由聚合
 * ---------------------------------------------------------------
 * 每个子模块导出 register(add)；本文件负责按顺序调用。
 * 顺序即匹配优先级——具体路径必须排在通配路径之前。
 */
import { register as registerAuth } from './auth.js';
import { register as registerAdminAuth } from './adminAuth.js';
import { register as registerLegal } from './legal.js';
import { register as registerWorks } from './works.js';
import { register as registerUploads } from './uploads.js';
import { register as registerComments } from './comments.js';
import { register as registerEvents } from './events.js';
import { register as registerUsers } from './users.js';
import { register as registerUsersearch } from './usersearch.js';
import { register as registerArena } from './arena.js';
import { register as registerBriefs } from './briefs.js';
import { register as registerRewards } from './rewards.js';
import { register as registerReports } from './reports.js';
import { register as registerSocial } from './social.js';
import { register as registerSms } from './sms.js';
import { register as registerFollows } from './follows.js';
import { register as registerCurations } from './curations.js';
import { register as registerRealname } from './realname.js';
import { register as registerAdmin } from './admin.js';
import { register as registerRisk } from './risk.js';
import { register as registerModeration } from './moderation.js';
import { register as registerSystem } from './system.js';

export function registerAll(add) {
  registerAuth(add);
  registerAdminAuth(add);
  registerLegal(add);
  registerWorks(add);
  registerUploads(add);
  registerComments(add);
  registerEvents(add);
  registerUsers(add);
  registerUsersearch(add);
  registerArena(add);
  registerBriefs(add);
  registerRewards(add);
  registerReports(add);
  registerSocial(add);
  registerSms(add);
  registerFollows(add);
  registerCurations(add);
  registerRealname(add);
  registerAdmin(add);
  registerRisk(add);
  registerModeration(add);
  registerSystem(add);
}
