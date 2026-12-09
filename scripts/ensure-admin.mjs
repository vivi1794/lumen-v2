/**
 * 预置管理员账号
 * ---------------------------------------------------------------
 * 用法：
 *   node scripts/ensure-admin.mjs --phone <你的手机号>
 *   GUANGYU_ADMIN_PASSWORD='...' node scripts/ensure-admin.mjs --phone <你的手机号>
 *
 * 密码从环境变量 GUANGYU_ADMIN_PASSWORD 读；没有就交互式询问（输入不回显）。
 * **明文口令不会进仓库，也不会写进日志** —— 库里只存 hash。
 *
 * ⚠ 手机号别写进代码注释或提交记录 —— 那是能直接登录管理后台的凭据。
 *   这里只放占位符；真实号码在命令行参数里现填。
 *
 * 幂等：手机号已存在就重置口令与角色，不存在就新建。
 * 登录名 = 手机号，所以管理员只需要记住那串号码。
 *
 * 手机号绑定为「未验证」状态：这样普通登录入口不会要求短信验证码。
 * 配了真实短信通道之后想给管理员加二次验证，见 --verify 说明。
 */
import { createInterface } from 'node:readline';
import { users, db } from '../lib/db.js';
import { hashPassword, pickColor } from '../lib/auth.js';

const args = process.argv.slice(2);
const argOf = (name) => {
  const i = args.indexOf(name);
  return i >= 0 ? String(args[i + 1] || '') : '';
};
const has = (name) => args.includes(name);

const phone = (argOf('--phone') || process.env.GUANGYU_ADMIN_PHONE || '').trim();
const displayName = (argOf('--name') || process.env.GUANGYU_ADMIN_NAME || '管理员').trim();

function line(s = '') { console.log(s); }

if (!phone) {
  line('用法：node scripts/ensure-admin.mjs --phone <手机号>');
  line('     或设置 GUANGYU_ADMIN_PHONE 环境变量');
  process.exit(1);
}
if (!/^1\d{10}$/.test(phone)) {
  line(`手机号格式不对：${phone}（应是 11 位、1 开头）`);
  process.exit(1);
}

/** 交互式读密码，不回显 */
function askPassword() {
  return new Promise((resolve, reject) => {
    const rl = createInterface({ input: process.stdin, output: process.stdout, terminal: true });
    let value = '';
    const onKey = (buf) => {
      const s = buf.toString();
      if (s === '\r' || s === '\n') {
        process.stdin.removeListener('data', onKey);
        rl.output.write('\n');
        rl.close();
        resolve(value);
      } else if (s === '\u0003') {
        rl.close();
        reject(new Error('已取消'));
      } else if (s === '\u007f' || s === '\b') {
        value = value.slice(0, -1);
      } else {
        value += s;
      }
    };
    rl.output.write('设置管理员口令（输入不回显）：');
    process.stdin.on('data', onKey);
  });
}

const password = process.env.GUANGYU_ADMIN_PASSWORD || (await askPassword());
if (!password || password.length < 8) {
  line('口令至少 8 位');
  process.exit(1);
}

line('════════ 光屿 Lumen · 预置管理员 ════════');
line();

const hash = hashPassword(password);
// 先按手机号字段找（管理员是用手机号登录的），再按用户名找
// —— 手机号当用户名注册过的老账号也会被认领，不会多出一个重复账号。
const existing = db
  .prepare("SELECT * FROM users WHERE phone = ? AND phone <> ''")
  .get(phone) || db.prepare('SELECT * FROM users WHERE username = ?').get(phone);

let id;
let created = false;
if (existing) {
  // 已有账号：升为管理员并重置口令（原来攒的作品、评论都留着）
  db.prepare("UPDATE users SET password_hash = ?, role = 'admin', status = 'active' WHERE id = ?")
    .run(hash, existing.id);
  id = existing.id;
  line(`✓ 已存在账号（${existing.username}），已升为管理员并重置口令`);
} else {
  // 用户名冲突（同号已被别人注册成用户名）时换一个
  let username = phone;
  if (users.byUsername(username)) username = `admin_${phone.slice(-4)}`;
  id = users.create({
    username,
    passwordHash: hash,
    displayName,
    avatarColor: pickColor(username),
  });
  created = true;
  line(`✓ 已创建管理员：${username}`);
}

users.setRole(id, 'admin');
users.setPhone(id, phone);
users.setStatus(id, 'active');

if (has('--verify')) {
  // 配了真实短信通道后，给管理员打开短信二次验证
  users.verifyPhone(id);
  line('✓ 已标记手机号为已验证：普通登录入口将要求短信验证码');
} else {
  line('（未加 --verify：手机号保持未验证态，普通登录入口不会要短信码）');
}

line();
line(`管理员登录名：${phone}`);
line('登录入口：登录弹窗 →「管理员」标签');
line('后台地址：登录后点顶栏「管理」');
line();
line('注意：口令明文没有进仓库，库里只存 hash。忘记口令就重跑这个脚本。');
if (created) line('建议：登录后到「我的 → 账号安全」把口令改成更强的。');
process.exit(0);
