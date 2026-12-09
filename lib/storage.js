/**
 * 存储抽象
 * ---------------------------------------------------------------
 * 业务代码只依赖四个方法：
 *   save(key, buf)            → { url, bytes }   写入并返回可访问 URL
 *   remove(url)                                按 URL 删除（不存在则忽略）
 *   url(key)                  → url             由 key 反推 URL
 *   directPut(key, opts)      → target | null  能让浏览器直传时返回上传目标
 *
 * 默认本地磁盘实现（零依赖、开箱即跑）。
 * 配齐 S3 兼容凭据后自动切到对象存储，并且图片字节可由浏览器直传，
 * 不再经过应用服务器 —— 这才是"服务器磁盘撑不住"的真正解法。
 *
 * 依赖方向：storage.js → db.js（只取 UPLOAD_DIR 常量），不反向依赖。
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { UPLOAD_DIR } from './db.js';

/* ------------------------------------------------------------------ 工具 */

const sha256hex = (data) => crypto.createHash('sha256').update(data).digest('hex');

const hmac = (key, data) => crypto.createHmac('sha256', key).update(data).digest();

/** 只转义 key 的每一段，保留分隔符 */
function encodeKey(key) {
  return String(key).split('/').map((seg) => encodeURIComponent(seg)).join('/');
}

function amzStamp(date = new Date()) {
  const iso = date.toISOString().replace(/[:-]|\.\d{3}/g, '');
  return { amz: iso, date: iso.slice(0, 8) };
}

/* ------------------------------------------------------------------ 本地 */

/**
 * 本地磁盘实现。默认选择。
 * 约定：URL 一律是 `/uploads/<文件名>`，文件名取 key 的 basename，
 * 所以 key 里带不带目录都无所谓，也天然防目录穿越。
 */
export class LocalStorage {
  constructor(dir = UPLOAD_DIR) {
    this.kind = 'local';
    this.dir = dir;
    fs.mkdirSync(this.dir, { recursive: true });
  }

  async save(key, buf) {
    const name = path.basename(String(key));
    if (!name) throw new Error('存储 key 无效');
    fs.writeFileSync(path.join(this.dir, name), buf);
    return { url: `/uploads/${name}`, bytes: buf.length };
  }

  async remove(url) {
    if (!url || !url.startsWith('/uploads/')) return;
    const name = path.basename(url);
    try {
      fs.unlinkSync(path.join(this.dir, name));
    } catch {
      /* 文件不存在则忽略 */
    }
  }

  url(key) {
    return `/uploads/${path.basename(String(key))}`;
  }

  /** 从 URL 反推存储内的 key */
  keyFromUrl(url) {
    if (!url || !url.startsWith('/uploads/')) return null;
    return path.basename(String(url));
  }

  /** 本地模式下浏览器直传走本站的 PUT 端点，由服务端落盘 */
  directPut() {
    return null;
  }

  /** CSP 需要放行的额外来源；本地没有 */
  cspOrigins() {
    return [];
  }

  /** 列出占用情况，供后台展示 */
  usage() {
    let bytes = 0;
    let files = 0;
    let names = [];
    try {
      for (const name of fs.readdirSync(this.dir)) {
        if (name === '.gitkeep') continue;
        let st;
        try {
          st = fs.statSync(path.join(this.dir, name));
        } catch {
          continue;
        }
        if (!st.isFile()) continue;
        bytes += st.size;
        files += 1;
        names.push(name);
      }
    } catch {
      /* 目录不存在时按空处理 */
    }
    return { kind: this.kind, bytes, files, names };
  }
}

/* ------------------------------------------------------------ S3 兼容 */

/**
 * S3 兼容对象存储。覆盖阿里云 OSS 的 S3 兼容模式、腾讯云 COS、AWS S3、MinIO。
 * 签名用 Node 内置 crypto 手写 SigV4（不装任何 SDK）。
 */
