/* 擂台 / 排行榜 / 积分商城 —— 与 app.js 通过 configureArena 解耦 */
import { api } from './api.js';
import { t } from './i18n.js';
import {
  avatarHtml, closeModal, confirmDialog, esc, fmtTime, initials, openModal, promptDialog, toast,
} from './ui.js';

const TIERS = [
  { key: 'bronze', min: 0, max: 1099, color: '#b0754f' },
  { key: 'silver', min: 1100, max: 1249, color: '#a8adb4' },
  { key: 'gold', min: 1250, max: 1399, color: '#d9a441' },
  { key: 'platinum', min: 1400, max: 1549, color: '#6fb7c9' },
  { key: 'diamond', min: 1550, max: 1699, color: '#8f7ee0' },
  { key: 'master', min: 1700, max: 1849, color: '#e2603f' },
  { key: 'grandmaster', min: 1850, max: 9999, color: '#f0c96a' },
];

export function tierOf(rating = 1000) {
  const r = Number(rating) || 1000;
  return TIERS.find((t) => r >= t.min && r <= t.max) || TIERS[0];
}

let ctx = { refresh: () => {}, getUser: () => null };
export function configureArena(c) {
  ctx = { ...ctx, ...c };
}

export function tierBadge(tier, { small = false } = {}) {
  if (!tier) return '';
  const name = t(`tier.${tier.key}`);
  return `<span class="tier ${small ? 'tier-sm' : ''}" style="--tc:${esc(tier.color)}"><i></i>${esc(name)}</span>`;
}

function fmtRemain(ms) {
  if (ms <= 0) return t('arena.remainOver');
  const h = Math.floor(ms / 3600000);
  if (h >= 1) return t('arena.remainHours', { n: h });
  const m = Math.max(1, Math.floor(ms / 60000));
  return t('arena.remainMinutes', { n: m });
}

function statusBadge(b) {
  if (b.status === 'voting') return `<span class="badge badge-warn">${esc(t('arena.statusVoting'))}</span>`;
  if (b.status === 'pending') return `<span class="badge">${esc(t('arena.statusPending'))}</span>`;
  if (b.status === 'finished') return `<span class="badge badge-ok">${esc(t('arena.statusFinished'))}</span>`;
  if (b.status === 'declined') return `<span class="badge">${esc(t('arena.statusDeclined'))}</span>`;
  if (b.status === 'expired') return `<span class="badge">${esc(t('arena.statusExpired'))}</span>`;
  return '';
}

function resultOf(b, userId) {
  if (b.status !== 'finished') return null;
  if (b.winnerId === null) return 'draw';
  return b.winnerId === userId ? 'win' : 'lose';
}

function sideHtml(b, side, userId, { large = false } = {}) {
  const s = side === 'a' ? b.sideA : b.sideB;
  if (!s) {
    return `<div class="duel-side duel-empty"><div class="duel-ph">${esc(t('arena.waitingWork'))}</div></div>`;
  }
  const isMine = s.author?.id === userId;
  const pct = side === 'a' ? b.percentA : b.percentB;
  const votes = side === 'a' ? b.votesA : b.votesB;
  const voted = b.myVote === side;
  const win = b.status === 'finished' && b.winnerId === s.author.id;
  const canVote = b.canVote;

  return `<div class="duel-side ${voted ? 'voted' : ''} ${win ? 'won' : ''} ${canVote ? 'clickable' : ''}"
      ${canVote ? `data-action="vote" data-id="${b.id}" data-side="${side}" role="button" tabindex="0"` : ''}>
    <div class="duel-imgwrap">
      <img src="${esc(s.thumb || s.file)}" alt="${esc(s.title)}" loading="lazy">
      ${win ? `<span class="crown">${esc(t('arena.crown'))}</span>` : ''}
      ${isMine ? `<span class="mine-tag">${esc(t('arena.mine'))}</span>` : ''}
      ${voted ? `<span class="voted-tag">${esc(t('arena.voted'))}</span>` : ''}
    </div>
    <div class="duel-meta">
      <div class="duel-name">
        ${b.revealed ? `${avatarHtml(s.author)} <a href="#/u/${s.author.id}">${esc(s.author.displayName)}</a>` : `<span class="mystery">${esc(t('arena.mystery'))}</span>`}
      </div>
      <div class="duel-sub">${b.revealed ? `<a href="#/w/${s.id}">${esc(s.title)}</a>` : esc(s.title)}</div>
      ${b.revealed || b.status === 'finished'
        ? `<div class="duel-votes">${esc(t('arena.votes', { n: votes, p: pct }))}</div>`
        : `<div class="duel-votes">${esc(t('arena.votesHidden'))}</div>`}
    </div>
    ${canVote ? `<div class="duel-cta">${esc(t('arena.ctaVote'))}</div>` : ''}
    ${large && b.revealed ? `<div class="duel-bar"><i style="width:${pct}%"></i></div>` : ''}
  </div>`;
}

