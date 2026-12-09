/**
 * 恢复数据库
 * ---------------------------------------------------------------
 * `seed.mjs --reset` 与测试套件的 reseed() 都会**先备份再抹**，
 * 备份放在 data/backups/ 下。这个脚本把备份放回去。
 *
 * 用法：
 *   node scripts/restore-db.mjs              # 列出所有备份，不动数据
 *   node scripts/restore-db.mjs --latest     # 恢复最近一份
 *   node scripts/restore-db.mjs --file app-2026-11-20T12-00-00-000-reset.db
 *
 * 恢复前会再给**当前**库做一份备份（万一恢复错了还能回来）。
 */
import fs from 'node:fs';
import path from 'node:path';

const DATA_DIR = process.env.GUANGYU_DATA || path.join(process.cwd(), 'data');
const DB_FILE = process.env.GUANGYU_DB || path.join(DATA_DIR, 'app.db');
const BACKUP_DIR = path.join(DATA_DIR, 'backups');

const args = process.argv.slice(2);

function listBackups() {
  if (!fs.existsSync(BACKUP_DIR)) return [];
  return fs
    .readdirSync(BACKUP_DIR)
    .filter((f) => f.startsWith('app-') && f.endsWith('.db'))
    .sort()
    .reverse();
}

const backups = listBackups();

if (!args.includes('--latest') && !args.includes('--file')) {
  console.log('备份目录：', BACKUP_DIR);
  if (!backups.length) {
    console.log('没有备份。');
  } else {
    console.log(`共 ${backups.length} 份（新的在前）：`);
    for (const b of backups) {
      const s = fs.statSync(path.join(BACKUP_DIR, b));
      console.log(`  ${b}  ${(s.size / 1024).toFixed(0)} KB  ${s.mtime.toISOString().slice(0, 19).replace('T', ' ')}`);
    }
  }
  console.log('');
  console.log('恢复最近一份：node scripts/restore-db.mjs --latest');
  process.exit(0);
}

let target;
if (args.includes('--latest')) {
  target = backups[0];
} else {
  const i = args.indexOf('--file');
  target = i >= 0 ? args[i + 1] : '';
}
if (!target || !backups.includes(target)) {
  console.error('找不到要恢复的备份：', target);
  process.exit(1);
}

const src = path.join(BACKUP_DIR, target);

// 恢复前给当前库也留一份
if (fs.existsSync(DB_FILE)) {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const safety = path.join(BACKUP_DIR, `app-${stamp}-before-restore.db`);
  fs.copyFileSync(DB_FILE, safety);
  console.log(`当前库已另存为 ${path.basename(safety)}（恢复错了可以用它回来）`);
}

// WAL / SHM 必须删掉：它们带着旧库的页，和恢复出来的主库对不上会读出坏数据。
// 服务开着的时候这两个文件是被占用的 —— 那就让用户先把服务停掉，别硬来。
for (const suffix of ['-wal', '-shm']) {
  const f = DB_FILE + suffix;
  if (!fs.existsSync(f)) continue;
  try {
    fs.rmSync(f, { force: true });
  } catch (err) {
    console.error('');
    console.error(`✗ 删不掉 ${path.basename(f)}（${err.code}）—— 数据库正被占用。`);
    console.error('  请先停掉服务再恢复：');
    console.error('    node scripts/ensure-server.mjs --stop');
    console.error('  当前库已另存过一份，恢复没有执行，原库未被动过。');
    process.exit(1);
  }
}

fs.copyFileSync(src, DB_FILE);
console.log(`✓ 已恢复：${target} → ${DB_FILE}`);
console.log('  提示：服务如果开着，重启一次让它重新加载。');
