import { api } from './api.js';
import { initLang, getLang, LANGS, setLang, t } from './i18n.js';
import {
  $, $$, avatarHtml, blobToDataUrl, closeModal, confirmDialog, esc, fmtDate, fmtDateTime, fmtDay, fmtDuration, fmtMonth, fmtTime,
  initials, money, openModal, processImage, processVideo, promptDialog, toast, toLocalInput,
} from './ui.js';
import {
  arenaActions, configureArena, renderArena, renderBattle, renderLadder, renderRewards, tierBadge, tierOf,
} from './arena.js';
import { render as renderFeed } from './views/feed.js';
import { render as renderWork } from './views/work.js';
import { render as renderUpload } from './views/upload.js';
import { render as renderProfile } from './views/profile.js';
import { render as renderBriefs } from './views/briefs.js';

const app = document.getElementById('app');

const state = {
  user: null,
  tags: [],
  tagsCache: {},
  feed: { sort: 'latest', tag: '', q: '', kind: 'showcase', tab: 'works', media: '', ai: '', page: 1, hasMore: false, items: [] },
  // 上传草稿。photo 与 video 是两条互斥的路：
  //   photo —— full / md / thumb 三档图片
  //   video —— video（原片）+ poster（封面）
  upload: {
    mediaType: 'photo',
    full: '', md: '', thumb: '',
    video: '', poster: '',
    preview: '', width: 0, height: 0, color: '#1a1a1a',
    tags: [], fileName: '', kind: 'showcase',
    downloadPolicy: 'none', downloadPoints: 50,
    duration: 0,
    isAi: false, aiTool: '', aiNote: '',
  },
  replyTo: null,
  admin: { tab: 'overview', events: [] },
  phone: { bound: false },
  realname: { enabled: false },
};

/* ------------------------------------------------------------------ 主题 */
/* 深色为默认；切换后写入 localStorage，?theme=light|dark 可临时覆盖（不落库） */

const THEME_KEY = 'lumen-theme';

function applyTheme(theme) {
  const mode = theme === 'light' ? 'light' : 'dark';
  document.documentElement.setAttribute('data-theme', mode);
  const btn = document.getElementById('themeToggle');
  if (btn) {
    btn.setAttribute('aria-label', mode === 'light' ? t('theme.toDark') : t('theme.toLight'));
    btn.setAttribute('aria-pressed', String(mode === 'light'));
  }
}

function initTheme() {
  const forced = new URLSearchParams(location.search).get('theme');
  let saved = null;
  try { saved = localStorage.getItem(THEME_KEY); } catch { /* 隐私模式忽略 */ }
  applyTheme(forced === 'light' || forced === 'dark' ? forced : saved);
}

function toggleTheme() {
  const next = document.documentElement.getAttribute('data-theme') === 'light' ? 'dark' : 'light';
  applyTheme(next);
  try { localStorage.setItem(THEME_KEY, next); } catch { /* 隐私模式忽略 */ }
}

initTheme();
initLang();

/* ------------------------------------------------------------------ 语言 */

/** 语言切换按钮上的短标签（显示当前语言，点击切换到另一种） */
function syncLangButton() {
  const btn = document.getElementById('langToggle');
  if (btn) {
    const cur = LANGS.find((l) => l.code === getLang());
    btn.textContent = cur ? cur.short : 'EN';
    btn.title = t('common.switchLanguage');
    btn.setAttribute('aria-label', t('common.switchLanguage'));
  }
  // 静态 HTML 里带 data-i18n 的节点（顶栏 / 底栏导航）
  $$('[data-i18n]').forEach((el) => {
    const key = el.dataset.i18n;
    const span = el.querySelector('span');
    // 底栏是 <a><svg/><span>文字</span></a>，顶栏是 <a>文字</a>
    if (span) span.textContent = t(key);
    else el.textContent = t(key);
  });
  // 带 data-i18n-placeholder 的输入框
  $$('[data-i18n-placeholder]').forEach((el) => {
    el.placeholder = t(el.dataset.i18nPlaceholder);
  });
}

function toggleLang() {
  const cur = getLang();
  const next = LANGS.find((l) => l.code !== cur);
  if (!next) return;
  setLang(next.code);
  syncLangButton();
  // 整页重渲染：所有文案都是渲染时取的，重渲一次即可全量切换
  render();
  toast(next.label, 'ok');
}
/* ------------------------------------------------------------------ 基础工具 */

function setActiveNav(key) {
  $$('[data-nav]').forEach((a) => a.classList.toggle('active', a.dataset.nav === key));
}

function syncHeader() {
  const u = state.user;
  $$('[data-auth]').forEach((el) => (el.hidden = !u));
  $$('[data-admin]').forEach((el) => (el.hidden = !(u && u.role === 'admin')));
  const login = document.getElementById('navLogin');
  const avatar = document.getElementById('navAvatar');
  if (login) login.hidden = !!u;
  // 私信与通知入口只有登录后才显示
  for (const id of ['msgIcon', 'notifIcon']) {
    const el = document.getElementById(id);
    if (el) el.hidden = !u;
  }
  if (avatar) {
    avatar.hidden = !u;
    if (u) {
      avatar.textContent = initials(u.displayName);
      avatar.style.background = u.avatarColor;
      avatar.title = u.displayName;
    }
  }
}

function hydrateImages(root = document) {
  $$('img[data-fade]', root).forEach((img) => {
    if (img.complete && img.naturalWidth) img.classList.add('loaded');
    else img.addEventListener('load', () => img.classList.add('loaded'), { once: true });
  });
}

function emptyBlock(title, sub = '') {
  return `<div class="empty"><strong>${esc(title)}</strong>${esc(sub)}</div>`;
}

function formatBytes(n) {
  if (!n) return '0 KB';
  if (n < 1024 * 1024) return `${Math.round(n / 1024)} KB`;
  return `${(n / 1048576).toFixed(1)} MB`;
}

/**
 * 瀑布流卡片用的 srcset。
 * 新作品有三档（480 / 1080 / 1800），老作品只有 thumb 和 file —— 缺哪档就不给哪档，
 * 浏览器自然回落到 src。
 */
function cardSrcset(w) {
  const parts = [];
  if (w.thumb) parts.push(`${esc(w.thumb)} 480w`);
  if (w.fileMd) parts.push(`${esc(w.fileMd)} 1080w`);
  else if (w.file) parts.push(`${esc(w.file)} 1800w`);
  return parts.join(', ');
}

/** 作品详情页用的 srcset：中图优先，实在没有就上原图 */
function workSrcset(w) {
  const parts = [];
  if (w.fileMd) parts.push(`${esc(w.fileMd)} 1080w`);
  if (w.file) parts.push(`${esc(w.file)} 1800w`);
  return parts.join(', ');
}

function loginGate(message = t('common.loginToJoin')) {
  return `<div class="empty"><strong>${esc(message)}</strong>
    <button class="btn btn-primary btn-sm" style="margin-top:14px" data-action="login">${esc(t('common.loginRegister'))}</button></div>`;
}

/**
 * 作品卡。
 *
 * 展现方式（视觉升级）：
 *   图上 —— 悬停浮起一条参数条：快门参数 + 赛道标识
 *   图下 —— 标题 / 作者（带段位牌）/ 互动三连（赞 · 评 · 下载）
 *   角标 —— AI 生成（砖橙实心）/ 视频（播放三角 + 时长）/ 练习场（描边）/ 待审
 */
function cardHtml(w) {
  const isVideo = w.mediaType === 'video';
  // 浮层里的参数条：没有 EXIF 就退回到赛道与形态，不能留一条空栏
  const specs = [w.aperture, w.shutter, w.iso].filter(Boolean).join(' · ');
  const float = `<div class="card-float">
      <span class="f-spec">${esc(specs || (isVideo ? '视频作品' : t('card.noExif')))}</span>
      <span class="f-lane ${w.isAi ? 'ai' : ''}">${esc(t(w.isAi ? 'work.laneAigc' : 'work.laneReal'))}</span>
    </div>`;
  const tier = w.author?.tier
    ? `<span class="card-tier ${w.isAi ? 'ai' : ''}" style="--tc: ${esc(w.author.tierColor || '')}">${esc(w.author.tier)}</span>`
    : '';
  const stats = `<div class="card-stats">
      <span>♡ <b>${w.likeCount}</b></span>
      <span>${w.kind === 'practice' ? '✎' : '◷'} <b>${w.commentCount}</b></span>
      ${w.downloadPolicy !== 'none' ? `<span>⬇ <b>${w.downloadPolicy === 'points' ? w.downloadPoints : esc(t('card.statsFree'))}</b></span>` : ''}
    </div>`;

  return `<article class="card">
    <a class="card-media" href="#/w/${w.id}" style="background:${esc(w.color)}">
      <img data-fade src="${esc(w.thumb)}" srcset="${isVideo ? '' : cardSrcset(w)}" sizes="(max-width:420px) 100vw, (max-width:720px) 50vw, 33vw" alt="${esc(w.title)}" loading="lazy">
      ${isVideo ? `<span class="play-badge"><svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true"><path d="M8 5.5v13l11-6.5z" fill="currentColor"/></svg></span>` : ''}
      ${isVideo && w.duration ? `<span class="duration-badge">${esc(fmtDuration(w.duration))}</span>` : ''}
      ${w.kind === 'practice' ? `<span class="practice-badge">${esc(t('card.badgePractice'))}</span>` : ''}
      ${w.moderationStatus === 'pending' ? `<span class="practice-badge pending">${esc(t('card.badgePendingReview'))}</span>` : ''}
      ${w.isAi ? `<span class="ai-badge">${esc(t('card.badgeAi'))}</span>` : ''}
      ${float}
    </a>
    <div class="card-body">
      <div class="card-title">
        <span><a href="#/w/${w.id}">${esc(w.title)}</a></span>
        <button class="card-like ${w.liked ? 'on' : ''}" type="button" data-action="like" data-id="${w.id}" aria-label="${esc(t('card.ariaLike'))}">
          <svg viewBox="0 0 24 24" width="13" height="13" aria-hidden="true"><path d="M12 20s-7-4.4-7-9a4 4 0 0 1 7-2.5A4 4 0 0 1 19 11c0 4.6-7 9-7 9z" fill="${w.liked ? 'currentColor' : 'none'}" stroke="currentColor" stroke-width="1.6"/></svg>
          <span class="lk">${w.likeCount}</span>
        </button>
      </div>
      <div class="card-meta">
        ${avatarHtml(w.author)}
        <a href="#/u/${w.author.id}">${esc(w.author.displayName)}</a>
        ${tier}
        <span>·</span><span>${fmtTime(w.createdAt)}</span>
      </div>
      ${stats}
    </div>
  </article>`;
}

function gridHtml(items) {
  return `<div class="masonry">${items.map(cardHtml).join('')}</div>`;
}

/* ------------------------------------------------------------------ 路由 */

/**
 * 解析 hash 路径段：畸形百分号编码（如 #/%）不能抛 URIError。
 * 解码失败时按字面量处理该段，交由路由兜底分支渲染「页面不存在」，
 * 而不是让整个 render() 崩掉导致白屏。
 */
function decodeSeg(seg) {
  try {
    return decodeURIComponent(seg);
  } catch {
    return seg;
  }
}

function parseHash() {
  const raw = location.hash.replace(/^#/, '') || '/';
  const [p, qs] = raw.split('?');
  return {
    segs: p.split('/').filter(Boolean).map(decodeSeg),
    params: new URLSearchParams(qs || ''),
  };
}

const titles = {
  '': 'title.home',
  upload: 'title.upload',
  events: 'title.events',
  me: 'title.me',
  admin: 'title.admin',
  arena: 'title.arena',
};

async function render() {
  const { segs, params } = parseHash();
  closeModal();
  state.replyTo = null;
  window.scrollTo({ top: 0 });

  // 每次切换页面都校准登录态：多标签页、会话过期时也能正确显示
  try {
    const me = await api('/api/me');
    state.user = me.user;
  } catch {
    state.user = null;
  }
  syncHeader();

  const [head, id] = segs;
  try {
    if (!head) {
      document.title = t(titles['']);
      setActiveNav('feed');
      await renderFeed(app, params, viewCtx());
    } else if (head === 'w' && id) {
      setActiveNav('feed');
      await renderWork(app, id, viewCtx());
    } else if (head === 'upload') {
      document.title = t(titles.upload);
      setActiveNav('upload');
      await renderUpload(app, params, viewCtx());
    } else if (head === 'arena') {
      document.title = t('title.arena');
      setActiveNav('arena');
      if (id) await renderBattle(app, id);
      else await renderArena(app, params);
    } else if (head === 'ladder') {
      document.title = t('title.ladder');
      setActiveNav('arena');
      await renderLadder(app, params);
    } else if (head === 'rewards') {
      document.title = t('title.rewards');
      setActiveNav('arena');
      await renderRewards(app);
    } else if (head === 'events') {
      document.title = t(titles.events);
      setActiveNav('events');
      if (id) await viewEventDetail(id);
      else await viewEvents(params);
    } else if (head === 'u' && id) {
      setActiveNav('me');
      await renderProfile(app, { id, get: (k) => params.get(k) }, viewCtx());
    } else if (head === 'me') {
      document.title = t(titles.me);
      setActiveNav('me');
      if (!state.user) {
        app.innerHTML = `<div class="page-head"><div><h1 class="page-title">${esc(t('profile.title'))}</h1><div class="page-sub">${esc(t('profile.sub'))}</div></div></div>${loginGate(t('profile.notLogged'))}`;
        return;
      }
      location.replace(`#/u/${state.user.id}`);
    } else if (head === 'messages') {
      document.title = t('title.messages');
      await viewMessages(id);
    } else if (head === 'curations') {
      if (id) await viewCuration(id);
      else await viewCurations();
    } else if (head === 'briefs') {
      document.title = t('brief.title');
      setActiveNav('briefs');
      await renderBriefs(app, { id, get: (k) => params.get(k) }, viewCtx());
    } else if (head === 'notifications') {
      document.title = t('title.notifications');
      await viewNotifications();
    } else if (head === 'legal') {
      await viewLegal(id);
    } else if (head === 'admin') {
      document.title = t(titles.admin);
      setActiveNav('admin');
      await viewAdmin(id || 'overview');
    } else if (head === 'login') {
      location.hash = '#/';
      openAuth('login');
    } else {
      app.innerHTML = emptyBlock(t('common.notFound'), t('common.linkExpired'));
    }
  } catch (err) {
    if (err.status === 401) {
      app.innerHTML = loginGate(t('common.loginFirst'));
      openAuth('login');
      return;
    }
    app.innerHTML = `<div class="empty"><strong>${esc(t('common.loadFailed'))}</strong>${esc(err.message)}</div>`;
  }
}

/** 视图模块的运行时上下文：把 app.js 的闭包能力显式交给 views/。 */
function viewCtx() {
  return {
    api,
    state,
    esc,
    toast,
    openModal,
    confirmDialog,
    closeModal,
    loginGate,
    gridHtml,
    emptyBlock,
    cardHtml,
    hydrateImages,
    cardSrcset,
    workSrcset,
    formatBytes,
    tagsHtml,
    uploadPreviewHtml,
    pickFile,
    bindTagInput,
    attachMentionPicker,
    commentsBlock,
    linkMentions,
    refreshUnread,
    eventCardHtml,
    curationCardHtml,
    // 重新渲染当前页。arena.js 用的是 configureArena 注入的同一个语义：
    // 回到 render() 重跑一遍路由分支。
    refresh: () => render(),
  };
}

window.addEventListener('hashchange', render);

/* ------------------------------------------------------------------ 断点 */
/**
 * 宽窄断点跨过时重渲染。
 *
 * 发现页的精选大卡与侧边筛选只在宽屏出现（views/feed.js 里的 wide 判断）。
 * 那个判断在渲染时算一次 —— 用户把窗口拖窄、或者手机转屏，
 * 精选区就会留在窄屏里，把单列流挤成两列。
 *
 * 这里只在**跨过断点**时重渲染（不是每次 resize 都重渲染）——
 * resize 事件在拖窗口时每帧都来，每次都重渲染会明显卡。
 */
const WIDE_BREAKPOINT = 1080;
let wasWide = window.innerWidth >= WIDE_BREAKPOINT;
window.addEventListener('resize', () => {
  const isWide = window.innerWidth >= WIDE_BREAKPOINT;
  if (isWide === wasWide) return;
  wasWide = isWide;
  render();
});

/* ------------------------------------------------------------------ 发现 */


async function loadMore(btn) {
  state.feed.page += 1;
  btn.disabled = true;
  btn.textContent = t('common.loading');
  const qs = new URLSearchParams({
    sort: state.feed.sort,
    tag: state.feed.tag,
    q: state.feed.q,
    kind: state.feed.kind,
    page: state.feed.page,
  });
  // 标签页的正交过滤条件（视频 / AIGC）也要带上，否则翻页会串到别的赛道
  if (state.feed.media) qs.set('media', state.feed.media);
  if (state.feed.ai) qs.set('ai', state.feed.ai);
  const data = await api(`/api/works?${qs}`);
  const grid = $('.masonry');
  if (grid) grid.insertAdjacentHTML('beforeend', data.items.map(cardHtml).join(''));
  state.feed.items.push(...data.items);
  hydrateImages(app);
  if (!data.hasMore) {
    btn.closest('.load-more').remove();
  } else {
    btn.disabled = false;
    btn.textContent = t('common.loadMore');
  }
}

/* ------------------------------------------------------------------ 作品详情 */

function commentHtml(c, work, bestId) {
  const mine = state.user && (state.user.id === c.author.id || state.user.role === 'admin');
  const isAuthor = state.user && state.user.id === work.author.id;
  const advice = c.kind === 'advice';
  return `<div class="comment ${c.isBest ? 'best' : ''}" data-cid="${c.id}">
    <a href="#/u/${c.author.id}">${avatarHtml(c.author)}</a>
    <div class="comment-main">
      <div class="c-head">
        <a class="c-name" href="#/u/${c.author.id}">${esc(c.author.displayName)}</a>
        <span class="c-time">${fmtTime(c.createdAt)}</span>
        ${advice ? `<span class="advice-tag">${esc(t('work.tagAdvice'))}</span>` : ''}
        ${c.isBest ? `<span class="best-tag">${esc(t('work.tagBest'))}</span>` : ''}
      </div>
      ${c.parentAuthor ? `<div class="c-reply-to">${esc(t('work.replyTo'))} <b>@${esc(c.parentAuthor)}</b></div>` : ''}
      <div class="c-body">${linkMentions(c.content)}</div>
      <div class="c-actions">
        ${advice ? `<button type="button" class="helpful-btn ${c.helpfulByMe ? 'on' : ''}" data-action="helpful" data-id="${c.id}">${esc(t('work.helpful', { n: c.helpful || 0 }))}</button>` : ''}
        <button type="button" data-action="reply" data-id="${c.id}" data-name="${esc(c.author.displayName)}">${esc(t('work.reply'))}</button>
        <button type="button" data-action="report" data-type="comment" data-id="${c.id}">${esc(t('work.report'))}</button>
        ${isAuthor && advice && !bestId && c.author.id !== work.author.id
          ? `<button type="button" class="best-btn" data-action="best-advice" data-id="${c.id}" data-work="${work.id}">${esc(t('work.adopt'))}</button>`
          : ''}
        ${mine ? `<button type="button" data-action="del-comment" data-id="${c.id}">${esc(t('work.delete'))}</button>` : ''}
      </div>
    </div>
  </div>`;
}

