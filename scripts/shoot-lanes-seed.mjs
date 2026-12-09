/**
 * 给 shoot.mjs 用的浏览器内脚本：造视频与 AIGC 样例。
 * 以字符串形式注入页面执行 —— 不含 ${} 序列，避免被模板字符串吃掉。
 *
 * 幂等：样例已存在就复用，缺哪样补哪样。
 */
export const LANE_SEED = `(async () => {
  const login = (u) => fetch('/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: u, password: 'guangyu2026' }) }).then((r) => r.status);
  const post = (p, body) => fetch(p, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }).then((r) => r.json());
  const get = (p) => fetch(p).then((r) => r.json());

  const upload = async (slots, blobs) => {
    const t = await post('/api/uploads/tickets', { kind: 'showcase', slots });
    for (const target of t.targets) {
      const blob = blobs[target.slot];
      await fetch(target.url, { method: target.method, headers: target.headers, body: blob });
    }
    return t.ticketId;
  };

  // —— 一段真能播的 webm：用 MediaRecorder 录 canvas ——
  const makeVideo = async () => {
    const canvas = document.createElement('canvas');
    canvas.width = 640;
    canvas.height = 360;
    const ctx = canvas.getContext('2d');
    let frame = 0;
    const draw = () => {
      const g = ctx.createLinearGradient(0, 0, 640, 360);
      g.addColorStop(0, '#1b2637');
      g.addColorStop(1, '#7a5c3e');
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, 640, 360);
      ctx.fillStyle = '#e8e2d4';
      ctx.beginPath();
      ctx.arc(90 + frame * 9, 140, 40, 0, Math.PI * 2);
      ctx.fill();
      ctx.font = '26px sans-serif';
      ctx.fillText('光屿 · 视频样例', 40, 320);
      frame += 1;
    };
    draw();
    const stream = canvas.captureStream(25);
    const rec = new MediaRecorder(stream, { mimeType: 'video/webm' });
    const chunks = [];
    rec.ondataavailable = (e) => { if (e.data && e.data.size) chunks.push(e.data); };
    const stopped = new Promise((r) => { rec.onstop = r; });
    rec.start();
    const timer = setInterval(draw, 40);
    await new Promise((r) => setTimeout(r, 1400));
    clearInterval(timer);
    rec.stop();
    await stopped;
    const videoBlob = new Blob(chunks, { type: 'video/webm' });
    const posterBlob = await new Promise((r) => canvas.toBlob(r, 'image/jpeg', 0.85));
    const ticketId = await upload(
      [
        { slot: 'video', bytes: videoBlob.size, contentType: 'video/webm' },
        { slot: 'poster', bytes: posterBlob.size, contentType: 'image/jpeg' },
      ],
      { video: videoBlob, poster: posterBlob },
    );
    const p = await post('/api/works', {
      title: '傍晚的海',
      description: '一段样例视频，用来验证播放器与进度条。',
      tags: ['视频', '样例'],
      uploadId: ticketId,
      mediaType: 'video',
      duration: 1,
      width: 640,
      height: 360,
      downloadPolicy: 'none',
      kind: 'showcase',
    });
    return (p.work || {}).id || 0;
  };

  // —— AIGC 作品 ——
  const paint = async (seed) => {
    const c = document.createElement('canvas');
    c.width = 800;
    c.height = 1000;
    const x = c.getContext('2d');
    const grd = x.createLinearGradient(0, 0, 0, 1000);
    grd.addColorStop(0, '#2b3a55');
    grd.addColorStop(1, '#b08457');
    x.fillStyle = grd;
    x.fillRect(0, 0, 800, 1000);
    x.strokeStyle = '#f0e8d8';
    x.lineWidth = 3;
    for (let i = 0; i < 9; i++) {
      x.beginPath();
      x.moveTo(0, i * 110 + 30);
      x.bezierCurveTo(240, i * 110 - 40 + seed, 520, i * 110 + 90 - seed, 800, i * 110 + 20);
      x.stroke();
    }
    return new Promise((r) => c.toBlob(r, 'image/jpeg', 0.85));
  };

  const makeAi = async (title, note, seed) => {
    const blob = await paint(seed);
    const ticketId = await upload([{ slot: 'full', bytes: blob.size, contentType: 'image/jpeg' }], { full: blob });
    const p = await post('/api/works', {
      title,
      description: 'AI 生成的山脊轮廓。',
      tags: ['AIGC'],
      uploadId: ticketId,
      isAi: true,
      aiTool: 'Stable Diffusion XL',
      aiNote: note,
      downloadPolicy: 'none',
      kind: 'showcase',
      width: 800,
      height: 1000,
    });
    return (p.work || {}).id || 0;
  };

  const mineOf = async (username) => {
    await login(username);
    const me = await get('/api/me');
    const list = await get('/api/me/works');
    const ai = (list.items || []).find((w) => w.isAi === 1);
    return { id: me.user ? me.user.id : 0, aiWorkId: ai ? ai.id : 0 };
  };

  // 视频作品（全局一件就够）
  const vids = await get('/api/works?media=video&limit=1');
  let videoId = (vids.items || [])[0] ? vids.items[0].id : 0;
  if (!videoId) {
    await login('lin');
    videoId = await makeVideo();
  }

  // AI 作品：lin 一件、zhou 一件
  const lin = await mineOf('lin');
  const zhou = await mineOf('zhou');
  let aiLin = lin.aiWorkId;
  let aiZhou = zhou.aiWorkId;
  if (!aiLin) {
    await login('lin');
    aiLin = await makeAi('山脊的雾', '文生图（山脊 / 雾 / 冷调），再在 Photoshop 里调了明暗。', 0);
  }
  if (!aiZhou) {
    await login('zhou');
    aiZhou = await makeAi('另一道山脊', '文生图（山脊 / 晨光），只调了色阶。', 40);
  }

  // —— AI 对 AI 打一场，让 AIGC 榜有内容 ——
  await login('lin');
  const battle = await post('/api/battles', { opponentId: zhou.id, workId: aiLin });
  const battleId = (battle.battle || {}).id || 0;
  let voted = 0;
  if (battleId) {
    await login('zhou');
    await post('/api/battles/' + battleId + '/accept', { workId: aiZhou });
    for (const voter of ['chen', 'miya']) {
      await login(voter);
      const r = await post('/api/battles/' + battleId + '/vote', { side: 'a' });
      if (r.votesA !== undefined) voted += 1;
    }
  }
  await login('lin');
  return { videoId, aiId: aiLin, battleId, voted };
})()`;
