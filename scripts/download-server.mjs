/**
 * 把安装包挂到公网上（静态文件服务）
 * ---------------------------------------------------------------------------
 * 没有云服务器时，隧道这台机器自己也能当文件服务器 ——
 * 开一个只读的静态目录，通过同一条隧道暴露出去：
 *   https://<隧道地址>/downloads/xxx.apk
 *
 * 只给只读下载用，**不碰产品的任何数据**。
 *
 * 环境变量：
 *   LUMEN_DOWNLOAD_DIR   要暴露的目录（默认 data/dist）
 *   DOWNLOAD_PORT        端口（默认 4198）
 */
import { createServer } from 'node:http';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(process.env.LUMEN_DOWNLOAD_DIR || 'data/dist');
const PORT = Number(process.env.DOWNLOAD_PORT || 4198);

const TYPES = {
  '.apk': 'application/vnd.android.package-archive',
  '.exe': 'application/vnd.microsoft.portable-executable',
  '.zip': 'application/zip',
  '.txt': 'text/plain; charset=utf-8',
};

if (!fs.existsSync(ROOT)) fs.mkdirSync(ROOT, { recursive: true });

createServer((req, res) => {
  const url = new URL(req.url, 'http://x');
  const rel = decodeURIComponent(url.pathname).replace(/^\/+/, '');

  // 目录列表
  if (!rel) {
    const files = fs.readdirSync(ROOT).filter((f) => /\.(apk|exe|zip|txt)$/i.test(f));
    const rows = files
      .map((f) => {
        const size = (fs.statSync(path.join(ROOT, f)).size / 1048576).toFixed(1);
        return `<li><a href="/${encodeURIComponent(f)}">${f}</a> <span>${size} MB</span></li>`;
      })
      .join('');
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end(`<!doctype html><meta charset="utf-8"><title>光屿 Lumen 下载</title>
<style>body{font:15px/1.8 system-ui;max-width:640px;margin:60px auto;padding:0 20px;color:#222}
li{list-style:none;padding:10px 0;border-bottom:1px solid #eee}
a{color:#c2653a}span{float:right;color:#888;font-size:13px}</style>
<h1>光屿 Lumen 下载</h1><ul>${rows}</ul>`);
    return;
  }

  const file = path.join(ROOT, rel);
  if (!file.startsWith(ROOT) || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
    res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
    res.end('没有这个文件');
    return;
  }
  const stat = fs.statSync(file);
  const type = TYPES[path.extname(file).toLowerCase()] || 'application/octet-stream';
  const name = path.basename(file);
  const disposition = `attachment; filename*=UTF-8''${encodeURIComponent(name)}`;

  // 支持 Range —— 120MB 的安装包断了能续传，客户端也能只取几字节做校验
  const range = req.headers.range;
  const m = range && /^bytes=(\d*)-(\d*)$/.exec(range.trim());
  if (m) {
    const size = stat.size;
    let start = m[1] === '' ? size - Number(m[2]) : Number(m[1]);
    let end = m[1] === '' || m[2] === '' ? size - 1 : Number(m[2]);
    if (!Number.isFinite(start) || !Number.isFinite(end) || start > end || start >= size) {
      res.writeHead(416, { 'content-range': `bytes */${size}` });
      res.end();
      return;
    }
    end = Math.min(end, size - 1);
    res.writeHead(206, {
      'content-type': type,
      'content-length': end - start + 1,
      'content-range': `bytes ${start}-${end}/${size}`,
      'content-disposition': disposition,
      'accept-ranges': 'bytes',
      'cache-control': 'public, max-age=300',
    });
    fs.createReadStream(file, { start, end }).pipe(res);
    return;
  }

  res.writeHead(200, {
    'content-type': type,
    'content-length': stat.size,
    'content-disposition': disposition,
    'accept-ranges': 'bytes',
    'cache-control': 'public, max-age=300',
  });
  fs.createReadStream(file).pipe(res);
}).listen(PORT, '127.0.0.1', () => {
  console.log(`下载服务已起：http://127.0.0.1:${PORT}/  目录：${ROOT}`);
});