function commentsBlock(work, items, bestId) {
  const practice = work.kind === 'practice';
  return `
    <div class="comments-head"><h3>${esc(t(practice ? 'work.commentsTitlePractice' : 'work.commentsTitle'))}</h3><span>${esc(t('work.commentsCount', { n: items.length }))}</span></div>
    ${
      practice
        ? `<div class="practice-note">${t('work.practiceNote')}</div>`
        : ''
    }
    <div id="commentList">
      ${
        items.length
          ? items.map((c) => commentHtml(c, work, bestId)).join('')
          : `<div class="comment-empty">${esc(t(practice ? 'work.emptyAdvice' : 'work.emptyComment'))}</div>`
      }
    </div>
    ${
      state.user
        ? `<form class="comment-form" data-form="comment" data-work="${work.id}">
            ${avatarHtml(state.user)}
            <div class="grow">
              <div id="replyBar" hidden style="font-size:11.5px;color:var(--text-mute);margin-bottom:6px"></div>
              <textarea class="textarea" id="commentInput" rows="3" maxlength="500" placeholder="${esc(
                t(practice ? 'work.commentPlaceholderPractice' : 'work.commentPlaceholder'),
              )}"></textarea>
              <div class="comment-submit">
                ${
                  practice
                    ? `<label class="advice-toggle"><input type="checkbox" id="asAdvice" checked> ${esc(t('work.asAdvice'))}</label>`
                    : '<span></span>'
                }
                <button class="btn btn-primary btn-sm" type="submit">${esc(t('work.commentSubmit'))}</button>
              </div>
            </div>
          </form>`
        : `<div class="comment-empty">${esc(t('work.commentLogin'))}
            <button class="btn btn-ghost btn-sm" style="margin-left:8px" type="button" data-action="login">${esc(t('common.login'))}</button>
          </div>`
    }`;
}


/* ------------------------------------------------------------------ 发布 */

function uploadPreviewHtml() {
  const u = state.upload;
  const isVideo = u.mediaType === 'video';
  const has = isVideo ? !!u.video : !!u.full;
  if (!has) {
    return `<div class="dropzone-inner">
      <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 17V7a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2z" fill="none" stroke="currentColor" stroke-width="1.3"/><path d="m5 16 4.5-4 3.5 3 2.5-2 3.5 3.5" fill="none" stroke="currentColor" stroke-width="1.3"/><circle cx="9" cy="9" r="1.4" fill="currentColor"/></svg>
      <b>${esc(isVideo ? t('upload.dropVideoTitle') : t('upload.drop'))}</b>
      <span>${esc(isVideo ? t('upload.dropVideo') : t('upload.dropHint'))}</span>
    </div>`;
  }
  return `<img class="dropzone-preview" src="${esc(u.preview)}" alt="${esc(t('upload.previewAlt'))}"><span class="change-tip">${esc(t('upload.change'))}</span>`;
}

function tagsHtml() {
  return state.upload.tags
    .map((tag, i) => `<span class="tag-pill">${esc(tag)}<button type="button" data-action="un-tag" data-i="${i}" aria-label="${esc(t('tag.remove'))}">×</button></span>`)
    .join('');
}


function bindTagInput() {
  const tagInput = $('#tagInput');
  if (!tagInput) return;
  tagInput.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' && e.key !== ',' && e.key !== '，') return;
    e.preventDefault();
    const v = tagInput.value.trim().replace(/^#/, '');
    if (!v) return;
    if (state.upload.tags.length >= 6) return toast(t('upload.maxTags'), 'err');
    if (!state.upload.tags.includes(v)) state.upload.tags.push(v);
    $('#tagBox').innerHTML = `${tagsHtml()}<input id="tagInput" maxlength="14" placeholder="">`;
    bindTagInput();
    $('#tagInput').focus();
  });
}

async function pickFile(file) {
  const dz = $('#dropzone');
  const meta = $('#uploadMeta');
  if (!dz) return;
  dz.classList.remove('has-file');
  dz.innerHTML = `<div class="dropzone-inner"><span class="spinner"></span><span>${esc(t('upload.processing'))}</span></div>`;
  if (meta) meta.innerHTML = '';
  try {
    // 视频与照片是两条不同的路：照片压三档，视频原片直传 + 抽一帧封面。
    const isVideo = /^video\//.test(file.type);
    if (isVideo) {
      const v = await processVideo(file);
      if (state.upload.preview) URL.revokeObjectURL(state.upload.preview);
      state.upload = {
        ...state.upload,
        mediaType: 'video',
        video: file,
        poster: v.poster,
        preview: v.preview,
        width: v.width,
        height: v.height,
        color: v.color,
        duration: v.duration,
        fileName: file.name,
      };
      dz.classList.add('has-file');
      dz.innerHTML = uploadPreviewHtml();
      if (meta) {
        meta.innerHTML = `<span>${v.width} × ${v.height}</span><span>${esc(fmtDuration(v.duration))}</span><span>${formatBytes(file.size)}</span><span>${esc(file.name)}</span>`;
      }
      return;
    }
    const img = await processImage(file);
    if (state.upload.preview) URL.revokeObjectURL(state.upload.preview);
    state.upload = {
      ...state.upload,
      mediaType: 'photo',
      full: img.full,
      md: img.md,
      thumb: img.thumb,
      video: '',
      poster: '',
      preview: img.preview,
      width: img.width,
      height: img.height,
      color: img.color,
      duration: 0,
      fileName: file.name,
    };
    dz.classList.add('has-file');
    dz.innerHTML = uploadPreviewHtml();
    if (meta) {
      meta.innerHTML = `<span>${img.width} × ${img.height}</span><span>${formatBytes(img.full.size)}</span><span>${esc(file.name)}</span>`;
    }
  } catch (err) {
    dz.innerHTML = uploadPreviewHtml();
    toast(err.message, 'err');
  }
}

async function publishWork(form) {
  const isVideo = state.upload.mediaType === 'video';
  if (isVideo ? !state.upload.video : !state.upload.full) {
    return toast(isVideo ? t('upload.pickVideoFirst') : t('upload.pickFirst'), 'err');
  }
  const fd = new FormData(form);
  const title = String(fd.get('title') || '').trim();
  if (!title) return toast(t('upload.noTitle'), 'err');

  // AIGC 声明：勾了就必须写清工具与流程，否则不发。
  const isAi = fd.get('isAi') === 'on' || fd.get('isAi') === 'true';
  const aiTool = String(fd.get('aiTool') || '').trim();
  const aiNote = String(fd.get('aiNote') || '').trim();
  if (isAi && (!aiTool || !aiNote)) return toast(t('upload.aiRequired'), 'err');

  const btn = $('#publishBtn');
  btn.disabled = true;
  btn.textContent = t('upload.uploading');
  try {
    // 上传分三步：申请票据 → 直传文件 → 提交引用。
    // 图片字节不再以 base64 塞进 JSON 请求体（base64 会让请求体膨胀约 33%），
    // 接上对象存储后图片更是完全不经过应用服务器。
    const blobs = isVideo
      ? { video: state.upload.video, poster: state.upload.poster }
      : { full: state.upload.full, md: state.upload.md, thumb: state.upload.thumb };
    const slots = Object.keys(blobs)
      .filter((k) => blobs[k])
      .map((k) => ({
        slot: k,
        bytes: blobs[k].size,
        contentType: k === 'video' ? blobs[k].type || 'video/mp4' : 'image/jpeg',
      }));

    const ticket = await api('/api/uploads/tickets', {
      method: 'POST',
      body: { kind: state.upload.kind, slots },
    });

    for (const target of ticket.targets) {
      const blob = blobs[target.slot];
      if (!blob) continue;
      const res = await fetch(target.url, {
        method: target.method,
        headers: target.headers,
        body: blob,
        credentials: 'same-origin',
      });
      if (!res.ok) {
        let msg = t('upload.publishFailed');
        try {
          const j = await res.json();
          if (j && j.error) msg = j.error;
        } catch {
          /* 非 JSON 响应就用默认文案 */
        }
        throw new Error(msg);
      }
      if (target.external) {
        await api(`/api/uploads/confirm/${ticket.ticketId}/${encodeURIComponent(target.slot)}`, {
          method: 'POST',
          body: {},
        });
      }
    }

    btn.textContent = t('upload.publishing');
    const res = await api('/api/works', {
      method: 'POST',
      body: {
        title,
        description: String(fd.get('description') || ''),
        tags: state.upload.tags,
        camera: String(fd.get('camera') || ''),
        lens: String(fd.get('lens') || ''),
        aperture: String(fd.get('aperture') || ''),
        shutter: String(fd.get('shutter') || ''),
        iso: String(fd.get('iso') || ''),
        uploadId: ticket.ticketId,
        downloadPolicy: state.upload.downloadPolicy,
        downloadPoints: Number(fd.get('downloadPoints') || state.upload.downloadPoints || 50),
        width: state.upload.width,
        height: state.upload.height,
        color: state.upload.color,
        kind: state.upload.kind,
        mediaType: isVideo ? 'video' : 'photo',
        duration: state.upload.duration || 0,
        isAi,
        aiTool,
        aiNote,
      },
    });
    const kind = state.upload.kind;
    if (state.upload.preview) URL.revokeObjectURL(state.upload.preview);
    state.upload = {
      mediaType: 'photo',
      full: '', md: '', thumb: '', video: '', poster: '',
      preview: '', width: 0, height: 0, color: '#1a1a1a',
      tags: [], fileName: '', kind: 'showcase',
      downloadPolicy: 'none', downloadPoints: 50,
      duration: 0,
      isAi: false, aiTool: '', aiNote: '',
    };
    // 先审后发：服务端说进待审队列，要如实告诉用户「还没公开」
    if (res.pendingReview) {
      toast(t('upload.pendingReview'), 'ok');
    } else {
      toast(
        res.hint || t(kind === 'practice' ? 'upload.donePractice' : 'upload.done', { n: res.pointsEarned }),
        res.hint ? '' : 'ok',
      );
    }
    location.hash = `#/w/${res.work.id}`;
  } catch (err) {
    toast(err.message, 'err');
    btn.disabled = false;
    btn.textContent = t('upload.submit');
  }
}

/* ------------------------------------------------------------------ 线下活动 */

const STATUS_LABEL = {
  published: 'status.published', pending: 'status.pending', rejected: 'status.rejected', removed: 'status.removed',
  draft: 'status.draft', cancelled: 'status.cancelled', going: 'status.going',
};
const LEVEL_LABEL = { block: 'level.block', mask: 'level.mask', review: 'level.review' };

function eventCardHtml(e) {
  const pct = e.capacity ? Math.min(100, Math.round((e.goingCount / e.capacity) * 100)) : 0;
  return `<a class="event-card" href="#/events/${e.id}">
    <div class="event-cover">
      ${e.cover ? `<img data-fade src="${esc(e.cover)}" alt="" loading="lazy">` : ''}
      <div class="event-date"><div class="d">${fmtDay(e.startsAt)}</div><div class="m">${fmtMonth(e.startsAt)}</div></div>
    </div>
    <div class="event-body">
      <div class="event-kicker">${esc(e.city || t('common.online'))} · ${esc(t(e.isFull ? 'event.kickerFull' : 'event.kickerOpen'))}</div>
      <h3 class="event-title">${esc(e.title)}</h3>
      <div class="event-meta">
        <span>${fmtDateTime(e.startsAt)}</span>
        <span>·</span><span>${esc(e.venue || e.address)}</span>
        <span>·</span><span>${money(e.feeCents)}</span>
      </div>
      <p class="event-desc">${esc(String(e.description || '').replace(/\s+/g, ' '))}</p>
      <div class="event-foot">
        <div class="capacity">
          <div class="capacity-bar"><div class="capacity-fill" style="width:${pct}%"></div></div>
          <div class="capacity-label"><span>${esc(t('event.goingLabel', { n: e.goingCount, c: e.capacity || t('common.unlimited') }))}</span><span>${e.joined ? esc(t('event.going')) : ''}</span></div>
        </div>
        <span class="btn ${e.joined ? 'btn-ghost' : 'btn-primary'} btn-sm">${esc(t(e.joined ? 'event.going' : 'event.viewDetail'))}</span>
      </div>
    </div>
  </a>`;
}

async function viewEvents(params) {
  const scope = ['past', 'mine'].includes(params.get('scope')) ? params.get('scope') : 'upcoming';
  app.innerHTML = `<div class="loading-block"><span class="spinner"></span></div>`;

  let items = [];
  if (scope === 'mine') {
    if (!state.user) {
      app.innerHTML = `<div class="page-head"><div><h1 class="page-title">${esc(t('event.title'))}</h1></div></div>${loginGate(t('event.loginSub'))}`;
      return;
    }
    ({ items } = await api('/api/me/events'));
  } else {
    ({ items } = await api(`/api/events?scope=${scope}`));
  }

  const tabs = [['upcoming', 'event.tabUpcoming'], ['past', 'event.tabPast'], ['mine', 'event.tabMine']];
  app.innerHTML = `
    <div class="page-head">
      <div>
        <h1 class="page-title">${esc(t('event.title'))}</h1>
        <div class="page-sub">${esc(t('event.sub'))}</div>
      </div>
      ${state.user && state.user.role === 'admin' ? `<button class="btn btn-ghost" type="button" data-action="admin-new-event">${esc(t('event.newEvent'))}</button>` : ''}
    </div>

    <div class="chips" style="margin-bottom:26px">
      ${tabs.map(([k, l]) => `<a class="chip ${scope === k ? 'active' : ''}" href="#/events?scope=${k}">${esc(t(l))}</a>`).join('')}
    </div>

    ${items.length
      ? `<div class="event-list">${items.map(eventCardHtml).join('')}</div>`
      : emptyBlock(
          t(scope === 'mine' ? 'event.emptyMine' : 'event.empty'),
          t(scope === 'mine' ? 'event.emptyMineSub' : 'event.emptySub'),
        )}`;

  hydrateImages(app);
}

async function viewEventDetail(id) {
  const { event: e, attendees } = await api(`/api/events/${id}`);
  document.title = t('title.event', { title: e.title });
  const pct = e.capacity ? Math.min(100, Math.round((e.goingCount / e.capacity) * 100)) : 0;
  const joined = e.joined;

  app.innerHTML = `
    <a class="back-link" href="#/events">${esc(t('event.backAll'))}</a>
    <div class="event-hero">
      ${e.cover ? `<img src="${esc(e.cover)}" alt="">` : ''}
      <div class="event-hero-text">
        <div class="when">${fmtDateTime(e.startsAt)}${e.endsAt ? ` — ${fmtDateTime(e.endsAt)}` : ''}</div>
        <h1>${esc(e.title)}</h1>
      </div>
    </div>

    <div class="event-detail">
      <div>
        ${e.host ? `<div class="host-line">${avatarHtml(e.host)}<div><div class="author-name">${esc(e.host.displayName)}</div><div class="author-sub">${esc(t('event.host'))}</div></div></div>` : ''}
        <div class="prose">${esc(e.description || t('event.noDesc'))}</div>

        <div class="comments" style="margin-top:40px">
          <div class="comments-head"><h3>${esc(t('event.attendeesTitle'))}</h3><span>${esc(t('event.attendeesCount', { n: attendees.length }))}</span></div>
          <div class="chips">
            ${attendees.map((a) => `<span class="chip">${avatarHtml(a)}&nbsp;${esc(a.displayName)}</span>`).join('') || `<span class="page-sub">${esc(t('event.noAttendees'))}</span>`}
          </div>
        </div>
      </div>

      <aside class="event-info-card">
        <div class="kv"><span class="k">${esc(t('event.kTime'))}</span><span class="v">${fmtDateTime(e.startsAt)}</span></div>
        ${e.endsAt ? `<div class="kv"><span class="k">${esc(t('event.kEnd'))}</span><span class="v">${fmtDateTime(e.endsAt)}</span></div>` : ''}
        <div class="kv"><span class="k">${esc(t('event.kCity'))}</span><span class="v">${esc(e.city)}</span></div>
        <div class="kv"><span class="k">${esc(t('event.kVenue'))}</span><span class="v">${esc(e.venue || t('event.venueTbd'))}</span></div>
        ${e.address ? `<div class="kv"><span class="k">${esc(t('event.kAddress'))}</span><span class="v">${esc(e.address)}</span></div>` : ''}
        <div class="kv"><span class="k">${esc(t('event.kFee'))}</span><span class="v">${money(e.feeCents)}</span></div>

        <div style="margin-top:18px">
          <div class="capacity-bar"><div class="capacity-fill" style="width:${pct}%"></div></div>
          <div class="capacity-label"><span>${esc(t('event.goingLabel', { n: e.goingCount, c: e.capacity || t('common.unlimited') }))}</span><span>${esc(e.isFull ? t('event.kickerFull') : t('event.remaining', { n: e.remaining ?? t('common.unlimited') }))}</span></div>
          <button class="btn ${joined ? 'btn-ghost' : 'btn-primary'}" style="width:100%;margin-top:14px" type="button"
            data-action="join-event" data-id="${e.id}" ${!joined && e.isFull ? 'disabled' : ''}>
            ${esc(t(joined ? 'event.unjoin' : e.isFull ? 'event.full' : 'event.join'))}
          </button>
          <div class="page-sub" style="text-align:center;margin-top:10px">${esc(t(joined ? 'event.joinedNote' : 'event.joinNote'))}</div>
        </div>
        ${e.checkinCode ? `<div class="kv" style="margin-top:14px"><span class="k">${esc(t('event.checkinCode'))}</span><span class="v" style="letter-spacing:.14em;color:var(--amber)">${esc(e.checkinCode)}</span></div>` : ''}
      </aside>
    </div>`;
}

