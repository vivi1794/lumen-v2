/* 通用 UI 工具：转义、提示、弹窗、时间格式化、图片压缩 */

import { t } from './i18n.js';

export const esc = (s) =>
  String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

export function toast(message, type = '') {
  const wrap = document.getElementById('toastWrap');
  if (!wrap) return;
  const el = document.createElement('div');
  el.className = `toast ${type}`;
  el.textContent = message;
  wrap.appendChild(el);
  setTimeout(() => {
    el.style.transition = 'opacity .25s, transform .25s';
    el.style.opacity = '0';
    el.style.transform = 'translateY(6px)';
    setTimeout(() => el.remove(), 260);
  }, 2600);
}

let modalCleanup = null;

export function closeModal() {
  const root = document.getElementById('modalRoot');
  if (root) root.innerHTML = '';
  if (modalCleanup) modalCleanup();
  modalCleanup = null;
  document.body.style.overflow = '';
}

export function openModal({ title = '', body = '', footer = '', wide = false, onMount, onClose } = {}) {
  const root = document.getElementById('modalRoot');
  closeModal();
  root.innerHTML = `
    <div class="modal-backdrop" data-close="1">
      <div class="modal ${wide ? 'wide' : ''}" role="dialog" aria-modal="true" aria-label="${esc(title || t('common.dialog'))}">
        <div class="modal-head">
          <div class="modal-title">${esc(title)}</div>
          <button class="modal-close" type="button" data-close="1" aria-label="${esc(t('common.close'))}">×</button>
        </div>
        <div class="modal-body">${body}</div>
        ${footer ? `<div class="modal-foot">${footer}</div>` : ''}
      </div>
    </div>`;

  const backdrop = root.firstElementChild;
  backdrop.addEventListener('click', (e) => {
    if (e.target instanceof Element && e.target.dataset.close) {
      closeModal();
      if (onClose) onClose();
    }
  });
  const onKey = (e) => {
    if (e.key === 'Escape') {
      closeModal();
      if (onClose) onClose();
    }
  };
  document.addEventListener('keydown', onKey);
  document.body.style.overflow = 'hidden';
  modalCleanup = () => document.removeEventListener('keydown', onKey);
  if (onMount) onMount(root);
}

export function confirmDialog({ title = t('common.confirm'), message = '', confirmText = t('common.confirm'), danger = false } = {}) {
  return new Promise((resolve) => {
    openModal({
      title,
      body: `<div style="color:var(--text-dim);font-size:13.5px;line-height:1.9">${esc(message)}</div>`,
      footer: `
        <button class="btn btn-ghost" type="button" data-close="1">${esc(t('common.cancel'))}</button>
        <button class="btn ${danger ? 'btn-danger' : 'btn-primary'}" type="button" id="confirmOk">${esc(confirmText)}</button>`,
      onMount(root) {
        root.querySelector('#confirmOk').addEventListener('click', () => {
          closeModal();
          resolve(true);
        });
        root.querySelector('[data-close]').addEventListener('click', () => resolve(false), { once: true });
      },
      onClose: () => resolve(false),
    });
  });
}

export function promptDialog({ title = t('common.submit'), label = '', placeholder = '', value = '', multiline = true, confirmText = t('common.submit') } = {}) {
  return new Promise((resolve) => {
    const input = multiline
      ? `<textarea class="textarea" id="promptInput" rows="4" placeholder="${esc(placeholder)}">${esc(value)}</textarea>`
      : `<input class="input" id="promptInput" placeholder="${esc(placeholder)}" value="${esc(value)}">`;
    openModal({
      title,
      body: `<div class="field"><label>${esc(label)}</label>${input}</div>`,
      footer: `
        <button class="btn btn-ghost" type="button" data-close="1">${esc(t('common.cancel'))}</button>
        <button class="btn btn-primary" type="button" id="promptOk">${esc(confirmText)}</button>`,
      onMount(root) {
        const el = root.querySelector('#promptInput');
        el.focus();
        root.querySelector('#promptOk').addEventListener('click', () => {
          const v = el.value.trim();
          closeModal();
          resolve(v || null);
        });
        root.querySelector('[data-close]').addEventListener('click', () => resolve(null), { once: true });
      },
      onClose: () => resolve(null),
    });
  });
}

const pad = (n) => String(n).padStart(2, '0');

export function fmtTime(ts) {
  if (!ts) return '';
  const diff = Date.now() - ts;
  if (diff < 60_000) return t('time.justNow');
  if (diff < 3600_000) return t('time.minutesAgo', { n: Math.floor(diff / 60_000) });
  if (diff < 86400_000) return t('time.hoursAgo', { n: Math.floor(diff / 3600_000) });
  if (diff < 7 * 86400_000) return t('time.daysAgo', { n: Math.floor(diff / 86400_000) });
  const d = new Date(ts);
  return `${d.getFullYear()}.${pad(d.getMonth() + 1)}.${pad(d.getDate())}`;
}