export class S3Storage {
  constructor(cfg) {
    this.kind = 's3';
    this.cfg = cfg;
    this.endpoint = cfg.endpoint.replace(/\/+$/, '');
    this.bucket = cfg.bucket;
    this.region = cfg.region;
    this.accessKeyId = cfg.accessKeyId;
    this.secretAccessKey = cfg.secretAccessKey;
    this.publicBase = cfg.publicBase ? cfg.publicBase.replace(/\/+$/, '') : '';
    this.prefix = cfg.prefix || 'lumen';
    // 寻址风格：
    //   virtual —— https://<bucket>.<host>/<key>   AWS S3 / 阿里云 OSS / 腾讯云 COS
    //   path    —— https://<host>/<bucket>/<key>   MinIO 等自建、或 endpoint 是 IP 时
    // endpoint 是 IP 时只能用 path（域名型 bucket 需要泛解析的 DNS）。
    const epHost = (() => {
      try {
        return new URL(this.endpoint).host;
      } catch {
        return '';
      }
    })();
    this.isIpEndpoint = /^\d{1,3}(\.\d{1,3}){3}$/.test(epHost);
    this.style = cfg.style || (this.isIpEndpoint ? 'path' : 'virtual');
  }

  /** 对象 key：加前缀，避免与同桶其他业务撞车 */
  objectKey(key) {
    const clean = path.basename(String(key));
    return this.prefix ? `${this.prefix}/${clean}` : clean;
  }

  /** 签名与拼 URL 用的主机名 */
  signingHost() {
    const epHost = new URL(this.endpoint).host;
    return this.style === 'virtual' ? `${this.bucket}.${epHost}` : epHost;
  }

  async save(key, buf) {
    const objKey = this.objectKey(key);
    const target = this.presignPut(objKey, { contentType: 'application/octet-stream' });
    const res = await fetch(target.url, {
      method: 'PUT',
      headers: { ...target.headers, 'content-type': 'application/octet-stream' },
      body: buf,
    });
    if (!res.ok) throw new Error(`对象存储写入失败: ${res.status}`);
    return { url: this.url(objKey), bytes: buf.length };
  }

  /** Verify a directly uploaded object and return its server-reported size. */
  async headObject(key) {
    const objKey = this.objectKey(key);
    const target = this.presignRequest('HEAD', objKey);
    const res = await fetch(target.url, { method: 'HEAD', headers: target.headers });
    if (res.status === 404) return null;
    if (!res.ok) throw new Error(`对象存储校验失败: ${res.status}`);
    const rawBytes = res.headers.get('content-length');
    if (!rawBytes || !/^\d+$/.test(rawBytes)) throw new Error('对象存储未返回有效文件大小');
    return { url: this.url(objKey), bytes: Number(rawBytes) };
  }

  async remove(url) {
    if (!url) return;
    const objKey = this.keyFromUrl(url);
    if (!objKey) return;
    const target = this.presignRequest('DELETE', objKey);
    const res = await fetch(target.url, { method: 'DELETE', headers: target.headers });
    if (!res.ok && res.status !== 404) throw new Error(`对象存储删除失败: ${res.status}`);
  }

  url(key) {
    const objKey = key.startsWith(`${this.prefix}/`) ? key : this.objectKey(key);
    if (this.publicBase) return `${this.publicBase}/${encodeKey(objKey)}`;
    if (this.style === 'virtual') {
      const u = new URL(this.endpoint);
      return `${u.protocol}//${this.bucket}.${u.host}/${encodeKey(objKey)}`;
    }
    return `${this.endpoint}/${this.bucket}/${encodeKey(objKey)}`;
  }

  /** 从 URL 反推对象 key；不匹配本桶/前缀则返回 null */
  keyFromUrl(url) {
    if (!url) return null;
    const raw = String(url);
    if (this.publicBase && raw.startsWith(`${this.publicBase}/`)) {
      return decodeURIComponent(raw.slice(this.publicBase.length + 1));
    }
    const marker = `/${this.bucket}/`;
    const i = raw.indexOf(marker);
    if (i >= 0) return decodeURIComponent(raw.slice(i + marker.length));
    const epHost = new URL(this.endpoint).host;
    const vh = `${this.bucket}.${epHost}/`;
    if (raw.includes(vh)) return decodeURIComponent(raw.slice(raw.indexOf(vh) + vh.length));
    return null;
  }

  /**
   * 生成预签名 PUT，浏览器可直接 PUT 到对象存储。
   * @param {string} objKey
   * @param {{contentType?:string, expiresSec?:number, date?:Date}} opts
   */
  presignPut(objKey, { contentType = 'application/octet-stream', expiresSec = 900, date } = {}) {
    return this.presignRequest('PUT', objKey, { contentType, expiresSec, date });
  }

  /** 预签名 GET —— 下载场景用：浏览器直接取对象存储里的文件 */
  presignGet(objKey, { expiresSec = 300, date } = {}) {
    return this.presignRequest('GET', objKey, { expiresSec, date });
  }