/* ------------------------------------------------------------------ 个人主页 */


/* ------------------------------------------------------------------ 登录 / 注册 */

/**
 * 验证码输入区。
 * 服务端在「同一账号 / 同一 IP 连续失败到阈值」后才要求验证码，
 * 平时不打扰正常用户 —— 所以这里是按需显示的。
 */
function captchaFieldHtml() {
  return `<div class="field" id="captchaField" hidden>
          <label>${esc(t('captcha.label'))}</label>
          <div class="captcha-row">
            <img class="captcha-img" id="captchaImg" alt="${esc(t('captcha.alt'))}" title="${esc(t('captcha.refresh'))}">
            <button class="btn btn-ghost btn-sm" type="button" data-action="captcha-refresh">${esc(t('captcha.refresh'))}</button>
          </div>
          <input class="input" name="captchaCode" id="captchaCode" maxlength="6" autocomplete="off"
                 spellcheck="false" placeholder="${esc(t('captcha.placeholder'))}">
        </div>`;
}

/** 短信验证码输入区（绑定 / 重置密码 / 二次验证共用） */
function smsCodeFieldHtml({ label, placeholder, phone = '' }) {
  return `<div class="field" id="smsCodeField">
          <label>${esc(label)}</label>
          <div class="sms-row">
            <input class="input" name="smsCode" id="smsCodeInput" maxlength="6" inputmode="numeric"
                   autocomplete="one-time-code" spellcheck="false" placeholder="${esc(placeholder)}">
            <button class="btn btn-ghost btn-sm" type="button" data-action="sms-send" data-purpose="${esc(label)}">${esc(t('phone.sendCode'))}</button>
          </div>
          ${phone ? `<span class="tip">${esc(phone)}</span>` : ''}
        </div>`;
}

/** 拉一张新验证码并显示 */
async function loadCaptcha(root) {
  const img = root.querySelector('#captchaImg');
  const input = root.querySelector('#captchaCode');
  if (!img) return;
  img.removeAttribute('src');
  try {
    const d = await api('/api/captcha');
    img.src = d.svg;
    root.dataset.captchaId = d.id;
    if (input) input.value = '';
  } catch {
    /* 拉不到就保持空白，用户可以点刷新重试 */
  }
}

/** 显示验证码区（服务端说需要验证码时调用） */
async function showCaptcha(root) {
  const field = root.querySelector('#captchaField');
  if (!field) return;
  field.hidden = false;
  await loadCaptcha(root);
}

/** 登录弹窗三种模式的提交按钮文案 */
function authSubmitLabel(mode) {
  if (mode === 'register') return t('auth.create');
  if (mode === 'admin') return t('auth.adminLogin');
  return t('auth.tabLogin');
}

function openAuth(mode = 'login', keep = null) {
  openModal({
    title: t('auth.title'),
    body: `
      <div class="auth-tabs">
        <button type="button" data-auth-mode="login" class="${mode === 'login' ? 'active' : ''}">${esc(t('auth.tabLogin'))}</button>
        <button type="button" data-auth-mode="register" class="${mode === 'register' ? 'active' : ''}">${esc(t('auth.tabRegister'))}</button>
        <button type="button" data-auth-mode="admin" class="${mode === 'admin' ? 'active' : ''}">${esc(t('auth.tabAdmin'))}</button>
      </div>
      <form id="authForm" data-mode="${mode}">
        <div class="field" id="usernameField" ${mode === 'admin' ? 'hidden' : ''}><label>${esc(t('auth.username'))}</label><input class="input" name="username" autocomplete="username" maxlength="20" ${mode === 'admin' ? '' : 'required'}></div>
        <div class="field" id="adminPhoneField" ${mode === 'admin' ? '' : 'hidden'}>
          <label>${esc(t('auth.adminPhone'))}</label>
          <input class="input" name="phone" autocomplete="username" maxlength="11" inputmode="numeric" spellcheck="false" placeholder="${esc(t('auth.adminPhonePlaceholder'))}" ${mode === 'admin' ? 'required' : ''}>
        </div>
        <div class="field" id="dnField" ${mode === 'register' ? '' : 'hidden'}>
          <label>${esc(t('auth.nickname'))}</label><input class="input" name="displayName" maxlength="20" placeholder="${esc(t('auth.nicknamePlaceholder'))}">
        </div>
        <div class="field"><label>${esc(t('auth.password'))}</label><input class="input" type="password" name="password" autocomplete="current-password" minlength="8" required></div>
        ${captchaFieldHtml()}
        <div class="field" id="agreementField" ${mode === 'register' ? '' : 'hidden'}>
          <label class="consent-toggle">
            <input type="checkbox" name="agreement" id="agreementBox">
            <span>
              ${esc(t('legal.agreement'))}
              <a href="#/legal/terms" data-action="legal-open" data-doc="terms">${esc(t('legal.terms'))}</a> ·
              <a href="#/legal/privacy" data-action="legal-open" data-doc="privacy">${esc(t('legal.privacy'))}</a> ·
              <a href="#/legal/community" data-action="legal-open" data-doc="community">${esc(t('legal.community'))}</a>
            </span>
          </label>
        </div>
        <div class="field" id="phoneCodeField" hidden>
          <label>${esc(t('phone.loginCodeLabel'))}</label>
          <div class="sms-row">
            <input class="input" name="phoneCode" id="phoneCodeInput" maxlength="6" inputmode="numeric"
                   autocomplete="one-time-code" spellcheck="false" placeholder="${esc(t('phone.codePlaceholder'))}">
            <button class="btn btn-ghost btn-sm" type="button" data-action="sms-send" data-purpose="login">${esc(t('phone.sendCode'))}</button>
          </div>
          <span class="tip" id="phoneCodeTip"></span>
        </div>
        <div class="form-error" id="authError" hidden></div>
        <button class="btn btn-primary" style="width:100%" type="submit" id="authSubmit">${esc(authSubmitLabel(mode))}</button>
        <p class="auth-note" id="authNote">${esc(t(mode === 'admin' ? 'auth.adminNote' : 'auth.note'))}</p>
        <div class="auth-links">
          <button type="button" class="btn btn-quiet btn-sm" data-action="auth-forgot">${esc(t('auth.forgot'))}</button>
        </div>
      </form>`,
    onMount(root) {
      const form = root.querySelector('#authForm');
      root.querySelectorAll('[data-auth-mode]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const m = btn.dataset.authMode;
          form.dataset.mode = m;
          root.querySelectorAll('[data-auth-mode]').forEach((b) => b.classList.toggle('active', b === btn));
          root.querySelector('#dnField').hidden = m !== 'register';
          root.querySelector('#agreementField').hidden = m !== 'register';
          root.querySelector('#usernameField').hidden = m === 'admin';
          root.querySelector('#adminPhoneField').hidden = m !== 'admin';
          // 隐藏的字段不能还挂着 required，否则浏览器表单校验会挡住提交
          root.querySelector('input[name=username]').required = m !== 'admin';
          root.querySelector('input[name=phone]').required = m === 'admin';
          root.querySelector('#authNote').textContent = t(m === 'admin' ? 'auth.adminNote' : 'auth.note');
          root.querySelector('#authSubmit').textContent = authSubmitLabel(m);
          root.querySelector('#authError').hidden = true;
        });
      });
      // 从协议弹窗返回时，把已经填好的内容接着填上
      if (keep) {
        if (keep.username) form.querySelector('input[name=username]').value = keep.username;
        if (keep.displayName) form.querySelector('input[name=displayName]').value = keep.displayName;
        if (keep.agreement) form.querySelector('#agreementBox').checked = true;
      }
      form.querySelector('input[name=username]').focus();
    },
  });
}

/** 忘记密码：换成「用户名 + 短信码 + 新密码」的表单 */
function openForgotPassword() {
  openModal({
    title: t('auth.forgotTitle'),
    body: `
      <form id="forgotForm" data-form="reset">
        <div class="field"><label>${esc(t('auth.username'))}</label><input class="input" name="username" autocomplete="username" maxlength="20" required></div>
        <div class="field"><label>${esc(t('phone.resetCodeLabel'))}</label>
          <div class="sms-row">
            <input class="input" name="smsCode" id="smsCodeInput" maxlength="6" inputmode="numeric"
                   autocomplete="one-time-code" spellcheck="false" placeholder="${esc(t('phone.codePlaceholder'))}">
            <button class="btn btn-ghost btn-sm" type="button" data-action="sms-send" data-purpose="reset">${esc(t('phone.sendCode'))}</button>
          </div>
        </div>
        <div class="field"><label>${esc(t('auth.newPassword'))}</label><input class="input" type="password" name="newPassword" autocomplete="new-password" minlength="8" required></div>
        <div class="form-error" id="authError" hidden></div>
        <div class="form-actions" style="justify-content:flex-end">
          <button type="button" class="btn btn-ghost" data-close="1">${esc(t('common.cancel'))}</button>
          <button class="btn btn-primary" type="submit">${esc(t('auth.resetSubmit'))}</button>
        </div>
      </form>`,
  });
}

async function handleAuth(form) {
  const fd = new FormData(form);
  const mode = form.dataset.mode || 'login';
  const errBox = form.querySelector('#authError');
  const btn = form.querySelector('#authSubmit');
  const root = document.getElementById('modalRoot');
  btn.disabled = true;
  btn.textContent = t('common.pleaseWait');
  // 注册必须勾同意三件套（服务端还会再校验一次）
  const agreed = mode === 'register' && !!form.querySelector('#agreementBox')?.checked;
  if (mode === 'register' && !agreed) {
    btn.disabled = false;
    btn.textContent = authSubmitLabel(mode);
    errBox.hidden = false;
    errBox.textContent = t('legal.needAgree');
    return;
  }
  try {
    // 管理员走独立端点：手机号 + 密码，与普通登录分开
    const res = mode === 'admin'
      ? await api('/api/auth/admin-login', {
          method: 'POST',
          body: {
            phone: String(fd.get('phone') || '').trim(),
            password: String(fd.get('password') || ''),
            captchaId: form.dataset.captchaId || '',
            captchaCode: String(fd.get('captchaCode') || '').trim(),
          },
        })
      : await api(`/api/auth/${mode}`, {
          method: 'POST',
          body: {
            username: String(fd.get('username') || '').trim(),
            password: String(fd.get('password') || ''),
            displayName: String(fd.get('displayName') || '').trim(),
            agreement: agreed,
            captchaId: form.dataset.captchaId || '',
            captchaCode: String(fd.get('captchaCode') || '').trim(),
            phoneCode: String(fd.get('phoneCode') || '').trim(),
          },
        });
    state.user = res.user;
    syncHeader();
    closeModal();
    toast(t(mode === 'register' ? 'auth.welcomeNew' : 'auth.welcomeBack', { name: res.user.displayName }), 'ok');
    await render();
  } catch (err) {
    errBox.hidden = false;
    errBox.textContent = err.message;
    btn.disabled = false;
    btn.textContent = authSubmitLabel(mode);
    // 服务端说需要验证码 → 把验证码框亮出来，让用户直接重试
    if (err.data?.needCaptcha) await showCaptcha(root);
    // 绑了手机号 → 要短信二次验证
    if (err.data?.needPhoneCode) {
      const field = root.querySelector('#phoneCodeField');
      if (field) {
        field.hidden = false;
        const tip = root.querySelector('#phoneCodeTip');
        if (tip) tip.textContent = t('phone.loginCodeTip', { phone: err.data.phone || '' });
      }
    }
  }
}

/** 用短信码重置密码 */
async function resetPassword(form) {
  const fd = new FormData(form);
  const errBox = form.querySelector('#authError');
  try {
    await api('/api/auth/reset', {
      method: 'POST',
      body: {
        username: String(fd.get('username') || '').trim(),
        code: String(fd.get('smsCode') || '').trim(),
        newPassword: String(fd.get('newPassword') || ''),
      },
    });
    closeModal();
    toast(t('auth.resetDone'), 'ok');
  } catch (err) {
    if (errBox) {
      errBox.hidden = false;
      errBox.textContent = err.message;
    } else {
      toast(err.message, 'err');
    }
  }
}

/** 发送短信验证码（绑定 / 重置 / 二次验证） */
async function sendSmsCode(purpose, phone) {
  const username = $('#forgotForm input[name=username]')?.value?.trim()
    || $('#authForm input[name=username]')?.value?.trim()
    || '';
  try {
    const r = await api('/api/auth/sms/code', {
      method: 'POST',
      body: { purpose, phone: phone || '', username },
    });
    toast(r.message || t('phone.sent'), 'ok');
  } catch (err) {
    toast(err.message, 'err');
  }
}

/** 提交实名认证 */
function openRealname() {
  openModal({
    title: t('realname.title'),
    body: `
      <form data-form="realname">
        <div class="field">
          <label>${esc(t('realname.nameLabel'))}</label>
          <input class="input" name="realName" maxlength="20" placeholder="${esc(t('realname.namePlaceholder'))}" required>
        </div>
        <div class="field">
          <label>${esc(t('realname.idLabel'))}</label>
          <input class="input" name="idCard" maxlength="18" placeholder="${esc(t('realname.idPlaceholder'))}" required>
          <span class="tip">${esc(t('realname.idTip'))}</span>
        </div>
        <label class="advice-toggle consent-toggle">
          <input type="checkbox" name="consent" id="realnameConsent">
          <span>${esc(t('realname.consent'))}</span>
        </label>
        <div class="form-error" id="authError" hidden></div>
        <div class="form-actions" style="justify-content:flex-end">
          <button type="button" class="btn btn-ghost" data-close="1">${esc(t('common.cancel'))}</button>
          <button class="btn btn-primary" type="submit">${esc(t('realname.submit'))}</button>
        </div>
      </form>`,
  });
}

async function submitRealname(form) {
  const fd = new FormData(form);
  const errBox = form.querySelector('#authError');
  try {
    const r = await api('/api/me/verification', {
      method: 'POST',
      body: {
        realName: String(fd.get('realName') || '').trim(),
        idCard: String(fd.get('idCard') || '').trim(),
        consent: fd.get('consent') === 'on',
      },
    });
    closeModal();
    toast(r.message || t('realname.submitted'), 'ok');
    await render();
  } catch (err) {
    if (errBox) {
      errBox.hidden = false;
      errBox.textContent = err.message;
    } else {
      toast(err.message, 'err');
    }
  }
}

/** 新建或修改合集 */
async function saveCuration(form) {
  const fd = new FormData(form);
  const errBox = form.querySelector('#authError');
  const body = {
    title: String(fd.get('title') || '').trim(),
    description: String(fd.get('description') || '').trim(),
    visibility: String(fd.get('visibility') || 'public'),
  };
  try {
    const id = form.dataset.id;
    if (id) await api(`/api/curations/${id}`, { method: 'PATCH', body });
    else await api('/api/curations', { method: 'POST', body });
    closeModal();
    toast(t('curation.saved'), 'ok');
    location.hash = id ? `#/curations/${id}` : '#/curations';
  } catch (err) {
    if (errBox) {
      errBox.hidden = false;
      errBox.textContent = err.message;
    } else {
      toast(err.message, 'err');
    }
  }
}

/** 绑定手机号 */
function openPhoneBind() {
  openModal({
    title: t('phone.bindTitle'),
    body: `
      <form data-form="phone-bind">
        <div class="field">
          <label>${esc(t('phone.label'))}</label>
          <input class="input" name="phone" type="tel" autocomplete="tel" maxlength="16" placeholder="13800138000" required>
        </div>
        <div class="field">
          <label>${esc(t('phone.codeLabel'))}</label>
          <div class="sms-row">
            <input class="input" name="smsCode" id="smsCodeInput" maxlength="6" inputmode="numeric"
                   autocomplete="one-time-code" spellcheck="false" placeholder="${esc(t('phone.codePlaceholder'))}">
            <button class="btn btn-ghost btn-sm" type="button" data-action="sms-send" data-purpose="bind">${esc(t('phone.sendCode'))}</button>
          </div>
        </div>
        <div class="field">
          <label>${esc(t('auth.password'))}</label>
          <input class="input" type="password" name="password" autocomplete="current-password" required>
          <span class="tip">${esc(t('phone.confirmTip'))}</span>
        </div>
        <div class="form-error" id="authError" hidden></div>
        <div class="form-actions" style="justify-content:flex-end">
          <button type="button" class="btn btn-ghost" data-close="1">${esc(t('common.cancel'))}</button>
          <button class="btn btn-primary" type="submit">${esc(t('phone.bind'))}</button>
        </div>
      </form>`,
  });
}

async function bindPhone(form) {
  const fd = new FormData(form);
  const errBox = form.querySelector('#authError');
  try {
    const r = await api('/api/auth/phone/bind', {
      method: 'POST',
      body: {
        phone: String(fd.get('phone') || '').trim(),
        code: String(fd.get('smsCode') || '').trim(),
        password: String(fd.get('password') || ''),
      },
    });
    closeModal();
    toast(r.message || t('phone.bound'), 'ok');
    await render();
  } catch (err) {
    if (errBox) {
      errBox.hidden = false;
      errBox.textContent = err.message;
    } else {
      toast(err.message, 'err');
    }
  }
}

