#!/usr/bin/env node
/**
 * 确保服务在跑：node scripts/ensure-server.mjs [--port 4199] [--stop]
 *
 * 为什么需要它
 * ------------
 * 交接文档说「用 Start-Process 脱离会话起服务」—— 实测**不可靠**：
 * 2026-11-19 的服务用 Start-Process 起了，活了约 70 分钟后**被静默杀掉**
 * （server.err.log 为空，没有崩溃栈；同机其他 node 进程仍存活）。
 * 结论：本机会话超时机制会清扫**整棵进程树**，Start-Process 也不例外。
 *
 * 这里的做法：用 Node 的 `detached: true` + `unref()` 起真正的独立进程组，
 * 并做「健康检查 → 不在就拉起」的幂等操作。可以反复执行，不怕重复起。
 */
import { spawn, execSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const getArg = (name, dflt) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] ? args[i + 1] : dflt;
};
const PORT = Number(getArg('port', process.env.PORT || 4199));
const HOST = process.env.HOST || '127.0.0.1';
const BASE = `http://${HOST}:${PORT}`;
const LOG_DIR = process.env.GUANGYU_LOG_DIR || path.join(ROOT, '..', '..', 'verify');
const PID_FILE = path.join(LOG_DIR, 'lumen-server.pid');

/** Windows 上按端口反查 PID（用于服务已在跑但 PID 文件缺失时补写） */
function findPidByPort(port) {
  if (process.platform !== 'win32') return null;
  try {
    const out = execSync(`netstat -ano -p tcp`, { encoding: 'utf8' });
    for (const line of out.split('\n')) {
      if (line.includes(`:${port}`) && line.includes('LISTENING')) {
        const m = line.trim().split(/\s+/);
        const pid = Number(m[m.length - 1]);
        if (Number.isFinite(pid) && pid > 0) return pid;
      }
    }
  } catch {
    /* 查不到就算了 */
  }
  return null;
}

const health = async (timeoutMs = 1500) => {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    const r = await fetch(`${BASE}/api/health`, { signal: ctl.signal });
    return r.ok;
  } catch {
    return false;
  } finally {
    clearTimeout(t);
  }
};

if (args.includes('--stop')) {
  if (fs.existsSync(PID_FILE)) {
    const pid = Number(fs.readFileSync(PID_FILE, 'utf8').trim());
    try {
      process.kill(pid);
      console.log(`已停止 PID ${pid}`);
    } catch (e) {
      console.log(`停止失败 PID ${pid}: ${e.message}`);
    }
    fs.rmSync(PID_FILE, { force: true });
  } else {
    console.log('没有 PID 文件，无需停止');
  }
  process.exit(0);
}

if (await health()) {
  fs.mkdirSync(LOG_DIR, { recursive: true });
  if (!fs.existsSync(PID_FILE)) {
    const pid = findPidByPort(PORT);
    if (pid) fs.writeFileSync(PID_FILE, String(pid));
  }
  console.log(`服务已在跑 → ${BASE}  （无需重复启动）`);
  process.exit(0);
}

fs.mkdirSync(LOG_DIR, { recursive: true });
const out = fs.openSync(path.join(LOG_DIR, 'server.log'), 'a');
const err = fs.openSync(path.join(LOG_DIR, 'server.err.log'), 'a');

const child = spawn(process.execPath, ['server.js'], {
  cwd: ROOT,
  detached: true, // ← 独立进程组，父进程退出不影响它
  stdio: ['ignore', out, err],
  env: {
    ...process.env,
    PORT: String(PORT),
    HOST,
    GUANGYU_DEV_LIMITS: process.env.GUANGYU_DEV_LIMITS || 'off',
  },
});
child.unref(); // ← 不让父进程的事件循环等它

fs.writeFileSync(PID_FILE, String(child.pid));
console.log(`已启动 PID ${child.pid} → ${BASE}`);
console.log(`日志：${path.join(LOG_DIR, 'server.log')} / server.err.log`);
console.log(`PID 文件：${PID_FILE}`);

// 起来之后自检
for (let i = 0; i < 20; i++) {
  await new Promise((r) => setTimeout(r, 250));
  if (await health()) {
    console.log('✓ 健康检查通过');
    process.exit(0);
  }
}
console.error('✗ 启动后 5 秒内健康检查未通过，看 server.err.log');
process.exit(1);