function battleCardHtml(b, userId) {
  const remain = b.endsAt ? b.endsAt - Date.now() : 0;
  return `<article class="battle-card" data-battle="${b.id}">
    <div class="battle-head">
      ${statusBadge(b)}
      ${b.lane === 'aigc' ? `<span class="ai-badge">${esc(t('card.badgeAi'))}</span>` : ''}
      ${b.theme ? `<span class="battle-theme">#${esc(b.theme)}</span>` : ''}
      <span class="grow"></span>
      <span class="battle-timer">${b.status === 'voting' ? fmtRemain(remain) : ''}</span>
      <span class="battle-count">${esc(t('arena.voteCount', { n: b.totalVotes }))}</span>
    </div>
    <div class="battle-duel">
      ${sideHtml(b, 'a', userId)}
      <div class="duel-vs"><span>VS</span></div>
      ${sideHtml(b, 'b', userId)}
    </div>
    <div class="battle-foot">
      <a class="btn btn-ghost btn-sm" href="#/arena/${b.id}">${esc(t('arena.viewDuel'))}</a>
      ${b.canAccept ? `<button class="btn btn-primary btn-sm" type="button" data-action="accept" data-id="${b.id}">${esc(t('arena.accept'))}</button>` : ''}
      ${b.canDecline ? `<button class="btn btn-sm btn-quiet" type="button" data-action="decline" data-id="${b.id}">${esc(t('arena.decline'))}</button>` : ''}
      ${b.isChallenger && b.status === 'pending' ? `<span class="page-sub" style="margin:0">${esc(t('arena.waitingOpponent'))}</span>` : ''}
    </div>
  </article>`;
}

/* ------------------------------------------------------------------ 擂台首页 */

const ARENA_TABS = [
  ['arena', 'arena.tabRunning'],
  ['mine', 'arena.tabMine'],
  ['history', 'arena.tabEnded'],
  ['ladder', 'arena.tabLadder'],
];

export async function renderArena(container, params) {
  const tab = ['arena', 'mine', 'history', 'ladder'].includes(params.get('tab')) ? params.get('tab') : 'arena';
  // 赛道：real（实拍）/ aigc（AI 生成）。两条赛道的对局流、段位、榜单各算各的。
  const lane = params.get('lane') === 'aigc' ? 'aigc' : 'real';
  const user = ctx.getUser();

  if (tab === 'ladder') return renderLadder(container, new URLSearchParams(`lane=${lane}`));

  const { items } = await api(`/api/battles?scope=${tab}&lane=${lane}`);
  const ladder = user ? await api(`/api/ladder?lane=${lane}`) : null;
  const me = ladder?.me;

  const hero = user
    ? `<div class="arena-hero">
        <div class="arena-me">
          ${avatarHtml(user, 52)}
          <div>
            <div class="arena-name">${esc(user.displayName)} ${tierBadge(me?.tier)}</div>
            <div class="arena-sub">${esc(t('arena.heroStats', { p: user.points, w: me?.wins ?? user.wins, l: me?.losses ?? user.losses, r: me?.rank ?? '-' }))}</div>
          </div>
        </div>
        <div class="arena-actions">
          <button class="btn btn-hot" type="button" data-action="challenge-new">${esc(t('arena.newChallenge'))}</button>
          <a class="btn btn-ghost" href="#/rewards">${esc(t('arena.rewardsLink'))}</a>
        </div>
      </div>`
    : `<div class="arena-hero">
        <div class="arena-me"><div><div class="arena-name">${esc(t('arena.heroTitle'))}</div>
        <div class="arena-sub">${esc(t('arena.heroSub'))}</div></div></div>
        <button class="btn btn-primary" type="button" data-action="login">${esc(t('common.login'))}</button>
      </div>`;

  container.innerHTML = `
    <div class="page-head">
      <div><h1 class="page-title">${esc(t('arena.title'))}</h1>
      <div class="page-sub">${esc(t('arena.sub'))}</div></div>
    </div>
    ${hero}
    <div class="mode-bar">
      <div class="seg">
        <button type="button" data-action="arena-lane" data-lane="real" data-tab="${tab}" class="${lane === 'real' ? 'active' : ''}">${esc(t('arena.laneReal'))}</button>
        <button type="button" data-action="arena-lane" data-lane="aigc" data-tab="${tab}" class="${lane === 'aigc' ? 'active' : ''}">${esc(t('arena.laneAigc'))}</button>
      </div>
      <span class="mode-hint">${esc(t(lane === 'aigc' ? 'arena.laneNoteAigc' : 'arena.laneNoteReal'))}</span>
    </div>
    <div class="tabrow">${ARENA_TABS.map(([k, l]) => `<button type="button" data-action="arena-tab" data-tab="${k}" data-lane="${lane}" class="${tab === k ? 'active' : ''}">${esc(t(l))}</button>`).join('')}</div>
    ${
      items.length
        ? `<div class="battle-list">${items.map((b) => battleCardHtml(b, user?.id || 0)).join('')}</div>`
        : `<div class="empty"><strong>${esc(t(tab === 'mine' ? 'arena.emptyMineTitle' : 'arena.emptyTitle'))}</strong>
            ${esc(t(tab === 'mine' ? 'arena.emptyMineSub' : 'arena.emptySub'))}
            ${user ? `<button class="btn btn-primary btn-sm" style="margin-top:14px" type="button" data-action="challenge-new">${esc(t('arena.newChallenge'))}</button>` : ''}
          </div>`
    }`;
}

/* ------------------------------------------------------------------ 单场对决 */

export async function renderBattle(container, id) {
  const { battle: b } = await api(`/api/battles/${id}`);
  const user = ctx.getUser();
  const uid = user?.id || 0;
  const result = resultOf(b, uid);
  const mine = b.myResult;

  const resultBanner = b.status === 'finished'
    ? `<div class="duel-result ${mine || 'spectator'}">
        <div class="duel-result-title">${esc(
          t(
            mine === 'win'
              ? 'arena.resultWin'
              : mine === 'lose'
                ? 'arena.resultLose'
                : mine === 'draw'
                  ? 'arena.resultDraw'
                  : 'arena.resultEnd',
          ),
        )}</div>
        <div class="duel-result-sub">${esc(t('arena.resultVotes', { n: b.totalVotes, a: b.percentA, b: b.percentB }))}</div>
      </div>`
    : '';

  const voteHint = b.status === 'voting'
    ? b.canVote
      ? `<div class="duel-hint">${esc(t('arena.hintVote'))}</div>`
      : b.myVote
        ? `<div class="duel-hint">${esc(t('arena.hintVoted'))}</div>`
        : b.isChallenger || b.isOpponent
          ? `<div class="duel-hint">${esc(t('arena.hintParticipant'))}</div>`
          : ''
    : '';

  container.innerHTML = `
    <a class="back-link" href="#/arena">${esc(t('arena.back'))}</a>
    <div class="duel-detail">
      <div class="duel-top">
        ${statusBadge(b)}
        ${b.theme ? `<span class="battle-theme">#${esc(b.theme)}</span>` : ''}
        <span class="grow"></span>
        <span class="battle-timer">${b.status === 'voting' ? fmtRemain(b.endsAt - Date.now()) : ''}</span>
        <span class="battle-count">${esc(t('arena.voteCount', { n: b.totalVotes }))}</span>
      </div>
      ${resultBanner}
      <div class="battle-duel large">
        ${sideHtml(b, 'a', uid, { large: true })}
        <div class="duel-vs"><span>VS</span></div>
        ${sideHtml(b, 'b', uid, { large: true })}
      </div>
      ${voteHint}

      ${
        b.status === 'finished'
          ? `<div class="duel-stats">
              <div class="duel-stat">
                <div class="k">${esc(t('arena.challenger'))}</div>
                <div class="v">${b.ratingADelta >= 0 ? '+' : ''}${esc(t('arena.ratingDelta', { n: b.ratingADelta }))}</div>
                <div class="s">${esc(t('arena.pointsPlus', { n: b.pointsA }))}</div>
              </div>
              <div class="duel-stat">
                <div class="k">${esc(t('arena.opponent'))}</div>
                <div class="v">${b.ratingBDelta >= 0 ? '+' : ''}${esc(t('arena.ratingDelta', { n: b.ratingBDelta }))}</div>
                <div class="s">${esc(t('arena.pointsPlus', { n: b.pointsB }))}</div>
              </div>
            </div>`
          : ''
      }
      ${
        b.status === 'finished' && (b.isChallenger || b.isOpponent)
          ? `<div class="duel-pending">
              <div>${esc(t('battle.rematchHint'))}</div>
              <button class="btn btn-primary" type="button" data-action="rematch" data-id="${b.id}">${esc(t('battle.rematch'))}</button>
            </div>`
          : ''
      }

      ${
        b.status === 'pending'
          ? `<div class="duel-pending">
              <div>${esc(t(b.isChallenger ? 'arena.pendingChallenger' : 'arena.pendingOpponent'))}</div>
              ${b.canAccept ? `<button class="btn btn-primary" type="button" data-action="accept" data-id="${b.id}">${esc(t('arena.chooseWork'))}</button>` : ''}
              ${b.canDecline ? `<button class="btn btn-ghost" type="button" data-action="decline" data-id="${b.id}">${esc(t('arena.decline'))}</button>` : ''}
            </div>`
          : ''
      }
      ${b.message ? `<div class="duel-message">“${esc(b.message)}”</div>` : ''}
    </div>`;
}

/* ------------------------------------------------------------------ 排行榜 */

export async function renderLadder(container, params = new URLSearchParams()) {
  const seasonParam = params.get('season');
  // AIGC 赛道有独立的榜（rating_ai）。赛季快照只记实拍成绩，所以 AIGC 榜不接赛季。
  const lane = params.get('lane') === 'aigc' ? 'aigc' : 'real';
  const query = new URLSearchParams();
  if (seasonParam) query.set('season', seasonParam);
  if (lane === 'aigc') query.set('lane', lane);
  const { items, me, season, seasons } = await api(`/api/ladder${query.toString() ? `?${query}` : ''}`);
  const user = ctx.getUser();
  const isCurrent = !seasonParam;
  const seasonLine = isCurrent
    ? esc(t('season.remain', { days: season?.days ?? '-' }))
    : esc(t('season.history'));
  container.innerHTML = `
    <div class="page-head">
      <div><h1 class="page-title">${esc(t('ladder.title'))}</h1><div class="page-sub">${esc(t('ladder.sub'))}</div></div>
      ${user ? `<a class="btn btn-ghost" href="#/arena">${esc(t('ladder.back'))}</a>` : ''}
    </div>
    ${
      season
        ? `<div class="hint-banner" style="margin:0 0 14px">
             <b>${esc(season.name || t('season.current'))}</b> · ${seasonLine}
             ${isCurrent ? ` · ${esc(t('season.length', { days: season.lengthDays }))}` : ''}
           </div>`
        : ''
    }
    ${
      seasons?.length && lane === 'real'
        ? `<div class="tabrow" style="margin:0 0 14px">
             <a href="#/ladder" class="${isCurrent ? 'active' : ''}">${esc(t('season.currentBadge'))}</a>
             ${seasons
               .map((s) => `<a href="#/ladder?season=${s.id}" class="${String(s.id) === String(seasonParam) ? 'active' : ''}">${esc(s.name)}</a>`)
               .join('')}
           </div>`
        : ''
    }
    <div class="tabrow">
      ${ARENA_TABS.map(([k, l]) => `<button type="button" data-action="arena-tab" data-tab="${k}" data-lane="${lane}" class="${k === 'ladder' ? 'active' : ''}">${esc(t(l))}</button>`).join('')}
    </div>
    <div class="mode-bar">
      <div class="seg">
        <button type="button" data-action="arena-lane" data-lane="real" data-tab="ladder" class="${lane === 'real' ? 'active' : ''}">${esc(t('arena.laneReal'))}</button>
        <button type="button" data-action="arena-lane" data-lane="aigc" data-tab="ladder" class="${lane === 'aigc' ? 'active' : ''}">${esc(t('arena.laneAigc'))}</button>
      </div>
      <span class="mode-hint">${esc(t(lane === 'aigc' ? 'arena.laneNoteAigc' : 'arena.laneNoteReal'))}</span>
    </div>
    ${me ? `<div class="ladder-me">${esc(t('ladder.meLabel'))} ${tierBadge(me.tier)} ${esc(t('ladder.meRest', { rating: me.rating ?? me.user.rating, rank: me.rank ?? '-', points: me.user.points }))}</div>` : ''}    ${
      items.length
        ? `<div class="tbl-wrap"><table class="tbl ladder-table">
            <thead><tr><th>#</th><th>${esc(t('ladder.thPhotographer'))}</th><th>${esc(t('ladder.thTier'))}</th><th>${esc(t('ladder.thRating'))}</th><th>${esc(t('ladder.thRecord'))}</th><th>${esc(t('ladder.thPoints'))}</th></tr></thead>
            <tbody>${items
              .map(
                (u, i) => `<tr class="${user && user.id === u.id ? 'me' : ''}">
                  <td class="rank-no">${u.rank ?? i + 1}</td>
                  <td><div class="ladder-user">${avatarHtml(u)}<a href="#/u/${u.id}">${esc(u.displayName)}</a></div></td>
                  <td>${tierBadge(u.tier)}</td>
                  <td><b>${u.rating}</b></td>
                  <td>${esc(t('ladder.record', { w: u.wins, l: u.losses }))}</td>
                  <td>${u.points ?? ''}</td>
                </tr>`,
              )
              .join('')}</tbody></table></div>`
        : `<div class="empty"><strong>${esc(t('ladder.empty'))}</strong>${esc(t('ladder.emptySub'))}</div>`
    }`;
}

/* ------------------------------------------------------------------ 积分商城 */

const REDEEM_LABEL = { pending: 'status.pendingShip', shipped: 'status.shipped', cancelled: 'status.cancelled' };

export async function renderRewards(container) {
  const user = ctx.getUser();
  const data = await api('/api/rewards');
  const points = data.points ?? 0;

  container.innerHTML = `
    <div class="page-head">
      <div><h1 class="page-title">${esc(t('rewards.title'))}</h1>
      <div class="page-sub">${esc(t('rewards.sub'))}</div></div>
      <div class="points-pill">${esc(t('rewards.myPoints'))} <b>${points}</b></div>
    </div>

    ${data.items.length
      ? `<div class="reward-grid">${data.items
          .map((r) => {
            const label =
              r.stock <= 0
                ? t('rewards.soldOut')
                : points >= r.cost
                  ? t('rewards.redeem')
                  : t('rewards.shortBy', { n: r.cost - points });
            return `<div class="reward-card ${r.stock <= 0 ? 'soldout' : ''}">
              <div class="reward-img">${r.image ? `<img src="${esc(r.image)}" alt="">` : `<span class="reward-ph">${esc(t('rewards.brand'))}</span>`}</div>
              <div class="reward-body">
                <div class="reward-title">${esc(r.title)}</div>
                <div class="reward-desc">${esc(r.description || '')}</div>
                <div class="reward-foot">
                  <span class="reward-cost">${r.cost} <small>${esc(t('rewards.pointsUnit'))}</small></span>
                  <span class="reward-stock">${r.stock > 0 ? esc(t('rewards.stockLeft', { n: r.stock })) : esc(t('rewards.soldOut'))}</span>
                </div>
                <button class="btn ${r.stock > 0 && points >= r.cost ? 'btn-primary' : 'btn-ghost'} btn-sm" style="width:100%"
                  type="button" data-action="redeem" data-id="${r.id}" data-title="${esc(r.title)}" data-cost="${r.cost}"
                  ${r.stock <= 0 || points < r.cost ? 'disabled' : ''}>${esc(label)}</button>
              </div>
            </div>`;
          })
          .join('')}</div>`
      : `<div class="empty"><strong>${esc(t('rewards.empty'))}</strong>${esc(t('rewards.emptySub'))}</div>`}

    <div class="comments" style="margin-top:44px">
      <div class="comments-head"><h3>${esc(t('rewards.myRedemptions'))}</h3><span>${esc(t('rewards.redemptionsCount', { n: data.redemptions.length }))}</span></div>
      ${data.redemptions.length
        ? data.redemptions
            .map(
              (r) => `<div class="redeem-row">
                <span class="strong">${esc(r.title)}</span>
                <span class="badge">${esc(t(REDEEM_LABEL[r.status] || 'common.empty'))}</span>
                <span class="grow"></span>
                <span class="page-sub" style="margin:0">${esc(t('rewards.pointsLine', { n: r.cost, time: fmtTime(r.createdAt) }))}</span>
              </div>`,
            )
            .join('')
        : `<div class="comment-empty">${esc(t('rewards.noRedemptions'))}</div>`}
    </div>`;
}

/* ------------------------------------------------------------------ 发起挑战 */

async function openChallenge(presetWorkId = 0) {
  const user = ctx.getUser();
  if (!user) return ctx.login?.();
  // 两个赛道的对手名单都取好：选手一换，段位显示就跟着换赛道
  const [{ items: works }, { items: realUsers }, { items: aiUsers }] = await Promise.all([
    api('/api/me/works'),
    api('/api/users?limit=20'),
    api('/api/users?limit=20&lane=aigc'),
  ]);
  if (!works.length) {
    toast(t('rewards.needWork'), 'err');
    return;
  }
  const state = { workId: presetWorkId || works[0].id, opponentId: 0, q: '' };
  const laneOf = (workId) => (works.find((w) => w.id === workId)?.lane || 'real');

  const render = (root) => {
    const lane = laneOf(state.workId);
    const users = lane === 'aigc' ? aiUsers : realUsers;
    root.querySelector('#pickWorks').innerHTML = works
      .map(
        (w) => `<button type="button" class="pick-thumb ${state.workId === w.id ? 'on' : ''}" data-work="${w.id}">
          <img src="${esc(w.thumb)}" alt=""><span>${esc(w.title)}</span>${
            w.lane === 'aigc' ? `<span class="ai-badge">${esc(t('card.badgeAi'))}</span>` : ''
          }</button>`,
      )
      .join('');
    root.querySelector('#laneNote').textContent = t(lane === 'aigc' ? 'arena.laneNoteAigc' : 'arena.laneNoteReal');
    root.querySelector('#pickUsers').innerHTML = users.length
      ? users
          .map(
            (u) => `<button type="button" class="pick-user ${state.opponentId === u.id ? 'on' : ''}" data-user="${u.id}">
              ${avatarHtml(u)}<span class="pick-user-name">${esc(u.displayName)}</span>
              ${tierBadge(u.tier, { small: true })}
              <span class="pick-user-sub">${esc(t('rewards.userSub', { r: u.rating, w: u.workCount }))}</span>
            </button>`,
          )
          .join('')
      : `<div class="page-sub">${esc(t('rewards.noUserFound'))}</div>`;
  };

  openModal({
    title: t('rewards.challengeTitle'),
    wide: true,
    body: `
      <div class="challenge">
        <div class="lane-banner" id="laneNote" style="margin:0 0 14px"></div>
        <div class="field"><label>${esc(t('rewards.yourWork'))}</label><div class="pick-grid" id="pickWorks"></div></div>
        <div class="field"><label>${esc(t('rewards.challengeWho'))}</label>
          <input class="input" id="oppSearch" placeholder="${esc(t('rewards.searchPlaceholder'))}">
          <div class="pick-list" id="pickUsers"></div>
        </div>
        <div class="field"><label>${esc(t('rewards.messageLabel'))}</label>
          <input class="input" id="battleMsg" maxlength="60" placeholder="${esc(t('rewards.messagePlaceholder'))}">
        </div>
        <div class="form-actions" style="justify-content:flex-end">
          <button type="button" class="btn btn-ghost" data-close="1">${esc(t('common.cancel'))}</button>
          <button class="btn btn-primary" type="button" id="sendChallenge">${esc(t('rewards.sendChallenge'))}</button>
        </div>
      </div>`,
    onMount(root) {
      render(root);
      root.querySelector('#pickWorks').addEventListener('click', (e) => {
        const btn = e.target.closest('[data-work]');
        if (!btn) return;
        state.workId = Number(btn.dataset.work);
        render(root);
      });
      root.querySelector('#pickUsers').addEventListener('click', (e) => {
        const btn = e.target.closest('[data-user]');
        if (!btn) return;
        state.opponentId = Number(btn.dataset.user);
        render(root);
      });
      const search = root.querySelector('#oppSearch');
      let timer = null;
      search.addEventListener('input', () => {
        clearTimeout(timer);
        timer = setTimeout(async () => {
          const { items } = await api(`/api/users?limit=20&q=${encodeURIComponent(search.value.trim())}`);
          users.splice(0, users.length, ...items);
          render(root);
        }, 260);
      });
      root.querySelector('#sendChallenge').addEventListener('click', async () => {
        if (!state.opponentId) return toast(t('rewards.pickOpponent'), 'err');
        const btn = root.querySelector('#sendChallenge');
        btn.disabled = true;
        try {
          const res = await api('/api/battles', {
            method: 'POST',
            body: {
              opponentId: state.opponentId,
              workId: state.workId,
              message: root.querySelector('#battleMsg').value.trim(),
            },
          });
          closeModal();
          toast(res.message, 'ok');
          location.hash = `#/arena/${res.battle.id}`;
        } catch (err) {
          toast(err.message, 'err');
          btn.disabled = false;
        }
      });
    },
  });
}

