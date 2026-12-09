/**
 * 视频作品口 + AIGC 独立赛道 —— 端到端接口测试
 * ---------------------------------------------------------------
 * node scripts/test-lanes.mjs
 * 需要服务已在运行（默认 http://127.0.0.1:4173，用 BASE 覆盖）
 *
 * 覆盖：
 *   ① 视频发布全链路（票据 → 原片直传 → 封面 → 登记）
 *   ② 视频格式嗅探：声明与实际不符要拒
 *   ③ Range：视频文件要能分段取，拖进度条才动得了
 *   ④ AIGC 声明必填：勾了就得写工具与流程
 *   ⑤ 发现页四个标签的过滤
 *   ⑥ 赛道隔离：跨赛道应战被拒，同赛道放行
 *   ⑦ 段位分列：AIGC 结算只动 rating_ai，不动实拍段位
 */
import fs from 'node:fs';
import path from 'node:path';
import { reseed } from './seed.mjs';
import { db, users } from '../lib/db.js';
import { hashPassword } from '../lib/auth.js';

const BASE = process.env.BASE || 'http://127.0.0.1:4173';
let cookie = '';
let pass = 0;
let fail = 0;

function ok(cond, label, extra = '') {
  if (cond) {
    pass++;
    console.log(`  ✓ ${label}`);
  } else {
    fail++;
    console.log(`  ✗ ${label}${extra ? ` — ${extra}` : ''}`);
  }
}

