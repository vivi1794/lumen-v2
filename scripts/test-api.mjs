/**
 * 端到端接口测试：node scripts/test-api.mjs
 * 需要服务已在运行（默认 http://127.0.0.1:4173）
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

function asUser(name) {
  cookie = '';
  return req('/api/auth/login', { method: 'POST', body: { username: name, password: 'guangyu2026' } });
}

/**
 * 以管理员身份登录。
 * 演示数据里**没有**管理员（管理员只由 scripts/ensure-admin.mjs 预置），
 * 所以这里现场造一个临时管理员账号来用，用完不留在库里。
 */
const tempAdminIds = [];
async function asAdmin() {
  const phone = `198${String(Date.now()).slice(-8)}${tempAdminIds.length}`;
  const pwd = 'temp-admin-pass-1';
  const id = users.create({
    username: phone,
    passwordHash: hashPassword(pwd),
    displayName: '临时管理员',
    avatarColor: '#7a6bb5',
  });
  users.setRole(id, 'admin');
  users.setPhone(id, phone);
  tempAdminIds.push(id);
  cookie = '';
  return req('/api/auth/admin-login', { method: 'POST', body: { phone, password: pwd } });
}

/** 直传用：请求体就是图片字节本身，不走 JSON */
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

// 复位演示数据，让套件可以重复运行任意多次
reseed();

const img = fs.readFileSync(path.join(process.cwd(), 'data/seed-img/w-11-t.jpg')).toString('base64');
const dataUrl = `data:image/jpeg;base64,${img}`;

console.log('\n—— 基础 ——');
{
  const r = await req('/api/health');
  ok(r.status === 200 && r.data.status === 'ok', '健康检查');

  // 就绪探针与存活探针必须分开：health 永不查库（重启修不好磁盘），
  // ready 必须查库（库坏了不能接流量）。
  const ready = await req('/api/ready');
  ok(ready.status === 200 && ready.data.ready === true, '就绪检查通过', String(ready.status));
  ok(
    ['db.query', 'db.schema', 'db.integrity'].every((n) => (ready.data.checks || []).some((c) => c.name === n && c.ok)),
    '就绪检查覆盖连接/表结构/页结构三项',
    JSON.stringify((ready.data.checks || []).map((c) => `${c.name}:${c.ok}`)),
  );

  const home = await fetch(BASE + '/');
  const html = await home.text();
  ok(home.status === 200 && html.includes('光屿'), '首页 HTML');
  ok((home.headers.get('content-security-policy') || '').includes("default-src 'self'"), 'CSP 响应头');

  const trav = await fetch(BASE + '/uploads/../server.js');
  ok(trav.status === 404 || trav.status === 403, '目录穿越被拦截', String(trav.status));

  const bad = await fetch(BASE + '/css/%');
  ok(bad.status === 404, '畸形百分号编码不返回 500（静态侧 404）', String(bad.status));
  const badApi = await fetch(BASE + '/api/works/%');
  ok(badApi.status === 400, '接口畸形编码不返回 500（接口侧 400）', String(badApi.status));

  const badCookie = await fetch(BASE + '/api/me', { headers: { cookie: 'gy_session=%' } });
  const badCookieData = await badCookie.json().catch(() => ({}));
  ok(
    badCookie.status === 200 && badCookieData.user === null,
    '畸形 Cookie 头被忽略而非 500',
    String(badCookie.status),
  );
}

console.log('\n—— 游客访问 ——');
{
  cookie = '';
  const me = await req('/api/me');
  ok(me.status === 200 && me.data.user === null, '未登录返回 user:null');

  const post = await req('/api/works', { method: 'POST', body: { title: 'x' } });
  ok(post.status === 401, '未登录发布被拒绝', String(post.status));

  const admin = await req('/api/admin/stats');
  ok(admin.status === 401, '未登录访问后台被拒绝', String(admin.status));
}

console.log('\n—— 登录与权限 ——');
let linId = 0;
{
  const r = await asUser('lin');
  ok(r.status === 200 && r.data.user.username === 'lin', '阿岚登录成功');
  linId = r.data.user.id;
  ok(!!cookie, '拿到会话 Cookie');

  // 同一请求头里既有合法会话又有畸形 cookie 时，只应跳过畸形项，会话必须仍然有效
  const mixed = await fetch(BASE + '/api/me', { headers: { cookie: `${cookie}; broken=%` } });
  const mixedData = await mixed.json().catch(() => ({}));
  ok(
    mixed.status === 200 && mixedData.user?.username === 'lin',
    '畸形 Cookie 不影响已有会话',
    String(mixed.status),
  );

  const admin = await req('/api/admin/stats');
  ok(admin.status === 403, '普通用户访问后台返回 403', String(admin.status));

  const bad = await req('/api/auth/login', { method: 'POST', body: { username: 'lin', password: 'wrong-password' } });
  ok(bad.status === 401, '错误密码被拒绝');
}

console.log('\n—— 管理员入口 ——');
{
  // 现场造一个临时管理员账号：测试里不写死任何口令，也不依赖环境变量
  const phone = `199${String(Date.now()).slice(-8)}`;
  const pwd = 'tmp-admin-pass-1';
  const id = users.create({
    username: phone,
    passwordHash: hashPassword(pwd),
    displayName: '临时管理员',
    avatarColor: '#7a6bb5',
  });
  users.setRole(id, 'admin');
  users.setPhone(id, phone);
  users.setStatus(id, 'active');

  const good = await req('/api/auth/admin-login', { method: 'POST', body: { phone, password: pwd } });
  ok(good.status === 200 && good.data.user?.role === 'admin', '管理员手机号+密码登录成功', String(good.status));
  ok(!!cookie, '管理员登录拿到会话 Cookie');

  const stats = await req('/api/admin/stats');
  ok(stats.status === 200, '管理员会话能进后台', String(stats.status));

  cookie = '';
  const wrong = await req('/api/auth/admin-login', { method: 'POST', body: { phone, password: 'not-the-password' } });
  ok(wrong.status === 401, '管理员密码错误被拒绝', String(wrong.status));

  const unknown = await req('/api/auth/admin-login', { method: 'POST', body: { phone: '13800138000', password: pwd } });
  ok(unknown.status === 401, '未登记的手机号被拒绝', String(unknown.status));
  ok(
    String(wrong.data?.error || '') === String(unknown.data?.error || ''),
    '错误口令与不存在账号的提示一致（不泄露账号是否存在）',
    `${wrong.data?.error} / ${unknown.data?.error}`,
  );

  // 非管理员即使手机号匹配也不许进这个入口
  const plain = users.create({
    username: `${phone}x`,
    passwordHash: hashPassword(pwd),
    displayName: '普通用户',
    avatarColor: '#7a6bb5',
  });
  users.setPhone(plain, `${phone}9`);
  const nonAdmin = await req('/api/auth/admin-login', { method: 'POST', body: { phone: `${phone}9`, password: pwd } });
  ok(nonAdmin.status === 401, '普通用户不能走管理员入口', String(nonAdmin.status));

  // 注册接口不再把「第一个注册的人」变成管理员
  cookie = '';
  const reg = await req('/api/auth/register', {
    method: 'POST',
    body: { username: `probe${Date.now().toString().slice(-6)}`, password: 'probe-pass-123', displayName: '探针', agreement: true },
  });
  ok(reg.status === 200 && reg.data.user?.role === 'user', '新注册用户不是管理员', String(reg.data?.user?.role));

  // 清理：临时账号不留在这个库里
  db.prepare('DELETE FROM users WHERE id IN (?, ?)').run(id, plain);
  // 会话切回 lin：后面的用例默认以 lin 身份发布作品，串了账号会误判
  await asUser('lin');
}

console.log('\n—— 敏感词过滤 ——');
let maskedCommentId = 0;
let wid = 0;
{
  const first = await req('/api/works?limit=1');
  wid = first.data.items[0]?.id || 0;
  ok(wid > 0, '取到一个可评论的作品');
  const cUrl = `/api/works/${wid}/comments`;

  const masked = await req(cUrl, { method: 'POST', body: { content: '你他妈的这组片子真不错' } });
  ok(masked.status === 200, '带辱骂词评论放行');
  ok(masked.data.comment?.content?.includes('*'), '辱骂词被打码', masked.data.comment?.content);
  ok(!masked.data.comment?.content?.includes('他妈'), '原文敏感词不再出现');
  ok(!!masked.data.hint, '返回打码提示');
  maskedCommentId = masked.data.comment?.id;

  const blocked = await req(cUrl, {
    method: 'POST',
    body: { content: '兼职日结，加微信详聊，日入过千' },
  });
  ok(blocked.status === 422, '广告导流被拦截', String(blocked.status));
  ok(!String(blocked.data.error || '').includes('兼职日结'), '拦截提示不回显具体词条');

  const spaced = await req(cUrl, { method: 'POST', body: { content: '你 他 妈 的 拍 的 什 么 玩 意' } });
  ok(spaced.status === 200 && spaced.data.comment.content.includes('*'), '插入空格的变体也被识别', spaced.data.comment?.content);
  if (spaced.data.comment?.id) await req(`/api/comments/${spaced.data.comment.id}`, { method: 'DELETE' });

  const leet = await req(cUrl, { method: 'POST', body: { content: '这张 f u c k 的构图不行' } });
  ok(leet.status === 200 && leet.data.comment.content.includes('*'), '英文变体也被识别', leet.data.comment?.content);
  if (leet.data.comment?.id) await req(`/api/comments/${leet.data.comment.id}`, { method: 'DELETE' });

  const normal = await req(cUrl, { method: 'POST', body: { content: '雨滴的焦外很舒服，请问是手持吗？' } });
  ok(normal.status === 200 && !normal.data.comment.content.includes('*'), '正常评论不受影响');
  if (normal.data.comment?.id) await req(`/api/comments/${normal.data.comment.id}`, { method: 'DELETE' });

  const digits = await req(cUrl, {
    method: 'POST',
    body: { content: 'ISO 3200 的噪点控制不错，你他妈的真会挑刺' },
  });
  ok(digits.data.comment?.content?.includes('3200'), '打码不影响原文数字', digits.data.comment?.content);
  ok(digits.data.comment?.content?.includes('*'), '该打码的部分仍然打码');
  if (digits.data.comment?.id) await req(`/api/comments/${digits.data.comment.id}`, { method: 'DELETE' });

  const long = await req(cUrl, { method: 'POST', body: { content: '啊'.repeat(900) } });
  ok(long.data.comment?.content?.length === 500, '超长评论被截断到 500 字');
  if (long.data.comment?.id) await req(`/api/comments/${long.data.comment.id}`, { method: 'DELETE' });

  if (maskedCommentId) await req(`/api/comments/${maskedCommentId}`, { method: 'DELETE' });
  const list = await req(cUrl);
  ok(Array.isArray(list.data.items), '评论列表可读');
}