/* ------------------------------------------------------------------ 复赛 */

/**
 * 发起复赛：对手自动取原局的另一方，只需挑一张自己的作品。
 * 规则提示一并给出 —— 7 天内的复赛不涨段位分、积分减半，避免用户觉得被坑。
 */
async function openRematch(battleId) {
  const user = ctx.getUser();
  if (!user) return ctx.login?.();
  const { items: works } = await api('/api/me/works');
  if (!works.length) {
    toast(t('rewards.needWork'), 'err');
    return;
  }
  const state = { workId: works[0].id };

  openModal({
    title: t('battle.rematch'),
    body: `
      <div class="challenge">
        <div class="hint-banner" style="margin:0 0 14px">${esc(t('battle.rematchHint'))}</div>
        <div class="field"><label>${esc(t('rewards.yourWork'))}</label><div class="pick-grid" id="pickWorks"></div></div>
        <div class="form-actions" style="justify-content:flex-end">
          <button type="button" class="btn btn-ghost" data-close="1">${esc(t('common.cancel'))}</button>
          <button class="btn btn-primary" type="button" id="sendRematch">${esc(t('battle.rematch'))}</button>
        </div>
      </div>`,
    onMount(root) {
      const draw = () => {
        root.querySelector('#pickWorks').innerHTML = works
          .map(
            (w) => `<button type="button" class="pick-thumb ${state.workId === w.id ? 'on' : ''}" data-work="${w.id}">
              <img src="${esc(w.thumb)}" alt=""><span>${esc(w.title)}</span></button>`,
          )
          .join('');
      };
      draw();
      root.querySelector('#pickWorks').addEventListener('click', (e) => {
        const btn = e.target.closest('[data-work]');
        if (!btn) return;
        state.workId = Number(btn.dataset.work);
        draw();
      });
      root.querySelector('#sendRematch').addEventListener('click', async () => {
        const btn = root.querySelector('#sendRematch');
        btn.disabled = true;
        try {
          const res = await api(`/api/battles/${battleId}/rematch`, {
            method: 'POST',
            body: { workId: state.workId },
          });
          closeModal();
          toast(res.message || t('battle.rematch'), 'ok');
          location.hash = `#/arena/${res.id}`;
        } catch (err) {
          toast(err.message, 'err');
          btn.disabled = false;
        }
      });
    },
  });
}