function openProfileEdit() {
  const u = state.user;
  const phone = state.phone || { bound: false };
  openModal({
    title: t('profileEdit.title'),
    body: `<form data-form="profile" id="profileForm">
      <div class="field"><label>${esc(t('auth.nickname'))}</label><input class="input" name="displayName" maxlength="20" value="${esc(u.displayName)}"></div>
      <div class="field"><label>${esc(t('profileEdit.bio'))}</label><textarea class="textarea" name="bio" maxlength="160" rows="3" placeholder="${esc(t('profileEdit.bioPlaceholder'))}">${esc(u.bio || '')}</textarea></div>
      <div class="field">
        <label>${esc(t('realname.label'))}</label>
        ${
          state.realname?.enabled
            ? state.realname.verified
              ? `<div class="sms-row">
                   <span class="page-sub" style="margin:0">${esc(t('realname.verified'))}</span>
                   <button class="btn btn-ghost btn-sm" type="button" data-action="realname-delete">${esc(t('realname.delete'))}</button>
                 </div>`
              : state.realname.status === 'pending'
                ? `<div class="sms-row"><span class="page-sub" style="margin:0">${esc(t('realname.pending'))}</span></div>`
                : `<div class="sms-row">
                     <span class="page-sub" style="margin:0">${esc(t('realname.rejected'))}</span>
                     <button class="btn btn-ghost btn-sm" type="button" data-action="realname-open">${esc(t('realname.resubmit'))}</button>
                   </div>`
            : `<div class="sms-row">
                 <span class="page-sub" style="margin:0">${esc(t('realname.unverified'))}</span>
                 <button class="btn btn-ghost btn-sm" type="button" data-action="realname-open">${esc(t('realname.submit'))}</button>
               </div>`
        }
        <span class="tip">${esc(t('realname.tip'))}</span>
      </div>
      <div class="field">
        <label>${esc(t('phone.label'))}</label>
        ${
          phone.bound
            ? `<div class="sms-row">
                 <span class="page-sub" style="margin:0">${esc(phone.masked || '')} ${phone.verified ? esc(t('phone.verified')) : esc(t('phone.unverified'))}</span>
                 <button class="btn btn-ghost btn-sm" type="button" data-action="phone-unbind">${esc(t('phone.unbind'))}</button>
               </div>`
            : `<div class="sms-row">
                 <span class="page-sub" style="margin:0">${esc(t('phone.unbound'))}</span>
                 <button class="btn btn-ghost btn-sm" type="button" data-action="phone-bind-open">${esc(t('phone.bind'))}</button>
               </div>`
        }
        <span class="tip">${esc(t('phone.bindTip'))}</span>
      </div>
      <div class="field">
        <label>${esc(t('security.label'))}</label>
        <div class="sms-row">
          <button class="btn btn-ghost btn-sm" type="button" data-action="password-change-open">${esc(t('security.changePassword'))}</button>
          <button class="btn btn-danger btn-sm" type="button" data-action="account-delete-open">${esc(t('security.deleteAccount'))}</button>
        </div>
        <span class="tip">${esc(t('security.tip'))}</span>
      </div>
      <div class="form-actions" style="justify-content:flex-end">
        <button type="button" class="btn btn-ghost" data-close="1">${esc(t('common.cancel'))}</button>
        <button class="btn btn-primary" type="submit">${esc(t('common.save'))}</button>
      </div>
    </form>`,
  });
}

/* ------------------------------------------------------------------ 协议文件 */

/**
 * 协议正文页（#/legal/terms | privacy | community）
 * 正文由服务端给（lib/legal.js）—— 留痕的版本号必须和用户看到的正文同源。
 */
async function viewLegal(key) {
  const doc = await api(`/api/legal/${key}`);
  const lang = getLang() === 'en' ? 'en' : 'zh-CN';
  const title = doc.title?.[lang] || doc.title?.['zh-CN'] || key;
  document.title = `${title} · 光屿`;
  app.innerHTML = `
    <div class="page-head">
      <div>
        <h1 class="page-title">${esc(title)}</h1>
        <div class="page-sub">${esc(t('legal.version', { v: doc.version }))}</div>
      </div>
    </div>
    <div class="legal-doc">
      ${(doc.sections || [])
        .map(
          (s) => `<section>
            <h3>${esc(s.h?.[lang] || s.h?.['zh-CN'] || '')}</h3>
            <p>${esc(s.p?.[lang] || s.p?.['zh-CN'] || '')}</p>
          </section>`,
        )
        .join('')}
    </div>
    <a class="back-link" href="#/">← ${esc(t('common.back'))}</a>`;
}

/** 在弹窗里看协议（注册流程用）：关闭后回到注册表单 */
async function openLegalModal(key, onClose) {
  const doc = await api(`/api/legal/${key}`);
  const lang = getLang() === 'en' ? 'en' : 'zh-CN';
  const title = doc.title?.[lang] || doc.title?.['zh-CN'] || key;
  openModal({
    title,
    wide: true,
    body: `<div class="legal-doc">
      <div class="page-sub" style="margin:0 0 14px">${esc(t('legal.version', { v: doc.version }))}</div>
      ${(doc.sections || [])
        .map(
          (s) => `<section>
            <h3>${esc(s.h?.[lang] || s.h?.['zh-CN'] || '')}</h3>
            <p>${esc(s.p?.[lang] || s.p?.['zh-CN'] || '')}</p>
          </section>`,
        )
        .join('')}
    </div>`,
    onClose,
  });
}

/* ------------------------------------------------------------------ 账号安全 */

/** 改密码：必须先验证当前密码 —— 只靠会话不够 */
function openPasswordChange() {
  openModal({
    title: t('security.changePassword'),
    body: `<form data-form="password" id="passwordForm">
      <div class="field"><label>${esc(t('security.currentPassword'))}</label><input class="input" type="password" name="currentPassword" autocomplete="current-password" required></div>
      <div class="field"><label>${esc(t('security.newPassword'))}</label><input class="input" type="password" name="newPassword" autocomplete="new-password" required></div>
      <div class="field"><label>${esc(t('security.confirmPassword'))}</label><input class="input" type="password" name="confirmPassword" autocomplete="new-password" required></div>
      <div class="form-error" id="authError" hidden></div>
      <div class="form-actions" style="justify-content:flex-end">
        <button type="button" class="btn btn-ghost" data-close="1">${esc(t('common.cancel'))}</button>
        <button class="btn btn-primary" type="submit">${esc(t('common.save'))}</button>
      </div>
    </form>`,
  });
}

/** 注销账号：不可逆，要说清后果，也要密码确认 */
function openAccountDelete() {
  openModal({
    title: t('security.deleteAccount'),
    body: `<form data-form="account-delete" id="accountDeleteForm">
      <p class="page-sub" style="margin:0 0 16px">${esc(t('security.deleteMessage'))}</p>
      <div class="field">
        <label class="consent-toggle"><input type="checkbox" name="purgeComments"><span>${esc(t('security.purgeComments'))}</span></label>
      </div>
      <div class="field"><label>${esc(t('security.currentPassword'))}</label><input class="input" type="password" name="password" autocomplete="current-password" required></div>
      <div class="form-error" id="authError" hidden></div>
      <div class="form-actions" style="justify-content:flex-end">
        <button type="button" class="btn btn-ghost" data-close="1">${esc(t('common.cancel'))}</button>
        <button class="btn btn-danger" type="submit">${esc(t('security.deleteAccount'))}</button>
      </div>
    </form>`,
  });
}

/* ------------------------------------------------------------------ 策展合集 */

/** 合集卡片 */
function curationCardHtml(c) {
  return `<a class="curation-card" href="#/curations/${c.id}">
    <div class="curation-cover">
      ${c.cover ? `<img src="${esc(c.cover)}" alt="" loading="lazy">` : `<span class="curation-ph">${esc(t('curation.ph'))}</span>`}
    </div>
    <div class="curation-body">
      <div class="curation-title">${esc(c.title)}</div>
      ${c.description ? `<div class="curation-desc">${esc(c.description)}</div>` : ''}
      <div class="curation-meta">
        <span>${esc(t('curation.workCount', { n: c.workCount }))}</span>
        ${c.visibility === 'private' ? `<span class="badge">${esc(t('curation.private'))}</span>` : ''}
        ${c.displayName ? `<span class="curation-owner">@${esc(c.username)}</span>` : ''}
      </div>
    </div>
  </a>`;
}

/** 合集详情页 */
async function viewCuration(id) {
  const data = await api(`/api/curations/${id}`);
  const c = data.curation;
  document.title = `${c.title} · 光屿`;
  const mine = c.mine;
  const myWorks = mine ? (await api('/api/me/works')).items || [] : [];
  const inSet = new Set(c.workIds || []);

  app.innerHTML = `
    <a class="back-link" href="#/curations">← ${esc(t('curation.back'))}</a>
    <div class="page-head">
      <div>
        <h1 class="page-title">${esc(c.title)}</h1>
        <div class="page-sub">${esc(c.description || '')}</div>
        <div class="page-sub" style="margin-top:6px">
          @${esc(c.username)} · ${esc(t('curation.workCount', { n: c.workCount }))}
          ${c.visibility === 'private' ? ` · ${esc(t('curation.private'))}` : ''}
        </div>
      </div>
      <div class="form-actions" style="gap:8px">
        ${mine ? `<button class="btn btn-ghost btn-sm" type="button" data-action="curation-edit" data-id="${c.id}">${esc(t('curation.edit'))}</button>
                  <button class="btn btn-danger btn-sm" type="button" data-action="curation-delete" data-id="${c.id}">${esc(t('curation.delete'))}</button>` : ''}
      </div>
    </div>
    ${
      data.items.length
        ? `<div class="masonry">${data.items.map(cardHtml).join('')}</div>`
        : emptyBlock(t('curation.emptyWorks'), '')
    }
    ${
      mine
        ? `<div class="test-box" style="margin-top:32px">
            <div class="page-sub" style="margin:0 0 10px">${esc(t('curation.addWorks'))}</div>
            ${
              myWorks.length
                ? `<div class="pick-grid">${myWorks
                    .map(
                      (w) => `<button type="button" class="pick-thumb ${inSet.has(w.id) ? 'on' : ''}" data-action="curation-toggle-work" data-curation="${c.id}" data-work="${w.id}">
                        <img src="${esc(w.thumb)}" alt=""><span>${esc(w.title)}</span></button>`,
                    )
                    .join('')}</div>`
                : `<div class="page-sub">${esc(t('curation.noOwnWorks'))}</div>`
            }
          </div>`
        : ''
    }`;
  hydrateImages(app);
}

/** 合集总览页 */
async function viewCurations() {
  const data = await api('/api/curations');
  document.title = '策展合集 · 光屿';
  app.innerHTML = `
    <div class="page-head">
      <div><h1 class="page-title">${esc(t('curation.title'))}</h1><div class="page-sub">${esc(t('curation.sub'))}</div></div>
      ${state.user ? `<button class="btn btn-primary" type="button" data-action="curation-new">${esc(t('curation.create'))}</button>` : ''}
    </div>
    ${
      data.items.length
        ? `<div class="curation-grid">${data.items.map(curationCardHtml).join('')}</div>`
        : emptyBlock(t('curation.emptyAll'), '')
    }`;
  hydrateImages(app);
}

/* ------------------------------------------------------------------ 私信 / 通知 */

/** 顶栏角标：通知与私信的未读数 */
async function refreshUnread() {
  const msgBadge = document.getElementById('msgBadge');
  const notifBadge = document.getElementById('notifBadge');
  if (!state.user) {
    if (msgBadge) msgBadge.hidden = true;
    if (notifBadge) notifBadge.hidden = true;
    return;
  }
  try {
    const d = await api('/api/unread');
    if (msgBadge) {
      msgBadge.textContent = d.messages > 99 ? '99+' : String(d.messages || '');
      msgBadge.hidden = !d.messages;
    }
    if (notifBadge) {
      notifBadge.textContent = d.notifications > 99 ? '99+' : String(d.notifications || '');
      notifBadge.hidden = !d.notifications;
    }
  } catch {
    /* 未登录或网络问题：角标保持原样 */
  }
}

/** 把文本里的 @某人 高亮显示（正则与服务端一致：超长用户名不解析） */
function linkMentions(text) {
  return esc(text).replace(
    /@([\p{Script=Han}A-Za-z0-9_]{2,20})(?![@\p{Script=Han}A-Za-z0-9_])/gu,
    '<span class="at">@$1</span>',
  );
}

async function viewMessages(convId) {
  if (!state.user) {
    app.innerHTML = `<div class="page-head"><div><h1 class="page-title">${esc(t('msg.title'))}</h1></div></div>${loginGate(t('msg.loginFirst'))}`;
    return;
  }
  const data = await api('/api/messages');
  let detail = null;
  if (convId) {
    try {
      detail = await api(`/api/messages/${convId}`);
    } catch {
      detail = null;
    }
  }

  const reqHtml = data.requests.length
    ? `<div class="msg-side-title">${esc(t('msg.requests'))}</div>
       ${data.requests.map((r) => `<div class="msg-request" data-conv="${r.id}">
         <div class="msg-item-name">
           <span>${esc(data.items.find((c) => c.peerId === r.peerId)?.peer?.displayName || t('common.someone'))}</span>
           <span class="msg-item-time">${fmtTime(r.createdAt)}</span>
         </div>
         <div class="msg-request-text">${linkMentions(r.content)}</div>
         <div class="form-actions" style="margin:0;gap:8px">
           <button class="btn btn-primary btn-sm" type="button" data-action="msg-accept" data-id="${r.id}">${esc(t('msg.accept'))}</button>
           <button class="btn btn-ghost btn-sm" type="button" data-action="msg-decline" data-id="${r.id}">${esc(t('msg.decline'))}</button>
         </div>
       </div>`).join('')}`
    : '';

  const listHtml = data.items.length
    ? data.items.map((c) => `<a class="msg-item ${String(c.id) === String(convId) ? 'active' : ''}" href="#/messages/${c.id}">
        ${avatarHtml(c.peer || { displayName: t('common.unknown'), avatarColor: '#555' })}
        <span class="msg-item-main">
          <span class="msg-item-name">
            <span>${esc(c.peer?.displayName || t('common.unknown'))}</span>
            ${c.status === 'pending' ? `<span class="msg-pending">${esc(t('msg.pending'))}</span>` : ''}
            <span class="msg-item-time">${fmtTime(c.updatedAt)}</span>
          </span>
          <span class="msg-item-preview">${esc(c.last?.content || '')}</span>
        </span>
        ${c.unread ? `<span class="msg-unread">${c.unread}</span>` : ''}
      </a>`).join('')
    : `<div class="msg-empty" style="padding:40px 16px">${esc(t('msg.empty'))}</div>`;

  const mainHtml = detail
    ? `<div class="msg-head">
        ${avatarHtml(detail.peer || { displayName: t('common.unknown'), avatarColor: '#555' })}
        <div class="msg-item-main">
          <div class="msg-item-name">${esc(detail.peer?.displayName || t('common.unknown'))}
            <span class="msg-item-time">@${esc(detail.peer?.username || '')}</span>
          </div>
        </div>
        <div class="form-actions" style="margin:0;gap:8px">
          <button class="btn btn-ghost btn-sm" type="button" data-action="msg-block" data-id="${detail.peerId}">${esc(t('msg.block'))}</button>
          <button class="btn btn-ghost btn-sm" type="button" data-action="msg-report" data-id="${detail.id}">${esc(t('msg.report'))}</button>
        </div>
      </div>
      <div class="msg-thread">
        ${detail.messages.length
          ? detail.messages.map((m) => `<div class="msg-bubble ${m.senderId === state.user.id ? 'mine' : ''}">
              ${linkMentions(m.content)}
              <div class="msg-time">${fmtTime(m.createdAt)}</div>
            </div>`).join('')
          : `<div class="msg-empty">${esc(t('msg.emptyThread'))}</div>`}
      </div>
      ${detail.status === 'accepted'
        ? `<form class="msg-form" data-form="msg">
            <input type="hidden" name="convId" value="${detail.id}">
            <div class="grow"><textarea class="textarea" name="content" rows="2" placeholder="${esc(t('msg.placeholder'))}" required></textarea></div>
            <button class="btn btn-primary" type="submit">${esc(t('msg.send'))}</button>
          </form>`
        : `<div class="msg-form"><span class="page-sub" style="margin:0">${esc(t(detail.status === 'pending' ? 'msg.notAccepted' : 'msg.declined'))}</span></div>`}`
    : `<div class="msg-empty">${esc(t('msg.pickOne'))}<br><span class="page-sub">${esc(t('msg.privateNote'))}</span></div>`;

  app.innerHTML = `
    <div class="page-head">
      <div><h1 class="page-title">${esc(t('msg.title'))}</h1><div class="page-sub">${esc(t('msg.sub'))}</div></div>
    </div>
    <div class="msg-layout">
      <aside class="msg-side">
        ${reqHtml}
        <div class="msg-side-title">${esc(t('msg.conversations'))}</div>
        ${listHtml}
      </aside>
      <section class="msg-main">${mainHtml}</section>
    </div>`;
  refreshUnread();
}

async function viewNotifications() {
  if (!state.user) {
    app.innerHTML = `<div class="page-head"><div><h1 class="page-title">${esc(t('notif.title'))}</h1></div></div>${loginGate(t('notif.loginFirst'))}`;
    return;
  }
  const data = await api('/api/notifications');
  const label = {
    mention: 'notif.typeMention',
    message: 'notif.typeMessage',
    message_request: 'notif.typeMessageRequest',
    message_accepted: 'notif.typeMessageAccepted',
    message_declined: 'notif.typeMessageDeclined',
    follow: 'notif.typeFollow',
  };
  const jump = (n) => {
    if (n.type === 'message' || n.type === 'message_request' || n.type === 'message_accepted' || n.type === 'message_declined') {
      return `#/messages/${n.targetId}`;
    }
    if (n.targetType === 'work') return `#/w/${n.targetId}`;
    if (n.targetType === 'comment') return `#/w/${n.payload?.workId || ''}`;
    if (n.targetType === 'user') return `#/u/${n.targetId}`;
    return '#/';
  };
  app.innerHTML = `
    <div class="page-head">
      <div><h1 class="page-title">${esc(t('notif.title'))}</h1><div class="page-sub">${esc(data.unread ? t('notif.unreadCount', { n: data.unread }) : t('notif.allRead'))}</div></div>
      ${data.unread ? `<button class="btn btn-ghost btn-sm" type="button" data-action="notif-read-all">${esc(t('notif.readAll'))}</button>` : ''}
    </div>
    ${data.items.length
      ? `<div class="notif-list">${data.items.map((n) => `<a class="notif-item ${n.read ? '' : 'unread'}" href="${jump(n)}" data-id="${n.id}">
          <span class="notif-icon">${n.type === 'mention' ? '@' : n.type.startsWith('message') ? '✉' : n.type === 'follow' ? '＋' : '·'}</span>
          <span class="notif-main">
            <span class="notif-title">${esc(n.actorId ? (data.items.actorName?.[n.actorId] || t('notif.someone')) : t('common.unknown'))}${label[n.type] ? ' ' + esc(t(label[n.type])) : ''}</span>
            <span class="notif-text">${linkMentions(n.preview || '')}</span>
          </span>
          <span class="notif-time">${fmtTime(n.createdAt)}</span>
        </a>`).join('')}</div>`
      : `<div class="empty"><strong>${esc(t('notif.empty'))}</strong>${esc(t('notif.emptySub'))}</div>`}`;
  refreshUnread();
}

/**
 * @提及选择器：输入框里打 @ 时弹出候选，选中补全用户名。
 * 纯前端行为，服务端负责解析与通知。
 */