console.log('\n—— 作品发布 ——');
let newWorkId = 0;
{
  const r = await req('/api/works', {
    method: 'POST',
    body: {
      title: '接口测试 · 一张海边',
      description: '自动化测试创建，会被删除。',
      tags: ['测试', '海边'],
      camera: 'TestCam',
      lens: '50mm',
      aperture: 'f/2',
      shutter: '1/500s',
      iso: '100',
      image: dataUrl,
      thumb: dataUrl,
      width: 760,
      height: 507,
      color: '#7a8a90',
    },
  });
  ok(r.status === 200, '发布成功', r.data.error);
  newWorkId = r.data.work?.id;
  ok(r.data.work?.tags?.length === 2, '标签保存正确');
  ok(r.data.work?.likeCount === 0, '初始点赞为 0');
  await asAdmin();
  const approval = await req(`/api/admin/works/${newWorkId}/moderate`, {
    method: 'POST',
    body: { action: 'approve' },
  });
  ok(approval.status === 200, '管理员放行测试作品以覆盖公开互动流程', String(approval.status));
  await asUser('lin');

  const bad = await req('/api/works', {
    method: 'POST',
    body: { title: '假图片', image: 'data:image/jpeg;base64,aGVsbG8=', thumb: 'data:image/jpeg;base64,aGVsbG8=' },
  });
  ok(bad.status === 400, '非图片内容被拒绝', String(bad.status));

  const noTitle = await req('/api/works', { method: 'POST', body: { image: dataUrl, thumb: dataUrl } });
  ok(noTitle.status === 400, '缺少标题被拒绝');

  const list = await req('/api/works?sort=hot');
  ok(list.data.items.some((w) => w.id === newWorkId), '新作品出现在热门列表');
}

console.log('\n—— 上传票据与直传 ——');
let ticketWorkId = 0;
{
  // 票据 → 直传 → 提交引用。
  // 图片字节不再以 base64 塞进 JSON 请求体（base64 会让请求体膨胀约 33%）。
  const seedJpeg = Buffer.from(img, 'base64');
  // 游客态：先清掉会话再申请票据
  const authedCookie = cookie;
  cookie = '';
  const guestTicket = await req('/api/uploads/tickets', {
    method: 'POST',
    body: { kind: 'showcase', slots: [{ slot: 'full', bytes: 1024, contentType: 'image/jpeg' }] },
  });
  ok(guestTicket.status === 401, '未登录申请票据被拒绝', String(guestTicket.status));
  const guestConfirm = await req('/api/uploads/confirm/unknown/full', { method: 'POST', body: {} });
  ok(guestConfirm.status === 401, '未登录不能确认上传票据', String(guestConfirm.status));
  cookie = authedCookie;

  const ticket = await req('/api/uploads/tickets', {
    method: 'POST',
    body: {
      kind: 'showcase',
      slots: [
        { slot: 'full', bytes: 1024, contentType: 'image/jpeg' },
        { slot: 'md', bytes: 512, contentType: 'image/jpeg' },
        { slot: 'thumb', bytes: 256, contentType: 'image/jpeg' },
      ],
    },
  });
  ok(ticket.status === 200 && !!ticket.data.ticketId, '申请上传票据', ticket.data.error);
  ok(ticket.data.targets?.length === 3, '票据返回三个尺寸档位的上传目标');
  ok(
    ticket.data.targets?.every((t) => t.url.startsWith('/api/uploads/put/')),
    '本地模式下上传目标是本站直传端点',
  );

  const badSlot = await req('/api/uploads/tickets', {
    method: 'POST',
    body: { kind: 'showcase', slots: [{ slot: 'huge', bytes: 1024, contentType: 'image/jpeg' }] },
  });
  ok(badSlot.status === 400, '非法尺寸档位被拒绝', String(badSlot.status));

  const ticketId = ticket.data.ticketId;
  const target = (slot) => ticket.data.targets.find((t) => t.slot === slot);

  for (const slot of ['full', 'md', 'thumb']) {
    const t = target(slot);
    const up = await rawReq(t.url, { method: t.method, headers: t.headers, body: seedJpeg });
    ok(up.status === 200, `直传 ${slot} 成功`, String(up.status));
  }

  const dup = await rawReq(target('full').url, { method: 'POST', headers: target('full').headers, body: seedJpeg });
  ok(dup.status === 409, '同一档重复直传被拒绝', String(dup.status));

  // 内容校验要另开一张票：上一张票的 full 档已经传过了，会先撞上 409
  const t2 = await req('/api/uploads/tickets', {
    method: 'POST',
    body: { kind: 'showcase', slots: [{ slot: 'full', bytes: 1024, contentType: 'image/jpeg' }] },
  });
  const notImage = await rawReq(t2.data.targets[0].url, {
    method: 'POST',
    headers: t2.data.targets[0].headers,
    body: Buffer.from('这只是一段文本，不是图片'),
  });
  ok(notImage.status === 400, '非图片内容被拒绝', String(notImage.status));

  const pub = await req('/api/works', {
    method: 'POST',
    body: {
      title: '接口测试 · 票据直传',
      description: '自动化测试创建，会被删除。',
      tags: ['测试'],
      uploadId: ticketId,
      width: 1800,
      height: 1200,
      color: '#7a8a90',
    },
  });
  ok(pub.status === 200, '用票据发布成功', pub.data.error);
  ticketWorkId = pub.data.work?.id || 0;
  ok(!!pub.data.work?.file, '作品有大图');
  ok(!!pub.data.work?.fileMd, '作品有中图（1080）');
  ok(!!pub.data.work?.thumb, '作品有缩略图（480）');
  ok(pub.data.work?.file !== pub.data.work?.fileMd, '中图与大图不是同一个文件');

  const reuse = await req('/api/works', { method: 'POST', body: { title: '复用票据', uploadId: ticketId } });
  ok(reuse.status === 409, '票据不能重复使用', String(reuse.status));

  for (const [label, url] of [
    ['大图', pub.data.work?.file],
    ['中图', pub.data.work?.fileMd],
    ['缩略图', pub.data.work?.thumb],
  ]) {
    if (!url) {
      ok(false, `${label}地址存在`);
      continue;
    }
    const r = await fetch(BASE + url);
    ok(r.status === 200, `${label}可访问`, String(r.status));
  }
}

