/**
 * 打包给 GitHub 的干净源码包。
 *
 * 用 git archive 导出「已提交的内容」—— 这样打包的东西与推上去的**完全一致**：
 *  · 未提交的文件不会混进去
 *  · 被 gitignore 的（数据库、上传文件、签名、构建产物）自然不在里面
 *  · 不用手工维护排除清单
 *
 * node scripts/package-github.mjs
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
process.chdir(ROOT);

const OUT_DIR = process.env.LUMEN_PACKAGE_DIR || path.join(ROOT, 'data', 'package');
const NAME = 'lumen-v2';
const BRANCH = process.argv[2] || 'feat/lumen-v2';

fs.mkdirSync(OUT_DIR, { recursive: true });
const zipPath = path.join(OUT_DIR, `${NAME}.zip`);
if (fs.existsSync(zipPath)) fs.rmSync(zipPath);

/* 1. 导出已提交内容 */
console.log(`导出 ${BRANCH} 的已提交内容…`);
execFileSync('git', ['archive', '--format=zip', '--output', zipPath, BRANCH], { stdio: 'inherit' });

/* 2. 校验包内容 */
const size = fs.statSync(zipPath).size;
console.log(`\n✓ ${zipPath}`);
console.log(`  ${(size / 1048576).toFixed(2)} MB`);

/* 3. 确认敏感文件不在包里 */
const { execFileSync: run } = await import('node:child_process');
const listed = run('git', ['ls-tree', '-r', '--name-only', BRANCH], { encoding: 'utf8' })
  .split('\n')
  .map((s) => s.trim())
  .filter(Boolean);

const FORBIDDEN = [
  /keystore\.properties$/i,
  /\.keystore$/i,
  /\.jks$/i,
  /^data\/app\.db/,
  /^data\/uploads\/.+/,
  /^data\/runtime\//,
  /^data\/dist\//,
  /^data\/apk\//,
  /^data\/backups\//,
  /^mobile\/www\/config\.js$/,
  /^desktop\/release/i,
  /^\.env$/,
  /(^|\/)\.env\./,
  /^deploy\/prod\.env$/,
];
const bad = listed.filter((f) => FORBIDDEN.some((re) => re.test(f)));
if (bad.length) {
  console.error('\n✗ 包里有不该出现的东西：');
  for (const f of bad) console.error('  ' + f);
  process.exit(1);
}
console.log(`  ${listed.length} 个文件，敏感文件检查通过`);

/* 4. 顺带打一个「给群友的安装包集合」 */
const distDir = path.join(ROOT, 'data', 'dist');
if (fs.existsSync(distDir)) {
  console.log(`\n下载目录（不进仓库）：${distDir}`);
  for (const f of fs.readdirSync(distDir)) {
    console.log(`  ${(fs.statSync(path.join(distDir, f)).size / 1048576).toFixed(1)} MB  ${f}`);
  }
}

console.log('\n下一步见 docs/发布到GitHub.md');