function attachMentionPicker(textarea) {
  if (!textarea || textarea.dataset.mentionBound) return;
  textarea.dataset.mentionBound = '1';
  let pop = null;
  let users = [];
  let cursor = 0;

  const close = () => {
    if (pop) {
      pop.remove();
      pop = null;
    }
    users = [];
    cursor = 0;
  };

  const current = () => {
    const pos = textarea.selectionStart;
    const before = textarea.value.slice(0, pos);
    const m = /@([\p{Script=Han}A-Za-z0-9_]*)$/u.exec(before);
    if (!m) return null;
    return { start: pos - m[1].length - 1, prefix: m[1] };
  };

  const pick = (u) => {
    const q = current();
    if (!q) return close();
    const pos = textarea.selectionStart;
    textarea.value = `${textarea.value.slice(0, q.start)}@${u.username} ${textarea.value.slice(pos)}`;
    const caret = q.start + u.username.length + 2;
    textarea.setSelectionRange(caret, caret);
    close();
    textarea.focus();
  };

  const draw = () => {
    if (!pop) {
      pop = document.createElement('div');
      pop.className = 'mention-pop';
      textarea.parentElement.appendChild(pop);
    }
    pop.innerHTML = users
      .map((u, i) => `<div class="mention-item ${i === cursor ? 'on' : ''}" data-id="${u.id}">
          <span class="micro-avatar" style="background:${esc(u.avatarColor || '#555')}">${esc((u.displayName || '?').slice(0, 1))}</span>
          <span>${esc(u.displayName)}</span>
          <span class="un">@${esc(u.username)}</span>
        </div>`)
      .join('');
    pop.querySelectorAll('.mention-item').forEach((el) => {
      el.addEventListener('mousedown', (e) => {
        e.preventDefault();
        pick(users[Number(el.dataset.idx ?? 0)] || users.find((u) => String(u.id) === el.dataset.id));
      });
    });
    pop.querySelectorAll('.mention-item').forEach((el, i) => {
      el.dataset.idx = String(i);
    });
  };

  const search = async () => {
    const q = current();
    if (!q) return close();
    try {
      const data = await api(`/api/users?q=${encodeURIComponent(q.prefix)}&limit=8`);
      users = data.items || [];
    } catch {
      users = [];
    }
    if (!users.length) return close();
    cursor = 0;
    draw();
  };

  textarea.addEventListener('input', search);
  textarea.addEventListener('click', search);
  textarea.addEventListener('blur', () => setTimeout(close, 180));
  textarea.addEventListener('keydown', (e) => {
    if (!pop) return;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      cursor = (cursor + (e.key === 'ArrowDown' ? 1 : -1) + users.length) % users.length;
      draw();
    } else if (e.key === 'Enter' || e.key === 'Tab') {
      e.preventDefault();
      pick(users[cursor]);
    } else if (e.key === 'Escape') {
      close();
    }
  });
}

/* ------------------------------------------------------------------ 管理后台 */

const ADMIN_TABS = [
  ['overview', 'admin.overview'], ['works', 'admin.worksTab'], ['reports', 'admin.reportsTab'],
  ['lexicon', 'admin.lexiconTab'], ['events', 'admin.events'], ['users', 'admin.users'],
  ['rewards', 'admin.rewards'], ['redemptions', 'admin.redemptions'],
  ['storage', 'admin.storage'], ['sms', 'admin.smsTab'], ['realname', 'admin.realnameTab'],
  ['review', 'admin.worksReview'], ['risk', 'admin.risk'], ['logs', 'admin.logs'],
];

async function viewAdmin(tab) {
  if (!state.user || state.user.role !== 'admin') {
    app.innerHTML = `<div class="page-head"><div><h1 class="page-title">${esc(t('title.admin'))}</h1></div></div>
      <div class="empty"><strong>${esc(t('admin.needAdmin'))}</strong>${esc(t('admin.needAdminSub'))}</div>`;
    return;
  }
  if (!ADMIN_TABS.some(([k]) => k === tab)) tab = 'overview';
  state.admin.tab = tab;
  document.title = t('title.admin');

  app.innerHTML = `
    <div class="page-head"><div><h1 class="page-title">${esc(t('title.admin'))}</h1><div class="page-sub">${esc(t('admin.sub'))}</div></div></div>
    <div class="admin">
      <aside class="admin-side">
        ${ADMIN_TABS.map(([k, l]) => `<a href="#/admin/${k}" class="${tab === k ? 'active' : ''}">${esc(t(l))}</a>`).join('')}
      </aside>
      <div class="admin-main" id="adminMain"><div class="loading-block"><span class="spinner"></span></div></div>
    </div>`;

  await refreshAdmin();
}

async function refreshAdmin() {
  const main = $('#adminMain');
  if (!main) return;
  main.innerHTML = await adminContent(state.admin.tab);
  hydrateImages(main);
}

function logRow(m) {
  const cls = m.action === 'block' ? 'badge-danger' : m.action === 'mask' ? 'badge-warn' : m.action === 'review' ? 'badge-warn' : 'badge-ok';
  const label = m.action.startsWith('admin:')
    ? t('admin.byAdmin', { a: m.action.slice(6) })
    : t(LEVEL_LABEL[m.action] || 'common.empty');
  return `<div class="log-row">
    <span class="t">${fmtTime(m.created_at)}</span>
    <span class="badge ${cls}">${esc(label)}</span>
    <span class="x">${esc(m.excerpt || '')}</span>
  </div>`;
}

