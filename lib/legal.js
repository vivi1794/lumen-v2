/**
 * 三件套：用户协议 / 隐私政策 / 社区公约
 * ---------------------------------------------------------------
 * 为什么放在服务端：
 * 1. **单一真相源** —— 注册时要留痕「同意的是哪一版」，留痕的版本号必须和
 *    用户当时看到的正文对得上。正文和版本号分散在两个地方，迟早对不上。
 * 2. 前端不用再存一份正文，接口返回什么就显示什么。
 *
 * ⚠️ **这是工程稿，不是法律意见。** 正式对外运营前必须请律师复核，
 * 并按其要求调整条款与留存期限。见 docs/superpowers/specs/2026-11-20-lumen-production-readiness-design.md §九。
 */

/** 三份文档的键名（注册时要留痕的就是这三份） */
export const LEGAL_KEYS = ['terms', 'privacy', 'community'];

export const LEGAL_DOCS = {
  terms: {
    key: 'terms',
    version: '2026-11-20',
    title: { 'zh-CN': '用户协议', en: 'Terms of Service' },
    sections: [
      {
        h: { 'zh-CN': '一、这个服务是什么', en: '1. What this service is' },
        p: {
          'zh-CN':
            '光屿是一个面向摄影师的作品与讨论社区，同时组织线下外拍、工作坊与夜行活动。它由社区成员共同使用，平台提供技术承载与秩序维护。',
          en: 'Lumen is a community for photographers to share work and discuss it, and it also runs offline shoots, workshops and night walks. Members use it together; the platform provides the infrastructure and keeps order.',
        },
      },
      {
        h: { 'zh-CN': '二、账号', en: '2. Accounts' },
        p: {
          'zh-CN':
            '注册即表示你同意本协议。你要对自己账号下的所有行为负责，并妥善保管密码；发现账号异常请立刻修改密码。手机号与实名认证都是自愿的，不影响正常使用。',
          en: 'Registering means you accept these terms. You are responsible for everything done under your account, so keep the password safe and change it if you suspect anything is wrong. Phone number binding and real-name verification are optional.',
        },
      },
      {
        h: { 'zh-CN': '三、你发布的内容', en: '3. Content you post' },
        p: {
          'zh-CN':
            '你发布作品的著作权仍然归你。你授予平台一项非独占许可：把你的作品展示在社区内、用于推荐排序和活动宣传。平台不会转卖你的作品。',
          en: 'You keep the copyright in what you post. You grant the platform a non-exclusive licence to display your work inside the community and to use it for recommendations and event promotion. The platform will not resell your work.',
        },
      },
      {
        h: { 'zh-CN': '四、肖像与第三方权利', en: '4. Portraits and third-party rights' },
        p: {
          'zh-CN':
            '发布含人物的作品前，你应取得被摄者的授权。涉及他人作品、商标或场所时，也要确认自己有权使用。发生争议时，平台可按举报流程下架相关内容。',
          en: 'Get consent before posting photos of people. Make sure you have the right to use other people’s work, trademarks and locations. If a dispute arises, the platform may take the content down through the reporting process.',
        },
      },
      {
        h: { 'zh-CN': '五、积分与兑换', en: '5. Points and rewards' },
        p: {
          'zh-CN':
            '积分是社区内部的记账单位，不能提现、不能转让。积分兑换以实际发放为准，奖品由运营方手工发货。社区之间产生的积分往来不收取平台抽成。',
          en: 'Points are an internal unit of account: they cannot be cashed out or transferred. Rewards are delivered in person by the operator. Points moved between members carry no platform commission.',
        },
      },
      {
        h: { 'zh-CN': '六、线下活动', en: '6. Offline events' },
        p: {
          'zh-CN':
            '线下活动由组织者发起，报名与参加都是自愿的。活动风险由参加者自行判断并承担；组织者对活动安排与安全负责。未满 14 周岁者参加高风险活动需监护人同意。',
          en: 'Offline events are proposed by members; signing up and taking part are both voluntary. Participants judge and accept the risks themselves, and organisers are responsible for the arrangements and safety. Anyone under 14 needs a guardian’s consent for high-risk activities.',
        },
      },
      {
        h: { 'zh-CN': '七、终止与处置', en: '7. Termination and enforcement' },
        p: {
          'zh-CN':
            '你可以随时注销账号，注销后作品会一并下架。违反社区公约或法律法规时，平台可对内容做处理、对账号做限制或封禁。',
          en: 'You can delete your account at any time; your photos are taken down with it. If you break the community rules or the law, the platform may remove content, restrict or ban the account.',
        },
      },
      {
        h: { 'zh-CN': '八、条款变更', en: '8. Changes to these terms' },
        p: {
          'zh-CN':
            '条款更新会提高版本号，并在社区内公示。继续使用即视为接受新版本；不接受可以注销账号。',
          en: 'Updates bump the version number and are announced in the community. Continuing to use the service means you accept the new version; if you do not, you can delete your account.',
        },
      },
    ],
  },

  privacy: {
    key: 'privacy',
    version: '2026-11-20',
    title: { 'zh-CN': '隐私政策', en: 'Privacy Policy' },
    sections: [
      {
        h: { 'zh-CN': '一、我们收集什么', en: '1. What we collect' },
        p: {
          'zh-CN':
            '账号信息：用户名、昵称、密码哈希（不保存明文密码）。你主动发布的内容：作品、评论、点赞、收藏。手机号与实名信息只在你自己提交后才收集，且都可以随时撤回。',
          en: 'Account details: username, display name and a password hash (never the password itself). Content you choose to post: photos, comments, likes and bookmarks. A phone number and real-name details are collected only if you submit them, and you can withdraw either at any time.',
        },
      },
      {
        h: { 'zh-CN': '二、我们怎么用', en: '2. How we use it' },
        p: {
          'zh-CN':
            '用于展示作品与评论、维护账号安全（登录验证码、风控）、执行社区规则（内容审核、举报处理）以及必要的运营统计。我们不把你的个人信息用于广告投放。',
          en: 'To show photos and comments, keep accounts secure (login codes, rate limiting), enforce the community rules (moderation, reports) and produce basic operational statistics. We do not use your personal information for advertising.',
        },
      },
      {
        h: { 'zh-CN': '三、保存多久', en: '3. How long we keep it' },
        p: {
          'zh-CN':
            '账号信息在账号存续期间保存。注销账号后，昵称、头像、手机号与实名信息会被清空或匿名化，其余内容按社区规则处理。实名认证的原文在审核通过或驳回时立即删除；被驳回的记录 30 天后整条删除。',
          en: 'Account data is kept while the account exists. After deletion, names, avatars, phone numbers and verification details are cleared or anonymised, and the rest is handled under the community rules. The original real-name data is deleted as soon as a review is decided; rejected records are removed 30 days later.',
        },
      },
      {
        h: { 'zh-CN': '四、第三方', en: '4. Third parties' },
        p: {
          'zh-CN':
            '手机号验证会经过短信服务商；图片在配置了对象存储时会存放在对象存储服务商那里。这两类服务只处理完成该功能所必需的最少信息。',
          en: 'Phone verification goes through an SMS provider, and photos are stored with an object-storage provider when one is configured. Both receive only the minimum needed for their job.',
        },
      },
      {
        h: { 'zh-CN': '五、你的权利', en: '5. Your rights' },
        p: {
          'zh-CN':
            '你可以随时查看与更正个人资料、导出自己的内容、解除手机号绑定、删除实名信息，或直接注销整个账号。这些操作在「编辑资料」与「账号安全」里都能完成。',
          en: 'You can view and correct your profile, export your content, unbind your phone number, delete your real-name details or close your account entirely. All of these are available under “Edit profile” and “Account security”.',
        },
      },
      {
        h: { 'zh-CN': '六、Cookie', en: '6. Cookies' },
        p: {
          'zh-CN':
            '我们只使用一个会话 Cookie，用来保持登录状态。它不用于广告追踪，也不向第三方脚本开放。',
          en: 'We use a single session cookie to keep you signed in. It is not used for advertising tracking and is not exposed to third-party scripts.',
        },
      },
      {
        h: { 'zh-CN': '七、联系方式', en: '7. Contact' },
        p: {
          'zh-CN':
            '对本政策有疑问，或需要行使上面任何一项权利，可以通过社区私信联系管理员。',
          en: 'For questions about this policy, or to exercise any of the rights above, contact the administrator through community messages.',
        },
      },
    ],
  },

  community: {
    key: 'community',
    version: '2026-11-20',
    title: { 'zh-CN': '社区公约', en: 'Community Rules' },
    sections: [
      {
        h: { 'zh-CN': '一、这里对谁开放', en: '1. Who this is for' },
        p: {
          'zh-CN':
            '光屿服务于认真拍照的人，也服务于正在成为摄影师的人。不分器材、不分水平，只分态度。',
          en: 'Lumen is for people who photograph seriously and for people who are on their way there. Gear and experience do not matter here; attitude does.',
        },
      },
      {
        h: { 'zh-CN': '二、原创与版权', en: '2. Originality and copyright' },
        p: {
          'zh-CN':
            '发自己的作品。引用别人的作品要署名并说明来源，不许搬运后署自己的名。这是摄影社区最硬的一条。',
          en: 'Post your own work. Credit others when you reference it and say where it came from; never repost it under your own name. This is the one rule that does not bend.',
        },
      },
      {
        h: { 'zh-CN': '三、给建议的方式', en: '3. How to give advice' },
        p: {
          'zh-CN':
            '「构图再紧一点」和「这里再等半秒」是两种建议。前者没有信息量，后者摄影师能直接用。说具体的地方、说可执行的动作。',
          en: '“Tighten the crop” and “wait half a second longer” are not the same kind of advice. The first says nothing; the second can be acted on today. Point at a place, suggest a move.',
        },
      },
      {
        h: { 'zh-CN': '四、不引战', en: '4. No baiting' },
        p: {
          'zh-CN':
            '器材优劣、机身流派、地域摄影圈这些话题很容易变成互相攻击。可以不喜欢，但要在作品上讨论，不在人身上。',
          en: 'Gear, camera brands and regional scenes turn into fights easily. You may dislike something, but argue about the work, not about the person.',
        },
      },
      {
        h: { 'zh-CN': '五、举报与处理', en: '5. Reporting and enforcement' },
        p: {
          'zh-CN':
            '看到违规内容可以举报，管理员会看。确认违规的内容会被下架或打码，屡次违反的账号会被限制或封禁。举报不会被公开是谁提的。',
          en: 'Report content that breaks the rules and an administrator will look at it. Confirmed violations are removed or masked, and repeat offenders are restricted or banned. Reporters stay anonymous.',
        },
      },
      {
        h: { 'zh-CN': '六、线下活动', en: '6. Offline events' },
        p: {
          'zh-CN':
            '组织者对活动的时间、地点、路线与安全负责，参加者自己判断身体条件是否合适。不接受劝阻、喝酒后拍摄、独自进入危险区域。',
          en: 'Organisers are responsible for the time, place, route and safety of an event; participants decide for themselves whether they are fit for it. No ignoring a guide, no shooting after drinking, no going into dangerous places alone.',
        },
      },
    ],
  },
};

/** 取一份文档；未知 key 返回 null */
export function legalDoc(key) {
  return LEGAL_DOCS[key] || null;
}

/** 三份文档的版本号（注册留痕用） */
export function legalVersions() {
  return Object.fromEntries(LEGAL_KEYS.map((k) => [k, LEGAL_DOCS[k].version]));
}