/* ------------------------------------------------------------------ 应战 */

async function openAccept(battleId) {
  // 赛道在发起时就钉死了：只列同赛道的作品可选，
  // 否则用户会挑到一件根本不能应战的作品，白跑一趟。
  const [{ battle: b }, { items: allWorks }] = await Promise.all([
    api(`/api/battles/${battleId}`),
    api('/api/me/works'),
  ]);
  const lane = b.lane || 'real';
  const items = allWorks.filter((w) => (w.lane || 'real') === lane);
  if (!items.length) {
    toast(
      lane === 'aigc' ? t('arena.needAiWork') : t('rewards.needWorkToAccept'),
      'err',
    );
    return;
  }
  let picked = items[0].id;
  openModal({
    title: t('rewards.acceptTitle'),
    wide: true,
    body: `<div class="lane-banner" style="margin:0 0 14px">${esc(
      t(lane === 'aigc' ? 'arena.laneNoteAigc' : 'arena.laneNoteReal'),
    )}</div>
      <div class="field"><label>${esc(t('rewards.whichOne'))}</label>
      <div class="pick-grid" id="pickWorks">
        ${items
          .map(
            (w, i) => `<button type="button" class="pick-thumb ${i === 0 ? 'on' : ''}" data-work="${w.id}">
            <img src="${esc(w.thumb)}" alt=""><span>${esc(w.title)}</span></button>`,
          )
          .join('')}
      </div></div>
      <div class="form-actions" style="justify-content:flex-end">
        <button type="button" class="btn btn-ghost" data-close="1">${esc(t('common.cancel'))}</button>
        <button class="btn btn-primary" type="button" id="acceptBtn">${esc(t('arena.accept'))}</button>
      </div>`,
    onMount(root) {
      root.querySelector('#pickWorks').addEventListener('click', (e) => {
        const btn = e.target.closest('[data-work]');
        if (!btn) return;
        picked = Number(btn.dataset.work);
        root.querySelectorAll('.pick-thumb').forEach((el) => el.classList.toggle('on', el === btn));
      });
      root.querySelector('#acceptBtn').addEventListener('click', async () => {
        try {
          const res = await api(`/api/battles/${battleId}/accept`, { method: 'POST', body: { workId: picked } });
          closeModal();
          toast(res.message, 'ok');
          ctx.refresh();
        } catch (err) {
          toast(err.message, 'err');
        }
      });
    },
  });
}