async function adminContent(tab) {
  if (tab === 'overview') {
    const { stats, log } = await api('/api/admin/stats');
    const cells = [
      ['admin.statUsers', stats.users], ['admin.statWorks', stats.works], ['admin.statTodayWorks', stats.todayWorks],
      ['admin.statComments', stats.comments], ['admin.statPendingWorks', stats.pendingWorks],
      ['admin.statOpenReports', stats.openReports], ['admin.statBlocked', stats.blockedToday],
      ['admin.statMasked', stats.maskedToday],
    ];
    return `<div class="admin-head"><h2>${esc(t('admin.overview'))}</h2><span class="page-sub" style="margin:0">${esc(t('admin.realtime'))}</span></div>
      <div class="stat-cards">${cells.map(([l, n]) => `<div class="stat-card"><div class="n">${n}</div><div class="l">${esc(t(l))}</div></div>`).join('')}</div>
      <div class="test-box">
        <div class="page-sub" style="margin:0 0 10px">${esc(t('admin.recentLogs'))}</div>
        <div class="log-list">${log.map(logRow).join('') || `<div class="page-sub">${esc(t('common.empty'))}</div>`}</div>
      </div>`;
  }

  if (tab === 'works') {
    const status = state.admin.workStatus || 'published';
    const { items } = await api(`/api/admin/works?status=${status}`);
    const tabs = [
      ['published', 'admin.tabPublished'], ['pending', 'admin.tabPending'],
      ['rejected', 'admin.tabRejected'], ['removed', 'admin.tabRemoved'],
    ];
    return `<div class="admin-head"><h2>${esc(t('admin.works'))}</h2><span class="page-sub" style="margin:0">${esc(t('admin.worksCount', { n: items.length }))}</span></div>
      <div class="tabrow">${tabs.map(([k, l]) => `<button type="button" data-action="admin-works" data-status="${k}" class="${status === k ? 'active' : ''}">${esc(t(l))}</button>`).join('')}</div>
      <div class="tbl-wrap"><table class="tbl"><thead><tr><th>${esc(t('admin.thWork'))}</th><th>${esc(t('admin.thAuthor'))}</th><th>${esc(t('admin.thData'))}</th><th>${esc(t('admin.thStatus'))}</th><th>${esc(t('admin.thActions'))}</th></tr></thead><tbody>
      ${items.map((w) => `<tr>
        <td><div style="display:flex;gap:10px;align-items:center"><img class="row-thumb" src="${esc(w.thumb)}" alt=""><span class="strong">${esc(w.title)}</span></div></td>
        <td>${esc(w.author.displayName)}</td>
        <td>${esc(t('admin.likesComments', { l: w.likeCount, c: w.commentCount }))}</td>
        <td><span class="badge ${w.status === 'published' ? 'badge-ok' : w.status === 'pending' ? 'badge-warn' : 'badge-danger'}">${esc(t(STATUS_LABEL[w.status] || 'common.empty'))}</span></td>
        <td><div class="admin-actions">
          <a class="btn btn-ghost btn-sm" href="#/w/${w.id}" target="_blank">${esc(t('admin.view'))}</a>
          ${w.status !== 'published' ? `<button class="btn btn-ghost btn-sm" type="button" data-action="admin-work-status" data-id="${w.id}" data-status="published">${esc(t('admin.restore'))}</button>` : ''}
          ${w.status !== 'removed' ? `<button class="btn btn-danger btn-sm" type="button" data-action="admin-work-status" data-id="${w.id}" data-status="removed">${esc(t('admin.takeDown'))}</button>` : ''}
        </div></td>
      </tr>`).join('') || `<tr><td colspan="5" style="text-align:center;padding:30px;color:var(--text-mute)">${esc(t('admin.noContent'))}</td></tr>`}
      </tbody></table></div>`;
  }

  if (tab === 'storage') {
    const s = await api('/api/admin/storage');
    const mb = (n) => (n < 0 ? t('common.unknown') : `${(n / 1048576).toFixed(1)} MB`);
    const cells = [
      ['admin.storageKind', t(s.kind === 's3' ? 'admin.storageKindS3' : 'admin.storageKindLocal')],
      ['admin.storageUsed', mb(s.bytes)],
      ['admin.storageFiles', s.files < 0 ? t('common.unknown') : s.files],
      ['admin.storageReferenced', s.referenced],
      ['admin.storageOrphans', s.orphanCount],
      ['admin.storageTickets', s.pendingTickets],
    ];
    return `<div class="admin-head"><h2>${esc(t('admin.storage'))}</h2><span class="page-sub" style="margin:0">${esc(t('admin.storageSub'))}</span></div>
      <div class="stat-cards">${cells.map(([l, n]) => `<div class="stat-card"><div class="n">${n}</div><div class="l">${esc(t(l))}</div></div>`).join('')}</div>
      <div class="test-box">
        <div class="page-sub" style="margin:0 0 10px">${esc(t('admin.storageOrphanTitle'))}</div>
        <div class="page-sub" style="margin:0 0 14px">${s.skipped ? esc(s.skipped) : esc(t('admin.storageOrphanDesc', { n: s.orphanCount, mb: mb(s.orphanBytes) }))}</div>
        ${s.sample?.length ? `<div class="log-list" style="margin-bottom:14px">${s.sample.map((n) => `<div class="log-row"><span class="x">${esc(n)}</span></div>`).join('')}</div>` : ''}
        <div class="form-actions" style="justify-content:flex-end">
          <button class="btn btn-primary btn-sm" type="button" data-action="admin-storage-gc">${esc(t('admin.storageGcNow'))}</button>
        </div>
      </div>`;
  }

  if (tab === 'sms') {
    const s = await api('/api/admin/sms-codes');
    const purposeLabel = { bind: 'admin.smsBind', reset: 'admin.smsReset', login: 'admin.smsLogin' };
    return `<div class="admin-head"><h2>${esc(t('admin.smsTab'))}</h2><span class="page-sub" style="margin:0">${esc(t('admin.smsProvider', { name: s.providerName || s.provider }))}</span></div>
      ${
        s.provider === 'local'
          ? `<div class="hint-banner">${esc(t('admin.smsLocalHint'))}</div>`
          : ''
      }
      <div class="tbl-wrap"><table class="tbl"><thead><tr><th>${esc(t('admin.thPhone'))}</th><th>${esc(t('admin.thCode'))}</th><th>${esc(t('admin.thPurpose'))}</th><th>${esc(t('admin.thStatus'))}</th><th>${esc(t('admin.thTime'))}</th></tr></thead><tbody>
      ${s.items.map((r) => `<tr>
        <td>${esc(r.phone)}</td>
        <td class="strong">${esc(r.code)}</td>
        <td>${esc(t(purposeLabel[r.purpose] || 'common.empty'))}</td>
        <td><span class="badge ${r.used ? 'badge-ok' : 'badge-warn'}">${esc(r.used ? t('admin.smsUsed') : t('admin.smsUnused'))}</span></td>
        <td>${fmtTime(r.createdAt)}</td>
      </tr>`).join('') || `<tr><td colspan="5" style="text-align:center;padding:30px;color:var(--text-mute)">${esc(t('admin.noSmsCodes'))}</td></tr>`}
      </tbody></table></div>`;
  }

  if (tab === 'realname') {
    // 实名认证默认关闭（没配 GUANGYU_PII_KEY）。这时后端明确返回「未启用」，
    // 属于预期状态，不该让整个后台页崩成「加载失败」—— 单独接住并给提示。
    let v;
    try {
      v = await api('/api/admin/verifications');
    } catch (err) {
      if (err.status === 400) {
        return `<div class="admin-head"><h2>${esc(t('admin.realnameTab'))}</h2></div>
          <div class="hint-banner">${esc(err.message)}</div>`;
      }
      throw err;
    }
    const statusLabel = { pending: 'admin.rnPending', approved: 'admin.rnApproved', rejected: 'admin.rnRejected' };
    return `<div class="admin-head"><h2>${esc(t('admin.realnameTab'))}</h2><span class="page-sub" style="margin:0">${esc(t('admin.rnCount', { n: v.pending }))}</span></div>
      <div class="hint-banner">${esc(t('admin.rnHint'))}</div>
      <div class="tbl-wrap"><table class="tbl"><thead><tr><th>${esc(t('admin.thUser'))}</th><th>${esc(t('admin.rnName'))}</th><th>${esc(t('admin.rnIdCard'))}</th><th>${esc(t('admin.thStatus'))}</th><th>${esc(t('admin.thActions'))}</th></tr></thead><tbody>
      ${v.items.map((r) => `<tr>
        <td><div style="display:flex;gap:9px;align-items:center">${avatarHtml(r)}<span class="strong">${esc(r.displayName)}</span><span style="color:var(--text-mute)">@${esc(r.username)}</span></div></td>
        <td>${esc(r.realName)}</td>
        <td>${esc(r.idCard)}</td>
        <td><span class="badge ${r.status === 'approved' ? 'badge-ok' : r.status === 'rejected' ? 'badge-danger' : 'badge-warn'}">${esc(t(statusLabel[r.status] || 'common.empty'))}</span>
          ${r.reason ? `<div class="page-sub" style="margin:2px 0 0">${esc(r.reason)}</div>` : ''}</td>
        <td><div class="admin-actions">
          ${r.status === 'pending' ? `
            <button class="btn btn-primary btn-sm" type="button" data-action="rn-approve" data-id="${r.id}">${esc(t('admin.rnApprove'))}</button>
            <button class="btn btn-danger btn-sm" type="button" data-action="rn-reject" data-id="${r.id}">${esc(t('admin.rnReject'))}</button>` : ''}
          ${r.hasPlain ? `<button class="btn btn-ghost btn-sm" type="button" data-action="rn-plain" data-id="${r.id}">${esc(t('admin.rnViewPlain'))}</button>` : ''}
        </div></td>
      </tr>`).join('') || `<tr><td colspan="5" style="text-align:center;padding:30px;color:var(--text-mute)">${esc(t('admin.noRealname'))}</td></tr>`}
      </tbody></table></div>`;
  }

  // 「先审后发」的审核队列：机器审不了的图片，由管理员看图放行
  if (tab === 'review') {
    const { items, reviewOn } = await api('/api/admin/works/pending');
    return `<div class="admin-head"><h2>${esc(t('admin.worksReview'))}</h2><span class="page-sub" style="margin:0">${esc(reviewOn ? t('admin.worksReviewOn', { n: items.length }) : t('admin.worksReviewOff'))}</span></div>
      ${items.length
        ? `<div class="tbl-wrap"><table class="tbl"><thead><tr><th>${esc(t('admin.rnWork'))}</th><th>${esc(t('admin.rnAuthor'))}</th><th>${esc(t('admin.thTime'))}</th><th>${esc(t('admin.thActions'))}</th></tr></thead><tbody>
      ${items
        .map(
          (w) => `<tr>
        <td><img src="${esc(w.thumb)}" alt="" style="width:56px;height:42px;object-fit:cover;border-radius:4px;vertical-align:middle;margin-right:8px">${esc(w.title)}</td>
        <td>${esc(w.author?.displayName || w.author?.username || '')}</td>
        <td>${fmtTime(w.createdAt)}</td>
        <td><div class="admin-actions">
          <button class="btn btn-primary btn-sm" type="button" data-action="work-review" data-id="${w.id}" data-do="approve">${esc(t('admin.rnApprove'))}</button>
          <button class="btn btn-danger btn-sm" type="button" data-action="work-review" data-id="${w.id}" data-do="reject">${esc(t('admin.rnReject'))}</button>
        </div></td>
      </tr>`,
        )
        .join('')}
      </tbody></table></div>`
        : `<div class="empty"><strong>${esc(t('admin.noPendingWorks'))}</strong></div>`}`;
  }

  if (tab === 'reports') {
    const { items } = await api('/api/admin/reports');
    return `<div class="admin-head"><h2>${esc(t('admin.reports'))}</h2><span class="page-sub" style="margin:0">${esc(t('admin.reportsCount', { n: items.length }))}</span></div>
      ${items.length ? `<div class="tbl-wrap"><table class="tbl"><thead><tr><th>${esc(t('admin.thTarget'))}</th><th>${esc(t('admin.thReporter'))}</th><th>${esc(t('admin.thReason'))}</th><th>${esc(t('admin.thTime'))}</th><th>${esc(t('admin.thActions'))}</th></tr></thead><tbody>
      ${items.map((r) => `<tr>
        <td><span class="badge">${esc(t(r.target_type === 'work' ? 'admin.thWork' : r.target_type === 'comment' ? 'admin.thComment' : r.target_type === 'message' ? 'admin.thMessage' : 'admin.thUser'))}</span> ${esc(r.target?.label || '')}</td>
        <td>${esc(r.reporter_name || '')}</td>
        <td>${esc(r.reason)}</td>
        <td>${fmtTime(r.created_at)}</td>
        <td><div class="admin-actions">
          <button class="btn btn-danger btn-sm" type="button" data-action="report-close" data-id="${r.id}" data-status="resolved" data-remove="1">${esc(t('admin.handleAndRemove'))}</button>
          <button class="btn btn-ghost btn-sm" type="button" data-action="report-close" data-id="${r.id}" data-status="resolved" data-remove="0">${esc(t('admin.handleOnly'))}</button>
          <button class="btn btn-ghost btn-sm" type="button" data-action="report-close" data-id="${r.id}" data-status="dismissed" data-remove="0">${esc(t('admin.dismiss'))}</button>
        </div></td>
      </tr>`).join('')}
      </tbody></table></div>` : emptyBlock(t('admin.noReports'), t('admin.quiet'))}`;
  }

  if (tab === 'lexicon') {
    const { items } = await api('/api/admin/lexicon');
    return `<div class="admin-head"><h2>${esc(t('admin.lexicon'))}</h2><span class="page-sub" style="margin:0">${esc(t('admin.lexiconCount', { n: items.length }))}</span></div>
      <div class="test-box">
        <div class="page-sub" style="margin:0 0 8px">${esc(t('admin.hitTest'))}</div>
        <textarea class="textarea" id="testText" rows="2" placeholder="${esc(t('admin.testPlaceholder'))}"></textarea>
        <div style="display:flex;justify-content:flex-end;margin-top:8px"><button class="btn btn-primary btn-sm" type="button" data-action="test-text">${esc(t('admin.test'))}</button></div>
        <div class="test-out" id="testOut"></div>
      </div>
      <form class="inline-form" data-form="lex-add">
        <div class="field" style="flex:1;min-width:150px"><label>${esc(t('admin.newWord'))}</label><input class="input" name="word" maxlength="20" placeholder="${esc(t('admin.wordPlaceholder'))}" required></div>
        <div class="field"><label>${esc(t('admin.actionLabel'))}</label><select class="select" name="level"><option value="mask">${esc(t('level.mask'))}</option><option value="block">${esc(t('level.block'))}</option><option value="review">${esc(t('level.review'))}</option></select></div>
        <div class="field"><label>${esc(t('admin.category'))}</label><input class="input" name="category" maxlength="20" placeholder="${esc(t('admin.categoryPlaceholder'))}" style="width:130px"></div>
        <button class="btn btn-primary">${esc(t('admin.add'))}</button>
      </form>
      <div class="tbl-wrap"><table class="tbl"><thead><tr><th>${esc(t('admin.thWord'))}</th><th>${esc(t('admin.category'))}</th><th>${esc(t('admin.actionLabel'))}</th><th>${esc(t('admin.thStatus'))}</th><th>${esc(t('admin.thActions'))}</th></tr></thead><tbody>
      ${items.map((w) => `<tr>
        <td class="strong">${esc(w.word)}</td>
        <td>${esc(w.category)}</td>
        <td><div class="admin-actions">
          ${['mask', 'block', 'review'].map((lv) => `<button class="btn btn-sm ${w.level === lv ? 'btn-primary' : 'btn-ghost'}" type="button" data-action="lex-level" data-id="${w.id}" data-level="${lv}">${esc(t(LEVEL_LABEL[lv]))}</button>`).join('')}
        </div></td>
        <td><button class="btn btn-sm btn-ghost" type="button" data-action="lex-toggle" data-id="${w.id}" data-enabled="${w.enabled}">
          <span class="badge ${w.enabled ? 'badge-ok' : ''}">${esc(t(w.enabled ? 'admin.enabled' : 'admin.disabled'))}</span></button></td>
        <td><button class="btn btn-danger btn-sm" type="button" data-action="lex-delete" data-id="${w.id}" data-word="${esc(w.word)}">${esc(t('common.delete'))}</button></td>
      </tr>`).join('')}
      </tbody></table></div>`;
  }

  if (tab === 'events') {
    const { items } = await api('/api/admin/events');
    state.admin.events = items;
    return `<div class="admin-head"><h2>${esc(t('admin.events'))}</h2>
      <button class="btn btn-primary btn-sm" type="button" data-action="event-new">${esc(t('admin.newEvent'))}</button></div>
      <div class="tbl-wrap"><table class="tbl"><thead><tr><th>${esc(t('admin.thEvent'))}</th><th>${esc(t('admin.thCity'))}</th><th>${esc(t('admin.thTime'))}</th><th>${esc(t('admin.thSignup'))}</th><th>${esc(t('admin.thStatus'))}</th><th>${esc(t('admin.thActions'))}</th></tr></thead><tbody>
      ${items.map((e) => `<tr>
        <td class="strong">${esc(e.title)}</td>
        <td>${esc(e.city || '-')}</td>
        <td>${fmtDateTime(e.startsAt)}</td>
        <td>${e.goingCount} / ${e.capacity || t('common.unlimited')}</td>
        <td>${(e.endsAt || e.startsAt) < Date.now()
          ? `<span class="badge">${esc(t('status.finished'))}</span>`
          : `<span class="badge ${e.status === 'published' ? 'badge-ok' : 'badge-warn'}">${esc(t(STATUS_LABEL[e.status] || 'common.empty'))}</span>`}</td>
        <td><div class="admin-actions">
          <a class="btn btn-ghost btn-sm" href="#/events/${e.id}" target="_blank">${esc(t('admin.view'))}</a>
          <button class="btn btn-ghost btn-sm" type="button" data-action="event-edit" data-id="${e.id}">${esc(t('admin.edit'))}</button>
          <button class="btn btn-danger btn-sm" type="button" data-action="event-delete" data-id="${e.id}" data-title="${esc(e.title)}">${esc(t('common.delete'))}</button>
        </div></td>
      </tr>`).join('') || `<tr><td colspan="6" style="text-align:center;padding:30px;color:var(--text-mute)">${esc(t('admin.noEvents'))}</td></tr>`}
      </tbody></table></div>`;
  }

  if (tab === 'rewards') {
    const { items } = await api('/api/admin/rewards');
    return `<div class="admin-head"><h2>${esc(t('admin.rewards'))}</h2>
      <button class="btn btn-primary btn-sm" type="button" data-action="reward-new">${esc(t('admin.newReward'))}</button></div>
      <div class="tbl-wrap"><table class="tbl"><thead><tr><th>${esc(t('admin.thReward'))}</th><th>${esc(t('admin.thCost'))}</th><th>${esc(t('admin.thStock'))}</th><th>${esc(t('admin.thStatus'))}</th><th>${esc(t('admin.thActions'))}</th></tr></thead><tbody>
      ${items.map((r) => `<tr>
        <td><div style="display:flex;gap:10px;align-items:center">
          ${r.image ? `<img class="row-thumb" src="${esc(r.image)}" alt="">` : `<span class="row-thumb">${esc(t('admin.noRewardImage'))}</span>`}
          <span class="strong">${esc(r.title)}</span></div></td>
        <td>${r.cost}</td>
        <td>${r.stock}</td>
        <td><span class="badge ${r.status === 'published' ? 'badge-ok' : 'badge-warn'}">${esc(t(r.status === 'published' ? 'status.onSale' : 'status.removed'))}</span></td>
        <td><div class="admin-actions">
          <button class="btn btn-ghost btn-sm" type="button" data-action="reward-status" data-id="${r.id}" data-status="${r.status === 'published' ? 'archived' : 'published'}">
            ${esc(t(r.status === 'published' ? 'admin.delistReward' : 'admin.listReward'))}
          </button>
          <button class="btn btn-danger btn-sm" type="button" data-action="reward-delete" data-id="${r.id}" data-title="${esc(r.title)}">${esc(t('common.delete'))}</button>
        </div></td>
      </tr>`).join('') || `<tr><td colspan="5" style="text-align:center;padding:30px;color:var(--text-mute)">${esc(t('admin.noRewards'))}</td></tr>`}
      </tbody></table></div>`;
  }

  if (tab === 'redemptions') {
    const { items } = await api('/api/admin/redemptions');
    const label = { pending: 'status.pendingShip', shipped: 'status.shipped', cancelled: 'status.cancelled' };
    return `<div class="admin-head"><h2>${esc(t('admin.redemptions'))}</h2><span class="page-sub" style="margin:0">${esc(t('admin.redemptionsCount', { n: items.length }))}</span></div>
      <div class="tbl-wrap"><table class="tbl"><thead><tr><th>${esc(t('admin.thReward'))}</th><th>${esc(t('admin.thUser'))}</th><th>${esc(t('admin.thPoints'))}</th><th>${esc(t('admin.thContact'))}</th><th>${esc(t('admin.thStatus'))}</th><th>${esc(t('admin.thActions'))}</th></tr></thead><tbody>
      ${items.map((r) => `<tr>
        <td class="strong">${esc(r.title)}</td>
        <td>${esc(r.user.displayName)}</td>
        <td>-${r.cost}</td>
        <td style="max-width:280px;word-break:break-all">${esc(r.contact)}</td>
        <td><span class="badge ${r.status === 'shipped' ? 'badge-ok' : r.status === 'cancelled' ? 'badge-danger' : 'badge-warn'}">${esc(t(label[r.status] || 'common.empty'))}</span></td>
        <td><div class="admin-actions">
          ${r.status === 'pending' ? `<button class="btn btn-ghost btn-sm" type="button" data-action="redemption-status" data-id="${r.id}" data-status="shipped">${esc(t('admin.markShipped'))}</button>
          <button class="btn btn-danger btn-sm" type="button" data-action="redemption-status" data-id="${r.id}" data-status="cancelled">${esc(t('admin.cancelRefund'))}</button>` : ''}
        </div></td>
      </tr>`).join('') || `<tr><td colspan="6" style="text-align:center;padding:30px;color:var(--text-mute)">${esc(t('admin.noRedemptions'))}</td></tr>`}
      </tbody></table></div>`;
  }

  if (tab === 'users') {
    const { items } = await api('/api/admin/users');
    return `<div class="admin-head"><h2>${esc(t('admin.users'))}</h2><span class="page-sub" style="margin:0">${esc(t('admin.usersCount', { n: items.length }))}</span></div>
      <div class="tbl-wrap"><table class="tbl"><thead><tr><th>${esc(t('admin.thUser'))}</th><th>${esc(t('admin.thRole'))}</th><th>${esc(t('admin.thWorks'))}</th><th>${esc(t('admin.thStatus'))}</th><th>${esc(t('admin.thJoined'))}</th><th>${esc(t('admin.thActions'))}</th></tr></thead><tbody>
      ${items.map((u) => `<tr>
        <td><div style="display:flex;gap:9px;align-items:center">${avatarHtml(u)}<span class="strong">${esc(u.displayName)}</span><span style="color:var(--text-mute)">@${esc(u.username)}</span></div></td>
        <td>${u.role === 'admin' ? `<span class="badge badge-warn">${esc(t('status.admin'))}</span>` : `<span class="badge">${esc(t('status.user'))}</span>`}</td>
        <td>${u.workCount}</td>
        <td>${u.status === 'banned' ? `<span class="badge badge-danger">${esc(t('status.banned'))}</span>` : `<span class="badge badge-ok">${esc(t('status.normal'))}</span>`}</td>
        <td>${fmtDate(u.createdAt)}</td>
        <td><div class="admin-actions">
          ${u.id === state.user.id ? `<span style="color:var(--text-mute);font-size:11px">${esc(t('admin.currentAccount'))}</span>` : `
            <button class="btn btn-sm ${u.status === 'banned' ? 'btn-ghost' : 'btn-danger'}" type="button" data-action="user-status" data-id="${u.id}" data-status="${u.status === 'banned' ? 'active' : 'banned'}">
              ${esc(t(u.status === 'banned' ? 'admin.unban' : 'admin.ban'))}
            </button>
            <button class="btn btn-ghost btn-sm" type="button" data-action="user-role" data-id="${u.id}" data-role="${u.role === 'admin' ? 'user' : 'admin'}">
              ${esc(t(u.role === 'admin' ? 'admin.removeAdmin' : 'admin.makeAdmin'))}
            </button>`}
        </div></td>
      </tr>`).join('')}
      </tbody></table></div>`;
  }

  if (tab === 'risk') {
    const { summary, rules, flags, devices } = await api('/api/admin/risk');
    const cells = [
      ['admin.riskOpen', summary.openFlags],
      ['admin.riskDevices', summary.devices],
      ['admin.riskSharedDevices', summary.sharedDevices],
      ['admin.riskVotes', summary.votesTracked],
    ];
    const kindLabel = {
      device_shared_vote: 'admin.riskSharedVote',
      device_side_bias: 'admin.riskSideBias',
      multi_account: 'admin.riskMultiAccount',
    };
    return `<div class="admin-head"><h2>${esc(t('admin.risk'))}</h2><span class="page-sub" style="margin:0">${esc(t('admin.riskSub'))}</span></div>
      <div class="stat-cards">${cells.map(([l, n]) => `<div class="stat-card"><div class="n">${n}</div><div class="l">${esc(t(l))}</div></div>`).join('')}</div>

      <div class="test-box">
        <div class="page-sub" style="margin:0 0 10px">${esc(t('admin.riskRulesTitle'))}</div>
        <div class="page-sub" style="margin:0">
          ${esc(t('admin.riskRules', { a: rules.sharedDeviceVoters, b: rules.sideBiasMinBattles, c: rules.multiAccountDevices }))}
          · ${esc(t('admin.riskSecret', { s: summary.secretSource }))}
        </div>
      </div>

      <div class="admin-head" style="margin-top:22px"><h2>${esc(t('admin.riskFlags'))}</h2><span class="page-sub" style="margin:0">${esc(t('admin.riskFlagsCount', { n: flags.length }))}</span></div>
      <div class="tbl-wrap"><table class="tbl"><thead><tr>
        <th>${esc(t('admin.riskThKind'))}</th><th>${esc(t('admin.riskThEvidence'))}</th><th>${esc(t('admin.riskThWhen'))}</th><th>${esc(t('admin.thActions'))}</th>
      </tr></thead><tbody>
      ${flags.map((f) => `<tr>
        <td><span class="badge badge-warn">${esc(t(kindLabel[f.kind] || 'common.empty'))}</span></td>
        <td style="max-width:420px;word-break:break-all">${esc(f.detail)}</td>
        <td>${fmtDateTime(f.createdAt)}</td>
        <td><div class="admin-actions">
          ${f.targetType === 'battle' && f.targetId ? `<button class="btn btn-danger btn-sm" type="button" data-action="risk-void" data-id="${f.targetId}">${esc(t('admin.riskVoid'))}</button>` : ''}
          <button class="btn btn-ghost btn-sm" type="button" data-action="risk-flag" data-id="${f.id}" data-status="resolved">${esc(t('admin.riskResolve'))}</button>
          <button class="btn btn-ghost btn-sm" type="button" data-action="risk-flag" data-id="${f.id}" data-status="dismissed">${esc(t('admin.riskDismiss'))}</button>
        </div></td>
      </tr>`).join('') || `<tr><td colspan="4" style="text-align:center;padding:30px;color:var(--text-mute)">${esc(t('admin.riskEmpty'))}</td></tr>`}
      </tbody></table></div>

      <div class="admin-head" style="margin-top:22px"><h2>${esc(t('admin.riskDevicesTitle'))}</h2><span class="page-sub" style="margin:0">${esc(t('admin.riskDevicesSub'))}</span></div>
      <div class="tbl-wrap"><table class="tbl"><thead><tr>
        <th>${esc(t('admin.riskThDevice'))}</th><th>${esc(t('admin.riskThAccounts'))}</th><th>${esc(t('admin.riskThBattles'))}</th><th>${esc(t('admin.riskThLastSeen'))}</th>
      </tr></thead><tbody>
      ${devices.map((d) => `<tr>
        <td><code style="font-size:11px">${esc(d.deviceHash.slice(0, 16))}…</code></td>
        <td>${d.users.map((u) => `<a href="#/u/${u.id}">${esc(u.displayName)}</a>`).join('、') || '—'}</td>
        <td>${d.battleCount}</td>
        <td>${fmtDateTime(d.lastSeen)}</td>
      </tr>`).join('') || `<tr><td colspan="4" style="text-align:center;padding:30px;color:var(--text-mute)">${esc(t('admin.riskNoDevices'))}</td></tr>`}
      </tbody></table></div>`;
  }

  // logs
  const { items } = await api('/api/admin/modlogs');
  return `<div class="admin-head"><h2>${esc(t('admin.logs'))}</h2><span class="page-sub" style="margin:0">${esc(t('admin.logsCount', { n: items.length }))}</span></div>
    <div class="test-box"><div class="log-list">${items.map(logRow).join('') || `<div class="page-sub">${esc(t('common.empty'))}</div>`}</div></div>`;
}

function openEventForm(ev) {
  const e = ev || {};
  openModal({
    title: ev ? t('eventForm.editTitle') : t('eventForm.title'),
    wide: true,
    body: `<form data-form="event-save" data-id="${e.id || ''}">
      <div class="field"><label>${esc(t('eventForm.labelTitle'))}</label><input class="input" name="title" maxlength="60" value="${esc(e.title || '')}" required></div>
      <div class="form-grid">
        <div class="field"><label>${esc(t('eventForm.labelCity'))}</label><input class="input" name="city" maxlength="20" value="${esc(e.city || '')}"></div>
        <div class="field"><label>${esc(t('eventForm.labelVenue'))}</label><input class="input" name="venue" maxlength="60" value="${esc(e.venue || '')}"></div>
      </div>
      <div class="field"><label>${esc(t('eventForm.labelAddress'))}</label><input class="input" name="address" maxlength="120" value="${esc(e.address || '')}"></div>
      <div class="form-grid">
        <div class="field"><label>${esc(t('eventForm.labelStart'))}</label><input class="input" type="datetime-local" name="startsAt" value="${e.startsAt ? toLocalInput(e.startsAt) : ''}" required></div>
        <div class="field"><label>${esc(t('eventForm.labelEnd'))}</label><input class="input" type="datetime-local" name="endsAt" value="${e.endsAt ? toLocalInput(e.endsAt) : ''}"></div>
        <div class="field"><label>${esc(t('eventForm.labelCapacity'))}</label><input class="input" type="number" name="capacity" min="0" value="${e.capacity ?? 0}"></div>
        <div class="field"><label>${esc(t('eventForm.labelFee'))}</label><input class="input" type="number" name="feeYuan" min="0" step="1" value="${e.feeCents ? e.feeCents / 100 : 0}"></div>
      </div>
      <div class="field"><label>${esc(t('eventForm.labelDesc'))}</label><textarea class="textarea" name="description" rows="6">${esc(e.description || '')}</textarea></div>
      <div class="field"><label>${esc(t('eventForm.labelCover'))}</label><input class="input" type="file" name="cover" accept="image/*"><span class="tip">${esc(t('eventForm.coverTip'))}</span></div>
      <div class="field"><label>${esc(t('eventForm.labelStatus'))}</label><select class="select" name="status">
        ${['published', 'draft', 'cancelled'].map((s) => `<option value="${s}" ${e.status === s ? 'selected' : ''}>${esc(t(STATUS_LABEL[s]))}</option>`).join('')}
      </select></div>
      <div class="form-actions" style="justify-content:flex-end">
        <button type="button" class="btn btn-ghost" data-close="1">${esc(t('common.cancel'))}</button>
        <button class="btn btn-primary" type="submit">${esc(t('common.save'))}</button>
      </div>
    </form>`,
  });
}

