/**
 * 孤儿文件回收
 * ---------------------------------------------------------------
 * 背景：上传文件以 `w-<时间戳>-<随机>` 命名，从不清理。
 * 作品改软删除后文件仍需保留（已结算的对决还要显示配图），
 * 所以「被引用」判定不能只看 published 状态。
 *
 * 引用集合 = works.file / works.file_md / works.thumb / works.video_url（**含软删除的作品**）
 *          + events.cover + rewards.image + curations.cover
 *
 * ⚠️ video_url 必须在内（迁移 v17 引入的视频原片字段）。
 *    漏了它，视频原片会被当成孤儿删掉 —— 作品行还在、文件没了，
 *    卡片点开就是 404，而且**用户完全不知道自己上传的视频没了**。
 *
 * 安全约束：
 * 1. 只删「没有任何引用」的文件
 * 2. 只删创建时间超过 minAgeMs 的文件（默认 1 小时），
 *    避免把正在上传、还没提交作品的临时文件删掉
 * 3. 默认只扫描本地磁盘；对象存储由后端自己管生命周期，不在这里动
 */
import fs from 'node:fs';
import path from 'node:path';
import { UPLOAD_DIR, db, uploadTickets } from './db.js';
import { getStorage } from './storage.js';

/** 收集所有被引用的上传文件名（basename） */
export function referencedNames() {
  const set = new Set();
  const add = (u) => {
    if (typeof u === 'string' && u.startsWith('/uploads/')) set.add(path.basename(u));
  };
  // 注意：这里查的是「全部作品」，不筛 status。
  // 软删除（status='removed'）的作品仍要保留配图 —— 已结算的对决记录还指着它。
  for (const r of db.prepare('SELECT file, file_md, thumb, video_url FROM works').all()) {
    add(r.file);
    add(r.file_md);
    add(r.thumb);
    add(r.video_url); // ← 视频原片（迁移 v17）
  }
  for (const r of db.prepare("SELECT cover FROM events WHERE cover <> ''").all()) add(r.cover);
  for (const r of db.prepare("SELECT image FROM rewards WHERE image <> ''").all()) add(r.image);
  for (const r of db.prepare("SELECT cover FROM curations WHERE cover <> ''").all()) add(r.cover);
  return set;
}

/**
 * 扫描并（可选）删除孤儿文件。
 * @param {{minAgeMs?:number, dryRun?:boolean, storage?:object}} opts
 * @returns {{scanned:number, referenced:number, removed:string[], kept:string[], skipped?:string}}
 */
export function collectOrphanFiles({ minAgeMs = 3600_000, dryRun = false, storage = getStorage() } = {}) {
  const usage = storage.usage();
  if (usage.kind !== 'local') {
    return { scanned: 0, referenced: 0, removed: [], kept: [], skipped: '对象存储由后端管生命周期，本地不做扫描' };
  }

  const referenced = referencedNames();
  const now = Date.now();
  const removed = [];
  const kept = [];
  let removedBytes = 0;
  let keptBytes = 0;

  for (const name of usage.names) {
    if (referenced.has(name)) continue;
    let st;
    try {
      st = fs.statSync(path.join(UPLOAD_DIR, name));
    } catch {
      continue;
    }
    // 太新的文件可能是「已直传、还没提交作品」的中间态，先放过
    if (now - st.mtimeMs < minAgeMs) {
      kept.push(name);
      keptBytes += st.size;
      continue;
    }
    if (!dryRun) storage.remove(`/uploads/${name}`);
    removed.push(name);
    removedBytes += st.size;
  }

  return {
    scanned: usage.names.length,
    referenced: referenced.size,
    removed,
    kept,
    removedBytes,
    keptBytes,
  };
}

/** 过期票据顺手续掉（和孤儿文件一起清，省一次巡检） */
export function expireStaleTickets() {
  try {
    return uploadTickets.expirePending(Date.now());
  } catch {
    return 0;
  }
}

/**
 * 常规巡检：回收孤儿文件 + 过期票据。
 * 启动时延迟跑一次，之后定时跑。
 */
export function startGarbageCollector({ intervalMs = 6 * 3600_000, delayMs = 30_000 } = {}) {
  if (process.env.GUANGYU_GC === 'off') {
    console.log('[gc] 已关闭（GUANGYU_GC=off）');
    return null;
  }
  const run = () => {
    try {
      const expired = expireStaleTickets();
      const r = collectOrphanFiles();
      if (r.removed.length || expired) {
        console.log(`[gc] 回收孤儿文件 ${r.removed.length} 个、过期票据 ${expired} 个`);
      }
    } catch (err) {
      console.error('[gc] 巡检失败:', err.message);
    }
  };
  const t0 = setTimeout(run, delayMs);
  t0.unref?.();
  const timer = setInterval(run, intervalMs);
  timer.unref?.();
  return timer;
}
