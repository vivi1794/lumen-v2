/**
 * 个人主页视图。
 * 从 app.js 的 viewProfile 逐字搬迁，模块级依赖改由 ctx 注入。
 */
import { esc, fmtDate, initials } from '../ui.js';
import { t } from '../i18n.js';
import { tierBadge, tierOf } from '../arena.js';

export async function render(container, params, ctx) {
  const { api, state, gridHtml, emptyBlock, eventCardHtml, curationCardHtml, hydrateImages } = ctx;
  const app = container;
  const id = params.id;
  const tabParam = params.get('tab');

  const isSelf = state.user && String(state.user.id) === String(id);
  let tab = ['works', 'bookmarks', 'events', 'curations'].includes(tabParam) ? tabParam : 'works';
  if (!isSelf && tab !== 'works') tab = 'works';
  const data = await api(`/api/users/${id}?page=1`);
  const u = data.user;
  document.title = t('title.profile', { name: u.displayName });

  // 关注状态与合集
  let followState = { isFollowing: false, followersCount: 0, followingCount: 0 };
  let curationList = [];
  try {
    const [f, c] = await Promise.all([
      api(`/api/users/${id}/follows`),
      api(`/api/users/${id}/curations`),
    ]);
    followState = f;
    curationList = c.items || [];
  } catch {
    /* 取不到就按未关注处理 */
  }

  let content = '';
  if (tab === 'works') {
    content = data.items.length
      ? gridHtml(data.items)
      : emptyBlock(t(isSelf ? 'profile.emptyWorksSelf' : 'profile.emptyWorksOther'));
  } else if (tab === 'bookmarks') {
    const b = await api('/api/me/bookmarks');
    content = b.items.length
      ? gridHtml(b.items)
      : emptyBlock(t('profile.emptyBookmarks'), t('profile.emptyBookmarksSub'));
  } else if (tab === 'events') {
    const ev = await api('/api/me/events');
    content = ev.items.length
      ? `<div class="event-list">${ev.items.map(eventCardHtml).join('')}</div>`
      : emptyBlock(t('profile.emptyEvents'));
  } else {
    content = curationList.length
      ? `<div class="curation-grid">${curationList.map(curationCardHtml).join('')}</div>`
      : emptyBlock(
          isSelf ? t('curation.emptyOwn') : t('curation.emptyOther'),
          isSelf ? t('curation.emptyOwnSub') : '',
        );
  }

  const tabs = [
    ['works', t('profile.tabWorks', { n: data.stats.works })],
    ...(isSelf
      ? [
          ['bookmarks', t('profile.tabBookmarks')],
          ['events', t('profile.tabEvents')],
          ['curations', t('profile.tabCurations')],
        ]
      : []),
  ];

  app.innerHTML = `
    <div class="profile-head">
      <div class="profile-avatar" style="background:${esc(u.avatarColor)}">${esc(initials(u.displayName))}</div>
      <div class="profile-info">
        <div class="profile-name">${esc(u.displayName)}</div>
        <div class="profile-handle">@${esc(u.username)} · ${esc(t('time.joined', { d: fmtDate(u.createdAt) }))}${u.role === 'admin' ? ` · ${esc(t('status.admin'))}` : ''}</div>
        ${u.bio ? `<div class="profile-bio">${esc(u.bio)}</div>` : ''}
        <div class="profile-stats">
          <div class="stat"><span class="stat-n">${data.stats.works}</span><span class="stat-l">${esc(t('profile.statWorks'))}</span></div>
          <div class="stat"><span class="stat-n">${data.stats.likes}</span><span class="stat-l">${esc(t('profile.statLikes'))}</span></div>
          <div class="stat"><span class="stat-n">${tierBadge(tierOf(u.rating))}</span><span class="stat-l">${esc(t('profile.statTier'))}</span></div>
          <div class="stat">
            ${
              isSelf
                ? `<button class="stat-n stat-link" type="button" data-action="points-history">${u.points}</button>`
                : `<span class="stat-n">${u.points}</span>`
            }
            <span class="stat-l">${esc(t('profile.statPoints'))}</span>
          </div>
          ${u.battleCount ? `<div class="stat"><span class="stat-n">${u.wins}–${u.losses}</span><span class="stat-l">${esc(t('profile.statBattles'))}</span></div>` : ''}
          <div class="stat">
            <span class="stat-n">${followState.followersCount || 0}</span>
            <span class="stat-l">${esc(t('profile.statFollowers'))}</span>
          </div>
          <div class="stat">
            <span class="stat-n">${followState.followingCount || 0}</span>
            <span class="stat-l">${esc(t('profile.statFollowing'))}</span>
          </div>
        </div>
      </div>
      <div class="profile-actions">
        ${isSelf
          ? `<button class="btn btn-ghost" type="button" data-action="edit-profile">${esc(t('profile.edit'))}</button>
             <button class="btn btn-ghost" type="button" data-action="logout">${esc(t('profile.logout'))}</button>`
          : state.user
            ? `<button class="btn ${followState.isFollowing ? 'btn-ghost' : 'btn-primary'}" type="button" data-action="follow-toggle" data-id="${u.id}" data-following="${followState.isFollowing ? '1' : '0'}">
                 ${esc(t(followState.isFollowing ? 'follow.unfollow' : 'follow.follow'))}
               </button>`
            : `<button class="btn btn-ghost" type="button" data-action="login">${esc(t('common.login'))}</button>`}
      </div>
    </div>

    <div class="tabrow">
      ${tabs.map(([k, l]) => `<button type="button" class="${tab === k ? 'active' : ''}" data-action="profile-tab" data-tab="${k}" data-id="${u.id}">${l}</button>`).join('')}
    </div>

    ${content}`;

  hydrateImages(app);
}