export function fmtDate(ts) {
  const d = new Date(ts);
  return `${d.getFullYear()}.${pad(d.getMonth() + 1)}.${pad(d.getDate())}`;
}

export function fmtDay(ts) {
  const d = new Date(ts);
  return pad(d.getDate());
}

export function fmtMonth(ts) {
  const d = new Date(ts);
  return t('time.month', { n: pad(d.getMonth() + 1) });
}

export function fmtDateTime(ts) {
  const d = new Date(ts);
  const wd = t('time.weekday')[d.getDay()];
  return `${d.getFullYear()}.${pad(d.getMonth() + 1)}.${pad(d.getDate())} ${t('time.weekdaySuffix', { wd })} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function toLocalInput(ts) {
  const d = new Date(ts);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function money(cents) {
  if (!cents) return t('common.free');
  return `¥${(cents / 100).toFixed(cents % 100 === 0 ? 0 : 2)}`;
}

export function initials(name = '') {
  const s = String(name).trim();
  if (!s) return '·';
  return /[\u4e00-\u9fa5]/.test(s[0]) ? s.slice(0, 1) : s.slice(0, 2).toUpperCase();
}

export function avatarHtml(user, size) {
  const style = `background:${esc(user.avatarColor || '#c9a227')}${size ? `;width:${size}px;height:${size}px;font-size:${Math.round(size * 0.4)}px` : ''}`;
  return `<span class="micro-avatar" style="${style}">${esc(initials(user.displayName))}</span>`;
}

/**
 * 尺寸档位。
 * 零依赖下服务端无法缩放图片（Node 内置没有图像处理能力），
 * 所以三档尺寸都在浏览器里用 Canvas 生成，再分别直传。
 *   full  1800px  大图 / 下载
 *   md    1080px  作品详情页
 *   thumb  480px  瀑布流卡片
 */
export const IMAGE_SIZES = { full: 1800, md: 1080, thumb: 480 };

/** Blob → dataURL。后台的活动封面/奖品图仍走 base64 字段，需要转回来 */
export function blobToDataUrl(blob) {
  return new Promise((resolve, reject) => {
    const fr = new FileReader();
    fr.onload = () => resolve(String(fr.result));
    fr.onerror = () => reject(new Error(t('img.compressFailed')));
    fr.readAsDataURL(blob);
  });
}

/**
 * 把图片文件压成三档 Blob，并取一个主色
 *
 * `sizes` 可覆盖尺寸档位（后台的活动封面、奖品图尺寸更小）。
 * 注意返回的是 **Blob**，不是 dataURL —— 作品上传走「票据 + 直传」，
 * 但后台的活动封面/奖品图仍走 base64 字段，用 `blobToDataUrl` 转回。
 */
export async function processImage(file, { quality = 0.86, sizes = null } = {}) {
  const S = sizes || IMAGE_SIZES;
  if (!file) throw new Error(t('img.noFile'));
  if (!/^image\//.test(file.type)) throw new Error(t('img.notImage'));
  let bitmap;
  try {
    bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
  } catch {
    bitmap = await new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error(t('img.unreadable')));
      img.src = URL.createObjectURL(file);
    });
  }
  const w0 = bitmap.width || bitmap.naturalWidth;
  const h0 = bitmap.height || bitmap.naturalHeight;
  if (!w0 || !h0) throw new Error(t('img.badSize'));

  const draw = (max) => {
    const scale = Math.min(1, max / Math.max(w0, h0));
    const w = Math.max(1, Math.round(w0 * scale));
    const h = Math.max(1, Math.round(h0 * scale));
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    ctx.imageSmoothingQuality = 'high';
    ctx.fillStyle = '#0b0b0c';
    ctx.fillRect(0, 0, w, h);
    ctx.drawImage(bitmap, 0, 0, w, h);
    return { canvas, w, h };
  };

  const toBlob = (canvas, q) =>
    new Promise((resolve, reject) => {
      canvas.toBlob(
        (b) => (b ? resolve(b) : reject(new Error(t('img.compressFailed')))),
        'image/jpeg',
        q,
      );
    });

  let full = draw(S.full);
  let fullBlob = await toBlob(full.canvas, quality);
  let guard = 0;
  // 大图超过 6MB 就退一档重来，直到落进服务端的大小上限
  while (fullBlob.size > 6 * 1024 * 1024 && guard < 6) {
    guard += 1;
    full = draw(Math.max(1200, Math.round(S.full * (0.85 ** guard))));
    fullBlob = await toBlob(full.canvas, Math.max(0.6, quality - guard * 0.05));
  }

  const mdBlob = await toBlob(draw(S.md).canvas, quality);
  const thumbBlob = await toBlob(draw(S.thumb).canvas, 0.8);
  const color = (() => {
    try {
      const c = document.createElement('canvas');
      c.width = 1;
      c.height = 1;
      const ctx = c.getContext('2d');
      ctx.drawImage(bitmap, 0, 0, 1, 1);
      const [r, g, b] = ctx.getImageData(0, 0, 1, 1).data;
      return `#${[r, g, b].map((v) => v.toString(16).padStart(2, '0')).join('')}`;
    } catch {
      return '#1a1a1a';
    }
  })();

  if (bitmap.close) bitmap.close();
  return {
    full: fullBlob,
    md: mdBlob,
    thumb: thumbBlob,
    width: w0,
    height: h0,
    color,
    preview: URL.createObjectURL(fullBlob),
  };
}