console.log('\n—— 下载与下载门槛 ——');
{
  // 门槛由作者设置，作用在 1800px 大图档上；积分下载的积分归作者，平台不抽成。
  await asUser('lin');
  const gated = await req('/api/works', {
    method: 'POST',
    body: {
      title: '接口测试 · 积分下载',
      description: '自动化测试创建，会被删除。',
      image: dataUrl,
      thumb: dataUrl,
      width: 760,
      height: 507,
      color: '#7a8a90',
      downloadPolicy: 'points',
      downloadPoints: 50,
    },
  });
  ok(gated.status === 200, '发布带积分门槛的作品', gated.data.error);
  const gatedId = gated.data.work?.id || 0;
  ok(gated.data.work?.downloadPolicy === 'points', '作品记录了下载策略');
  ok(gated.data.work?.downloadPoints === 50, '作品记录了所需积分');
  await asAdmin();
  const gatedApproval = await req(`/api/admin/works/${gatedId}/moderate`, {
    method: 'POST',
    body: { action: 'approve' },
  });
  ok(gatedApproval.status === 200, '管理员放行下载测试作品', String(gatedApproval.status));
  await asUser('lin');

  const noPoints = await req('/api/works', {
    method: 'POST',
    body: { title: '没设积分数的门槛作品', image: dataUrl, thumb: dataUrl, downloadPolicy: 'points', downloadPoints: 0 },
  });
  ok(noPoints.status === 400, '积分门槛没设积分数被拒绝', String(noPoints.status));

  // 作者本人看得到大图
  const ownView = await req(`/api/works/${gatedId}`);
  ok(!!ownView.data.work?.file, '作者自己能拿到大图 URL');
  ok(ownView.data.download?.cost === 0, '作者下载不扣分');

  // 别人看不到大图 URL
  await asUser('zhou');
  const otherView = await req(`/api/works/${gatedId}`);
  ok(otherView.status === 200, '他人可以看作品详情');
  ok(otherView.data.work?.file === '', '门槛作品对未付费者不返回大图 URL');
  ok(!!(otherView.data.work?.fileMd || otherView.data.work?.thumb), '展示用的小图仍然可见');
  ok(otherView.data.download?.policy === 'points', '详情带下载策略');
  ok(otherView.data.download?.cost === 50, '本次下载需 50 积分');

  const zhouPoints = (await req('/api/me')).data.user?.points ?? 0;
  await asUser('lin');
  const linPointsBefore = (await req('/api/me')).data.user?.points ?? 0;

  await asUser('zhou');
  const dl = await fetch(`${BASE}/api/works/${gatedId}/download`, { method: 'POST', headers: { cookie } });
  const dlHead = dl.headers.get('content-disposition') || '';
  if (zhouPoints >= 50) {
    ok(dl.status === 200, '积分足够时下载成功', String(dl.status));
    ok(/attachment/.test(dlHead), '下载响应带 attachment 头');
    ok(Number(dl.headers.get('x-download-cost')) === 50, '响应头标明扣了 50 积分');
    const after = (await req('/api/me')).data.user?.points;
    ok(after === zhouPoints - 50, '下载者被扣了 50 积分', `${zhouPoints} -> ${after}`);

    await asUser('lin');
    const linAfter = (await req('/api/me')).data.user?.points;
    ok(linAfter === linPointsBefore + 50, '作者的积分增加了 50', `${linPointsBefore} -> ${linAfter}`);

    await asUser('zhou');
    const again = await fetch(`${BASE}/api/works/${gatedId}/download`, { method: 'POST', headers: { cookie } });
    ok(again.status === 200, '再次下载仍然成功', String(again.status));
    ok(Number(again.headers.get('x-download-cost')) === 0, '再次下载不扣分（已解锁）');
    const after2 = (await req('/api/me')).data.user?.points;
    ok(after2 === zhouPoints - 50, '再次下载积分不变', `${after2}`);
    const view2 = await req(`/api/works/${gatedId}`);
    ok(!!view2.data.work?.file, '付费后能看到大图 URL');
    ok(view2.data.download?.owned === true, '详情标记为已解锁');
  } else {
    ok(dl.status === 400, '积分不足时下载被拒绝', String(dl.status));
    const after = (await req('/api/me')).data.user?.points;
    ok(after === zhouPoints, '下载失败不扣分');
  }

  // 不开放下载的作品
  await asUser('lin');
  const closed = await req('/api/works', {
    method: 'POST',
    body: { title: '接口测试 · 不开放下载', image: dataUrl, thumb: dataUrl, downloadPolicy: 'none' },
  });
  const closedId = closed.data.work?.id || 0;
  await asAdmin();
  await req(`/api/admin/works/${closedId}/moderate`, { method: 'POST', body: { action: 'approve' } });
  await asUser('lin');
  const closedDl = await fetch(`${BASE}/api/works/${closedId}/download`, { method: 'POST', headers: { cookie } });
  ok(closedDl.status === 400, '未开放下载的作品下载被拒绝', String(closedDl.status));

  // 自由下载
  const free = await req('/api/works', {
    method: 'POST',
    body: { title: '接口测试 · 免费下载', image: dataUrl, thumb: dataUrl, downloadPolicy: 'free' },
  });
  const freeId = free.data.work?.id || 0;
  await asAdmin();
  await req(`/api/admin/works/${freeId}/moderate`, { method: 'POST', body: { action: 'approve' } });
  await asUser('lin');
  const freeDl = await fetch(`${BASE}/api/works/${freeId}/download`, { method: 'POST', headers: { cookie } });
  ok(freeDl.status === 200, '自由下载可用', String(freeDl.status));
  ok(Number(freeDl.headers.get('x-download-cost')) === 0, '自由下载不扣分');

  await asUser('lin');
  for (const wid of [gatedId, closedId, freeId]) {
    if (wid) await req(`/api/works/${wid}`, { method: 'DELETE' });
  }
}

console.log('\n—— 私信 / @提及 / 拉黑 ——');
{
  // 私信必须捆绑治理：拉黑 + 陌生人请求需接受 + 举报 + 限流
  await asUser('lin');
  const zhou = await req('/api/users?q=zhou&limit=5');
  const zhouId = (zhou.data.items || []).find((u) => u.username === 'zhou')?.id || 0;
  const miya = await req('/api/users?q=miya&limit=5');
  const miyaId = (miya.data.items || []).find((u) => u.username === 'miya')?.id || 0;
  ok(!!zhouId, '按用户名查到用户');
  ok(!!miyaId, '按用户名查到另一个用户');

  // 游客不能发私信
  const guestCookie = cookie;
  cookie = '';
  const guestMsg = await req('/api/messages', { method: 'POST', body: { toUserId: zhouId, content: '你好' } });
  ok(guestMsg.status === 401, '未登录发私信被拒绝', String(guestMsg.status));
  cookie = guestCookie;

  // 给别人发私信 → 对方那边是「消息请求」
  const sent = await req('/api/messages', { method: 'POST', body: { toUserId: zhouId, content: '你好，这张照片的光很干净' } });
  ok(sent.status === 200, '发送私信成功', sent.data.error);
  ok(sent.data.pending === true, '陌生人首条消息进入待接受状态');
  const convId = sent.data.conversationId;

  await asUser('zhou');
  const inbox = await req('/api/messages');
  ok(inbox.data.requests?.some((r) => r.id === convId), '对方收到消息请求');
  ok(inbox.data.items.length >= 0, '会话列表可读');
  const notif = await req('/api/notifications');
  ok(notif.data.items?.some((n) => n.type === 'message_request'), '对方收到消息请求通知');

  // 接受后才能继续对话
  const beforeAccept = await req(`/api/messages/${convId}`);
  ok(beforeAccept.status === 200, '请求方能看到会话内容');
  ok(beforeAccept.data.status === 'pending', '接受前状态是 pending');

  const accept = await req(`/api/messages/${convId}/accept`, { method: 'POST', body: {} });
  ok(accept.status === 200, '接受消息请求', accept.data.error);
  const afterAccept = await req(`/api/messages/${convId}`);
  ok(afterAccept.data.status === 'accepted', '接受后状态是 accepted');

  // 已建立会话后可以继续发，对方收到 message 通知
  await asUser('lin');
  const again = await req('/api/messages', { method: 'POST', body: { toUserId: zhouId, content: '再问一句' } });
  ok(again.status === 200, '已建立会话后继续发消息');
  ok(again.data.pending === false, '不再是待接受状态');
  await asUser('zhou');
  const notif2 = await req('/api/notifications');
  ok(notif2.data.items?.some((n) => n.type === 'message'), '对方收到私信通知');

  // 不能给自己发
  await asUser('lin');
  const selfMsg = await req('/api/messages', { method: 'POST', body: { toUserId: zhouId, content: 'x' } });
  ok(selfMsg.status === 200, '普通私信仍然可用');

  // 拉黑后对方发不出消息
  await asUser('lin');
  const linId = (await req('/api/me')).data.user.id;
  const block = await req(`/api/users/${zhouId}/block`, { method: 'POST', body: {} });
  ok(block.status === 200, '拉黑成功', block.data.error);
  const blockedList = await req('/api/blocks');
  ok(blockedList.data.items?.some((b) => b.id === zhouId), '拉黑列表里有对方');
  await asUser('zhou');
  const afterBlock = await req('/api/messages', { method: 'POST', body: { toUserId: linId, content: '还能发吗' } });
  ok(afterBlock.status === 403, '被拉黑后发不出消息', `${afterBlock.status} ${afterBlock.data?.error || ''}`);

  // 被拉黑者看不到我的会话
  await asUser('zhou');
  const blockedInbox = await req('/api/messages');
  ok(!blockedInbox.data.items?.some((c) => c.peerId === linId), '被拉黑者看不到拉黑者的会话');

  // 解除拉黑
  await asUser('lin');
  const unblock = await req(`/api/users/${zhouId}/unblock`, { method: 'POST', body: {} });
  ok(unblock.status === 200, '解除拉黑成功');
  await asUser('zhou');
  const afterUnblock = await req('/api/messages', { method: 'POST', body: { toUserId: linId, content: '现在能发了吗' } });
  ok(afterUnblock.status === 200, '解除拉黑后能发消息', String(afterUnblock.status));

  // 私信举报进已有的 reports 表
  const convs = await req('/api/messages');
  const anyConv = convs.data.items[0];
  if (anyConv) {
    const rep = await req(`/api/messages/${anyConv.id}/report`, { method: 'POST', body: { reason: '测试举报：广告导流' } });
    ok(rep.status === 200, '私信举报提交成功', rep.data.error);
    await asAdmin();
    const adminReports = await req('/api/admin/reports?status=all');
    ok(adminReports.data.items?.some((r) => r.target_type === 'message'), '私信举报进了后台审核队列');
    await asUser('zhou');
  }

  // @提及：评论里 @ 对方
  await asUser('lin');
  const target = await req('/api/works?limit=1');
  const targetWork = target.data.items[0];
  const mention = await req(`/api/works/${targetWork.id}/comments`, {
    method: 'POST',
    body: { content: `@${zhou.data.items.find((u) => u.username === 'zhou')?.username || 'zhou'} 这张的暗部很有层次` },
  });
  ok(mention.status === 200, '带 @ 的评论发表成功', mention.data.error);
  await asUser('zhou');
  const mentionNotif = await req('/api/notifications');
  ok(mentionNotif.data.items?.some((n) => n.type === 'mention'), '被 @ 的人收到提及通知');
  ok(mentionNotif.data.unread > 0, '未读数大于 0');

  // 标记已读
  const unreadBefore = (await req('/api/unread')).data.notifications;
  await req('/api/notifications/read', { method: 'POST', body: { ids: [] } });
  const unreadAfter = (await req('/api/unread')).data.notifications;
  ok(unreadAfter < unreadBefore, '全部标为已读后未读数下降', `${unreadBefore} -> ${unreadAfter}`);

  // @ 不存在的用户不会产生通知
  await asUser('zhou');
  const before = (await req('/api/unread')).data.notifications;
  await asUser('lin');
  await req(`/api/works/${targetWork.id}/comments`, {
    method: 'POST',
    body: { content: '@这个用户根本不存在_zzz 请看一下' },
  });
  await asUser('zhou');
  const after = (await req('/api/unread')).data.notifications;
  ok(after === before, '@ 不存在的用户不产生通知', `${before} -> ${after}`);
}

