/**
 * 主题挑战视图。
 * 列表 + 详情（参赛作品与点赞榜）。
 */
import { avatarHtml, esc, fmtDate } from '../ui.js';
import { t } from '../i18n.js';

export async function render(container, params, ctx) {
  const { api, hydrateImages } = ctx;
  const app = container;

  // 详情页：#/briefs/<id>
  if (params.id) {
    const { brief } = await api(`/api/briefs/${params.id}`);
    app.innerHTML = `
      <a class="back-link" href="#/briefs">${esc(t('common.back'))}</a>
      <div class="page-head">
        <div>
          <h1 class="page-title">${esc(brief.title)}</h1>
          <div class="page-sub">${esc(t('brief.entries', { n: brief.count }))}${brief.tag ? ` · #${esc(brief.tag)}` : ''}</div>
        </div>
      </div>
      ${brief.brief ? `<div class="hint-banner" style="margin:0 0 16px">${esc(brief.brief)}</div>` : ''}
      ${
        brief.entries.length
          ? `<div class="masonry">${brief.entries
              .map(
                (e, i) => `<article class="card">
                  <a href="#/w/${e.workId}">
                    <img src="${esc(e.thumb)}" alt="${esc(e.title)}" loading="lazy">
                    <div class="card-body">
                      <div class="card-title">${esc(e.title)}</div>
                      <div class="card-meta">
                        ${avatarHtml(e.author)} ${esc(e.author.displayName)} · ${esc(t('brief.rank', { rank: i + 1 }))} · ${esc(t('brief.points', { n: e.likes }))}
                      </div>
                      ${e.note ? `<div class="card-desc">${esc(e.note)}</div>` : ''}
                    </div>
                  </a>
                </article>`,
              )
              .join('')}</div>`
          : `<div class="empty"><strong>${esc(t('brief.empty'))}</strong>${esc(t('brief.emptySub'))}</div>`
      }`;
    hydrateImages(app);
    return;
  }

  // 列表页
  const { items } = await api('/api/briefs?kind=theme');
  app.innerHTML = `
    <div class="page-head">
      <div><h1 class="page-title">${esc(t('brief.title'))}</h1><div class="page-sub">${esc(t('brief.sub'))}</div></div>
    </div>
    ${
      items.length
        ? `<div class="curation-grid">${items
            .map(
              (b) => `<a class="curation-card" href="#/briefs/${b.id}">
                <div class="curation-body">
                  <div class="curation-title">${esc(b.title)}</div>
                  ${b.brief ? `<div class="curation-desc">${esc(b.brief)}</div>` : ''}
                  <div class="curation-meta">
                    ${b.tag ? `#${esc(b.tag)}` : ''} · ${esc(t('brief.endsAt', { date: fmtDate(b.endsAt) }))}
                    ${b.live ? '' : ' · ' + esc(t('brief.closed'))}
                  </div>
                </div>
              </a>`,
            )
            .join('')}</div>`
        : `<div class="empty"><strong>${esc(t('brief.empty'))}</strong>${esc(t('brief.emptySub'))}</div>`
    }`;
  hydrateImages(app);
}
