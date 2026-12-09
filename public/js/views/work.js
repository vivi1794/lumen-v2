/**
 * 作品详情视图。
 * 从 app.js 的 viewWork 逐字搬迁，模块级依赖改由 ctx 注入。
 */
import { avatarHtml, esc, fmtDuration, fmtTime } from '../ui.js';
import { t } from '../i18n.js';

export async function render(container, id, ctx) {
  const { api, state, commentsBlock, workSrcset, linkMentions, attachMentionPicker, refreshUnread } = ctx;
  const app = container;

  const [{ work, bestAdvice, download }, { items }] = await Promise.all([
    api(`/api/works/${id}`),
    api(`/api/works/${id}/comments`),
  ]);
  document.title = `${work.title} · 光屿`;
  const practice = work.kind === 'practice';
  const isVideo = work.mediaType === 'video';

  const exif = [
    [t('work.exifCamera'), work.camera], [t('work.exifLens'), work.lens],
    [t('work.exifAperture'), work.aperture], [t('work.exifShutter'), work.shutter],
    [t('work.exifIso'), work.iso], [t('work.exifSize'), work.width && work.height ? `${work.width} × ${work.height}` : ''],
    [t('work.exifDuration'), isVideo && work.duration ? fmtDuration(work.duration) : ''],
  ].filter(([, v]) => v);

  const mine = state.user && (state.user.id === work.author.id || state.user.role === 'admin');

  // 视频作品：封面 + 播放器。门槛生效时 videoUrl 会被服务端抹掉 —— 那时只给封面，
  // 不给一个点了没反应的空播放器。
  const stage = isVideo
    ? work.videoUrl
      ? `<video class="work-video" controls preload="metadata" poster="${esc(work.thumb)}" src="${esc(work.videoUrl)}" playsinline style="background:${esc(work.color)}"></video>`
      : `<div class="work-video locked" style="background:${esc(work.color)}"><img src="${esc(work.thumb)}" alt="${esc(work.title)}"><span class="page-sub">${esc(t('dl.locked'))}</span></div>`
    : `<img class="work-img" src="${esc(work.fileMd || work.file)}" srcset="${workSrcset(work)}" sizes="(max-width:960px) 100vw, 60vw" alt="${esc(work.title)}" style="background:${esc(work.color)}">`;

  // AIGC 角标：作品卡与详情页都要有，且不可隐藏
  const aiBlock = work.isAi
    ? `<div class="ai-banner">
        <div class="ai-banner-head"><span class="ai-badge">${esc(t('card.badgeAi'))}</span><span>${esc(t('work.aiBanner'))}</span></div>
        ${work.aiTool ? `<div class="exif-row"><span class="exif-k">${esc(t('work.aiTool'))}</span><span class="exif-v">${esc(work.aiTool)}</span></div>` : ''}
        ${work.aiNote ? `<div class="exif-row"><span class="exif-k">${esc(t('work.aiNote'))}</span><span class="exif-v">${esc(work.aiNote)}</span></div>` : ''}
      </div>`
    : '';

  // 赛道提示：说清这件作品在哪个赛道、跟谁较量
  const laneNote = `<div class="lane-banner">${esc(
    t('work.laneNote', { lane: t(work.isAi ? 'work.laneAigc' : 'work.laneReal') }),
  )}</div>`;

  // 下载按钮：门槛由作者设置，作者本人与管理员不扣分
  const dl = download || { policy: work.downloadPolicy || 'none', points: work.downloadPoints || 0, count: 0, cost: 0, owned: false };
  const dlLabel =
    dl.cost > 0 ? t('dl.buttonCost', { n: dl.cost }) : dl.owned ? t('dl.buttonOwned') : t('dl.button');
  const dlButton = dl.policy === 'none' ? '' : `
          <button class="icon-btn ${dl.owned ? 'on' : ''}" type="button" data-action="download-work" data-id="${work.id}">
            <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 4v11m0 0 4-4m-4 4-4-4M5 19h14" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>
            ${esc(dlLabel)}
          </button>`;
  const dlNote =
    dl.policy === 'none'
      ? ''
      : dl.policy === 'points'
        ? t(dl.count ? 'dl.notePointsCount' : 'dl.notePoints', { n: dl.points, c: dl.count })
        : t(dl.count ? 'dl.noteFreeCount' : 'dl.noteFree', { c: dl.count });

  app.innerHTML = `
    <a class="back-link" href="#/">${esc(t('work.back'))}</a>
    <div class="work">
      <div class="work-stage">
        ${stage}
      </div>
      <aside class="work-side">
        <div class="work-top">
          <a class="author-line" href="#/u/${work.author.id}">
            ${avatarHtml(work.author)}
            <span>
              <span class="author-name">${esc(work.author.displayName)}</span><br>
              <span class="author-sub">${fmtTime(work.createdAt)}</span>
            </span>
          </a>
          <button class="btn btn-ghost btn-sm" type="button" data-action="report" data-type="work" data-id="${work.id}">${esc(t('work.report'))}</button>
          ${state.user && state.user.id !== work.author.id ? `<button class="btn btn-ghost btn-sm" type="button" data-action="message-user" data-id="${work.author.id}" data-name="${esc(work.author.displayName)}">${esc(t('work.message'))}</button>` : ''}
        </div>

        <h1 class="work-title">${esc(work.title)}</h1>
        ${practice ? `<div class="practice-banner">${t('work.practiceBanner')}</div>` : ''}
        ${aiBlock}
        ${laneNote}
        ${work.description ? `<p class="work-desc">${linkMentions(work.description)}</p>` : ''}
        ${work.tags.length ? `<div class="tags">${work.tags.map((tag) => `<a class="tag" href="#/?tag=${encodeURIComponent(tag)}">#${esc(tag)}</a>`).join('')}</div>` : ''}

        ${exif.length ? `<div class="exif">${exif.map(([k, v]) => `<div class="exif-row"><span class="exif-k">${esc(k)}</span><span class="exif-v">${esc(v)}</span></div>`).join('')}</div>` : ''}

        <div class="work-actions">
          <button class="icon-btn ${work.liked ? 'on' : ''}" type="button" data-action="like" data-id="${work.id}">
            <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 20s-7-4.4-7-9a4 4 0 0 1 7-2.5A4 4 0 0 1 19 11c0 4.6-7 9-7 9z" fill="${work.liked ? 'currentColor' : 'none'}" stroke="currentColor" stroke-width="1.6"/></svg>
            <span class="lk">${work.likeCount}</span> ${esc(t('work.like'))}
          </button>
          <button class="icon-btn ${work.bookmarked ? 'on' : ''}" type="button" data-action="bookmark" data-id="${work.id}">
            <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 4h10v16l-5-3.6L7 20z" fill="${work.bookmarked ? 'currentColor' : 'none'}" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"/></svg>
            ${esc(t('work.bookmark'))}
          </button>
          <button class="icon-btn" type="button" data-action="share" data-id="${work.id}">
            <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 13.5 15 10M9 10.5 15 14" stroke="currentColor" stroke-width="1.6"/><circle cx="7" cy="12" r="2.2" fill="none" stroke="currentColor" stroke-width="1.6"/><circle cx="17" cy="8" r="2.2" fill="none" stroke="currentColor" stroke-width="1.6"/><circle cx="17" cy="16" r="2.2" fill="none" stroke="currentColor" stroke-width="1.6"/></svg>
            ${esc(t('work.share'))}
          </button>
          ${mine ? `<button class="icon-btn" type="button" data-action="challenge-work" data-id="${work.id}" title="${esc(t('work.challenge'))}">
            <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 4l12 16M18 4 6 20" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"/></svg>
            ${esc(t('work.challenge'))}
          </button>` : ''}
          ${mine ? `<button class="icon-btn icon-btn-danger" type="button" data-action="del-work" data-id="${work.id}">${esc(t('work.delete'))}</button>` : ''}
          ${dlButton}
        </div>
        ${dlNote ? `<div class="page-sub" style="margin-top:10px">${esc(dlNote)}</div>` : ''}

        <div class="comments" id="commentsWrap">${commentsBlock(work, items, bestAdvice?.id)}</div>
      </aside>
    </div>`;
  // 评论框支持 @ 提及；顶栏角标同步刷新
  attachMentionPicker(app.querySelector('#commentInput'));
  refreshUnread();
}