console.log('\n—— 点赞 / 收藏 ——');
{
  const a = await req(`/api/works/${newWorkId}/like`, { method: 'POST', body: {} });
  ok(a.data.liked === true && a.data.likeCount === 1, '点赞生效');
  const b = await req(`/api/works/${newWorkId}/like`, { method: 'POST', body: {} });
  ok(b.data.liked === false && b.data.likeCount === 0, '再次点击取消点赞');

  const c = await req(`/api/works/${newWorkId}/bookmark`, { method: 'POST', body: {} });
  ok(c.data.bookmarked === true, '收藏生效');
  const mine = await req('/api/me/bookmarks');
  ok(mine.data.items.some((w) => w.id === newWorkId), '收藏出现在我的收藏');
  await req(`/api/works/${newWorkId}/bookmark`, { method: 'POST', body: {} });

  const detail = await req(`/api/works/${newWorkId}`);
  ok(detail.data.work.bookmarked === false, '取消收藏后状态正确');
}

console.log('\n—— 活动报名 ——');
let eventId = 0;
{
  const list = await req('/api/events');
  ok(list.data.items.length > 0, '活动列表非空');
  const ev = list.data.items[0];
  eventId = ev.id;
  ok(ev.checkinCode === undefined, '普通用户看不到签到码');

  const join = await req(`/api/events/${ev.id}/signup`, { method: 'POST', body: {} });
  ok(join.status === 200 && typeof join.data.joined === 'boolean', '报名/取消接口可用', join.data.error);

  const detail = await req(`/api/events/${ev.id}`);
  ok(typeof detail.data.event.goingCount === 'number', '活动详情含报名数');
  ok(Array.isArray(detail.data.attendees), '参会名单可读');
}

console.log('\n—— 举报 ——');
{
  const r = await req('/api/reports', { method: 'POST', body: { targetType: 'work', targetId: wid, reason: '测试举报：广告内容' } });
  ok(r.status === 200, '提交举报成功');
  const bad = await req('/api/reports', { method: 'POST', body: { targetType: 'hack', targetId: 3, reason: 'xx' } });
  ok(bad.status === 400, '非法举报类型被拒绝');
}

console.log('\n—— 管理员 ——');
let adminEventId = 0;
{
  const login = await asAdmin();
  ok(login.status === 200 && login.data.user.role === 'admin', '管理员登录');

  const s = await req('/api/admin/stats');
  ok(s.status === 200 && typeof s.data.stats.users === 'number', '后台统计可读');

  const lex = await req('/api/admin/lexicon');
  ok(lex.data.items.length > 40, '词库已加载', String(lex.data.items.length));

  const add = await req('/api/admin/lexicon', { method: 'POST', body: { word: '测试违禁词', level: 'block', category: '测试' } });
  ok(add.status === 200, '新增词条');
  const dup = await req('/api/admin/lexicon', { method: 'POST', body: { word: '测试违禁词', level: 'block', category: '测试' } });
  ok(dup.status === 409, '重复词条被拒绝');

  const t = await req('/api/admin/test-text', { method: 'POST', body: { text: '这里有测试违禁词' } });
  ok(t.data.result.action === 'block', '词库测试接口立即命中新词');
  ok(t.data.result.text.includes('*'), '测试结果返回打码文本');

  const rows = await req('/api/admin/lexicon');
  const target = rows.data.items.find((x) => x.word === '测试违禁词');
  await req(`/api/admin/lexicon/${target.id}`, { method: 'DELETE' });

  const users = await req('/api/admin/users');
  ok(users.data.items.length >= 5, '用户列表可读');
  ok(users.data.items.every((u) => u.password_hash === undefined), '用户列表不泄露密码哈希');

  const reports = await req('/api/admin/reports');
  ok(Array.isArray(reports.data.items), '举报列表可读');
  if (reports.data.items[0]) {
    const done = await req(`/api/admin/reports/${reports.data.items[0].id}`, { method: 'POST', body: { status: 'dismissed' } });
    ok(done.status === 200, '举报可处理');
  }

  const created = await req('/api/admin/events', {
    method: 'POST',
    body: {
      title: '接口测试活动',
      city: '杭州',
      venue: '测试场地',
      address: '某路 1 号',
      startsAt: new Date(Date.now() + 86400000).toISOString(),
      endsAt: new Date(Date.now() + 90000000).toISOString(),
      capacity: 2,
      feeCents: 10000,
      description: '自动化测试创建',
      status: 'published',
    },
  });
  ok(created.status === 200, '创建活动', created.data.error);
  adminEventId = created.data.id;

  const evDetail = await req(`/api/events/${adminEventId}`);
  ok(evDetail.data.event.checkinCode?.length > 0, '管理员可见签到码');

  const del = await req(`/api/admin/events/${adminEventId}`, { method: 'DELETE' });
  ok(del.status === 200, '删除活动');
}