/* ------------------------------------------------------------------ 兑换 */

async function openRedeem(rewardId, title, cost) {
  const user = ctx.getUser();
  if (!user) return ctx.login?.();
  const contact = await promptDialog({
    title: t('rewards.redeemTitle', { title }),
    label: t('rewards.redeemLabel', { cost, points: user.points }),
    placeholder: t('rewards.redeemPlaceholder'),
    confirmText: t('rewards.redeemConfirm'),
  });
  if (!contact) return;
  try {
    const res = await api(`/api/rewards/${rewardId}/redeem`, { method: 'POST', body: { contact } });
    toast(t('rewards.redeemDone', { msg: res.message, n: res.pointsLeft }), 'ok');
    ctx.refresh();
  } catch (err) {
    toast(err.message, 'err');
  }
}

export async function openPointsHistory() {
  const { points, items } = await api('/api/me/points');
  openModal({
    title: t('rewards.myPointsTitle'),
    body: `
      <div class="points-big">${points}<small>${esc(t('rewards.pointsUnit'))}</small></div>
      <div class="log-list">
        ${items.length
          ? items
              .map(
                (p) => `<div class="log-row">
                  <span class="t">${fmtTime(p.created_at)}</span>
                  <span class="badge ${p.delta > 0 ? 'badge-ok' : 'badge-danger'}">${p.delta > 0 ? '+' : ''}${p.delta}</span>
                  <span class="x">${esc(p.reason)}</span>
                </div>`,
              )
              .join('')
          : `<div class="page-sub">${esc(t('rewards.noPointsHistory'))}</div>`}
      </div>`,
  });
}

