import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { DATA_DIR, UPLOAD_DIR, bookmarks, comments, db, events, likes, modlogs, reports, users, works } from '../lib/db.js';
import { acceptBattle, createBattle, finishBattle, voteBattle } from '../lib/arena.js';
import { hashPassword } from '../lib/auth.js';
import { DEFAULT_LEXICON } from '../lib/moderation.js';

const SEED_DIR = path.join(DATA_DIR, 'seed-img');
const PASSWORD = 'guangyu2026';
const HOUR = 3600_000;
const DAY = 24 * HOUR;

/** 被 import 调用（如 reseed）时静音，避免污染调用方的输出 */
let quiet = false;
function log(...args) {
  if (!quiet) console.log(...args);
}

const dayStart = new Date();
dayStart.setHours(0, 0, 0, 0);
/** 相对「今天零点」的第 N 天 hh:mm */
const at = (days, h, m = 0) => dayStart.getTime() + days * DAY + h * HOUR + m * 60_000;

/**
 * 重置前自动备份。
 *
 * `--reset` 是不问一声就把整库抹掉的操作 —— 万一里面有你自己放的东西，
 * 抹掉就没了。所以：**先备份，再抹**。备份放在 data/backups/ 下，
 * 用 scripts/restore-db.mjs 恢复。
 *
 * 备份前先 WAL checkpoint（TRUNCATE），把 WAL 里的内容并回主库文件，
 * 否则单拷 app.db 会丢掉还在 WAL 里的数据。
 */