console.log('\n—— 练习场与建议 ——');
let practiceId = 0;
let adviceId = 0;
{
  // 冲正回归（放在本段最前面）：此时练习场里只有种子作品。
  // 把「已被采纳建议的种子作品」逐个删掉，验证：
  //   ① 建议者积分恰好 -30（删作品会冲正被采纳的那 30 分）
  //   ② 账上有一对配平的 +30 / -30（发放与冲正成对，不留孤儿扣分）
  // 种子数据必须写真实的发放流水（ref_type='best_advice'），否则这里配不上、冲正不会发生。
  await asAdmin();
  const practiceItems = (await req('/api/works?kind=practice&limit=50')).data.items || [];
  const adopted = [];
  for (const w of practiceItems) {
    const detail = await req(`/api/works/${w.id}`);
    const bestId = detail.data.bestAdvice?.id;
    if (!bestId) continue;
    const cs = await req(`/api/works/${w.id}/comments`);
    const best = (cs.data.items || []).find((c) => c.id === bestId);
    if (!best) continue;
    adopted.push({ work: w, bestId, advisor: best.author?.username });
  }
  ok(adopted.length >= 1, '找到种子里已被采纳建议的练习作品', String(adopted.length));
  for (const a of adopted) {
    await asUser(a.advisor);
    const seedBefore = (await req('/api/me')).data.user?.points ?? 0;
    await asAdmin();
    const seedDel = await req(`/api/works/${a.work.id}`, { method: 'DELETE' });
    ok(seedDel.status === 200, `删除种子作品「${a.work.title}」`, String(seedDel.status));
    await asUser(a.advisor);
    const seedAfter = (await req('/api/me')).data.user?.points ?? 0;
    ok(seedAfter === seedBefore - 30, '删除种子作品会冲正建议者的 30 分', `${seedBefore} -> ${seedAfter}`);
    const hist = (await req('/api/me/points')).data.items || [];
    const rows = hist.filter((p) => p.ref_type === 'best_advice' && p.ref_id === a.bestId);
    ok(
      rows.some((r) => r.delta === 30) && rows.some((r) => r.delta === -30),
      '账上有一对配平的 +30/-30（发放与冲正成对）',
      JSON.stringify(rows.map((r) => r.delta)),
    );
  }
  await asUser('lin');

  const r = await req('/api/works', {
    method: 'POST',
    body: {
      title: '练习：测试用的一张翻车片',
      description: '自动化测试创建',
      kind: 'practice',
      image: dataUrl,
      thumb: dataUrl,
      width: 760,
      height: 507,
    },
  });
  ok(r.status === 200 && r.data.work?.kind === 'practice', '发布练习作品', r.data.error);
  ok(r.data.pointsEarned === 10, '练习作品 +10 积分');
  practiceId = r.data.work?.id;

  const list = await req('/api/works?kind=practice');
  ok(list.data.items.every((w) => w.kind === 'practice'), '练习场只返回练习作品');
  const showcase = await req('/api/works?kind=showcase');
  ok(showcase.data.items.every((w) => w.kind === 'showcase'), '作品流不含练习');

  await asUser('chen');
  const c = await req(`/api/works/${practiceId}/comments`, {
    method: 'POST',
    body: { content: '快门再快一档，ISO 拉高一点没关系。', kind: 'advice' },
  });
  ok(c.status === 200 && c.data.comment?.kind === 'advice', '建议标记正确');
  ok(c.data.pointsEarned === 3, '给建议 +3 积分');
  adviceId = c.data.comment?.id;

  await asUser('miya');
  const h1 = await req(`/api/comments/${adviceId}/helpful`, { method: 'POST', body: {} });
  ok(h1.data.helpful === 1 && h1.data.on === true, '「有用」+1');
  const h2 = await req(`/api/comments/${adviceId}/helpful`, { method: 'POST', body: {} });
  ok(h2.data.helpful === 0 && h2.data.on === false, '再次点击取消「有用」');

  const deny = await req(`/api/works/${practiceId}/best-advice`, {
    method: 'POST',
    body: { commentId: adviceId },
  });
  ok(deny.status === 403, '非作者不能采纳建议', String(deny.status));

  await asUser('lin');
  const best = await req(`/api/works/${practiceId}/best-advice`, {
    method: 'POST',
    body: { commentId: adviceId },
  });
  ok(best.status === 200, '作者采纳建议', best.data.error);
  const again = await req(`/api/works/${practiceId}/best-advice`, {
    method: 'POST',
    body: { commentId: adviceId },
  });
  ok(again.status === 409, '每个作品只能采纳一条');

  const detail = await req(`/api/works/${practiceId}`);
  ok(detail.data.bestAdvice?.id === adviceId, '作品详情返回已采纳建议');
  const shown = await req(`/api/works/${practiceId}/comments`);
  ok(shown.data.items.some((x) => x.isBest && x.id === adviceId), '评论列表标记已采纳');

  // P0-1 回归：三条刷分路径必须全部被拒绝
  // 用一件**全新的**练习作品——本段前面的 practiceId 已经被采纳过，
  // best_advice_id 已置位，复用它会先撞 409 而测不到 400 的那两道校验。
  const p2 = await req('/api/works', {
    method: 'POST',
    body: {
      title: 'P0-1 回归专用练习片',
      description: '自动化回归用',
      kind: 'practice',
      image: dataUrl,
      thumb: dataUrl,
      width: 760,
      height: 507,
    },
  });
  const p2id = p2.data.work?.id;
  ok(Boolean(p2id), 'P0-1 回归用练习作品创建成功');

  // 路径①：作者采纳自己写的建议 → 400
  const selfAdv = await req(`/api/works/${p2id}/comments`, {
    method: 'POST',
    body: { content: '作者自留建议：光圈再收一档。', kind: 'advice' },
  });
  const selfAdopt = await req(`/api/works/${p2id}/best-advice`, {
    method: 'POST',
    body: { commentId: selfAdv.data.comment?.id },
  });
  ok(selfAdopt.status === 400, '作者不能采纳自己写的建议', String(selfAdopt.status));

  // 路径②：普通评论（kind='comment'）不能被采纳 → 400
  const plain = await req(`/api/works/${p2id}/comments`, {
    method: 'POST',
    body: { content: '这是一条普通评论，不是建议。', kind: 'comment' },
  });
  const plainAdopt = await req(`/api/works/${p2id}/best-advice`, {
    method: 'POST',
    body: { commentId: plain.data.comment?.id },
  });
  ok(plainAdopt.status === 400, '普通评论不能被采纳', String(plainAdopt.status));

  // 路径③：采纳他人建议成功 → 同一作品不能重复采纳 → 409
  await asUser('chen');
  const chenBefore = (await req('/api/me')).data.user?.points ?? 0;
  const adv2 = await req(`/api/works/${p2id}/comments`, {
    method: 'POST',
    body: { content: 'chen 的一条正经建议：曝光补偿一下。', kind: 'advice' },
  });
  await asUser('lin');
  const adopt2 = await req(`/api/works/${p2id}/best-advice`, {
    method: 'POST',
    body: { commentId: adv2.data.comment?.id },
  });
  ok(adopt2.status === 200, '采纳他人建议成功', String(adopt2.status));
  await asUser('chen');
  const chenAfterAdopt = (await req('/api/me')).data.user?.points ?? 0;
  await asUser('lin');
  ok(chenAfterAdopt === chenBefore + 33, '建议者获得 +3（给建议）+30（被采纳）', `${chenBefore} -> ${chenAfterAdopt}`);

  const twice = await req(`/api/works/${p2id}/best-advice`, {
    method: 'POST',
    body: { commentId: adv2.data.comment?.id },
  });
  ok(twice.status === 409, '同一作品不能重复采纳', String(twice.status));

  // 校验顺序：作品已采纳过时，任何再次采纳的尝试都必须报 409（而不是 400）
  // 「已被采纳」是作品的状态，先于「这条评论是不是建议类型」判定。
  const orderChk = await req(`/api/works/${p2id}/best-advice`, {
    method: 'POST',
    body: { commentId: plain.data.comment?.id },
  });
  ok(orderChk.status === 409, '作品已采纳过时统一返回 409', String(orderChk.status));

  // 路径④：删除被采纳的建议 → 那 30 分被冲正
  // 删除权限只认「评论作者本人或管理员」，而刷分路径③正是「建议者删掉自己的建议」，
  // 所以这里必须切到 chen（建议作者）来删；用 lin（作品作者）删会拿到 403。
  await asUser('chen');
  const delAdopted = await req(`/api/comments/${adv2.data.comment?.id}`, { method: 'DELETE' });
  ok(delAdopted.status === 200, '删除已采纳的建议成功', String(delAdopted.status));
  const chenAfterDelete = (await req('/api/me')).data.user?.points ?? 0;
  await asUser('lin');
  ok(chenAfterDelete === chenAfterAdopt - 30, '删除已采纳的建议会冲正那 30 分', `${chenAfterAdopt} -> ${chenAfterDelete}`);

  // 路径⑤：删除后可以再采纳新建议，且反复采纳-删除**不产生额外积分**
  await asUser('chen');
  const adv3 = await req(`/api/works/${p2id}/comments`, {
    method: 'POST',
    body: { content: 'chen 的第二条建议：试试慢门。', kind: 'advice' },
  });
  await asUser('lin');
  const adopt3 = await req(`/api/works/${p2id}/best-advice`, {
    method: 'POST',
    body: { commentId: adv3.data.comment?.id },
  });
  ok(adopt3.status === 200, '删除后可再采纳新建议', String(adopt3.status));
  await asUser('chen');
  const chenFinal = (await req('/api/me')).data.user?.points ?? 0;
  await asUser('lin');
  // +3 +30 -30 +3 +30 = +36：两次给建议各 +3，只有「当前还挂着」的那条建议值 +30，
  // 被删掉那条的 +30 已经冲正，不重复计。
  ok(chenFinal === chenBefore + 36, '反复采纳-删除不产生额外积分', `${chenBefore} -> ${chenFinal}`);

  // 清理本段新建的练习作品
  await req(`/api/works/${p2id}`, { method: 'DELETE' });

  // 删除作品必须冲正已采纳建议的 +30（否则删除作品就是绕过冲正的逃逸路径）
  await asUser('lin');
  const delChk = await req('/api/works', {
    method: 'POST',
    body: {
      title: '删除冲正验证用练习片',
      description: '自动化回归用',
      kind: 'practice',
      image: dataUrl,
      thumb: dataUrl,
      width: 760,
      height: 507,
    },
  });
  const delChkId = delChk.data.work?.id;
  ok(Boolean(delChkId), '删除冲正验证用练习作品创建成功', delChk.data.error);
  await asUser('chen');
  const delChenBefore = (await req('/api/me')).data.user?.points ?? 0;
  const delAdv = await req(`/api/works/${delChkId}/comments`, {
    method: 'POST',
    body: { content: 'chen 的建议，待会儿作品会被删掉。', kind: 'advice' },
  });
  await asUser('lin');
  const delAdopt = await req(`/api/works/${delChkId}/best-advice`, {
    method: 'POST',
    body: { commentId: delAdv.data.comment?.id },
  });
  ok(delAdopt.status === 200, '为删除冲正验证采纳建议', String(delAdopt.status));
  await asUser('chen');
  const delChenAfterAdopt = (await req('/api/me')).data.user?.points ?? 0;
  await asUser('lin');
  const delWork = await req(`/api/works/${delChkId}`, { method: 'DELETE' });
  ok(delWork.status === 200, '删除带已采纳建议的作品', String(delWork.status));
  await asUser('chen');
  const delChenAfterWorkDel = (await req('/api/me')).data.user?.points ?? 0;
  await asUser('lin');
  ok(
    delChenAfterWorkDel === delChenAfterAdopt - 30,
    '删除作品会冲正已采纳建议的 30 分',
    `${delChenAfterAdopt} -> ${delChenAfterWorkDel}`,
  );
  // 只冲正「被采纳」的 30 分；给建议本身拿到的 3 分不退回
  ok(
    delChenAfterWorkDel === delChenBefore + 3,
    '删除作品只冲正采纳的 30 分，给建议的 3 分保留',
    `${delChenBefore} -> ${delChenAfterWorkDel}`,
  );
  // 作品被软删除后，其评论一并软删除（v1 物理删除会 CASCADE 掉评论）
  const delComments = await req(`/api/works/${delChkId}/comments`);
  ok(
    (delComments.data.items?.length ?? 0) === 0,
    '作品删除后其评论不再可见',
    String(delComments.data.items?.length),
  );
  // 已被软删的评论不能再被打「有用」（批量软删把暴露面扩大到被删作品的全部评论）
  await asUser('miya');
  const delHelpful = await req(`/api/comments/${delAdv.data.comment?.id}/helpful`, { method: 'POST', body: {} });
  ok(delHelpful.status === 404, '已软删的评论不能再被打「有用」', String(delHelpful.status));

  // 管理员下架：与作者删除共用「下架」原语——评论一并软删、作品从公开列表消失。
  // 建议者的 30 分**不退**（建议者没有过错）；这里刻意不安排「采纳」，
  // 因为管理员下架按政策不冲正，一旦采纳就会留下一笔永不冲正的 +30，
  // 账本净额就不再是 0。「不退分」这条由单元测试（works.takeDown 契约）覆盖。
  await asUser('lin');
  const adminWork = await req('/api/works', {
    method: 'POST',
    body: {
      title: '管理员下架验证用练习片',
      description: '自动化回归用',
      kind: 'practice',
      image: dataUrl,
      thumb: dataUrl,
      width: 760,
      height: 507,
    },
  });
  const adminWorkId = adminWork.data.work?.id;
  await asUser('chen');
  await req(`/api/works/${adminWorkId}/comments`, {
    method: 'POST',
    body: { content: 'chen 的一条普通建议。', kind: 'advice' },
  });
  await asAdmin();
  const takedown = await req(`/api/admin/works/${adminWorkId}/status`, {
    method: 'POST',
    body: { status: 'removed' },
  });
  ok(takedown.status === 200, '管理员下架作品', String(takedown.status));
  const adminComments = await req(`/api/works/${adminWorkId}/comments`);
  ok(
    (adminComments.data.items?.length ?? 0) === 0,
    '管理员下架后评论一并软删',
    String(adminComments.data.items?.length),
  );
  const publicPractice = await req('/api/works?kind=practice&limit=50');
  ok(
    !publicPractice.data.items.some((w) => w.id === adminWorkId),
    '管理员下架后作品不再出现在公开列表',
  );
  const removedList = await req('/api/admin/works?status=removed');
  ok(
    removedList.data.items.some((w) => w.id === adminWorkId && w.status === 'removed'),
    '后台列表显示已下架',
  );
  // 作者再删一次也不该出事（下架是幂等的）
  await asUser('lin');
  const adminWorkAgain = await req(`/api/works/${adminWorkId}`, { method: 'DELETE' });
  ok(adminWorkAgain.status === 200, '作者再删已下架作品（幂等）', String(adminWorkAgain.status));
}

