/**
 * 发现页视图。
 * 从 app.js 的 viewFeed 逐字搬迁，模块级依赖改由 ctx 注入。
 *
 * 四个标签（设计文档 §7）：
 *   作品   —— 实拍照片（media=photo & ai=0）
 *   练习场 —— 现状不动
 *   视频   —— 全部视频（media=video）
 *   AIGC   —— 全部 AI 作品（ai=1，照片 + 视频）
 *
 * media 与 ai 是**正交**的两个维度，所以「实拍视频」同时出现在视频页与作品页之外，
 * 「AI 视频」同时出现在视频页与 AIGC 页。
 */
import { esc, fmtDuration, fmtTime } from '../ui.js';
import { t } from '../i18n.js';

/** 标签 → 过滤条件 */
const TABS = {
  works: { kind: 'showcase', media: 'photo', ai: '0', title: 'feed.title', sub: 'feed.sub', hint: 'feed.hintShowcase', publish: 'feed.publish', kindLabel: 'feed.countItemsKindShowcase', emptyTitle: 'feed.emptyTitle', emptySub: 'feed.emptySub' },
  practice: { kind: 'practice', media: '', ai: '', title: 'feed.titlePractice', sub: 'feed.subPractice', hint: 'feed.hintPractice', publish: 'feed.publishPractice', kindLabel: 'feed.countItemsKind', emptyTitle: 'feed.emptyPracticeTitle', emptySub: 'feed.emptyPracticeSub' },
  video: { kind: '', media: 'video', ai: '', title: 'feed.titleVideo', sub: 'feed.subVideo', hint: 'feed.hintVideo', publish: 'feed.publishVideo', kindLabel: 'feed.countItemsKindVideo', emptyTitle: 'feed.emptyVideoTitle', emptySub: 'feed.emptyVideoSub' },
  aigc: { kind: '', media: '', ai: '1', title: 'feed.titleAigc', sub: 'feed.subAigc', hint: 'feed.hintAigc', publish: 'feed.publishAigc', kindLabel: 'feed.countItemsKindAigc', emptyTitle: 'feed.emptyAigcTitle', emptySub: 'feed.emptyAigcSub' },
};