/**
 * 把视频文件读成「封面 + 时长 + 尺寸」。
 *
 * 原片直传、服务端不转码，所以浏览器这一侧只做两件事：
 *   ① 抽第 1 秒当封面（瀑布流卡片与详情页首帧都用它）
 *   ② 读出时长（卡片角标）与画面尺寸
 *
 * 封面压到长边 1080 —— 卡片与详情页都够用，又不至于让列表变重。
 * 原片本身一个字节都不动。
 */
export const VIDEO_MAX_BYTES = 100 * 1024 * 1024;

export async function processVideo(file) {
  if (!file) throw new Error(t('img.noFile'));
  if (!/^video\//.test(file.type)) throw new Error(t('img.notVideo'));
  if (file.size > VIDEO_MAX_BYTES) throw new Error(t('upload.videoTooBig'));

  const url = URL.createObjectURL(file);
  const video = document.createElement('video');
  video.preload = 'metadata';
  video.muted = true;
  video.playsInline = true;
  video.src = url;

  const cleanup = () => URL.revokeObjectURL(url);
  try {
    await new Promise((resolve, reject) => {
      video.onloadedmetadata = () => resolve();
      video.onerror = () => reject(new Error(t('img.videoUnreadable')));
    });

    const w = video.videoWidth || 0;
    const h = video.videoHeight || 0;
    if (!w || !h) throw new Error(t('img.badSize'));

    // 抽第 1 秒当封面。不足 1 秒的短视频退回第 0 帧。
    const total = Number(video.duration) || 0;
    const seekTo = total > 1.05 ? 1 : Math.max(0, total - 0.05);
    await new Promise((resolve) => {
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        resolve();
      };
      video.onseeked = finish;
      video.onerror = finish;
      try {
        video.currentTime = seekTo;
      } catch {
        finish();
      }
      // 某些环境 seek 不触发事件：兜个底，别卡住整个上传流程
      setTimeout(finish, 1500);
    });

    const scale = Math.min(1, 1080 / Math.max(w, h));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(w * scale));
    canvas.height = Math.max(1, Math.round(h * scale));
    const ctx = canvas.getContext('2d');
    ctx.drawImage(video, 0, 0, canvas.width, canvas.height);

    const poster = await new Promise((resolve, reject) => {
      canvas.toBlob(
        (b) => (b ? resolve(b) : reject(new Error(t('img.compressFailed')))),
        'image/jpeg',
        0.82,
      );
    });

    const color = (() => {
      try {
        const c = document.createElement('canvas');
        c.width = 1;
        c.height = 1;
        const cx = c.getContext('2d');
        cx.drawImage(canvas, 0, 0, 1, 1);
        const [r, g, b] = cx.getImageData(0, 0, 1, 1).data;
        return `#${[r, g, b].map((v) => v.toString(16).padStart(2, '0')).join('')}`;
      } catch {
        return '#1a1a1a';
      }
    })();

    return {
      poster,
      duration: Math.round(Number(video.duration) || 0),
      width: w,
      height: h,
      color,
      preview: URL.createObjectURL(poster),
    };
  } finally {
    cleanup();
  }
}

/** 时长角标：0:07 / 1:23 / 12:05 */
export function fmtDuration(sec) {
  const s = Math.max(0, Math.round(Number(sec) || 0));
  const m = Math.floor(s / 60);
  const r = s % 60;
  return `${m}:${String(r).padStart(2, '0')}`;
}

export function debounce(fn, ms = 300) {
  let t;
  return (...args) => {
    clearTimeout(t);
    t = setTimeout(() => fn(...args), ms);
  };
}