/* ------------------------------------------------------------------ 动作 */

export const arenaActions = {
  'arena-tab': (el) => {
    // 切标签要带着当前赛道 —— 两条赛道的对局流与榜单各看各的
    const lane = el.dataset.lane || 'real';
    location.hash = el.dataset.tab === 'ladder' ? `#/ladder?lane=${lane}` : `#/arena?tab=${el.dataset.tab}&lane=${lane}`;
  },

  'arena-lane': (el) => {
    const lane = el.dataset.lane === 'aigc' ? 'aigc' : 'real';
    const tab = el.dataset.tab || 'arena';
    location.hash = tab === 'ladder' ? `#/ladder?lane=${lane}` : `#/arena?tab=${tab}&lane=${lane}`;
  },

  'challenge-new': () => openChallenge(0),

  'challenge-work': (el) => openChallenge(Number(el.dataset.id)),

  accept: (el) => openAccept(Number(el.dataset.id)),

  rematch: (el) => openRematch(Number(el.dataset.id)),

  decline: async (el) => {
    const ok = await confirmDialog({
      title: t('arena.declineTitle'),
      message: t('arena.declineMessage'),
      confirmText: t('arena.decline'),
      danger: true,
    });
    if (!ok) return;
    await api(`/api/battles/${el.dataset.id}/decline`, { method: 'POST', body: {} });
    toast(t('arena.declined'));
    ctx.refresh();
  },

  vote: async (el) => {
    const id = el.dataset.id;
    const side = el.dataset.side;
    el.classList.add('voting');
    try {
      await api(`/api/battles/${id}/vote`, { method: 'POST', body: { side } });
      toast(t('arena.voted'), 'ok');
      ctx.refresh();
    } catch (err) {
      el.classList.remove('voting');
      toast(err.message, 'err');
    }
  },

  redeem: (el) => openRedeem(Number(el.dataset.id), el.dataset.title, Number(el.dataset.cost)),

  'points-history': () => openPointsHistory(),

  'arena-rules': () => {
    openModal({
      title: t('arena.rulesTitle'),
      body: `<div class="prose">${t('arena.rules')}</div>`,
    });
  },
};
