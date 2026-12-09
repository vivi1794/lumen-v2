/**
 * 一键出 Android APK（release 签名版）
 * ---------------------------------------------------------------------------
 * node scripts/build-apk.mjs --server http://1.2.3.4:4173
 * node scripts/build-apk.mjs                       # 不预置地址，首次启动让用户手填
 * node scripts/build-apk.mjs --server https://x --out E:\somewhere
 *
 * 做三件事：
 *   ① 把默认服务器地址写进 mobile/www/config.js（构建期注入）
 *   ② cap sync android（把 www 的改动同步进原生工程）
 *   ③ gradlew assembleRelease，产出**已签名**的 APK
 *
 * 签名走 mobile/android/keystore.properties（不入库）。没有它就出未签名包 ——
 * 能装，但带 debug 标记，不适合发给群友。
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const MOBILE = path.join(ROOT, 'mobile');
const ANDROID = path.join(MOBILE, 'android');

/*
 * 构建环境从环境变量读，不写死本机路径 ——
 * 别人 clone 下来改一下环境变量就能构建，路径写死的话他们根本跑不起来。
 *
 *   LUMEN_JDK       JDK 21 根目录（要能看到 bin/java.exe）
 *   ANDROID_HOME    Android SDK 根目录
 *   LUMEN_KEYSTORE  release 签名 keystore 的路径
 *   LUMEN_KEYSTORE_PASSWORD / LUMEN_KEY_ALIAS / LUMEN_KEY_PASSWORD
 *
 * 没给签名就出未签名包（能装，但不是正式签名）。
 */
const JDK = process.env.LUMEN_JDK || process.env.JAVA_HOME || '';
const SDK = process.env.ANDROID_HOME || process.env.ANDROID_SDK_ROOT || '';

/* ------------------------------------------------------------------ 参数 */
const args = process.argv.slice(2);
const getArg = (name, fallback = '') => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
};
const server = getArg('server', '').trim();
const outDir = getArg('out', path.join(ROOT, 'data', 'apk'));

/* ------------------------------------------------------------------ 环境 */
const env = {
  ...process.env,
  JAVA_HOME: JDK,
  ANDROID_HOME: SDK,
  ANDROID_SDK_ROOT: SDK,
  PATH: [JDK && path.join(JDK, 'bin'), SDK && path.join(SDK, 'platform-tools'), process.env.PATH || '']
    .filter(Boolean)
    .join(';'),
};

function run(cmd, args, cwd) {
  console.log(`\n> ${cmd} ${args.join(' ')}`);
  execFileSync(cmd, args, { cwd, env, stdio: 'inherit', shell: false });
}

/**
 * 跑 capacitor CLI。
 *
 * 不用 `npx`：一是可能触发网络查询，二是 Windows 上 .cmd 无法被
 * execFileSync 直接 spawn（Node 会报 EINVAL）。这里直接用 node 跑它的入口脚本。
 */
function capSync() {
  const entry = path.join(MOBILE, 'node_modules', '@capacitor', 'cli', 'bin', 'capacitor');
  if (!fs.existsSync(entry)) {
    console.error('找不到 capacitor CLI：', entry, '\n先在 mobile/ 下跑 npm install');
    process.exit(1);
  }
  run(process.execPath, [entry, 'sync', 'android'], MOBILE);
}

/* ------------------------------------------- ① 写入构建期默认服务器地址 */
const configPath = path.join(MOBILE, 'www', 'config.js');
const configBody = `/**
 * 手机端构建期配置（由 scripts/build-apk.mjs 生成，不要手改）
 * ---------------------------------------------------------------------------
 * defaultServer —— 装好就能用的服务器地址。
 *   为空时，App 首次启动会让人手填地址（老行为）。
 *   有值时，首次启动直接连过去，群友不用填任何东西。
 *
 * 这个文件是**产物**：构建脚本会用实际地址覆盖它。
 * 单独放一个文件（而不是把地址塞进 index.html 的字符串），
 * 是为了让 index.html 保持干净 —— 改地址不用碰页面源码。
 */
window.LUMEN_DEFAULT_SERVER = ${JSON.stringify(server)};
`;
fs.writeFileSync(configPath, configBody, 'utf8');
console.log(`① 默认服务器地址：${server || '(未设置 —— 首次启动请用户手填)'}`);

/* --------------------------------------- ② 同步签名配置（keystore.properties） */
/*
 * 签名口令**只从环境变量读**，绝不写进仓库。
 * 写在代码里的口令 = 公开的口令 —— 拿到 keystore 就能伪造签名。
 *
 *   LUMEN_KEYSTORE           keystore 文件路径
 *   LUMEN_KEYSTORE_PASSWORD  仓库口令
 *   LUMEN_KEY_ALIAS         密钥别名
 *   LUMEN_KEY_PASSWORD      密钥口令
 */
const propsPath = path.join(ANDROID, 'keystore.properties');
const keystore = process.env.LUMEN_KEYSTORE || '';
const storePassword = process.env.LUMEN_KEYSTORE_PASSWORD || '';
const keyAlias = process.env.LUMEN_KEY_ALIAS || '';
const keyPassword = process.env.LUMEN_KEY_PASSWORD || '';

if (keystore && fs.existsSync(keystore) && storePassword && keyAlias) {
  fs.writeFileSync(
    propsPath,
    [
      `storeFile=${keystore.replace(/\\/g, '\\\\')}`,
      `storePassword=${storePassword}`,
      `keyAlias=${keyAlias}`,
      `keyPassword=${keyPassword || storePassword}`,
      '',
    ].join('\n'),
    'utf8',
  );
  console.log('② 签名配置已写入 keystore.properties（口令来自环境变量）');
} else {
  if (fs.existsSync(propsPath)) fs.rmSync(propsPath);
  console.log('② 未配置签名（设 LUMEN_KEYSTORE / LUMEN_KEYSTORE_PASSWORD / LUMEN_KEY_ALIAS）');
  console.log('   —— 出的是未签名包：能装，但不是正式签名');
}

/* ------------------------------------------------------------- ③ 同步 + 构建 */
capSync();

/**
 * 跑 Gradle。
 * 不直接跑 gradlew.bat —— 和 cap.cmd 同理，Windows 上 .bat 无法被 execFileSync spawn。
 * 改成用 java 调 wrapper 的主类，效果完全一样。
 */
function gradle(args) {
  const wrapperJar = path.join(ANDROID, 'gradle', 'wrapper', 'gradle-wrapper.jar');
  const java = path.join(JDK, 'bin', 'java.exe');
  run(java, ['-classpath', wrapperJar, 'org.gradle.wrapper.GradleWrapperMain', ...args, '--no-daemon'], ANDROID);
}
gradle(['assembleRelease']);

/* ---------------------------------------------------------------- ④ 取产物 */
const apk = path.join(ANDROID, 'app', 'build', 'outputs', 'apk', 'release', 'app-release.apk');
if (!fs.existsSync(apk)) {
  console.error('\n没有找到 APK：', apk);
  process.exit(1);
}
fs.mkdirSync(outDir, { recursive: true });
const target = path.join(outDir, `光屿Lumen-${server ? 'server' : 'manual'}-2.6.0.apk`);
fs.copyFileSync(apk, target);

const size = (fs.statSync(target).size / 1048576).toFixed(2);
console.log('\n✓ APK 已生成');
console.log('  ' + target);
console.log(`  ${size} MB`);
if (server) console.log(`  预置服务器：${server}`);
console.log('\n下一步：把 APK 传到服务器，用 /downloads/ 路径给群友。');