async function saveEventForm(form) {
  const fd = new FormData(form);
  const startRaw = String(fd.get('startsAt') || '');
  if (!startRaw) return toast(t('eventForm.needStart'), 'err');
  const body = {
    title: String(fd.get('title') || '').trim(),
    city: String(fd.get('city') || ''),
    venue: String(fd.get('venue') || ''),
    address: String(fd.get('address') || ''),
    startsAt: new Date(startRaw).toISOString(),
    endsAt: fd.get('endsAt') ? new Date(String(fd.get('endsAt'))).toISOString() : '',
    capacity: Number(fd.get('capacity') || 0),
    feeCents: Math.round(Number(fd.get('feeYuan') || 0) * 100),
    description: String(fd.get('description') || ''),
    status: String(fd.get('status') || 'published'),
  };
  const cover = fd.get('cover');
  if (cover && cover.size) {
    const img = await processImage(cover, { sizes: { full: 1600, md: 800, thumb: 480 } });
    // 后台封面仍走 base64 字段，要从 Blob 转回 dataURL
    body.coverImage = await blobToDataUrl(img.full);
  }
  const id = form.dataset.id;
  if (id) await api(`/api/admin/events/${id}`, { method: 'PATCH', body });
  else await api('/api/admin/events', { method: 'POST', body });
  closeModal();
  toast(t('admin.eventSaved'), 'ok');
  await refreshAdmin();
}

/* ------------------------------------------------------------------ 交互动作 */

const actions = {
  login() {
    openAuth('login');
  },

  logout: async () => {
    await api('/api/auth/logout', { method: 'POST', body: {} });
    state.user = null;
    syncHeader();
    toast(t('auth.loggedOut'));
    const was = location.hash;
    location.hash = '#/';
    if (was === '#/' || was === '') await render();
  },

  sort(el) {
    const p = new URLSearchParams(parseHash().params);
    p.set('sort', el.dataset.sort);
    location.hash = `#/?${p}`;
  },

  more(el) {
    return loadMore(el);
  },

  like: async (el) => {
    if (!state.user) return openAuth('login');
    const r = await api(`/api/works/${el.dataset.id}/like`, { method: 'POST', body: {} });
    el.classList.toggle('on', r.liked);
    el.querySelectorAll('path').forEach((p) => p.setAttribute('fill', r.liked ? 'currentColor' : 'none'));
    const lk = el.querySelector('.lk');
    if (lk) lk.textContent = r.likeCount;
  },

  bookmark: async (el) => {
    if (!state.user) return openAuth('login');
    const r = await api(`/api/works/${el.dataset.id}/bookmark`, { method: 'POST', body: {} });
    el.classList.toggle('on', r.bookmarked);
    el.querySelectorAll('path').forEach((p) => p.setAttribute('fill', r.bookmarked ? 'currentColor' : 'none'));
    toast(r.bookmarked ? t('toast.liked') : t('toast.unliked'));
  },

  share: async (el) => {
    const url = `${location.origin}/#/w/${el.dataset.id}`;
    try {
      await navigator.clipboard.writeText(url);
      toast(t('toast.copied'), 'ok');
    } catch {
      toast(url);
    }
  },

  reply(el) {
    state.replyTo = { id: Number(el.dataset.id), name: el.dataset.name };
    const bar = $('#replyBar');
    if (bar) {
      bar.hidden = false;
      bar.innerHTML = `回复 <b style="color:var(--text-dim);font-weight:400">@${esc(el.dataset.name)}</b> · <button type="button" data-action="cancel-reply" style="color:var(--amber)">取消</button>`;
    }
    $('#commentInput')?.focus();
  },

  'cancel-reply'() {
    state.replyTo = null;
    const bar = $('#replyBar');
    if (bar) {
      bar.hidden = true;
      bar.innerHTML = '';
    }
  },

  report: async (el) => {
    if (!state.user) return openAuth('login');
    const reason = await promptDialog({
      title: t('report.title'),
      label: t('report.label'),
      placeholder: t('report.placeholder'),
      confirmText: t('report.confirm'),
    });
    if (!reason) return;
    await api('/api/reports', {
      method: 'POST',
      body: { targetType: el.dataset.type, targetId: Number(el.dataset.id), reason },
    });
    toast(t('report.done'), 'ok');
  },

  /* ---------------- 私信 / 通知 ---------------- */

  'message-user': async (el) => {
    if (!state.user) return openAuth('login');
    const toUserId = Number(el.dataset.id);
    const name = el.dataset.name || t('common.nobody');
    openModal({
      title: t('msg.newTitle', { name }),
      body: `<form data-form="msg-new">
        <input type="hidden" name="toUserId" value="${toUserId}">
        <div class="field">
          <label>${esc(t('msg.newLabel'))}</label>
          <textarea class="textarea" name="content" rows="4" maxlength="500" placeholder="${esc(t('msg.newPlaceholder'))}"></textarea>
          <span class="tip">${esc(t('msg.newTip'))}</span>
        </div>
      </form>`,
      footer: `
        <button class="btn btn-ghost" type="button" data-close="1">${esc(t('common.cancel'))}</button>
        <button class="btn btn-primary" type="button" id="msgNewSend">${esc(t('msg.send'))}</button>`,
      onMount(root) {
        const form = root.querySelector('form[data-form="msg-new"]');
        root.querySelector('#msgNewSend').addEventListener('click', async () => {
          try {
            const res = await api('/api/messages', {
              method: 'POST',
              body: {
                toUserId,
                content: String(form.querySelector('[name=content]').value || '').trim(),
              },
            });
            closeModal();
            toast(res.message || t('msg.sent'), 'ok');
            location.hash = `#/messages/${res.conversationId}`;
          } catch (err) {
            toast(err.message, 'err');
          }
        });
      },
    });
  },

  'msg-accept': async (el) => {
    await api(`/api/messages/${el.dataset.id}/accept`, { method: 'POST', body: {} });
    toast(t('msg.accepted'), 'ok');
    // 接受后直接进入那个会话，不用再点一次
    location.hash = `#/messages/${el.dataset.id}`;
  },

  'msg-decline': async (el) => {
    await api(`/api/messages/${el.dataset.id}/decline`, { method: 'POST', body: {} });
    toast(t('msg.declinedToast'));
    await viewMessages();
  },

  'msg-block': async (el) => {
    const okGo = await confirmDialog({
      title: t('msg.blockTitle'),
      message: t('msg.blockMessage'),
      confirmText: t('msg.blockConfirm'),
      danger: true,
    });
    if (!okGo) return;
    await api(`/api/users/${el.dataset.id}/block`, { method: 'POST', body: {} });
    toast(t('msg.blocked'), 'ok');
    location.hash = '#/messages';
  },

  'msg-report': async (el) => {
    const reason = await promptDialog({
      title: t('msg.reportTitle'),
      label: t('msg.reportLabel'),
      placeholder: t('msg.reportPlaceholder'),
      confirmText: t('msg.reportConfirm'),
    });
    if (!reason) return;
    await api(`/api/messages/${el.dataset.id}/report`, { method: 'POST', body: { reason } });
    toast(t('report.done'), 'ok');
  },

  'notif-read-all': async () => {
    await api('/api/notifications/read', { method: 'POST', body: { ids: [] } });
    await viewNotifications();
  },

  'del-comment': async (el) => {
    const ok = await confirmDialog({
      title: t('delete.commentTitle'),
      message: t('delete.commentMessage'),
      confirmText: t('common.delete'),
      danger: true,
    });
    if (!ok) return;
    await api(`/api/comments/${el.dataset.id}`, { method: 'DELETE' });
    toast(t('common.deleted'));
    await renderWork(app, parseHash().segs[1], viewCtx());
  },

  'del-work': async (el) => {
    const ok = await confirmDialog({
      title: t('delete.workTitle'),
      message: t('delete.workMessage'),
      confirmText: t('delete.workConfirm'),
      danger: true,
    });
    if (!ok) return;
    await api(`/api/works/${el.dataset.id}`, { method: 'DELETE' });
    toast(t('admin.workDeleted'));
    location.hash = '#/';
  },

  'un-tag'(el) {
    state.upload.tags.splice(Number(el.dataset.i), 1);
    $('#tagBox').innerHTML = `${tagsHtml()}<input id="tagInput" maxlength="14" placeholder="">`;
    bindTagInput();
  },

  'join-event': async (el) => {
    if (!state.user) return openAuth('login');
    const r = await api(`/api/events/${el.dataset.id}/signup`, { method: 'POST', body: {} });
    toast(r.message, 'ok');
    await render();
  },

  'profile-tab'(el) {
    const id = el.dataset.id;
    location.hash = `#/u/${id}?tab=${el.dataset.tab}`;
  },

  'edit-profile'() {
    openProfileEdit();
  },

  'admin-new-event'() {
    openEventForm(null);
  },

  'admin-works': async (el) => {
    state.admin.workStatus = el.dataset.status;
    await refreshAdmin();
  },

  'admin-work-status': async (el) => {
    await api(`/api/admin/works/${el.dataset.id}/status`, { method: 'POST', body: { status: el.dataset.status } });
    toast(t('common.updated'));
    await refreshAdmin();
  },

  'rn-approve': async (el) => {
    await api(`/api/admin/verifications/${el.dataset.id}/approve`, { method: 'POST', body: { reason: '' } });
    toast(t('admin.rnApproved'), 'ok');
    await refreshAdmin();
  },

  'rn-reject': async (el) => {
    const reason = await promptDialog({
      title: t('admin.rnReject'),
      label: t('admin.rnRejectLabel'),
      placeholder: t('admin.rnRejectPlaceholder'),
      confirmText: t('admin.rnReject'),
    });
    if (!reason) return;
    await api(`/api/admin/verifications/${el.dataset.id}/reject`, { method: 'POST', body: { reason } });
    toast(t('admin.rnRejected'), 'ok');
    await refreshAdmin();
  },

  'rn-plain': async (el) => {
    const pw = await promptDialog({
      title: t('admin.rnViewPlain'),
      label: t('admin.rnViewPlainLabel'),
      placeholder: t('admin.rnViewPlainPlaceholder'),
      confirmText: t('admin.rnViewPlain'),
    });
    if (!pw) return;
    const r = await api(`/api/admin/verifications/${el.dataset.id}/plain`, { method: 'POST', body: { password: pw } });
    openModal({
      title: t('admin.rnPlainTitle'),
      body: `<div class="prose">
        <div>${esc(t('admin.rnName'))}：${esc(r.realName)}</div>
        <div>${esc(t('admin.rnIdCard'))}：${esc(r.idCard)}</div>
        <div>${esc(t('admin.rnBirthday'))}：${esc(r.birthday)}</div>
        <p class="page-sub" style="margin-top:12px">${esc(t('admin.rnAuditNote'))}</p>
      </div>`,
    });
  },

  'admin-storage-gc': async () => {    const r = await api('/api/admin/storage/gc', { method: 'POST', body: {} });
    toast(r.message || t('admin.storageDone'), 'ok');
    await refreshAdmin();
  },

  'report-close': async (el) => {
    await api(`/api/admin/reports/${el.dataset.id}`, {
      method: 'POST',
      body: { status: el.dataset.status, removeTarget: el.dataset.remove === '1' },
    });
    toast(t('admin.handled'), 'ok');
    await refreshAdmin();
  },

  'test-text': async () => {
    const text = $('#testText')?.value || '';
    const r = await api('/api/admin/test-text', { method: 'POST', body: { text } });
    const res = r.result;
    const out = $('#testOut');
    if (!out) return;
    out.innerHTML = `
      <div>${esc(t('admin.testAction'))}：<span class="badge ${res.action === 'block' ? 'badge-danger' : res.action === 'mask' ? 'badge-warn' : 'badge-ok'}">${esc(t(res.action === 'ok' ? 'admin.testNoAction' : LEVEL_LABEL[res.action]))}</span></div>
      <div style="margin-top:6px">${esc(t('admin.testHits'))}：${res.hits.length ? res.hits.map((h) => `<span class="hit">${esc(h.word)}</span>(${esc(h.category)})`).join('、') : esc(t('admin.testNoHits'))}</div>
      <div style="margin-top:6px">${esc(t('admin.testAfter'))}：${esc(res.text)}</div>
      ${r.explain ? `<div style="margin-top:6px;color:var(--text-mute)">${esc(r.explain)}</div>` : ''}`;
  },

  'lex-level': async (el) => {
    await api(`/api/admin/lexicon/${el.dataset.id}`, { method: 'PATCH', body: { level: el.dataset.level } });
    await refreshAdmin();
  },

  'lex-toggle': async (el) => {
    await api(`/api/admin/lexicon/${el.dataset.id}`, {
      method: 'PATCH',
      body: { enabled: el.dataset.enabled !== '1' },
    });
    await refreshAdmin();
  },

  'lex-delete': async (el) => {
    const ok = await confirmDialog({
      title: t('delete.wordTitle'),
      message: t('delete.wordMessage', { word: el.dataset.word }),
      confirmText: t('common.delete'),
      danger: true,
    });
    if (!ok) return;
    await api(`/api/admin/lexicon/${el.dataset.id}`, { method: 'DELETE' });
    await refreshAdmin();
  },

  'event-new'() {
    openEventForm(null);
  },

  'event-edit'(el) {
    const ev = state.admin.events.find((x) => String(x.id) === el.dataset.id);
    openEventForm(ev);
  },

  'event-delete': async (el) => {
    const ok = await confirmDialog({
      title: t('delete.eventTitle'),
      message: t('delete.eventMessage', { title: el.dataset.title }),
      confirmText: t('common.delete'),
      danger: true,
    });
    if (!ok) return;
    await api(`/api/admin/events/${el.dataset.id}`, { method: 'DELETE' });
    toast(t('admin.eventDeleted'));
    await refreshAdmin();
  },

  'user-status': async (el) => {
    await api(`/api/admin/users/${el.dataset.id}`, { method: 'PATCH', body: { status: el.dataset.status } });
    toast(el.dataset.status === 'banned' ? t('admin.banned') : t('admin.unbanned'));
    await refreshAdmin();
  },

  'user-role': async (el) => {
    await api(`/api/admin/users/${el.dataset.id}`, { method: 'PATCH', body: { role: el.dataset.role } });
    toast(t('admin.roleUpdated'));
    await refreshAdmin();
  },

  helpful: async (el) => {
    if (!state.user) return openAuth('login');
    const r = await api(`/api/comments/${el.dataset.id}/helpful`, { method: 'POST', body: {} });
    el.classList.toggle('on', r.on);
    el.textContent = t('work.helpful', { n: r.helpful });
  },

  'best-advice': async (el) => {
    const ok = await confirmDialog({
      title: t('adopt.title'),
      message: t('adopt.message'),
      confirmText: t('adopt.confirm'),
    });
    if (!ok) return;
    await api(`/api/works/${el.dataset.work}/best-advice`, {
      method: 'POST',
      body: { commentId: Number(el.dataset.id) },
    });
    toast(t('adopt.done'), 'ok');
    await renderWork(app, el.dataset.work, viewCtx());
  },

  'captcha-refresh': async () => {
    const root = document.getElementById('modalRoot');
    await loadCaptcha(root);
  },

  'auth-forgot': () => {
    openForgotPassword();
  },

  'sms-send': async (el) => {
    const purpose = el.dataset.purpose === 'bind' ? 'bind' : el.dataset.purpose === 'login' ? 'login' : 'reset';
    const phone = $('#modalRoot input[name=phone]')?.value?.trim() || '';
    await sendSmsCode(purpose, phone);
  },

  'follow-toggle': async (el) => {
    if (!state.user) return openAuth('login');
    const id = Number(el.dataset.id);
    const was = el.dataset.following === '1';
    const r = was
      ? await api(`/api/users/${id}/unfollow`, { method: 'POST', body: {} })
      : await api(`/api/users/${id}/follow`, { method: 'POST', body: {} });
    el.dataset.following = r.following ? '1' : '0';
    el.textContent = t(r.following ? 'follow.unfollow' : 'follow.follow');
    el.classList.toggle('btn-primary', !!r.following);
    el.classList.toggle('btn-ghost', !r.following);
    toast(r.following ? t('follow.followed') : t('follow.unfollowed'), 'ok');
    await renderProfile(app, { id, get: () => null }, viewCtx());
  },

  'curation-new': () => {
    openModal({
      title: t('curation.create'),
      body: `<form data-form="curation-save">
        <div class="field"><label>${esc(t('curation.nameLabel'))}</label><input class="input" name="title" maxlength="40" required></div>
        <div class="field"><label>${esc(t('curation.descLabel'))}</label><textarea class="textarea" name="description" rows="3" maxlength="200"></textarea></div>
        <div class="field"><label>${esc(t('curation.visibilityLabel'))}</label><select class="select" name="visibility">
          <option value="public">${esc(t('curation.public'))}</option>
          <option value="private">${esc(t('curation.private'))}</option>
        </select></div>
        <div class="form-error" id="authError" hidden></div>
        <div class="form-actions" style="justify-content:flex-end">
          <button type="button" class="btn btn-ghost" data-close="1">${esc(t('common.cancel'))}</button>
          <button class="btn btn-primary" type="submit">${esc(t('common.save'))}</button>
        </div>
      </form>`,
    });
  },

  'curation-edit': async (el) => {
    const d = await api(`/api/curations/${el.dataset.id}`);
    const c = d.curation;
    openModal({
      title: t('curation.edit'),
      body: `<form data-form="curation-save" data-id="${c.id}">
        <div class="field"><label>${esc(t('curation.nameLabel'))}</label><input class="input" name="title" maxlength="40" value="${esc(c.title)}" required></div>
        <div class="field"><label>${esc(t('curation.descLabel'))}</label><textarea class="textarea" name="description" rows="3" maxlength="200">${esc(c.description)}</textarea></div>
        <div class="field"><label>${esc(t('curation.visibilityLabel'))}</label><select class="select" name="visibility">
          <option value="public" ${c.visibility === 'public' ? 'selected' : ''}>${esc(t('curation.public'))}</option>
          <option value="private" ${c.visibility === 'private' ? 'selected' : ''}>${esc(t('curation.private'))}</option>
        </select></div>
        <div class="form-error" id="authError" hidden></div>
        <div class="form-actions" style="justify-content:flex-end">
          <button type="button" class="btn btn-ghost" data-close="1">${esc(t('common.cancel'))}</button>
          <button class="btn btn-primary" type="submit">${esc(t('common.save'))}</button>
        </div>
      </form>`,
    });
  },

  'curation-delete': async (el) => {
    const okGo = await confirmDialog({
      title: t('curation.delete'),
      message: t('curation.deleteMessage'),
      confirmText: t('curation.delete'),
      danger: true,
    });
    if (!okGo) return;
    await api(`/api/curations/${el.dataset.id}`, { method: 'DELETE' });
    toast(t('curation.deleted'), 'ok');
    location.hash = '#/curations';
  },

  'curation-toggle-work': async (el) => {
    const curationId = Number(el.dataset.curation);
    const workId = Number(el.dataset.work);
    const on = el.classList.contains('on');
    if (on) {
      await api(`/api/curations/${curationId}/works/${workId}`, { method: 'DELETE' });
    } else {
      await api(`/api/curations/${curationId}/works`, { method: 'POST', body: { workId } });
    }
    await viewCuration(curationId);
  },

  'realname-open': () => {
    openRealname();
  },
  'realname-delete': async () => {
    const okGo = await confirmDialog({
      title: t('realname.deleteTitle'),
      message: t('realname.deleteMessage'),
      confirmText: t('realname.delete'),
      danger: true,
    });
    if (!okGo) return;
    await api('/api/me/verification/delete', { method: 'POST', body: {} });
    toast(t('realname.deleted'), 'ok');
    await render();
  },

  'phone-bind-open': async () => {
    openPhoneBind();
  },

  'phone-unbind': async () => {
    const okGo = await confirmDialog({
      title: t('phone.unbindTitle'),
      message: t('phone.unbindMessage'),
      confirmText: t('phone.unbind'),
      danger: true,
    });
    if (!okGo) return;
    const pw = await promptDialog({
      title: t('phone.unbindTitle'),
      label: t('phone.confirmPassword'),
      confirmText: t('phone.unbind'),
    });
    if (!pw) return;
    await api('/api/auth/phone/unbind', { method: 'POST', body: { password: pw } });
    toast(t('phone.unbound'), 'ok');
    await render();
  },

  'password-change-open': () => {
    openPasswordChange();
  },

  'work-review': async (el) => {
    const id = el.dataset.id;
    const doAction = el.dataset.do;
    let note = '';
    if (doAction === 'reject') {
      note = await promptDialog({
        title: t('admin.rnReject'),
        label: t('admin.reviewReason'),
        placeholder: t('admin.reviewReasonPlaceholder'),
        confirmText: t('admin.rnReject'),
        danger: true,
      });
      if (!note) return;
    }
    await api(`/api/admin/works/${id}/moderate`, {
      method: 'POST',
      body: { action: doAction === 'reject' ? 'reject' : 'approve', note },
    });
    toast(t(doAction === 'reject' ? 'admin.reviewRejected' : 'admin.reviewApproved'), 'ok');
    await refreshAdmin();
  },

  'legal-open': async (el) => {
    const form = document.getElementById('authForm');
    // 记住注册表单里已经填的内容 —— 关掉协议弹窗后要接着填
    const keep = form
      ? {
          username: form.querySelector('input[name=username]')?.value || '',
          displayName: form.querySelector('input[name=displayName]')?.value || '',
          agreement: !!form.querySelector('#agreementBox')?.checked,
        }
      : null;
    await openLegalModal(el.dataset.doc, () => {
      if (keep) openAuth('register', keep);
    });
  },

  'account-delete-open': () => {
    openAccountDelete();
  },

  'upload-media': (el) => {
    const mediaType = el.dataset.media === 'video' ? 'video' : 'photo';
    if (mediaType === state.upload.mediaType) return;
    // 换类型 = 换文件：照片与视频是两条互斥的上传路径
    if (state.upload.preview) URL.revokeObjectURL(state.upload.preview);
    state.upload = {
      ...state.upload,
      mediaType,
      full: '', md: '', thumb: '', video: '', poster: '',
      preview: '', width: 0, height: 0, duration: 0, fileName: '',
    };
    const dz = $('#dropzone');
    if (dz) {
      dz.classList.remove('has-file');
      dz.innerHTML = uploadPreviewHtml();
    }
    const meta = $('#uploadMeta');
    if (meta) meta.innerHTML = '';
    $$('#mediaSeg button').forEach((b) => b.classList.toggle('active', b.dataset.media === mediaType));
    const hint = $('#mediaHint');
    if (hint) hint.textContent = t(mediaType === 'video' ? 'upload.videoHint' : 'upload.dropHint');
    const exif = $('#exifWrap');
    if (exif) exif.hidden = mediaType === 'video';
    const fileInput = $('#fileInput');
    if (fileInput) fileInput.accept = mediaType === 'video' ? 'video/*' : 'image/*';
  },

  'upload-dl': (el) => {
    const policy = ['none', 'free', 'points'].includes(el.dataset.policy) ? el.dataset.policy : 'none';
    state.upload.downloadPolicy = policy;
    $$('#dlSeg button').forEach((b) => b.classList.toggle('active', b.dataset.policy === policy));
    const wrap = $('#dlPointsWrap');
    if (wrap) wrap.hidden = policy !== 'points';
    const tip = $('#dlTip');
    if (tip) {
      tip.textContent = t(policy === 'points' ? 'dl.tipPoints' : policy === 'free' ? 'dl.tipFree' : 'dl.tipNone');
    }
  },

  'download-work': async (el) => {
    const id = Number(el.dataset.id);
    const res = await fetch(`/api/works/${id}/download`, { method: 'POST', credentials: 'same-origin' });
    if (!res.ok) {
      const j = await res.json().catch(() => ({}));
      throw new Error(j.error || t('dl.downloadFailed'));
    }
    const type = res.headers.get('content-type') || '';
    let blob;
    let filename = 'photo.jpg';
    if (type.includes('application/json')) {
      // 对象存储：服务端给预签名地址，浏览器直接去取，图片不过应用服务器
      const j = await res.json();
      const r2 = await fetch(j.url, { credentials: 'same-origin' });
      if (!r2.ok) throw new Error(t('dl.fetchFailed'));
      blob = await r2.blob();
      filename = j.filename || filename;
    } else {
      blob = await res.blob();
      const fn = res.headers.get('x-download-filename');
      if (fn) filename = decodeURIComponent(fn);
    }
    const cost = Number(res.headers.get('x-download-cost') || 0);
    const href = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = href;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(href), 4000);
    toast(t(cost > 0 ? 'dl.startedCost' : 'dl.started', { n: cost }), 'ok');
    await renderWork(app, id, viewCtx());
  },

  'upload-kind': (el) => {
    const kind = el.dataset.kind === 'practice' ? 'practice' : 'showcase';
    state.upload.kind = kind;
    $$('#kindSeg button').forEach((b) => b.classList.toggle('active', b.dataset.kind === kind));
    const tip = $('#kindTip');
    if (tip) {
      tip.textContent = t(kind === 'practice' ? 'upload.kindTipPractice' : 'upload.kindTipShowcase');
    }
    const title = $('#publishForm')?.querySelector('input[name=title]');
    if (title) {
      title.placeholder = t(kind === 'practice' ? 'upload.titlePlaceholderPractice' : 'upload.titlePlaceholder');
    }
  },

  'reward-new': () => {
    openModal({
      title: t('rewardForm.title'),
      wide: true,
      body: `<form data-form="reward-save">
        <div class="field"><label>${esc(t('rewardForm.labelTitle'))}</label><input class="input" name="title" maxlength="40" required></div>
        <div class="field"><label>${esc(t('rewardForm.labelDesc'))}</label><textarea class="textarea" name="description" rows="2" maxlength="200"></textarea></div>
        <div class="form-grid">
          <div class="field"><label>${esc(t('rewardForm.labelCost'))}</label><input class="input" type="number" name="cost" min="1" value="600" required></div>
          <div class="field"><label>${esc(t('rewardForm.labelStock'))}</label><input class="input" type="number" name="stock" min="0" value="20"></div>
        </div>
        <div class="field"><label>${esc(t('rewardForm.labelImage'))}</label><input class="input" type="file" name="image" accept="image/*"></div>
        <div class="form-actions" style="justify-content:flex-end">
          <button type="button" class="btn btn-ghost" data-close="1">${esc(t('common.cancel'))}</button>
          <button class="btn btn-primary" type="submit">${esc(t('rewardForm.submit'))}</button>
        </div>
      </form>`,
    });
  },

  'reward-status': async (el) => {
    await api(`/api/admin/rewards/${el.dataset.id}`, { method: 'PATCH', body: { status: el.dataset.status } });
    toast(t('common.updated'));
    await refreshAdmin();
  },

  'reward-delete': async (el) => {
    const ok = await confirmDialog({
      title: t('delete.rewardTitle'),
      message: t('delete.rewardMessage', { title: el.dataset.title }),
      confirmText: t('common.delete'),
      danger: true,
    });
    if (!ok) return;
    await api(`/api/admin/rewards/${el.dataset.id}`, { method: 'DELETE' });
    await refreshAdmin();
  },

  'redemption-status': async (el) => {
    await api(`/api/admin/redemptions/${el.dataset.id}`, { method: 'POST', body: { status: el.dataset.status } });
    toast(t(el.dataset.status === 'shipped' ? 'admin.shipped' : 'admin.cancelledRefund'));
    await refreshAdmin();
  },

  /** 风控：处置一条标记。resolved = 真有问题；dismissed = 误报，不再提示 */
  'risk-flag': async (el) => {
    await api(`/api/admin/risk/${el.dataset.id}`, { method: 'POST', body: { status: el.dataset.status } });
    toast(t(el.dataset.status === 'dismissed' ? 'admin.riskDismissed' : 'admin.riskResolved'), 'ok');
    await refreshAdmin();
  },

  /**
   * 风控：作废一局对决。
   * 二次确认是必须的 —— 已结算的对决会**反向冲正**段位分、战绩与积分，
   * 误点一次就是把两个人的排位回滚掉。
   */
  'risk-void': async (el) => {
    const ok = await confirmDialog({
      title: t('admin.riskVoidTitle'),
      message: t('admin.riskVoidMessage'),
      confirmText: t('admin.riskVoid'),
      danger: true,
    });
    if (!ok) return;
    const r = await api(`/api/admin/battles/${el.dataset.id}/void`, {
      method: 'POST',
      body: { reason: t('admin.riskVoidReason') },
    });
    toast(r.message || t('admin.riskVoided'), 'ok');
    await refreshAdmin();
  },
};

