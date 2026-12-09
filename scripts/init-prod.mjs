/**
 * 生产初始化
 * ---------------------------------------------------------------
 * 用法：
 *   node scripts/init-prod.mjs                     # 清空演示数据，留一个干净空库
 *   node scripts/init-prod.mjs --dry               # 只看会做什么，不动数据
 *   GUANGYU_ADMIN_PASSWORD='...' node scripts/init-prod.mjs --admin myadmin
 *
 * 为什么要这个脚本：
 * 桌面端首启会自动灌演示数据（5 个假用户 / 14 件假作品），
 * 而那组口令 `guangyu2026` 是公开的 —— 真实环境里必须先清掉。
 *
 * 清空之后：**注册接口不再把「第一个注册的人」变成管理员**，
 * 管理员一律预置（scripts/ensure-admin.mjs，手机号登录），
 * 这样谁先注册都拿不到后台。没有默认口令。
 */
import { cleanForProduction } from './seed.mjs';
import { users } from '../lib/db.js';
import { hashPassword } from '../lib/auth.js';

const args = process.argv.slice(2);
const dry = args.includes('--dry');
const adminName = (args[args.indexOf('--admin') + 1] && args.includes('--admin') ? args[args.indexOf('--admin') + 1] : '') || '';
const adminPassword = process.env.GUANGYU_ADMIN_PASSWORD || '';

function line(s = '') {
  console.log(s);
}

line('════════ 光屿 Lumen · 生产初始化 ════════');
line();

if (dry) {
  line('【--dry】只演示，不动数据。实际会做：');
  line('  1. 清空所有演示数据（用户 / 作品 / 评论 / 活动 / 对决 / 积分记录…）');
  line('  2. 保留并校准敏感词库（内容安全第一道防线）');
  line('  3. 删除演示口令对应的账号 —— 没有默认口令了');
  if (adminName) line(`  4. 创建管理员 ${adminName}`);
  line();
  process.exit(0);
}

cleanForProduction();
line('✓ 已清空演示数据（敏感词库保留）');

if (adminName) {
  if (!adminPassword) {
    line('✗ 给了 --admin 却没有密码：请设 GUANGYU_ADMIN_PASSWORD 环境变量后重跑。');
    line('  （也可以改用手机号登录的管理员：node scripts/ensure-admin.mjs --phone <手机号>）');
    process.exit(1);
  }
  if (users.byUsername(adminName)) {
    line(`✗ 用户名 ${adminName} 已存在，先清干净再来。`);
    process.exit(1);
  }
  const id = users.create({
    username: adminName,
    passwordHash: hashPassword(adminPassword),
    displayName: adminName,
    avatarColor: '#c9a227',
  });
  users.setRole(id, 'admin');
  line(`✓ 已创建管理员：${adminName}（密码就是你刚设的那个，请立刻改）`);
} else {
  line('✓ 未指定管理员：请运行 node scripts/ensure-admin.mjs --phone <手机号> 预置一个。');
  line('  （注册接口已不再把「第一个注册的人」变成管理员 —— 防止被人抢注拿到后台。）');
}

line();
line('接下来：');
line('  1. 启动服务：  HOST=0.0.0.0 PORT=4199 node server.js');
line('  2. 有域名就套 HTTPS 反代，并设 GUANGYU_SECURE_COOKIE=1');
line('  3. 防火墙放行：New-NetFirewallRule -DisplayName \'Lumen 4199 (LAN)\' -Direction Inbound -Action Allow -Protocol TCP -LocalPort 4199 -Profile Private');
line('  4. 手机装 APK 后填服务器地址连进来');
line();
line('提醒：演示口令 guangyu2026 已经随演示数据一起清掉了。');
line('═════════════════════════════════════════');