export async function render(container, params, ctx) {
  const { api, state, gridHtml, emptyBlock, hydrateImages } = ctx;
  const app = container;

  // 标签是路由状态（#/ai 之类可分享、可回退）。
  // 老链接里的 mode=practice 仍然认，避免历史链接失效。
  const legacy = params.get('mode') === 'practice' ? 'practice' : '';
  const tab = TABS[params.get('tab')] ? params.get('tab') : legacy || 'works';
  const spec = TABS[tab];

  state.feed.tab = tab;
  // kind 可能是空串（视频 / AIGC 标签页不限实拍还是练习）——空串就是「不过滤」
  state.feed.kind = spec.kind;
  state.feed.media = spec.media;
  state.feed.ai = spec.ai;
  state.feed.sort = params.get('sort') === 'hot' ? 'hot' : 'latest';
  state.feed.tag = params.get('tag') || '';
  state.feed.q = params.get('q') || '';
  state.feed.page = 1;

  app.innerHTML = `<div class="loading-block"><span class="spinner"></span></div>`;

  const qs = new URLSearchParams({
    sort: state.feed.sort,
    tag: state.feed.tag,
    q: state.feed.q,
    page: 1,
  });
  if (spec.kind) qs.set('kind', spec.kind);
  if (spec.media) qs.set('media', spec.media);
  if (spec.ai) qs.set('ai', spec.ai);

  // 标签统计按标签页各自的过滤条件走
  const tagQs = new URLSearchParams();
  if (spec.kind) tagQs.set('kind', spec.kind);
  if (spec.media) tagQs.set('media', spec.media);
  if (spec.ai) tagQs.set('ai', spec.ai);

  const cacheKey = `${tab}`;
  const [data, tagData] = await Promise.all([
    api(`/api/works?${qs}`),
    state.tagsCache[cacheKey] ? Promise.resolve({ items: state.tagsCache[cacheKey] }) : api(`/api/tags?${tagQs}`),
  ]);
  state.tagsCache[cacheKey] = tagData.items;
  state.tags = tagData.items;
  state.feed.items = data.items;
  state.feed.hasMore = data.hasMore;

  const base = (extra = {}) => {
    const p = new URLSearchParams({ ...(state.feed.q ? { q: state.feed.q } : {}), ...extra });
    if ((p.get('tab') || 'works') === 'works') p.delete('tab');
    return `#/?${p}`;
  };

  const chips = state.tags
    .map(
      (tg) =>
        `<a class="chip ${state.feed.tag === tg.tag ? 'active' : ''}" href="${base({ tag: tg.tag, sort: state.feed.sort, tab })}">${esc(tg.tag)}<span class="n">${tg.count}</span></a>`,
    )
    .join('');

  const isPractice = tab === 'practice';
  const titleKey = state.feed.q ? 'feed.titleSearch' : spec.title;

  // 精选大卡：今天最新的一件单独占一块大位，其余走下面的流。
  // 只在桌面端做（窄屏塞不下大卡 + 侧栏），手机端保持单列流。
  const featured = data.items[0];
  const rest = data.items.slice(1);
  const wide = typeof window !== 'undefined' && window.innerWidth >= 1080;
  // 宽屏下第一件进精选区，下面的流从第二件开始；窄屏保持完整列表
  const listItems = wide ? rest : data.items;

  const sideHtml = wide
    ? `<aside class="feed-side">
        <div class="side-block">
          <div class="side-title">${esc(t('feed.filterLane'))}</div>
          <a class="side-row ${spec.ai === '' ? 'on' : ''}" href="${base({ sort: state.feed.sort, tab })}">${esc(t('feed.filterAll'))}</a>
          <a class="side-row ${spec.ai === '0' ? 'on' : ''}" href="${base({ sort: state.feed.sort, tab: 'works' })}">${esc(t('feed.filterReal'))}</a>
          <a class="side-row ${spec.ai === '1' ? 'on' : ''}" href="${base({ sort: state.feed.sort, tab: 'aigc' })}">${esc(t('feed.filterAigc'))}</a>
        </div>
        <div class="side-block">
          <div class="side-title">${esc(t('feed.filterMedia'))}</div>
          <a class="side-row ${spec.media === '' ? 'on' : ''}" href="${base({ sort: state.feed.sort, tab })}">${esc(t('feed.filterAll'))}</a>
          <a class="side-row ${spec.media === 'photo' ? 'on' : ''}" href="${base({ sort: state.feed.sort, tab: 'works' })}">${esc(t('feed.filterPhoto'))}</a>
          <a class="side-row ${spec.media === 'video' ? 'on' : ''}" href="${base({ sort: state.feed.sort, tab: 'video' })}">${esc(t('feed.filterVideo'))}</a>
        </div>
        <div class="side-block">
          <div class="side-title">${esc(t('feed.tagAll'))}</div>
          ${state.tags.slice(0, 6).map((tg) => `<a class="side-row" href="${base({ tag: tg.tag, sort: state.feed.sort, tab })}">${esc(tg.tag)}<b>${tg.count}</b></a>`).join('')}
        </div>
      </aside>`
    : '';

  const featuredHtml = featured && wide
    ? `<section class="featured">
        <div class="featured-head">
          <div class="featured-kicker">${esc(t('feed.featured'))}</div>
          <div class="featured-title">${esc(featured.title)}</div>
          <div class="featured-sub">${esc(t('feed.featuredSub'))}</div>
          <div class="featured-meta">
            <div><span>${esc(t('work.exifCamera'))}</span><b>${esc(featured.camera || (featured.mediaType === 'video' ? t('card.badgeVideo') : '—'))}</b></div>
            <div><span>${esc(t('work.exifLens'))}</span><b>${esc(featured.lens || (featured.mediaType === 'video' ? t('card.badgeVideo') : '—'))}</b></div>
            <div><span>${esc(t('feed.filterLane'))}</span><b>${esc(t(featured.isAi ? 'work.laneAigc' : 'work.laneReal'))}</b></div>
            <div><span>${esc(t('card.statsComment'))}</span><b>${featured.commentCount}</b></div>
          </div>
          <div class="featured-cta">
            <a class="btn btn-ghost btn-sm" href="#/w/${featured.id}">${esc(t('work.backToFeed'))}</a>
          </div>
        </div>
        <a class="featured-media" href="#/w/${featured.id}" style="background:${esc(featured.color)}">
          <img data-fade src="${esc(featured.fileMd || featured.file || featured.thumb)}" alt="${esc(featured.title)}" loading="lazy">
          ${featured.mediaType === 'video' ? `<span class="play-badge"><svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><path d="M8 5.5v13l11-6.5z" fill="currentColor"/></svg></span>` : ''}
          ${featured.mediaType === 'video' && featured.duration ? `<span class="duration-badge">${esc(fmtDuration(featured.duration))}</span>` : ''}
          ${featured.isAi ? `<span class="ai-badge">${esc(t('card.badgeAi'))}</span>` : ''}
          <div class="featured-float">
            <span class="ff-title">${esc(featured.title)}</span>
            <span class="ff-meta">${esc(featured.author.displayName)} · ${esc(fmtTime(featured.createdAt))}</span>
            <span class="ff-stats">♡ ${featured.likeCount} · ◷ ${featured.commentCount}</span>
          </div>
        </a>
      </section>`
    : '';

  app.innerHTML = `
    <section>
      <div class="page-head">
        <div>
          <h1 class="page-title">${esc(state.feed.q ? t('feed.titleSearch', { q: state.feed.q }) : t(titleKey))}</h1>
          <div class="page-sub">${esc(
            state.feed.q
              ? t('feed.countResult', { n: data.items.length })
              : t(spec.sub),
          )}</div>
        </div>
        ${state.user ? `<a class="btn btn-hot" href="#/upload">${esc(t(spec.publish))}</a>` : `<button class="btn btn-ghost" data-action="login">${esc(t('feed.loginToPost'))}</button>`}
      </div>

      <div class="mode-bar">
        <div class="seg">
          <a class="${tab === 'works' ? 'active' : ''}" href="${base({ sort: state.feed.sort, tab: 'works' })}">${esc(t('feed.tabWorks'))}</a>
          <a class="${isPractice ? 'active' : ''}" href="${base({ sort: state.feed.sort, tab: 'practice' })}">${esc(t('feed.tabPractice'))}</a>
          <a class="${tab === 'video' ? 'active' : ''}" href="${base({ sort: state.feed.sort, tab: 'video' })}">${esc(t('feed.tabVideo'))}</a>
          <a class="${tab === 'aigc' ? 'active' : ''}" href="${base({ sort: state.feed.sort, tab: 'aigc' })}">${esc(t('feed.tabAigc'))}</a>
        </div>
        <span class="mode-hint">${esc(t(spec.hint))}</span>
      </div>

      ${tab === 'aigc' ? `<div class="lane-banner">${esc(t('feed.laneNote'))}</div>` : ''}

      ${featuredHtml}

      <div class="feed-layout${sideHtml ? ' has-side' : ''}">
        <div class="feed-main">
          <div class="chips">
            <a class="chip ${state.feed.tag ? '' : 'active'}" href="${base({ sort: state.feed.sort, tab })}">${esc(t('feed.tagAll'))}</a>
            ${chips}
          </div>

          <div class="feed-bar">
            <div class="seg">
              <button type="button" data-action="sort" data-sort="latest" class="${state.feed.sort === 'latest' ? 'active' : ''}">${esc(t('feed.sortLatest'))}</button>
              <button type="button" data-action="sort" data-sort="${isPractice ? 'advice' : 'hot'}" class="${(isPractice ? 'advice' : 'hot') === state.feed.sort ? 'active' : ''}">${esc(t(isPractice ? 'feed.sortAdvice' : 'feed.sortHot'))}</button>
            </div>
            <div class="page-sub" style="margin:0">${esc(
              t('feed.countItems', {
                n: data.items.length,
                more: data.hasMore ? '+' : '',
                kind: t(spec.kindLabel),
              }),
            )}</div>
          </div>

          ${
            listItems.length
              ? gridHtml(listItems)
              : wide && featured
                ? ''
                : emptyBlock(t(spec.emptyTitle), t(spec.emptySub))
          }
          ${data.hasMore ? `<div class="load-more"><button class="btn btn-ghost" data-action="more">${esc(t('common.loadMore'))}</button></div>` : ''}
        </div>
        ${sideHtml}
      </div>
    </section>`;

  hydrateImages(app);
}