function backupBeforeReset(tag = 'reset') {
  try {
    db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
  } catch {
    /* checkpoint 失败不阻断备份：宁可备份得不完整，也不要没有备份 */
  }
  const dir = path.join(DATA_DIR, 'backups');
  fs.mkdirSync(dir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const file = path.join(dir, `app-${stamp}-${tag}.db`);
  const src = process.env.GUANGYU_DB || path.join(DATA_DIR, 'app.db');
  fs.copyFileSync(src, file);
  pruneBackups(dir);
  log(`· 已备份旧库 → ${file}`);
  return file;
}

/** 备份保留份数：测试套件每次跑都会 reseed，留太多会把磁盘塞满 */
const MAX_BACKUPS = 5;

/** 备份太多时，删掉最旧的 */
function pruneBackups(dir, keep = MAX_BACKUPS) {
  try {
    const files = fs
      .readdirSync(dir)
      .filter((f) => f.startsWith('app-') && f.endsWith('.db'))
      .sort();
    while (files.length > keep) {
      const old = files.shift();
      fs.rmSync(path.join(dir, old), { force: true });
    }
  } catch {
    /* 清理失败不影响主流程 */
  }
}

function reset() {
  // 先备份再抹 —— 见 backupBeforeReset 的说明
  backupBeforeReset();
  // 预置的管理员账号要活下来：登录名是手机号（scripts/ensure-admin.mjs 建的那批），
  // 否则跑一次接口测试（它会 reseed）主人的后台账号就没了，得重跑脚本才能找回。
  // 演示账号（lin / chen / miya / zhou / admin）照旧全清。
  const keepAdmins = db
    .prepare("SELECT id FROM users WHERE role = 'admin' AND username GLOB '[0-9]*' AND username NOT GLOB '*[^0-9]*'")
    .all()
    .map((r) => r.id);
  db.exec(`
    DELETE FROM battle_votes; DELETE FROM battles; DELETE FROM comment_helpful;
    DELETE FROM point_logs; DELETE FROM redemptions; DELETE FROM rewards;
    DELETE FROM reports; DELETE FROM moderation_logs; DELETE FROM event_signups;
    DELETE FROM events; DELETE FROM comments; DELETE FROM likes; DELETE FROM bookmarks;
    DELETE FROM works; DELETE FROM sessions;
    DELETE FROM auth_failures; DELETE FROM captchas;
    DELETE FROM pii_audit; DELETE FROM verifications;
    DELETE FROM curation_works; DELETE FROM curations; DELETE FROM follows;
  `);
  if (keepAdmins.length) {
    const marks = keepAdmins.map(() => '?').join(',');
    db.prepare(`DELETE FROM users WHERE id NOT IN (${marks})`).run(...keepAdmins);
    // 账本不变量：SUM(point_logs.delta) === SUM(users.points)。
    // point_logs 已经清空，保留下来的管理员的积分必须同时归零，否则等式不成立。
    db.prepare(
      `UPDATE users SET points = 0, wins = 0, losses = 0, battle_count = 0, rating = 1000
       WHERE id IN (${marks})`,
    ).run(...keepAdmins);
    log(`· 保留了 ${keepAdmins.length} 个预置管理员账号`);
  } else {
    db.exec('DELETE FROM users;');
  }
  log('· 已清空旧数据');
}

function addUser(username, displayName, bio, color, role = 'user') {
  const id = users.create({ username, passwordHash: hashPassword(PASSWORD), displayName, avatarColor: color });
  if (role !== 'user') users.setRole(id, role);
  db.prepare('UPDATE users SET bio = ? WHERE id = ?').run(bio, id);
  return id;
}

function copyImage(n) {
  const src = path.join(SEED_DIR, `w-${String(n).padStart(2, '0')}.jpg`);
  const thumb = path.join(SEED_DIR, `w-${String(n).padStart(2, '0')}-t.jpg`);
  const name = `seed-${String(n).padStart(2, '0')}`;
  fs.copyFileSync(src, path.join(UPLOAD_DIR, `${name}.jpg`));
  fs.copyFileSync(thumb, path.join(UPLOAD_DIR, `${name}-t.jpg`));
  return { file: `/uploads/${name}.jpg`, thumb: `/uploads/${name}-t.jpg` };
}

const WORKS = [
  {
    n: 1, user: 'chen', title: '冈仁波齐的最后一束光', tags: ['风光', '西藏', '日落'],
    color: '#3a3a5a', desc: '在塔尔钦等了四天，转山的人流在暮色里像一条安静的小河。太阳落下去的那五分钟，整个山谷都在发烫。',
    exif: ['Nikon Z8', 'NIKKOR Z 24-120mm f/4', 'f/8', '1/125s', 'ISO 400'],
    likes: 5, comments: 3,
  },
  {
    n: 2, user: 'miya', title: '黑沙滩 · 30 秒的静默', tags: ['风光', '长曝', '极简'],
    color: '#5a5f62', desc: 'ND1000 + 30 秒，把海浪拉成了雾。三脚架差点被浪卷走，但值得。',
    exif: ['Sony A7R V', 'FE 16-35mm GM', 'f/11', '30s', 'ISO 100'],
    likes: 8, comments: 4,
  },
  {
    n: 3, user: 'miya', title: '雨夜 · 新宿三丁目', tags: ['街拍', '夜景', '东京'],
    color: '#1a1a22', desc: '雨把霓虹揉成了一团。喜欢这颗 50mm 的焦外，圆得像雨滴本身。',
    exif: ['Leica Q3', 'Summilux 28mm f/1.7', 'f/1.7', '1/60s', 'ISO 3200'],
    likes: 12, comments: 6,
  },
  {
    n: 4, user: 'lin', title: '窗边的光', tags: ['静物', '光影', '室内'],
    color: '#2a2420', desc: '下午三点，光会准时落在同一块地板上。拍了半小时，尘埃比被摄物更动人。',
    exif: ['Fujifilm X-T5', 'XF 33mm f/1.4', 'f/2', '1/250s', 'ISO 250'],
    likes: 6, comments: 2,
  },
  {
    n: 5, user: 'chen', title: '沙丘的褶皱', tags: ['风光', '极简', '新疆'],
    color: '#b08a5a', desc: '风每天都会重画一遍这些线条。人在里面走久了会失去尺度感。',
    exif: ['Nikon Z8', 'NIKKOR Z 100-400mm', 'f/9', '1/500s', 'ISO 200'],
    likes: 9, comments: 3,
  },
  {
    n: 6, user: 'zhou', title: '银河下的第一晚', tags: ['星空', '露营', '银河'],
    color: '#101828', desc: '海拔 4200 米，温度 -6℃，帐篷里还有一壶热水。第一次拍到这么清楚的银心。',
    exif: ['Sony A7 IV', 'FE 14mm f/1.8 GM', 'f/1.8', '20s', 'ISO 3200'],
    likes: 15, comments: 7,
  },
  {
    n: 7, user: 'lin', title: '老茶客', tags: ['人文', '纪实', '成都'],
    color: '#2a1e14', desc: '茶馆早上六点开门，他三十年都坐同一张桌子。快门声在茶碗声里显得很冒犯。',
    exif: ['Fujifilm X-Pro3', 'XF 23mm f/2', 'f/2.8', '1/60s', 'ISO 1600'],
    likes: 10, comments: 5,
  },
  {
    n: 8, user: 'miya', title: '建筑练习 #04', tags: ['建筑', '极简', '黑白'],
    color: '#d6d2c8', desc: '正午的硬光是最好的排版工具。等影子爬过第三根柱子才按快门。',
    exif: ['Leica Q3', 'Summilux 28mm f/1.7', 'f/8', '1/1000s', 'ISO 100'],
    likes: 7, comments: 2,
  },
  {
    n: 9, user: 'chen', title: '雾中的芦苇', tags: ['风光', '极简', '雾'],
    color: '#8f9a92', desc: '雾把背景全部吃掉了，只剩下这些竖线。有时候减法比加法难。',
    exif: ['Nikon Z8', 'NIKKOR Z 70-200mm f/2.8', 'f/4', '1/400s', 'ISO 320'],
    likes: 11, comments: 4,
  },
  {
    n: 10, user: 'zhou', title: '午后三点，墙上的光', tags: ['光影', '极简', '室内'],
    color: '#4a423a', desc: '同一面墙，同样的时间，光斑每天都会偏移一点点。拍了三天，只有这张的光边是软的。',
    exif: ['Sony A7 IV', 'FE 50mm f/1.2 GM', 'f/2', '1/160s', 'ISO 640'],
    likes: 5, comments: 3,
  },
  {
    n: 11, user: 'lin', title: '海边的风', tags: ['人像', '海边', '胶片感'],
    color: '#9aa4a6', desc: '风太大，头发全吹乱了，但那一瞬间很对。',
    exif: ['Fujifilm X-T5', 'XF 56mm f/1.2', 'f/2', '1/2000s', 'ISO 160'],
    likes: 13, comments: 6,
  },
  {
    n: 12, user: 'zhou', title: '城市对角线', tags: ['建筑', '几何', '上海'],
    color: '#3a3c40', desc: '陆家嘴的玻璃幕墙，阴天。所有线条都在往一个不存在的消失点跑。',
    exif: ['Sony A7 IV', 'FE 24-70mm GM II', 'f/7.1', '1/250s', 'ISO 200'],
    likes: 6, comments: 2,
  },
  {
    n: 13, user: 'zhou', kind: 'practice', title: '夜里走路拍糊了，求诊断', tags: ['练习', '夜景', '手持'],
    color: '#15151a', desc: '第一次拍夜街，ISO 6400、快门 1/15，回来一看全是拖影。\n想知道这种场景到底该怎么设置，还是说必须带脚架？',
    exif: ['Sony A7 IV', 'FE 35mm f/1.8', 'f/1.8', '1/15s', 'ISO 6400'],
    likes: 2, comments: 3,
  },
  {
    n: 14, user: 'lin', kind: 'practice', title: '海边这张，地平线歪了天也白了', tags: ['练习', '海边', '曝光'],
    color: '#c9c9c4', desc: '人像拍完顺手拍的，回来看天空完全没细节，地平线还歪。这种是不是只能重拍？',
    exif: ['Fujifilm X-T5', 'XF 23mm f/2', 'f/8', '1/500s', 'ISO 200'],
    likes: 1, comments: 2,
  },
];

// [作品序号, 评论者, 内容, 回复的评论下标(null 表示顶层)]
const COMMENTS = [
  [0, 'lin', '这束光绝了，等了很久吧？', null],
  [0, 'zhou', '构图右下角那块暗部刚好压住，稳。', null],
  [0, 'chen', '谢谢，第四天上午其实下了雪，差点放弃。', 0],

  [1, 'chen', '30 秒还能压这么稳，脚下是石头吧？', null],
  [1, 'miya', '对，礁石缝里卡住脚架，人站在水里扶着。', 3],
  [1, 'lin', '这个灰度层次太舒服了。', null],
  [1, 'zhou', '请问 ND 是方镜还是圆镜？', null],

  [2, 'lin', '焦外确实漂亮，雨滴变成小灯泡了。', null],
  [2, 'chen', '高感噪点控制得比我预期好。', null],
  [2, 'zhou', '这张有电影感，喜欢。', null],
  [2, 'miya', '谢谢！后期只压了高光。', 8],
  [2, 'lin', '下次一起去拍雨夜？', null],
  [2, 'chen', '说这张过曝的是**吧，明明压了高光。', null],

  [3, 'miya', '尘埃那张我懂，光线里全是故事。', null],
  [3, 'zhou', '这组可以做个小系列。', null],

  [4, 'lin', '线条感很强，是长焦压缩吗？', null],
  [4, 'miya', '像水墨。', null],
  [4, 'chen', '100-400 拉到 300 左右拍的。', 15],

  [5, 'chen', '银心很干净，是单张还是堆栈？', null],
  [5, 'lin', '这个构图把银河当引导线了，妙。', null],
  [5, 'miya', '冷吗？看着就冷。', null],
  [5, 'zhou', '单张 20 秒，堆了 8 张降噪。', 18],
  [5, 'chen', '下次带上我。', null],
  [5, 'miya', '帐篷那点暖光加分。', null],
  [5, 'lin', '收藏了。', null],

  [6, 'miya', '纪实最怕打扰，你这张很克制。', null],
  [6, 'zhou', '茶碗的蒸汽刚好。', null],

  [7, 'chen', '这个明暗关系像画出来的。', null],
  [7, 'lin', '极简但信息量足。', null],

  [8, 'miya', '减法做得好。', null],
  [8, 'zhou', '这组雾片我全存了。', null],
  [8, 'lin', '请问是清晨几点？', null],
  [8, 'chen', '六点半左右，太阳一出来雾就散了。', 31],

  [9, 'lin', '生活感很强。', null],
  [9, 'miya', '杯子边缘那道高光很讲究。', null],

  [10, 'chen', '风把情绪吹出来了。', null],
  [10, 'miya', '这组肤色好舒服，是什么预设？', null],
  [10, 'zhou', '光线很软，是阴天？', null],
  [10, 'lin', '自然光，下午四点半。', 37],
  [10, 'chen', '喜欢这种不刻意的状态。', null],
  [10, 'miya', '求这组原片。', null],

  [11, 'chen', '上海的建筑永远拍不完。', null],
  [11, 'lin', '消失点找得准。', null],

  // —— 练习场：建议 ——
  [12, 'chen', '快门太慢了。手持夜街至少 1/60，ISO 拉高比糊了强 —— 噪点能降，糊了救不回来。', null, 'advice'],
  [12, 'miya', '找面墙或栏杆靠着，手肘夹紧贴住身体，能多两档安全快门。', null, 'advice'],
  [12, 'zhou', '谢谢，那这种场景是不是必须上脚架？', 43],
  [13, 'miya', '地平线用取景器网格对齐，后期再转 3 度；天空过曝是因为测光被暗部骗了，减 1.5 档或点测天空。', null, 'advice'],
  [13, 'chen', '这种光比太大的场景，可以包围曝光后期合成，或者干脆等太阳再低一点。', null, 'advice'],
];

const EVENTS = [
  {
    n: 1, title: '「海岸线」日出外拍 · 厦门环岛路', city: '厦门', venue: '环岛路 · 黄厝海滩',
    address: '福建省厦门市思明区黄厝路 1 号（集合点：黄厝公交站旁便利店）',
    start: at(9, 5, 30), end: at(9, 9, 30), capacity: 20, fee: 0, signups: ['lin', 'miya', 'zhou'],
    desc: '五点半天没亮就集合，走到礁石区拍日出和长曝。\n\n· 自带三脚架、ND 镜（没有也可以现场借）\n· 建议焦段 16-35，人像头也可以带\n· 结束后一起吃沙茶面，AA\n\n天气不好会提前一天在活动群通知取消或顺延。',
  },
  {
    n: 2, title: '人像布光工作坊（第 3 期）· 上海', city: '上海', venue: '静安区 · 光合空间 3F',
    address: '上海市静安区共和新路 1800 号 光合空间 3F',
    start: at(16, 14, 0), end: at(16, 19, 0), capacity: 12, fee: 199, signups: ['chen', 'miya'],
    desc: '一期 12 人，两台灯 + 反光板，从单灯到三灯的基础布光逻辑走一遍。\n\n· 上午讲光线方向与质感，下午分组实操\n· 自带相机，灯和背景纸我们提供\n· 每人可带 3 张自己满意的作品，现场互相点评',
  },
  {
    n: 3, title: '城市夜行 · 重庆（洪崖洞—千厮门）', city: '重庆', venue: '洪崖洞 1 号门集合',
    address: '重庆市渝中区沧白路 56 号',
    start: at(23, 18, 30), end: at(23, 22, 0), capacity: 30, fee: 0, signups: ['lin', 'chen', 'miya', 'zhou'],
    desc: '重庆的夜是立体的。从洪崖洞一路走到千厮门大桥，拍车流、拍吊脚楼、拍人。\n\n· 带大光圈定焦最好，35 或 50\n· 人多，注意器材安全\n· 不限制器材，手机也欢迎',
  },
  {
    n: 4, title: '阿尔金山星空营（已结束）', city: '若羌', venue: '阿尔金山 · 依协克帕提',
    address: '新疆巴音郭楞州若羌县',
    start: at(-18, 10, 0), end: at(-16, 10, 0), capacity: 15, fee: 1200, signups: ['chen', 'zhou'],
    status: 'published',
    desc: '四天三夜，两晚银河拍摄，一晚营地分享会。已经结束，感谢每一位同行的朋友。',
  },
];

function main(force = false) {
  if (users.count() > 0 && !force) {
    log('数据已存在，跳过。如需重建请执行：node scripts/seed.mjs --reset');
    return;
  }
  if (users.count() > 0) reset();

  // 词库同步（补齐默认词条）
  syncLexicon();

  // 演示账号一律是**普通用户**。
  // 以前这里建过一个叫 admin 的管理员，口令是公开的 guangyu2026 ——
  // 任何知道这串公开口令的人都能进后台。现在管理员只由
  // scripts/ensure-admin.mjs 预置（手机号登录），演示数据里一个都不留。
  const admin = addUser('admin', '光屿体验号', '最早的一批用户，在这里看片儿、聊天、发作品。', '#c9a227');
  const ids = {
    admin,
    lin: addUser('lin', '阿岚', '胶片与自然光。富士党，成都。', '#c76b8e'),
    chen: addUser('chen', '陈默', '风光 / 星空 / 高原。常年在路上。', '#4f7fa8'),
    miya: addUser('miya', 'Miya', '街拍、建筑、极简。东京 ↔ 上海。', '#5f8f7a'),
    zhou: addUser('zhou', '小舟', '在写字楼里想念山野。', '#7a6bb5'),
  };

  const now = Date.now();
  const workIds = [];
  // commentIds 必须每次灌数据都新建：reseed() 会多次调用 main()，
  // 若复用模块级数组，父评论会指向上一轮已被 reset() 删除的旧 id。
  const commentIds = [];
  for (const w of WORKS) {
    const img = copyImage(w.n);
    const id = works.create({
      userId: ids[w.user],
      title: w.title,
      description: w.desc,
      tags: w.tags,
      kind: w.kind || 'showcase',
      camera: w.exif[0],
      lens: w.exif[1],
      aperture: w.exif[2],
      shutter: w.exif[3],
      iso: w.exif[4],
      file: img.file,
      thumb: img.thumb,
      color: w.color,
      width: 1600,
      height: 1067,
    });
    workIds.push(id);
    const createdAt = now - (w.n * 7 + 2) * HOUR;
    db.prepare('UPDATE works SET created_at = ?, like_count = ?, comment_count = ? WHERE id = ?').run(
      createdAt,
      w.likes,
      w.comments,
      id,
    );
  }

  // 点赞关系（用真实行保证「已赞」状态正确）
  const likers = ['lin', 'chen', 'miya', 'zhou'];
  for (let i = 0; i < workIds.length; i++) {
    const n = WORKS[i].likes;
    for (let k = 0; k < Math.min(n, likers.length); k++) {
      const uid = ids[likers[(k + i) % likers.length]];
      db.prepare('INSERT OR IGNORE INTO likes (user_id, work_id, created_at) VALUES (?, ?, ?)').run(
        uid,
        workIds[i],
        now - k * HOUR,
      );
    }
  }

  // 评论（第五个元素是 kind：advice 表示"建议"，用于练习场）
  let ci = 0;
  const adviceIds = [];
  for (const [workIdx, user, content, replyTo, kind] of COMMENTS) {
    const parent = replyTo === null || replyTo === undefined ? null : commentIds[replyTo];
    const id = comments.create({
      workId: workIds[workIdx],
      userId: ids[user],
      parentId: parent ?? null,
      content,
      kind: kind || 'comment',
    });
    if (kind === 'advice') adviceIds.push({ id, workIdx });
    // 让讨论看起来有时间顺序：越靠后越新
    db.prepare('UPDATE comments SET created_at = ? WHERE id = ?').run(
      now - (COMMENTS.length - ci) * 13 * 60_000,
      id,
    );
    commentIds[ci] = id;
    ci++;
  }

  // 练习场：采纳第一条建议；其余建议加上「有用」
  const bestByWork = new Map();
  // 被采纳的建议要配一条真实的 +30 发放流水（ref 指回那条建议评论）。
  // 没有它，作品被删除时就找不到「对应的发放」→ 冲正无从下手（要么孤儿扣分，要么永远不冲正）。
  const adoptAwards = [];
  for (const a of adviceIds) {
    if (!bestByWork.has(a.workIdx)) {
      db.prepare('UPDATE comments SET is_best = 1 WHERE id = ?').run(a.id);
      // 「已被采纳」的权威记录在 works.best_advice_id 上，种子数据要同步写入，
      // 否则这件练习作品还能被再采纳一次（多发 30 分）。
      db.prepare('UPDATE works SET best_advice_id = ?, best_advice_awarded = 1 WHERE id = ?').run(a.id, workIds[a.workIdx]);
      bestByWork.set(a.workIdx, a.id);
      const advisor = db.prepare('SELECT user_id FROM comments WHERE id = ?').get(a.id).user_id;
      adoptAwards.push({ userId: advisor, commentId: a.id });
      continue;
    }
    const helpers = ['lin', 'chen', 'miya', 'zhou', 'admin'].filter((u) => {
      const author = db.prepare('SELECT user_id FROM comments WHERE id = ?').get(a.id).user_id;
      return ids[u] !== author;
    });
    for (const u of helpers.slice(0, 3)) {
      db.prepare('INSERT OR IGNORE INTO comment_helpful (comment_id, user_id, created_at) VALUES (?, ?, ?)').run(
        a.id,
        ids[u],
        now - 3600_000,
      );
    }
    const n = db.prepare('SELECT COUNT(*) AS n FROM comment_helpful WHERE comment_id = ?').get(a.id).n;
    db.prepare('UPDATE comments SET helpful = ? WHERE id = ?').run(n, a.id);
  }

  // 活动
  for (const e of EVENTS) {
    const cover = `/uploads/seed-${String(e.n).padStart(2, '0')}.jpg`;
    const id = events.create({
      creatorId: admin,
      title: e.title,
      cover,
      city: e.city,
      venue: e.venue,
      address: e.address,
      startsAt: e.start,
      endsAt: e.end,
      capacity: e.capacity,
      feeCents: e.fee * 100,
      description: e.desc,
      status: 'published',
      checkinCode: `GY${1000 + e.n}`,
    });
    for (const u of e.signups) {
      db.prepare(
        "INSERT OR IGNORE INTO event_signups (event_id, user_id, status, created_at) VALUES (?, ?, 'going', ?)",
      ).run(id, ids[u], now - 2 * DAY);
    }
  }

  // 段位分与积分基线
  const BASE = {
    lin: [1280, 1800], chen: [1450, 890], miya: [1580, 1500], zhou: [1210, 260], admin: [1000, 2000],
  };
  // 被采纳的建议对应一条 +30 的发放流水（ref_type='best_advice'、ref_id=建议评论 id）。
  // 这 30 分从该用户的初始积分里拆出来：余额不变，对账不变量 SUM(delta) === SUM(points) 仍然成立，
  // 但账上多了一对可配对的「发放/冲正」——作品被删除时才能正确冲正那 30 分。
  const bonusByUser = new Map();
  for (const a of adoptAwards) bonusByUser.set(a.userId, (bonusByUser.get(a.userId) || 0) + 30);
  for (const [k, [rating, points]] of Object.entries(BASE)) {
    const uid = ids[k];
    const bonus = bonusByUser.get(uid) || 0;
    const initial = Math.max(0, points - bonus);
    db.prepare('UPDATE users SET rating = ?, points = ? WHERE id = ?').run(rating, initial, uid);
    db.prepare('INSERT INTO point_logs (user_id, delta, reason, created_at) VALUES (?, ?, ?, ?)').run(
      ids[k],
      initial,
      '社区初始积分',
      now - 30 * DAY,
    );
  }
  // 发放流水：每笔被采纳的建议一行 +30，ref 指回那条建议评论。
  // 余额同步 +30——初始积分里已经拆掉了同样的数额，所以最终余额与原基线一致，
  // 且 SUM(delta) === SUM(points) 仍然成立。
  // （基线表之外的用户初始积分为 0，这条 +30 直接落在他们的余额上，同样配平。）
  for (const a of adoptAwards) {
    db.prepare(
      'INSERT INTO point_logs (user_id, delta, reason, ref_type, ref_id, created_at) VALUES (?, ?, ?, ?, ?, ?)',
    ).run(a.userId, 30, '建议被采纳', 'best_advice', a.commentId, now - 20 * DAY);
    db.prepare('UPDATE users SET points = points + 30 WHERE id = ?').run(a.userId);
  }

  // —— 擂台：两场已结束、一场投票中、一场待应战 ——
  const b1 = createBattle({
    challengerId: ids.lin,
    opponentId: ids.chen,
    workId: workIds[3],
    message: '窗边的光，来比一张？',
  });
  acceptBattle(b1, ids.chen, workIds[4]);
  voteBattle(b1, ids.miya, 'a');
  voteBattle(b1, ids.zhou, 'a');
  voteBattle(b1, ids.admin, 'b');
  finishBattle(b1);

  const b2 = createBattle({
    challengerId: ids.miya,
    opponentId: ids.zhou,
    workId: workIds[2],
    message: '雨夜对银河，敢不敢。',
  });
  acceptBattle(b2, ids.zhou, workIds[5]);
  voteBattle(b2, ids.lin, 'b');
  voteBattle(b2, ids.chen, 'b');
  voteBattle(b2, ids.admin, 'a');
  finishBattle(b2);

  const b3 = createBattle({
    challengerId: ids.chen,
    opponentId: ids.miya,
    workId: workIds[8],
    message: '雾里的减法，来比一张？',
  });
  acceptBattle(b3, ids.miya, workIds[7]);
  voteBattle(b3, ids.lin, 'a');
  voteBattle(b3, ids.zhou, 'b');

  const b4 = createBattle({
    challengerId: ids.zhou,
    opponentId: ids.lin,
    workId: workIds[11],
    message: '城市对角线，接不接？',
  });

  db.prepare('UPDATE battles SET created_at = ?, accepted_at = ?, ends_at = ?, finished_at = ? WHERE id = ?').run(
    now - 6 * DAY, now - 6 * DAY + 3600_000, now - 4 * DAY, now - 4 * DAY, b1,
  );
  db.prepare('UPDATE battles SET created_at = ?, accepted_at = ?, ends_at = ?, finished_at = ? WHERE id = ?').run(
    now - 3 * DAY, now - 3 * DAY + 7200_000, now - 2 * DAY, now - 2 * DAY, b2,
  );
  db.prepare('UPDATE battles SET accepted_at = ?, ends_at = ? WHERE id = ?').run(
    now - 12 * HOUR, now + 30 * HOUR, b3,
  );
  db.prepare('UPDATE battles SET created_at = ? WHERE id = ?').run(now - 5 * HOUR, b4);

  // —— 积分商城 ——
  const REWARDS = [
    ['一次性胶卷 3 卷', '新鲜的 135 胶卷，练手刚好。', 600, 50, '/uploads/seed-03.jpg'],
    ['相机清洁套装', '气吹 + 镜头笔 + 无尘布，出门必带。', 800, 40, '/uploads/seed-08.jpg'],
    ['光屿帆布包', '原创帆布袋，装得下一机两镜。', 1500, 20, '/uploads/seed-01.jpg'],
    ['《光屿 2026》摄影画册', '年度精选 128 页，作者签名版。', 2000, 10, ''],
    ['线下活动免单券', '任意一场付费活动免费参加。', 3000, 5, '/uploads/seed-09.jpg'],
  ];
  const rewardIds = [];
  for (const [title, description, cost, stock, image] of REWARDS) {
    const info = db
      .prepare('INSERT INTO rewards (title, description, cost, stock, image, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(title, description, cost, stock, image, 'published', now - 20 * DAY);
    rewardIds.push(Number(info.lastInsertRowid));
  }

  // 一条兑换记录（已扣分，待发货）
  db.prepare(
    "INSERT INTO redemptions (user_id, reward_id, cost, contact, status, created_at) VALUES (?, ?, ?, ?, 'pending', ?)",
  ).run(ids.lin, rewardIds[0], 600, '四川省成都市武侯区… 138****6621', now - 1 * DAY);
  db.prepare('UPDATE users SET points = points - 600 WHERE id = ?').run(ids.lin);
  db.prepare('INSERT INTO point_logs (user_id, delta, reason, created_at) VALUES (?, ?, ?, ?)').run(
    ids.lin,
    -600,
    '兑换：一次性胶卷 3 卷',
    now - 1 * DAY,
  );

  // 一条待处理举报 + 审核日志
  reports.create({
    targetType: 'comment',
    targetId: commentIds[12],
    reporterId: ids.lin,
    reason: '这条评论在攻击其他用户，麻烦处理一下。',
  });
  modlogs.add({ targetType: 'comment', targetId: 0, userId: ids.zhou, action: 'mask', categories: '辱骂攻击', excerpt: '别理楼下那个**，片子本身很干净。' });
  modlogs.add({ targetType: 'work', targetId: 0, userId: ids.miya, action: 'block', categories: '广告导流', excerpt: '私拍加微信，一天 300，长期合作' });

  log(
    `种子数据完成：${users.count()} 位用户 / ${workIds.length} 件作品（含 2 件练习）/ ${commentIds.filter(Boolean).length} 条评论 / ${EVENTS.length} 场活动 / 4 场对决 / ${REWARDS.length} 件奖品`,
  );
  log(`管理员账号：admin / ${PASSWORD}（请登录后立刻修改）`);
  log(`测试账号：lin、chen、miya、zhou，密码同为 ${PASSWORD}`);
}

/**
 * 词库同步：把默认词条补齐（已存在的不动）。
 * 生产库也需要这套词 —— 它是内容安全的第一道防线，不属于「演示数据」。
 */
function syncLexicon() {
  const insWord = db.prepare(
    'INSERT OR IGNORE INTO lexicon (word, level, category, enabled, created_at) VALUES (?, ?, ?, 1, ?)',
  );
  for (const [w, l, c] of DEFAULT_LEXICON) insWord.run(w, l, c, Date.now());
}

/**
 * 把词库恢复到种子基线：删掉非默认词条（如测试残留的「测试违禁词」）。
 * 缺失的默认词条由 main() 里的「词库同步」补齐。
 * 接口测试在后台段会新增词条，若上一轮中途崩溃，残留词条会让下一轮的「新增词条」断言失败。
 */
function restoreLexicon() {
  const defaults = DEFAULT_LEXICON.map(([w]) => w);
  const placeholders = defaults.map(() => '?').join(',');
  db.prepare(`DELETE FROM lexicon WHERE word NOT IN (${placeholders})`).run(...defaults);
}

/**
 * 复位演示数据：清空业务表 + 词库基线后重新灌一遍种子。
 * 供接口测试套件在断言前调用，保证套件可以重复运行任意多次。
 */
export function reseed() {
  quiet = true;
  try {
    reset();
    restoreLexicon();
    main(true);
  } finally {
    quiet = false;
  }
}

/**
 * 清空成「生产空库」：**不灌演示数据**。
 *
 * 演示数据（5 个假用户 / 14 件假作品 / 公开口令 guangyu2026）不能带到真实环境里：
 * 用户第一眼看到的是假内容，而且那组口令是公开的。
 *
 * 词库要留着 —— 敏感词库是内容安全的第一道防线，不是演示数据。
 */
export function cleanForProduction() {
  quiet = true;
  try {
    reset();
    restoreLexicon();
    syncLexicon();
  } finally {
    quiet = false;
  }
}

// 仅在直接执行本文件时运行（被 import 时不自动灌数据）
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = process.argv.slice(2);
  if (args.includes('--clean')) {
    // 生产模式：清空演示数据，**不灌种子**，留下一份干净库
    cleanForProduction();
    console.log('已清空演示数据，当前是一个空库。');
    console.log('敏感词库保留（内容安全第一道防线）。');
    console.log('管理员账号需要预置：node scripts/ensure-admin.mjs --phone <手机号>');
  } else {
    main(args.includes('--reset'));
  }
}
