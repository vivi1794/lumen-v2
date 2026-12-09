/**
 * 发布作品视图。
 * 从 app.js 的 viewUpload 逐字搬迁，模块级依赖改由 ctx 注入。
 */
import { $, esc } from '../ui.js';
import { t } from '../i18n.js';

export async function render(container, params, ctx) {
  const { state, loginGate, uploadPreviewHtml, tagsHtml, formatBytes, pickFile, bindTagInput, attachMentionPicker } = ctx;
  const app = container;

  if (!state.user) {
    app.innerHTML = `<div class="page-head"><div><h1 class="page-title">${esc(t('upload.title'))}</h1><div class="page-sub">${esc(t('upload.sub'))}</div></div></div>${loginGate(t('upload.loginFirst'))}`;
    return;
  }
  const u = state.upload;
  const isVideo = u.mediaType === 'video';
  app.innerHTML = `
    <div class="page-head">
      <div><h1 class="page-title">${esc(t('upload.title'))}</h1><div class="page-sub">${esc(t('upload.subFull'))}</div></div>
    </div>
    <div class="upload-wrap">
      <div>
        <div class="field">
          <label>${esc(t('upload.mediaLabel'))}</label>
          <div class="seg" id="mediaSeg">
            <button type="button" class="${isVideo ? '' : 'active'}" data-action="upload-media" data-media="photo">${esc(t('upload.mediaPhoto'))}</button>
            <button type="button" class="${isVideo ? 'active' : ''}" data-action="upload-media" data-media="video">${esc(t('upload.mediaVideo'))}</button>
          </div>
          <span class="tip" id="mediaHint">${esc(isVideo ? t('upload.videoHint') : t('upload.dropHint'))}</span>
        </div>
        <div class="dropzone ${isVideo ? (u.video ? 'has-file' : '') : (u.full ? 'has-file' : '')}" id="dropzone" role="button" tabindex="0">
          <input type="file" accept="${isVideo ? 'video/*' : 'image/*'}" id="fileInput" hidden>
          ${uploadPreviewHtml()}
        </div>
        <div class="upload-meta" id="uploadMeta">
          ${isVideo
            ? u.video
              ? `<span>${u.width} × ${u.height}</span><span>${esc(fmtDurationLocal(u.duration))}</span><span>${formatBytes(u.video.size)}</span><span>${esc(u.fileName)}</span>`
              : ''
            : u.full
              ? `<span>${u.width} × ${u.height}</span><span>${formatBytes(u.full.size)}</span><span>${esc(u.fileName)}</span>`
              : ''}
        </div>
      </div>

      <form data-form="publish" id="publishForm">
        <div class="field">
          <label>${esc(t('upload.kind'))}</label>
          <div class="seg" id="kindSeg">
            <button type="button" class="${state.upload.kind === 'practice' ? '' : 'active'}" data-action="upload-kind" data-kind="showcase">${esc(t('upload.kindShowcase'))}</button>
            <button type="button" class="${state.upload.kind === 'practice' ? 'active' : ''}" data-action="upload-kind" data-kind="practice">${esc(t('upload.kindPractice'))}</button>
          </div>
          <span class="tip" id="kindTip">${esc(
            t(state.upload.kind === 'practice' ? 'upload.kindTipPractice' : 'upload.kindTipShowcase'),
          )}</span>
        </div>
        <div class="field">
          <label>${esc(t('upload.titleLabel'))}</label>
          <input class="input" name="title" maxlength="60" placeholder="${esc(
            t(state.upload.kind === 'practice' ? 'upload.titlePlaceholderPractice' : 'upload.titlePlaceholder'),
          )}" required>
        </div>
        <div class="field">
          <label>${esc(t('upload.descLabel'))}</label>
          <textarea class="textarea" name="description" maxlength="900" rows="5" placeholder="${esc(t('upload.descPlaceholder'))}"></textarea>
        </div>
        <div class="field">
          <label>${esc(t('upload.tagsLabel'))}</label>
          <div class="tag-box" id="tagBox">
            ${tagsHtml()}
            <input id="tagInput" maxlength="14" placeholder="${state.upload.tags.length ? '' : esc(t('upload.tagsPlaceholder'))}">
          </div>
        </div>
        <div class="field">
          <label>${esc(t('upload.aiLabel'))}</label>
          <label class="check-row">
            <input type="checkbox" id="aiToggle" name="isAi" ${u.isAi ? 'checked' : ''}>
            <span>${esc(t('upload.aiCheck'))}</span>
          </label>
          <span class="hint-banner" id="aiWarn" ${u.isAi ? '' : 'hidden'}>${esc(t('upload.aiWarn'))}</span>
          <div id="aiFields" ${u.isAi ? '' : 'hidden'} style="margin-top:12px">
            <div class="field">
              <label>${esc(t('upload.aiToolLabel'))}</label>
              <input class="input" name="aiTool" maxlength="60" value="${esc(u.aiTool || '')}" placeholder="${esc(t('upload.aiToolPlaceholder'))}" ${u.isAi ? 'required' : ''}>
            </div>
            <div class="field">
              <label>${esc(t('upload.aiNoteLabel'))}</label>
              <textarea class="textarea" name="aiNote" maxlength="400" rows="3" placeholder="${esc(t('upload.aiNotePlaceholder'))}" ${u.isAi ? 'required' : ''}>${esc(u.aiNote || '')}</textarea>
            </div>
          </div>
        </div>
        <div class="field" id="exifWrap" ${isVideo ? 'hidden' : ''}>
          <label>${esc(t('upload.exifLabel'))}</label>
          <div class="exif-grid">
            <input class="input" name="camera" maxlength="40" placeholder="${esc(t('upload.exifCamera'))}">
            <input class="input" name="lens" maxlength="40" placeholder="${esc(t('upload.exifLens'))}">
            <input class="input" name="aperture" maxlength="20" placeholder="${esc(t('upload.exifAperture'))}">
            <input class="input" name="shutter" maxlength="20" placeholder="${esc(t('upload.exifShutter'))}">
            <input class="input" name="iso" maxlength="12" placeholder="${esc(t('upload.exifIso'))}">
          </div>
          ${isVideo ? `<span class="tip">${esc(t('upload.exifVideoHint'))}</span>` : ''}
        </div>
        <div class="field">
          <label>${esc(t('upload.dlLabel'))}</label>
          <div class="seg" id="dlSeg">
            <button type="button" class="${state.upload.downloadPolicy === 'none' ? 'active' : ''}" data-action="upload-dl" data-policy="none">${esc(t('dl.policyNone'))}</button>
            <button type="button" class="${state.upload.downloadPolicy === 'free' ? 'active' : ''}" data-action="upload-dl" data-policy="free">${esc(t('dl.policyFree'))}</button>
            <button type="button" class="${state.upload.downloadPolicy === 'points' ? 'active' : ''}" data-action="upload-dl" data-policy="points">${esc(t('dl.policyPoints'))}</button>
          </div>
          <span id="dlPointsWrap" ${state.upload.downloadPolicy === 'points' ? '' : 'hidden'} style="margin-top:10px">
            <input class="input" type="number" name="downloadPoints" min="1" max="100000" value="${state.upload.downloadPoints}" style="max-width:180px">
            <span class="tip" style="margin-left:8px">${esc(t('dl.pointsUnit'))}</span>
          </span>
          <span class="tip" id="dlTip" style="margin-top:6px">${esc(
            t(state.upload.downloadPolicy === 'points' ? 'dl.tipPoints' : state.upload.downloadPolicy === 'free' ? 'dl.tipFree' : 'dl.tipNone'),
          )}</span>
        </div>
        <div class="hint-banner">${esc(t('upload.hint'))}</div>
        <div class="form-actions">
          <button class="btn btn-hot" type="submit" id="publishBtn">${esc(t('upload.submit'))}</button>
          <span class="page-sub" style="margin:0">${esc(t('upload.agree'))}</span>
        </div>
      </form>
    </div>`;

  const dz = $('#dropzone');
  const input = $('#fileInput');
  dz.addEventListener('click', () => input.click());
  dz.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') input.click();
  });
  input.addEventListener('change', () => input.files[0] && pickFile(input.files[0]));
  ['dragenter', 'dragover'].forEach((ev) => dz.addEventListener(ev, (e) => { e.preventDefault(); dz.classList.add('dragover'); }));
  ['dragleave', 'drop'].forEach((ev) => dz.addEventListener(ev, (e) => { e.preventDefault(); dz.classList.remove('dragover'); }));
  dz.addEventListener('drop', (e) => {
    const f = e.dataTransfer?.files?.[0];
    if (f) pickFile(f);
  });

  bindTagInput();
  // AI 声明的勾选走 change 事件，不走 data-action：
  // 事件委托里那个 e.preventDefault() 会把复选框的勾选状态回滚掉。
  $('#aiToggle')?.addEventListener('change', (e) => {
    const on = e.target.checked;
    state.upload.isAi = on;
    const wrap = $('#aiFields');
    if (wrap) wrap.hidden = !on;
    const warn = $('#aiWarn');
    if (warn) warn.hidden = !on;
  });
  // AI 声明的输入内容存进草稿：切页回来不丢
  app.querySelector('input[name=aiTool]')?.addEventListener('input', (e) => {
    state.upload.aiTool = e.target.value;
  });
  app.querySelector('textarea[name=aiNote]')?.addEventListener('input', (e) => {
    state.upload.aiNote = e.target.value;
  });
  // 作品说明里也能 @ 人
  attachMentionPicker(app.querySelector('textarea[name="description"]'));
}

/** 本地时长格式化（避免为一个角标再引入一层依赖） */
function fmtDurationLocal(sec) {
  const s = Math.max(0, Math.round(Number(sec) || 0));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}