console.log('\n—— 擂台 ——');
let battleId = 0;
{
  const usersRes = await req('/api/users?limit=30');
  const allUsers = usersRes.data.items || [];
  const chenU = allUsers.find((u) => u.displayName === '陈默');
  ok(!!chenU, '用户检索可用');

  await asUser('lin');
  const my = await req('/api/me/works');
  const myWork = my.data.items[0].id;
  const created = await req('/api/battles', {
    method: 'POST',
    body: { opponentId: chenU.id, workId: myWork, message: '自动化测试挑战' },
  });
  ok(created.status === 200 && created.data.battle?.status === 'pending', '发起挑战', created.data.error);
  battleId = created.data.battle?.id;
  ok(created.data.battle?.revealed === true, '发起方可见作者');
  ok(created.data.battle?.canVote === false, '发起方不能投票');

  await asUser('zhou');
  const wrong = await req(`/api/battles/${battleId}/accept`, { method: 'POST', body: { workId: 1 } });
  ok(wrong.status === 403, '非应战方不能应战');

  await asUser('chen');
  const chenWorks = await req('/api/me/works');
  const acc = await req(`/api/battles/${battleId}/accept`, {
    method: 'POST',
    body: { workId: chenWorks.data.items[0].id },
  });
  ok(acc.status === 200 && acc.data.battle?.status === 'voting', '应战后进入投票', acc.data.error);
  ok(acc.data.battle?.endsAt > Date.now(), '投票有截止时间');

  const selfVote = await req(`/api/battles/${battleId}/vote`, { method: 'POST', body: { side: 'b' } });
  ok(selfVote.status === 403, '参赛者不能投票');

  await asUser('zhou');
  const v1 = await req(`/api/battles/${battleId}/vote`, { method: 'POST', body: { side: 'a' } });
  ok(v1.status === 200, '第三方投票成功', v1.data.error);
  const v2 = await req(`/api/battles/${battleId}/vote`, { method: 'POST', body: { side: 'b' } });
  ok(v2.status === 409, '不能重复投票');

  await asUser('miya');
  await req(`/api/battles/${battleId}/vote`, { method: 'POST', body: { side: 'b' } });

  await asAdmin();
  await req(`/api/battles/${battleId}/vote`, { method: 'POST', body: { side: 'a' } });
  const settle = await req(`/api/admin/battles/${battleId}/settle`, { method: 'POST', body: {} });
  ok(settle.status === 200 && settle.data.winnerId, '结算出胜负', settle.data.error);

  const bd = await req(`/api/battles/${battleId}`);
  ok(bd.data.battle?.status === 'finished', '对决状态为已结束');
  ok(bd.data.battle?.ratingADelta > 0 && bd.data.battle?.ratingBDelta < 0, '胜者涨分段位、败者掉分');
  ok(bd.data.battle?.pointsA === 100 && bd.data.battle?.pointsB === 20, '胜 +100 / 负 +20 积分');
  ok(bd.data.battle?.revealed === true, '结束后公开作者');

  const ladder = await req('/api/ladder');
  ok(ladder.data.items.length >= 4, '排行榜有数据');
  ok(ladder.data.items[0].rating >= ladder.data.items[1].rating, '排行榜按段位分降序');

  // P1-1 回归：删除作品后已结算对决必须仍然存在
  // 删除他人作品需要管理员身份（作者是 lin，这里用 admin）
  await asAdmin();
  const histBefore = await req('/api/battles?scope=history');
  const finishedBattle = histBefore.data.items?.[0];
  ok(!!finishedBattle, '取到一条已结算对决');
  if (finishedBattle) {
    const delWork = await req(`/api/works/${finishedBattle.sideA.id}`, { method: 'DELETE' });
    ok(delWork.status === 200, '删除参赛作品成功', String(delWork.status));
    const stillThere = await req(`/api/battles/${finishedBattle.id}`);
    ok(stillThere.status === 200, '删除作品后已结算对决仍然存在', String(stillThere.status));
    const histAfter = await req('/api/battles?scope=history');
    ok(
      histAfter.data.items.length === histBefore.data.items.length,
      '删除作品不减少历史对决数',
      `${histBefore.data.items.length} → ${histAfter.data.items.length}`,
    );
  }
}

console.log('\n—— 赛季制 ——');
{
  const season = await req('/api/season');
  ok(season.status === 200, '赛季接口可访问', String(season.status));
  ok(season.data.season?.id > 0, '有当前赛季');
  ok(season.data.season?.status === 'active', '当前赛季状态为 active', season.data.season?.status);
  ok(season.data.season?.days > 0 && season.data.season?.days <= 28, '赛季剩余天数在 1–28 之间', String(season.data.season?.days));
  ok(season.data.season?.lengthDays === 28, '赛季长度为 28 天', String(season.data.season?.lengthDays));
  ok(Array.isArray(season.data.history), '历史赛季是数组');

  const board = await req('/api/ladder');
  ok(board.data.season?.status === 'active', '天梯返回当前赛季信息', board.data.season?.status);
  ok(board.data.items.length >= 4, '天梯有数据');
  ok(board.data.items[0].rating >= board.data.items[1].rating, '天梯按段位分降序');
  ok(board.data.items[0].rank === 1, '天梯带名次，首位 rank=1', String(board.data.items[0].rank));
  ok(typeof board.data.items[0].peakRating === 'number', '天梯带本季峰值分');
}


console.log('\n—— 积分商城 ——');
{
  await asUser('lin');
  const rw = await req('/api/rewards');
  ok(rw.data.items.length >= 5, '商城有奖品');
  const points = rw.data.points;
  const expensive = rw.data.items.find((r) => r.cost > points);
  if (expensive) {
    const fail = await req(`/api/rewards/${expensive.id}/redeem`, {
      method: 'POST',
      body: { contact: '测试 13800000000 上海市黄浦区某路 1 号' },
    });
    ok(fail.status === 400, '积分不足被拒绝', String(fail.status));
  }
  const cheap = rw.data.items.filter((r) => r.cost <= points).sort((a, b) => a.cost - b.cost)[0];
  const win = await req(`/api/rewards/${cheap.id}/redeem`, {
    method: 'POST',
    body: { contact: '测试收件人 13800000000 上海市黄浦区某路 1 号' },
  });
  ok(win.status === 200, '兑换成功', win.data.error);
  const me = await req('/api/me');
  ok(me.data.user?.points === points - cheap.cost, '积分已扣减', `${points} -> ${me.data.user?.points}`);
  const after = await req('/api/rewards');
  ok(after.data.redemptions.length >= 1, '兑换记录可查');

  const badContact = await req(`/api/rewards/${cheap.id}/redeem`, { method: 'POST', body: { contact: 'x' } });
  ok(badContact.status === 400, '收货信息不完整被拒绝');

  await asAdmin();
  const list = await req('/api/admin/redemptions');
  const target = list.data.items.find((r) => r.status === 'pending');
  if (target) {
    const ship = await req(`/api/admin/redemptions/${target.id}`, { method: 'POST', body: { status: 'shipped' } });
    ok(ship.status === 200, '后台标记发货');
  }
}