  /**
   * SigV4 预签名（query 形式）。
   * 规范：https://docs.aws.amazon.com/AmazonS3/latest/API/sigv4-query-string-auth.html
   */
  presignRequest(method, objKey, { contentType = '', expiresSec = 900, date } = {}) {
    const { amz, date: day } = amzStamp(date);
    const service = 's3';
    const scope = `${day}/${this.region}/${service}/aws4_request`;
    const host = this.signingHost();
    const encodedKey = encodeKey(objKey);
    const canonicalUri = this.style === 'virtual' ? `/${encodedKey}` : `/${this.bucket}/${encodedKey}`;

    const query = [
      'X-Amz-Algorithm=AWS4-HMAC-SHA256',
      `X-Amz-Credential=${encodeURIComponent(`${this.accessKeyId}/${scope}`)}`,
      `X-Amz-Date=${amz}`,
      `X-Amz-Expires=${expiresSec}`,
      'X-Amz-SignedHeaders=host',
    ].join('&');

    const canonicalHeaders = `host:${host}\n`;
    const payloadHash = 'UNSIGNED-PAYLOAD';
    const canonicalRequest = [method, canonicalUri, query, canonicalHeaders, 'host', payloadHash].join('\n');
    const stringToSign = ['AWS4-HMAC-SHA256', amz, scope, sha256hex(canonicalRequest)].join('\n');

    const signingKey = hmac(hmac(hmac(hmac(`AWS4${this.secretAccessKey}`, day), this.region), service), 'aws4_request');
    const signature = crypto.createHmac('sha256', signingKey).update(stringToSign).digest('hex');

    const base = this.style === 'virtual'
      ? `${new URL(this.endpoint).protocol}//${host}/${encodedKey}`
      : `${this.endpoint}/${this.bucket}/${encodedKey}`;
    const url = `${base}?${query}&X-Amz-Signature=${signature}`;
    const headers = {};
    if (contentType) headers['content-type'] = contentType;
    return { url, method, headers, expiresAt: Date.now() + expiresSec * 1000 };
  }

  cspOrigins() {
    const origins = new Set();
    try {
      const u = new URL(this.endpoint);
      origins.add(this.style === 'virtual' ? `${u.protocol}//${this.bucket}.${u.host}` : u.origin);
    } catch {
      /* endpoint 不是合法 URL 时忽略 */
    }
    if (this.publicBase) {
      try {
        origins.add(new URL(this.publicBase).origin);
      } catch {
        /* 非法 URL 时忽略 */
      }
    }
    return [...origins];
  }

  usage() {
    // 对象存储的占用统计需要列举桶，零依赖下不实现；后台展示为未知
    return { kind: this.kind, bytes: -1, files: -1, names: [] };
  }
}

/* ------------------------------------------------------------------ 配置 */

/**
 * 读 S3 兼容配置。缺任何一项都视为未启用 —— 保证零依赖开箱即跑。
 */
export function readS3Config(env = process.env) {
  const endpoint = (env.GUANGYU_S3_ENDPOINT || '').trim();
  const bucket = (env.GUANGYU_S3_BUCKET || '').trim();
  const accessKeyId = (env.GUANGYU_S3_KEY || '').trim();
  const secretAccessKey = (env.GUANGYU_S3_SECRET || '').trim();
  if (!endpoint || !bucket || !accessKeyId || !secretAccessKey) return null;
  return {
    endpoint,
    bucket,
    accessKeyId,
    secretAccessKey,
    region: (env.GUANGYU_S3_REGION || 'us-east-1').trim(),
    publicBase: (env.GUANGYU_S3_PUBLIC_BASE || '').trim(),
    prefix: (env.GUANGYU_S3_PREFIX || 'lumen').trim(),
    style: (env.GUANGYU_S3_STYLE || '').trim().toLowerCase(),
  };
}

/** 按环境变量选择实现 */
export function createStorage(env = process.env, { warn = true } = {}) {
  const mode = (env.GUANGYU_STORAGE || 'local').trim().toLowerCase();
  if (mode === 's3') {
    const cfg = readS3Config(env);
    if (!cfg) {
      if (warn) console.warn('[storage] GUANGYU_STORAGE=s3 但 S3 配置不完整，回退到本地磁盘存储');
      return new LocalStorage();
    }
    return new S3Storage(cfg);
  }
  return new LocalStorage();
}

let impl = createStorage();

export function getStorage() {
  return impl;
}

/** 切换存储实现（测试或运行时接入对象存储时用） */
export function setStorage(next) {
  impl = next;
  return impl;
}