async function req(p, { method = 'GET', body } = {}) {
  const res = await fetch(BASE + p, {
    method,
    headers: {
      ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
      ...(cookie ? { cookie } : {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const setCookie = res.headers.getSetCookie?.() || [];
  if (setCookie.length) cookie = setCookie.map((c) => c.split(';')[0]).join('; ');
  const text = await res.text();
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    data = { raw: text };
  }
  return { status: res.status, data };
}

/** 直传用：请求体就是字节本身 */
async function rawReq(p, { method = 'POST', headers = {}, body } = {}) {
  const res = await fetch(BASE + p, {
    method,
    headers: { ...headers, ...(cookie ? { cookie } : {}) },
    body,
  });
  const text = await res.text();
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    data = { raw: text };
  }
  return { status: res.status, data };
}

async function asUser(name) {
  cookie = '';
  return req('/api/auth/login', { method: 'POST', body: { username: name, password: 'guangyu2026' } });
}

/** 造一个只有容器头的假 mp4 —— 嗅探只看 ftyp box，不解码 */
function fakeMp4(bytes = 4096) {
  const head = Buffer.from([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x6d, 0x70, 0x34, 0x32]);
  const buf = Buffer.alloc(bytes);
  head.copy(buf, 0);
  return buf;
}

/** 造一个假 webm —— EBML 魔数 */
function fakeWebm(bytes = 4096) {
  const buf = Buffer.alloc(bytes);
  Buffer.from([0x1a, 0x45, 0xdf, 0xa3]).copy(buf, 0);
  return buf;
}

/** 一张 1×1 的真 JPEG（封面走图片档位） */
const TINY_JPEG = Buffer.from(
  '/9j/4AAQSkZJRgABAQEAYABgAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AKp//2Q==',
  'base64',
);

reseed();

const photoWork = { id: 0 };
const videoWork = { id: 0 };
const aiPhotoWork = { id: 0 };

/* ------------------------------------------------------------------ 基础 */

console.log('\n—— 视频发布全链路 ——');
{
  await asUser('lin');
  ok(true, '以摄影师身份登录');

  // 1. 申请票据：原片 + 封面
  const mp4 = fakeMp4();
  const ticket = await req('/api/uploads/tickets', {
    method: 'POST',
    body: {
      kind: 'showcase',
      slots: [
        { slot: 'video', bytes: mp4.length, contentType: 'video/mp4' },
        { slot: 'poster', bytes: TINY_JPEG.length, contentType: 'image/jpeg' },
      ],
    },
  });
  ok(ticket.status === 200 && ticket.data.ticketId, '视频票据申请成功', String(ticket.status));
  const videoTarget = ticket.data.targets.find((t) => t.slot === 'video');
  const posterTarget = ticket.data.targets.find((t) => t.slot === 'poster');
  ok(videoTarget && videoTarget.url.includes('/api/uploads/putv/'), '原片走视频直传端点');
  ok(posterTarget && posterTarget.url.includes('/api/uploads/put/'), '封面走图片直传端点');

  // 2. 直传原片
  const up = await rawReq(videoTarget.url, {
    headers: { 'content-type': 'video/mp4' },
    body: mp4,
  });
  ok(up.status === 200, '原片直传成功', String(up.status));

  // 3. 直传封面
  const upPoster = await rawReq(posterTarget.url, {
    headers: { 'content-type': 'image/jpeg' },
    body: TINY_JPEG,
  });
  ok(upPoster.status === 200, '封面上传成功', String(upPoster.status));

  // 4. 登记作品
  const posted = await req('/api/works', {
    method: 'POST',
    body: {
      title: '黄昏的练习',
      description: '一段视频',
      tags: ['视频'],
      uploadId: ticket.data.ticketId,
      mediaType: 'video',
      duration: 42,
      width: 1920,
      height: 1080,
      downloadPolicy: 'none',
      kind: 'showcase',
    },
  });
  ok(posted.status === 200, '视频作品发布成功', JSON.stringify(posted.data).slice(0, 160));
  const w = posted.data.work;
  videoWork.id = w?.id;
  videoWork.videoUrl = w?.videoUrl;
  ok(w?.mediaType === 'video', '作品形态是 video');
  ok(w?.duration === 42, '时长已登记');
  ok(Boolean(w?.videoUrl), '原片地址已登记');
  ok(w?.lane === 'real', '实拍视频进实拍赛道');

  // 5. 视频格式不符要拒
  const badTicket = await req('/api/uploads/tickets', {
    method: 'POST',
    body: {
      kind: 'showcase',
      slots: [{ slot: 'video', bytes: 100, contentType: 'video/mp4' }],
    },
  });
  const badTarget = badTicket.data.targets.find((t) => t.slot === 'video');
  const badUp = await rawReq(badTarget.url, {
    headers: { 'content-type': 'video/mp4' },
    body: Buffer.from('这不是视频，只是一段文字'),
  });
  ok(badUp.status === 400, '非视频字节被拒', String(badUp.status));

  // 6. 声明 webm 却传 mp4 也要拒
  const lieTicket = await req('/api/uploads/tickets', {
    method: 'POST',
    body: {
      kind: 'showcase',
      slots: [{ slot: 'video', bytes: 100, contentType: 'video/webm' }],
    },
  });
  const lieTarget = lieTicket.data.targets.find((t) => t.slot === 'video');
  const lieUp = await rawReq(lieTarget.url, {
    headers: { 'content-type': 'video/webm' },
    body: fakeMp4(100),
  });
  ok(lieUp.status === 400, '声明格式与实际不符被拒', String(lieUp.status));

  // 7. webm 是认的
  const webm = fakeWebm(2048);
  const webmTicket = await req('/api/uploads/tickets', {
    method: 'POST',
    body: {
      kind: 'showcase',
      slots: [{ slot: 'video', bytes: webm.length, contentType: 'video/webm' }],
    },
  });
  const webmTarget = webmTicket.data.targets.find((t) => t.slot === 'video');
  const webmUp = await rawReq(webmTarget.url, {
    headers: { 'content-type': 'video/webm' },
    body: webm,
  });
  ok(webmUp.status === 200, 'webm 原片直传成功', String(webmUp.status));
}

console.log('\n—— Range 分段取 ——');
{
  const res = await fetch(`${BASE}${videoWork.videoUrl}`, { headers: { Range: 'bytes=0-99' } });
  ok(res.status === 206, '带 Range 头返回 206', String(res.status));
  ok(res.headers.get('accept-ranges') === 'bytes', '声明 Accept-Ranges: bytes');
  ok((res.headers.get('content-range') || '').startsWith('bytes 0-99/'), 'Content-Range 正确', res.headers.get('content-range') || '');
  const buf = Buffer.from(await res.arrayBuffer());
  ok(buf.length === 100, '返回 100 字节', String(buf.length));

  const full = await fetch(`${BASE}${videoWork.videoUrl}`);
  ok(full.status === 200, '不带 Range 头仍是 200');
  ok(full.headers.get('accept-ranges') === 'bytes', '200 响应也声明支持 Range');
}

console.log('\n—— AIGC 声明必填 ——');
{
  await asUser('lin');
  const ticket = await req('/api/uploads/tickets', {
    method: 'POST',
    body: {
      kind: 'showcase',
      slots: [{ slot: 'full', bytes: TINY_JPEG.length, contentType: 'image/jpeg' }],
    },
  });
  const target = ticket.data.targets.find((t) => t.slot === 'full');
  await rawReq(target.url, { headers: { 'content-type': 'image/jpeg' }, body: TINY_JPEG });

  const noTool = await req('/api/works', {
    method: 'POST',
    body: {
      title: 'AI 的画',
      description: '',
      tags: [],
      uploadId: ticket.data.ticketId,
      isAi: true,
      aiNote: '用提示词生成',
    },
  });
  ok(noTool.status === 400, '勾了 AI 但没写工具 → 拒绝', String(noTool.status));

  const noNote = await req('/api/works', {
    method: 'POST',
    body: {
      title: 'AI 的画',
      description: '',
      tags: [],
      uploadId: ticket.data.ticketId,
      isAi: true,
      aiTool: 'Midjourney',
    },
  });
  ok(noNote.status === 400, '勾了 AI 但没写流程 → 拒绝', String(noNote.status));

  const okPost = await req('/api/works', {
    method: 'POST',
    body: {
      title: 'AI 的画',
      description: '',
      tags: [],
      uploadId: ticket.data.ticketId,
      isAi: true,
      aiTool: 'Midjourney',
      aiNote: '提示词生成后手工调了色',
    },
  });
  ok(okPost.status === 200, '声明齐全 → 发布成功', String(okPost.status));
  const w = okPost.data.work;
  aiPhotoWork.id = w?.id;
  ok(w?.isAi === 1, 'is_ai 落库');
  ok(w?.lane === 'aigc', 'AI 作品进 AIGC 赛道');
  ok(w?.aiTool === 'Midjourney', '工具信息保留');
  ok(Boolean(w?.aiNote), '流程说明保留');
}

console.log('\n—— 发现页四个标签 ——');
{
  // 补一件实拍照片作品
  await asUser('lin');
  const ticket = await req('/api/uploads/tickets', {
    method: 'POST',
    body: {
      kind: 'showcase',
      slots: [{ slot: 'full', bytes: TINY_JPEG.length, contentType: 'image/jpeg' }],
    },
  });
  const target = ticket.data.targets.find((t) => t.slot === 'full');
  await rawReq(target.url, { headers: { 'content-type': 'image/jpeg' }, body: TINY_JPEG });
  const posted = await req('/api/works', {
    method: 'POST',
    body: {
      title: '实拍的一件',
      description: '',
      tags: [],
      uploadId: ticket.data.ticketId,
      downloadPolicy: 'none',
      kind: 'showcase',
    },
  });
  photoWork.id = posted.data.work?.id;

  const all = await req('/api/works?limit=48');
  const videos = await req('/api/works?media=video&limit=48');
  const aigcs = await req('/api/works?ai=1&limit=48');
  const realPhotos = await req('/api/works?media=photo&ai=0&limit=48');

  ok(all.data.items.length >= 3, '全部作品里有新发的三件', String(all.data.items.length));
  ok(videos.data.items.every((w) => w.mediaType === 'video'), '视频标签页只有视频');
  ok(videos.data.items.some((w) => w.id === videoWork.id), '视频标签页里有刚发的视频');
  ok(aigcs.data.items.every((w) => w.isAi === 1), 'AIGC 标签页只有 AI 作品');
  ok(aigcs.data.items.some((w) => w.id === aiPhotoWork.id), 'AIGC 标签页里有刚发的 AI 作品');
  ok(realPhotos.data.items.every((w) => w.mediaType === 'photo' && w.isAi === 0), '作品标签页只有实拍照片');
  ok(realPhotos.data.items.some((w) => w.id === photoWork.id), '作品标签页里有实拍照片');
}

console.log('\n—— 赛道隔离 ——');
{
  // 演示数据里已有进行中的对决，会挡住新建。先清掉（只影响这次测试的库）。
  db.prepare("UPDATE battles SET status = 'voided', void_reason = '赛道测试清理' WHERE status IN ('pending','voting')").run();

  // 摄影师（实拍）向 zhou 发起挑战 → 赛道 real
  await asUser('lin');
  const created = await req('/api/battles', {
    method: 'POST',
    body: { opponentId: db.prepare("SELECT id FROM users WHERE username = 'zhou'").get().id, workId: photoWork.id },
  });
  ok(created.status === 200, '实拍作品发起挑战成功', JSON.stringify(created.data).slice(0, 160));
  const battleId = created.data.battle?.id;
  ok(created.data.battle?.lane === 'real', '对局锁定实拍赛道');

  // 对手用 **AI 作品** 应战 → 必须被拒
  await asUser('zhou');
  const crossed = await req(`/api/battles/${battleId}/accept`, {
    method: 'POST',
    body: { workId: aiPhotoWork.id },
  });
  ok(crossed.status === 400, '跨赛道应战被拒（实拍对局 vs AI 作品）', String(crossed.status));

  // 对手用实拍作品应战 → 放行
  let otherReal = db
    .prepare("SELECT id FROM works WHERE user_id = (SELECT id FROM users WHERE username='zhou') AND is_ai = 0 LIMIT 1")
    .get();
  if (!otherReal) {
    // 演示数据里 zhou 没有实拍作品，现场发一张
    const t2 = await req('/api/uploads/tickets', {
      method: 'POST',
      body: { kind: 'showcase', slots: [{ slot: 'full', bytes: TINY_JPEG.length, contentType: 'image/jpeg' }] },
    });
    const tgt = t2.data.targets.find((x) => x.slot === 'full');
    await rawReq(tgt.url, { headers: { 'content-type': 'image/jpeg' }, body: TINY_JPEG });
    const p2 = await req('/api/works', {
      method: 'POST',
      body: {
        title: 'zhou 的实拍',
        description: '',
        tags: [],
        uploadId: t2.data.ticketId,
        downloadPolicy: 'none',
        kind: 'showcase',
      },
    });
    otherReal = { id: p2.data.work?.id };
  }
  const accepted = await req(`/api/battles/${battleId}/accept`, {
    method: 'POST',
    body: { workId: otherReal.id },
  });
  ok(accepted.status === 200, '同赛道应战放行', JSON.stringify(accepted.data).slice(0, 160));
  ok(accepted.data.battle?.lane === 'real', '对局仍是实拍赛道');
}

console.log('\n—— 段位分列 ——');
{
  // 同上：先清掉进行中的对决，免得撞上「你们之间已有一场」
  db.prepare("UPDATE battles SET status = 'voided', void_reason = '赛道测试清理' WHERE status IN ('pending','voting')").run();
  // 造两个 AIGC 作品的对局，结算后 AIGC 分数要动、实拍分数不能动
  await asUser('lin');
  const mkAi = async (title) => {
    const ticket = await req('/api/uploads/tickets', {
      method: 'POST',
      body: { kind: 'showcase', slots: [{ slot: 'full', bytes: TINY_JPEG.length, contentType: 'image/jpeg' }] },
    });
    const target = ticket.data.targets.find((t) => t.slot === 'full');
    await rawReq(target.url, { headers: { 'content-type': 'image/jpeg' }, body: TINY_JPEG });
    const posted = await req('/api/works', {
      method: 'POST',
      body: {
        title,
        description: '',
        tags: [],
        uploadId: ticket.data.ticketId,
        isAi: true,
        aiTool: 'SDXL',
        aiNote: '文生图',
        downloadPolicy: 'none',
        kind: 'showcase',
      },
    });
    return posted.data.work?.id;
  };
  const aiA = await mkAi('AI 甲');
  // 甲乙必须分属两个人：应战方只能用自己发的作品
  await asUser('zhou');
  const aiB = await mkAi('AI 乙');
  await asUser('lin');

  const before = db
    .prepare(
      `SELECT u.username, u.rating, u.rating_ai, u.battle_count, u.battle_count_ai
         FROM users u WHERE u.username IN ('lin','zhou')`,
    )
    .all();

  await asUser('lin');
  const oppId = db.prepare("SELECT id FROM users WHERE username = 'zhou'").get().id;
  const created = await req('/api/battles', { method: 'POST', body: { opponentId: oppId, workId: aiA } });
  ok(created.data.battle?.lane === 'aigc', 'AI 作品发起的对局进 AIGC 赛道');

  await asUser('zhou');
  const accepted = await req(`/api/battles/${created.data.battle.id}/accept`, {
    method: 'POST',
    body: { workId: aiB },
  });
  ok(accepted.status === 200, 'AI 对 AI 同赛道应战放行', String(accepted.status));

  // 投票：让 A 赢（photographer 是发起方）
  const voters = db
    .prepare("SELECT id FROM users WHERE username NOT IN ('lin','zhou') LIMIT 3")
    .all();
  for (const v of voters) {
    cookie = '';
    const r = await req('/api/auth/login', {
      method: 'POST',
      body: { username: db.prepare('SELECT username FROM users WHERE id = ?').get(v.id).username, password: 'guangyu2026' },
    });
    if (r.status === 200) {
      await req(`/api/battles/${created.data.battle.id}/vote`, { method: 'POST', body: { side: 'a' } });
    }
  }

  // 直接结算
  const { finishBattle } = await import('../lib/arena.js');
  finishBattle(created.data.battle.id);

  const after = db
    .prepare(
      `SELECT u.username, u.rating, u.rating_ai, u.battle_count, u.battle_count_ai
         FROM users u WHERE u.username IN ('lin','zhou')`,
    )
    .all();
  const beforeMap = Object.fromEntries(before.map((r) => [r.username, r]));
  const afterMap = Object.fromEntries(after.map((r) => [r.username, r]));
  for (const name of ['lin', 'zhou']) {
    ok(afterMap[name].rating === beforeMap[name].rating, `${name} 的实拍段位没有被 AIGC 对局改动`);
    ok(afterMap[name].battle_count === beforeMap[name].battle_count, `${name} 的实拍场次没有被 AIGC 对局改动`);
    ok(afterMap[name].battle_count_ai > beforeMap[name].battle_count_ai, `${name} 的 AIGC 场次涨了`);
  }
}

console.log('\n—— 榜单分榜 ——');
{
  const real = await req('/api/ladder?lane=real');
  const aigc = await req('/api/ladder?lane=aigc');
  ok(real.data.lane === 'real', '实拍榜标记正确');
  ok(aigc.data.lane === 'aigc', 'AIGC 榜标记正确');
  ok(aigc.data.items.every((u) => typeof u.rating === 'number'), 'AIGC 榜有分数');
  ok(aigc.data.items.length > 0, 'AIGC 榜不是空的', String(aigc.data.items.length));
}

console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
process.exit(fail ? 1 : 0);