Object.assign(actions, arenaActions);

document.addEventListener('click', async (e) => {
  const el = e.target instanceof Element ? e.target.closest('[data-action]') : null;
  if (!el) return;
  const fn = actions[el.dataset.action];
  if (!fn) return;
  e.preventDefault();
  try {
    await fn(el);
  } catch (err) {
    toast(err.message || t('common.operationFailed'), 'err');
  }
});

/* ------------------------------------------------------------------ 表单 */

document.addEventListener('submit', async (e) => {
  const form = e.target;
  if (!(form instanceof HTMLFormElement)) return;
  e.preventDefault();
  const kind = form.dataset.form || (form.id === 'authForm' ? 'auth' : '');
  try {
    if (kind === 'auth') return await handleAuth(form);
    if (kind === 'publish') return await publishWork(form);
    if (kind === 'comment') return await submitComment(form);
    if (kind === 'msg') return await sendMessageForm(form);
    if (kind === 'msg-new') return await sendNewMessage(form);
    if (kind === 'reset') return await resetPassword(form);
    if (kind === 'realname') return await submitRealname(form);
    if (kind === 'curation-save') return await saveCuration(form);
    if (kind === 'phone-bind') return await bindPhone(form);
    if (kind === 'password') return await changePasswordForm(form);
    if (kind === 'account-delete') return await deleteAccountForm(form);
    if (kind === 'profile') return await saveProfile(form);
    if (kind === 'lex-add') return await addLexicon(form);
    if (kind === 'event-save') return await saveEventForm(form);
    if (kind === 'reward-save') return await saveReward(form);
  } catch (err) {
    toast(err.message || t('common.operationFailed'), 'err');
  }
});

/** 在已有会话里发消息 */
async function sendMessageForm(form) {
  const convId = Number(form.querySelector('[name=convId]')?.value || 0);
  const content = String(form.querySelector('[name=content]')?.value || '').trim();
  if (!content) return toast(t('msg.emptyContent'), 'err');
  const detail = await api(`/api/messages/${convId}`);
  const res = await api('/api/messages', {
    method: 'POST',
    body: { toUserId: detail.peerId, content },
  });
  toast(res.message || t('msg.sent'), 'ok');
  await viewMessages(convId);
}

/** 给某人发第一条私信（会走「对方接受」流程） */
async function sendNewMessage(form) {
  const toUserId = Number(form.querySelector('[name=toUserId]')?.value || 0);
  const content = String(form.querySelector('[name=content]')?.value || '').trim();
  if (!content) return toast(t('msg.emptyContentNew'), 'err');
  const res = await api('/api/messages', { method: 'POST', body: { toUserId, content } });
  closeModal();
  toast(res.message || t('msg.sent'), 'ok');
  location.hash = `#/messages/${res.conversationId}`;
}

async function submitComment(form) {
  const workId = form.dataset.work;
  const input = form.querySelector('#commentInput');
  const content = input.value.trim();
  if (!content) return toast(t('work.commentEmpty'), 'err');
  const asAdvice = form.querySelector('#asAdvice');
  const btn = form.querySelector('button[type=submit]');
  btn.disabled = true;
  try {
    const res = await api(`/api/works/${workId}/comments`, {
      method: 'POST',
      body: {
        content,
        parentId: state.replyTo ? state.replyTo.id : null,
        kind: asAdvice && asAdvice.checked ? 'advice' : 'comment',
      },
    });
    state.replyTo = null;
    await renderWork(app, workId, viewCtx());
    toast(res.hint || t(res.pointsEarned ? 'toast.published' : 'toast.publishedPlain', { n: res.pointsEarned }), res.hint ? '' : 'ok');
  } catch (err) {
    toast(err.message, 'err');
    btn.disabled = false;
  }
}

async function saveProfile(form) {
  const fd = new FormData(form);
  const res = await api('/api/me', {
    method: 'PATCH',
    body: { displayName: String(fd.get('displayName') || ''), bio: String(fd.get('bio') || '') },
  });
  state.user = res.user;
  syncHeader();
  closeModal();
  toast(t('profileEdit.saved'), 'ok');
  await render();
}

/** 改密码表单 */
async function changePasswordForm(form) {
  const fd = new FormData(form);
  const errBox = form.querySelector('#authError');
  const cur = String(fd.get('currentPassword') || '');
  const next = String(fd.get('newPassword') || '');
  const confirm = String(fd.get('confirmPassword') || '');
  if (next !== confirm) {
    errBox.textContent = t('security.passwordMismatch');
    errBox.hidden = false;
    return;
  }
  try {
    const res = await api('/api/auth/change-password', {
      method: 'POST',
      body: { currentPassword: cur, newPassword: next },
    });
    closeModal();
    toast(res.message || t('security.passwordChanged'), 'ok');
  } catch (err) {
    errBox.textContent = err.message || t('common.operationFailed');
    errBox.hidden = false;
  }
}

/** 注销账号 */
async function deleteAccountForm(form) {
  const fd = new FormData(form);
  const errBox = form.querySelector('#authError');
  const btn = form.querySelector('button[type=submit]');
  btn.disabled = true;
  try {
    await api('/api/me/delete', {
      method: 'POST',
      body: { password: String(fd.get('password') || ''), purgeComments: fd.get('purgeComments') === 'on' },
    });
    closeModal();
    // 注销后服务端会销毁会话，这里把本地状态也清掉并回到访客态
    state.user = null;
    state.phone = { bound: false };
    state.realname = null;
    syncHeader();
    toast(t('security.deleted'), 'ok');
    location.hash = '#/';
    await render();
  } catch (err) {
    errBox.textContent = err.message || t('common.operationFailed');
    errBox.hidden = false;
    btn.disabled = false;
  }
}

async function addLexicon(form) {
  const fd = new FormData(form);
  await api('/api/admin/lexicon', {
    method: 'POST',
    body: {
      word: String(fd.get('word') || ''),
      level: String(fd.get('level') || 'mask'),
      category: String(fd.get('category') || ''),
    },
  });
  toast(t('admin.lexiconAdded'), 'ok');
  await refreshAdmin();
}

async function saveReward(form) {
  const fd = new FormData(form);
  const body = {
    title: String(fd.get('title') || ''),
    description: String(fd.get('description') || ''),
    cost: Number(fd.get('cost') || 0),
    stock: Number(fd.get('stock') || 0),
  };
  const file = fd.get('image');
  if (file && file.size) {
    const img = await processImage(file, { sizes: { full: 1000, md: 600, thumb: 400 } });
    body.imageData = await blobToDataUrl(img.full);
  }
  await api('/api/admin/rewards', { method: 'POST', body });
  closeModal();
  toast(t('admin.rewardAdded'), 'ok');
  await refreshAdmin();
}

/* ------------------------------------------------------------------ 启动 */

async function init() {
  try {
    const me = await api('/api/me');
    state.user = me.user;
  } catch {
    state.user = null;
  }
  syncHeader();
  configureArena({
    refresh: () => render(),
    getUser: () => state.user,
    login: () => openAuth('login'),
  });
  // 手机号绑定状态（/api/me 单独返回，publicUser 里不带）
  try {
    const me = await api('/api/me');
    state.phone = me.phone || { bound: false };
    state.realname = me.verification || { enabled: false };
  } catch {
    state.phone = { bound: false };
    state.realname = { enabled: false };
  }

  document.getElementById('navLogin').addEventListener('click', () => openAuth('login'));
  document.getElementById('themeToggle').addEventListener('click', toggleTheme);
  document.getElementById('langToggle').addEventListener('click', toggleLang);
  document.getElementById('navAvatar').addEventListener('click', () => {
    location.hash = state.user ? `#/u/${state.user.id}` : '#/';
  });
  document.getElementById('searchForm').addEventListener('submit', (e) => {
    e.preventDefault();
    const q = document.getElementById('searchInput').value.trim();
    location.hash = q ? `#/?q=${encodeURIComponent(q)}` : '#/';
  });

  syncLangButton();
  if (!location.hash) history.replaceState(null, '', '#/');
  await render();
}

init();