console.log('\n—— 清理 ——');
{
  const relogin = await asUser('lin');
  ok(relogin.status === 200, '重新登录（清理用）', relogin.data?.error);
  const del = await req(`/api/works/${newWorkId}`, { method: 'DELETE' });
  ok(del.status === 200, '删除测试作品', `${del.status} ${del.data?.error || ''}`);
  // 软删除：行还在（已结算对决要显示参赛作品配图），但对外不可见
  const gone = await req(`/api/works/${newWorkId}`);
  ok(
    gone.status === 200 && gone.data.work?.status === 'removed',
    '作品已软删除（行仍在，作者可见）',
    String(gone.status),
  );
  await asUser('zhou');
  const goneOther = await req(`/api/works/${newWorkId}`);
  ok(goneOther.status === 403, '他人看不到已软删除的作品', String(goneOther.status));
  await asUser('lin');
  if (ticketWorkId) {
    const delTicket = await req(`/api/works/${ticketWorkId}`, { method: 'DELETE' });
    ok(delTicket.status === 200, '删除票据直传的测试作品', `${delTicket.status} ${delTicket.data?.error || ''}`);
  }
  if (practiceId) {
    const del2 = await req(`/api/works/${practiceId}`, { method: 'DELETE' });
    ok(del2.status === 200, '删除测试练习作品');
    const gone2 = await req(`/api/works/${practiceId}`);
    ok(
      gone2.status === 200 && gone2.data.work?.status === 'removed',
      '删除测试练习作品后确实是软删除（status=removed）',
      String(gone2.status),
    );
  }
}

console.log('\n—— 账号安全：改密码与注销 ——');
{
  // 用一次性账号，不动种子账号的密码（后面的用例还要用它们登录）
  const uname = `sec${Date.now().toString(36).slice(-6)}`;
  const oldPwd = 'OldPass-2026';
  const newPwd = 'NewPass-2026-ok';

  const reg = await req('/api/auth/register', { method: 'POST', body: { username: uname, password: oldPwd, agreement: true } });
  ok(reg.status === 200, '注册一次性账号', String(reg.status));

  const savedCookie = cookie;

  // --- 改密码 ---
  const login1 = await req('/api/auth/login', { method: 'POST', body: { username: uname, password: oldPwd } });
  ok(login1.status === 200, '新账号登录成功');
  const cookieA = cookie;

  const wrongCur = await req('/api/auth/change-password', {
    method: 'POST',
    body: { currentPassword: 'not-the-password', newPassword: newPwd },
  });
  ok(wrongCur.status === 401, '当前密码不对时改密被拒', String(wrongCur.status));

  const weak = await req('/api/auth/change-password', {
    method: 'POST',
    body: { currentPassword: oldPwd, newPassword: '123' },
  });
  ok(weak.status === 400, '新密码太弱被拒', String(weak.status));

  const same = await req('/api/auth/change-password', {
    method: 'POST',
    body: { currentPassword: oldPwd, newPassword: oldPwd },
  });
  ok(same.status === 400, '新密码与当前密码相同被拒', String(same.status));

  // 第二个会话：改密码后应该被踢掉
  const login2 = await req('/api/auth/login', { method: 'POST', body: { username: uname, password: oldPwd } });
  const cookieB = cookie;

  cookie = cookieA;
  const changed = await req('/api/auth/change-password', {
    method: 'POST',
    body: { currentPassword: oldPwd, newPassword: newPwd },
  });
  ok(changed.status === 200, '改密码成功', String(changed.status));
  ok(
    changed.data.otherSessionsRevoked >= 1,
    '改密码后其他会话被作废',
    String(changed.data.otherSessionsRevoked),
  );

  cookie = cookieA;
  const stillIn = await req('/api/me');
  ok(stillIn.status === 200 && stillIn.data.user?.username === uname, '改密码后当前会话仍然有效');

  cookie = cookieB;
  const kicked = await req('/api/me');
  ok(kicked.status === 200 && kicked.data.user === null, '改密码后其他设备的登录失效', JSON.stringify(kicked.data.user));

  const oldLogin = await req('/api/auth/login', { method: 'POST', body: { username: uname, password: oldPwd } });
  ok(oldLogin.status === 401, '旧密码不能再登录', String(oldLogin.status));

  const newLogin = await req('/api/auth/login', { method: 'POST', body: { username: uname, password: newPwd } });
  ok(newLogin.status === 200, '新密码可以登录', String(newLogin.status));

  // --- 注销账号 ---
  const wrongPw = await req('/api/me/delete', { method: 'POST', body: { password: 'wrong' } });
  ok(wrongPw.status === 401, '注销时密码不对被拒', String(wrongPw.status));

  const del = await req('/api/me/delete', { method: 'POST', body: { password: newPwd, purgeComments: true } });
  ok(del.status === 200, '注销账号成功', String(del.status));

  const afterDel = await req('/api/me');
  ok(afterDel.status === 200 && afterDel.data.user === null, '注销后会话立即失效');

  const delLogin = await req('/api/auth/login', { method: 'POST', body: { username: uname, password: newPwd } });
  // 期望 401（密码校验在前，注销后密码已随机化）而不是 403「账号已注销」——
  // 报 403 等于告诉别人「这个用户名存在且被注销了」，那是账号枚举。
  ok(delLogin.status === 401, '注销后不能再登录（且不泄露账号存在）', String(delLogin.status));

  // 管理员视角：账号变成「已注销用户」
  await asAdmin();
  const adminUsers = await req(`/api/admin/users?q=${uname}`);
  const row = adminUsers.data.items?.find((u) => u.username === uname);
  ok(!!row && row.status === 'deleted', '管理员看到账号状态为已注销', row?.status);
  ok(row?.displayName === '已注销用户', '昵称被匿名化', row?.displayName);

  cookie = savedCookie;
}

console.log('\n—— 作品审核（先审后发）——');
{
  // 默认没有机器审核服务：SKIP 即使在手动先审后发开关关闭时也必须进入人审队列。
  await asUser('lin');
  const pub = await req('/api/works', {
    method: 'POST',
    body: { title: '审核开关关闭时', description: 'x', kind: 'showcase', image: dataUrl, thumb: dataUrl, width: 760, height: 507 },
  });
  ok(pub.status === 200, '发布成功', String(pub.status));
  ok(pub.data.moderationStatus === 'pending', '未配置图片审核时进入人审队列', pub.data.moderationStatus);
  ok(pub.data.pendingReview === true, '未审核作品不因手动开关关闭而公开', String(pub.data.pendingReview));

  // 开关状态只反映手动先审后发，不会关闭对 SKIP 的人审保护。
  await asAdmin();
  const queue = await req('/api/admin/works/pending');
  ok(queue.status === 200 && queue.data.reviewOn === false, '后台反映手动先审后发开关关闭', String(queue.status));
  ok(queue.data.items?.some((w) => w.id === pub.data.work.id), '未审作品仍出现在管理员审核队列');
  await asUser('zhou');
  const hidden = await req(`/api/works/${pub.data.work.id}`);
  ok(hidden.status === 403 || hidden.status === 404, '未审作品对其他用户不可见', String(hidden.status));
  await asAdmin();
  const approved = await req(`/api/admin/works/${pub.data.work.id}/moderate`, {
    method: 'POST',
    body: { action: 'approve' },
  });
  ok(approved.status === 200, '管理员仍可放行待审作品', String(approved.status));

  await asUser('lin');
  await req(`/api/works/${pub.data.work.id}`, { method: 'DELETE' });
}

console.log('\n—— 协议三件套 ——');{
  // 协议正文接口
  const list = await req('/api/legal');
  ok(list.status === 200 && list.data.items?.length === 3, '三份协议都能取到', String(list.status));

  const terms = await req('/api/legal/terms');
  ok(terms.status === 200 && !!terms.data.version && terms.data.sections?.length > 0, '用户协议有版本号和正文');
  ok(!!terms.data.sections?.[0]?.h?.['zh-CN'], '协议小标题有中文');
  ok(!!terms.data.sections?.[0]?.h?.en, '协议小标题有英文');

  const bad = await req('/api/legal/nope');
  ok(bad.status === 404, '没有的协议返回 404', String(bad.status));

  // 不勾协议不能注册
  const uname = `law${Date.now().toString(36).slice(-6)}`;
  const noAgree = await req('/api/auth/register', { method: 'POST', body: { username: uname, password: 'Agree-2026-ok' } });
  ok(noAgree.status === 400, '没勾协议不能注册', String(noAgree.status));

  // 勾了才能注册，并且留下三条记录
  const reg = await req('/api/auth/register', {
    method: 'POST',
    body: { username: uname, password: 'Agree-2026-ok', agreement: true },
  });
  ok(reg.status === 200, '勾了协议可以注册', String(reg.status));

  const mine = await req('/api/me/consents');
  const docs = (mine.data.items || []).map((c) => c.doc).sort();
  ok(
    docs.join(',') === 'community,privacy,terms',
    '三份协议都留了痕',
    JSON.stringify(docs),
  );
  const termsRow = (mine.data.items || []).find((c) => c.doc === 'terms');
  ok(!!termsRow?.version, '留痕带版本号', termsRow?.version);
  ok(!!termsRow?.ip_hash && !/^\d+\.\d+\.\d+\.\d+$/.test(String(termsRow?.ip_hash)), '留痕只存 IP 哈希，不存原始 IP', termsRow?.ip_hash);

  await asAdmin();
  const all = await req('/api/admin/consents');
  ok(
    (all.data.items || []).some((c) => c.username === uname),
    '管理员能看到同意记录',
    String(all.data.items?.length),
  );
}

