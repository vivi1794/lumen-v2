/**
 * 隧道分流器
 * ---------------------------------------------------------------------------
 * cloudflared 的 quick tunnel 一次只支持**一个**上游。
 * 要同时提供「产品」和「下载」，就在本地加一层按路径分流：
 *
 *   /            → 产品后端   127.0.0.1:4199
 *   /downloads/  → 静态下载   127.0.0.1:4198
 *
 * 只做转发，不含任何业务逻辑。
 *
 * 环境变量：
 *   ROUTER_PORT     监听端口（默认 4197）
 *   LUMEN_APP_PORT  产品端口（默认 4199）
 *   LUMEN_DL_PORT   下载端口（默认 4198）
 */
import http from 'node:http';

const APP = { host: '127.0.0.1', port: Number(process.env.LUMEN_APP_PORT || 4199) };
const DL = { host: '127.0.0.1', port: Number(process.env.LUMEN_DL_PORT || 4198) };
const LISTEN = Number(process.env.ROUTER_PORT || 4197);

const server = http.createServer((req, res) => {
  const path = (req.url || '/').split('?')[0];
  const isDownload = path.startsWith('/downloads');
  const upstream = isDownload ? DL : APP;

  // 下载服务只认根路径 —— 把 /downloads 前缀剥掉再转过去
  const forwarded = isDownload
    ? '/' + req.url.split('/').slice(2).join('/') + (req.url.includes('?') ? '?' + req.url.split('?').slice(1).join('?') : '')
    : req.url;

  const options = {
    host: upstream.host,
    port: upstream.port,
    path: forwarded,
    method: req.method,
    headers: { ...req.headers, host: `${upstream.host}:${upstream.port}` },
  };
  const proxy = http.request(options, (up) => {
    res.writeHead(up.statusCode || 502, up.headers);
    up.pipe(res);
  });
  proxy.on('error', () => {
    res.writeHead(502, { 'content-type': 'text/plain; charset=utf-8' });
    res.end('上游没响应');
  });
  req.pipe(proxy);
});

server.listen(LISTEN, '127.0.0.1', () => {
  console.log(`分流器已起：http://127.0.0.1:${LISTEN}/  →  / = ${APP.port}  /downloads = ${DL.port}`);
});