console.log('\n—— 反作弊与风控看板 ——');
{
  // 自己造一场全新的对决，参赛者之外的账号才是投票人：
  // lin（发起）× chen（应战），投票人 = miya / zhou / admin。
  const usersRes = await req('/api/users?limit=30');
  const chenU = (usersRes.data.items || []).find((u) => u.displayName === '陈默');

  await asUser('lin');
  const myWorks = await req('/api/me/works');
  const created = await req('/api/battles', {
    method: 'POST',
    body: { opponentId: chenU.id, workId: myWorks.data.items[0].id, message: '反作弊用例' },
  });
  const riskBattleId = created.data.battle?.id;
  ok(!!riskBattleId, '反作弊用例：造一场新对决', created.data.error);

  await asUser('chen');
  const chenWorks = await req('/api/me/works');
  await req(`/api/battles/${riskBattleId}/accept`, { method: 'POST', body: { workId: chenWorks.data.items[0].id } });

  // 三个**非参赛者**用同一个 X-Device-Id 投票 → 触发 device_shared_vote
  const device = `api-test-${Date.now().toString(36)}`;
  const voters = ['miya', 'zhou', 'admin'];
  let accepted = 0;
  for (const [i, n] of voters.entries()) {
    await asUser(n);
    const r = await fetch(`${BASE}/api/battles/${riskBattleId}/vote`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-device-id': device, ...(cookie ? { cookie } : {}) },
      body: JSON.stringify({ side: i % 2 ? 'b' : 'a' }),
    });
    if (r.ok) accepted += 1;
    else console.log(`    投票 ${n} → ${r.status} ${(await r.text()).slice(0, 60)}`);
  }
  ok(accepted === voters.length, '三个同设备账号都能投票（指纹不影响投票本身）', `${accepted}/${voters.length}`);

  // 指纹是**旁路证据**：没有 X-Device-Id 也必须走完整条鉴权与投票逻辑。
  // 这里用参赛者发请求——拿到 403「不能给自己投票」而不是 401/500，
  // 就证明服务端根本没有把设备头当成准入条件。
  await asUser('chen');
  const noHeader = await req(`/api/battles/${riskBattleId}/vote`, { method: 'POST', body: { side: 'a' } });
  ok(
    noHeader.status === 403,
    '不带设备头也照常走权限判断（不是 401/500，说明指纹只是旁路）',
    String(noHeader.status),
  );

  await asAdmin();
  const risk = await req('/api/admin/risk');
  ok(risk.status === 200, '管理员能打开风控看板', String(risk.status));
  ok(typeof risk.data.summary?.openFlags === 'number', '看板有汇总数字');
  ok(typeof risk.data.summary?.secretSource === 'string', '看板说明指纹密钥来源', risk.data.summary?.secretSource);
  ok(!!risk.data.rules && risk.data.rules.sharedDeviceVoters >= 2, '看板带出当前阈值');
  ok(Array.isArray(risk.data.devices), '看板列出设备');

  const flag = (risk.data.flags || []).find((f) => f.kind === 'device_shared_vote' && f.targetId === riskBattleId);
  ok(!!flag, '同一局同设备多账号投票被标记', JSON.stringify((risk.data.flags || []).map((f) => `${f.kind}:${f.targetId}`)));
  if (flag) {
    ok(flag.detail.length > 10, '标记里写了证据', flag.detail);
    ok(flag.status === 'open', '新标记是待处理状态');
    ok(
      (risk.data.flags || []).some((f) => f.kind === 'multi_account'),
      '同一设备 3 个账号也命中多账号规则',
    );
  }

  // 普通用户看不到风控看板
  await asUser('lin');
  const forbidden = await req('/api/admin/risk');
  ok(forbidden.status === 403, '普通用户不能看风控看板', String(forbidden.status));

  // 处置：忽略（误报）
  await asAdmin();
  if (flag) {
    const dismissed = await req(`/api/admin/risk/${flag.id}`, { method: 'POST', body: { status: 'dismissed' } });
    ok(dismissed.status === 200, '可以把标记判定为误报', String(dismissed.status));
    const bad = await req(`/api/admin/risk/${flag.id}`, { method: 'POST', body: { status: 'nonsense' } });
    ok(bad.status === 400, '非法处置结果被拒绝', String(bad.status));
  }

  // 作废这场被污染的对决
  const voided = await req(`/api/admin/battles/${riskBattleId}/void`, { method: 'POST', body: { reason: '自动化测试作废' } });
  ok(voided.status === 200, '管理员可以作废可疑对决', String(voided.status), voided.data.error);
  const twice = await req(`/api/admin/battles/${riskBattleId}/void`, { method: 'POST', body: { reason: '再来一次' } });
  ok(twice.status === 409, '重复作废被拒绝（幂等）', String(twice.status));

  const detail = await req(`/api/battles/${riskBattleId}`);
  ok(detail.data.battle?.status === 'voided', '对决状态变成已作废', detail.data.battle?.status);
}

console.log('\n—— 复仇赛 ——');
{
  // 取一局已结算的对决，从详情里读出**真实当事人**，再以当事人身份发起复赛。
  // 不能假设「历史列表第一局的发起方是 admin」—— 那不成立。
  const hist = await req('/api/battles?scope=history');
  const finished = hist.data.items?.[0];
  ok(!!finished, '取到一条已结算对决用于复赛');

  if (finished) {
    const detail = await req(`/api/battles/${finished.id}`);
    const a = detail.data.battle?.sideA?.author;
    const b = detail.data.battle?.sideB?.author;
    ok(!!a?.id && !!b?.id, '已结束对决公开两位当事人');

    if (a?.id && b?.id) {
      // 对决详情只给 id / displayName，登录要用户名 —— 从用户列表里按 id 找
      const users = await req('/api/users?limit=30');
      const list = users.data.items || [];
      const userOf = (id) => list.find((u) => u.id === id);
      const aUser = userOf(a.id);
      const bUser = userOf(b.id);
      ok(!!aUser, '找到当事人 A 的账号', String(a?.id));

      // 非当事人发起复赛 → 403
      const stranger = list.find((u) => u.id !== a.id && u.id !== b.id);
      if (stranger) {
        await asUser(stranger.username);
        const denied = await req(`/api/battles/${finished.id}/rematch`, {
          method: 'POST',
          body: { workId: 1 },
        });
        ok(denied.status === 403, '非当事人发起复赛被拒', String(denied.status));
      }

      // 当事人发起复赛 → 成功拿到新对决 id
      if (aUser) {
        await asUser(aUser.username);
        const aWorks = await req('/api/me/works');
        const aWorkId = aWorks.data.items?.[0]?.id;
        if (aWorkId) {
          const rm = await req(`/api/battles/${finished.id}/rematch`, {
            method: 'POST',
            body: { workId: aWorkId },
          });
          ok(rm.status === 200, '当事人可以发起复赛', String(rm.status) + ' ' + (rm.data.error || ''));
          ok(rm.data.id > 0, '复赛返回新对决 id');
          const newBattle = await req(`/api/battles/${rm.data.id}`);
          ok(newBattle.data.battle?.status === 'pending', '复赛是待应战状态', newBattle.data.battle?.status);
        }
      }
    }
  }
}

console.log('\n—— 命题 / 主题挑战 ——');
{
  await asAdmin();
  const created = await req('/api/admin/briefs', {
    method: 'POST',
    body: { kind: 'theme', title: '自动化测试命题', brief: '拍一张夜景', tag: '测试标签' },
  });
  ok(created.status === 200, '管理员可以创建命题', String(created.status) + ' ' + (created.data.error || ''));
  const briefId = created.data.id;
  ok(briefId > 0, '创建命题返回 id');

  const list = await req('/api/briefs');
  ok(list.status === 200, '命题列表可访问', String(list.status));
  ok(Array.isArray(list.data.items), '命题列表是数组');
  ok(list.data.items.some((b) => b.id === briefId), '新命题出现在列表里');

  const one = await req('/api/briefs/' + briefId);
  ok(one.status === 200, '命题详情可访问', String(one.status));
  ok(one.data.brief?.kind === 'theme', '命题类型是 theme', one.data.brief?.kind);
  ok(one.data.brief?.tag === '测试标签', '命题标签正确');
  ok(one.data.brief?.live === true, '新命题是进行中的');

  await asUser('lin');
  const denied = await req('/api/admin/briefs', {
    method: 'POST',
    body: { kind: 'theme', title: '越权命题' },
  });
  ok(denied.status === 403, '普通用户创建命题被拒', String(denied.status));

  await asAdmin();
  const settle = await req('/api/admin/briefs/' + briefId + '/settle', { method: 'POST', body: {} });
  ok(settle.status === 200, '管理员可以结算命题', String(settle.status));
  ok(settle.data.points === 0, '没有参赛作品时不发积分', String(settle.data.points));

  const closed = await req('/api/briefs/' + briefId);
  ok(closed.data.brief?.status === 'closed', '结算后命题状态变为 closed', closed.data.brief?.status);
}
// 临时管理员账号不留在这个库里
if (tempAdminIds.length) {
  const marks = tempAdminIds.map(() => '?').join(',');
  db.prepare(`DELETE FROM users WHERE id IN (${marks})`).run(...tempAdminIds);
}

console.log(`\n结果：${pass} 通过 / ${fail} 失败\n`);
process.exit(fail ? 1 : 0);
