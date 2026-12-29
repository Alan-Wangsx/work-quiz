// ========== 1. 替换为你的 Supabase 配置 ==========
const SUPABASE_URL = 'https://ckbitizodmgalipgsueq.supabase.co';
const SUPABASE_ANON_KEY = 'sb_publishable_nNybATbJxy7uMuzRbANXfw_HoacG2uf';

// 判断是否为手机/平板等移动设备（兼容 iPadOS 桌面模式）
const isMobileDevice = /Android|iPhone|iPad|iPod|Mobile|Windows Phone/i.test(navigator.userAgent)
  || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);

const sb = window.supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
  auth: {
    // 手机端持久保活，电脑端关闭标签页/浏览器即清除登录态
    storage: isMobileDevice ? window.localStorage : window.sessionStorage,
    persistSession: true,
    autoRefreshToken: true
  }
});

const state = {
  user: null,
  profile: null,
  sessionId: null,
  quizMode: 'daily',     // 'daily' | 'bank'
  quizCategory: null,
  questions: [],
  quizIndex: 0,
  lastResult: null,
  startTime: 0,
  timerId: null,
  rankRange: 'day',      // 'day' | 'week' | 'bank'
  rankCategory: null,
  banks: [],
  dailyStatus: null,
  adminQuestions: []
};

const $ = (id) => document.getElementById(id);
const getTz = () => Intl.DateTimeFormat().resolvedOptions().timeZone || 'Asia/Shanghai';
const escapeHtml = (str = '') =>
  String(str).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// ========== 电脑端无操作自动登出（手机端不触发） ==========
const IDLE_TIMEOUT_MS = 30 * 60 * 1000; // 30 分钟
const LAST_ACTIVE_KEY = 'quiz_desktop_last_active_at';
let idleTimerId = null;
let lastTouchWrite = 0;

function markActive(force = false) {
  if (isMobileDevice) return;
  const now = Date.now();
  if (!force && now - lastTouchWrite < 5000) return;
  lastTouchWrite = now;
  window.sessionStorage.setItem(LAST_ACTIVE_KEY, String(now));
  scheduleIdleCheck();
}

function isIdleExpired() {
  if (isMobileDevice) return false;
  const last = Number(window.sessionStorage.getItem(LAST_ACTIVE_KEY) || 0);
  return last > 0 && Date.now() - last >= IDLE_TIMEOUT_MS;
}

function scheduleIdleCheck() {
  clearTimeout(idleTimerId);
  if (isMobileDevice || !state.user) return;
  const last = Number(window.sessionStorage.getItem(LAST_ACTIVE_KEY) || Date.now());
  const remaining = Math.max(0, IDLE_TIMEOUT_MS - (Date.now() - last));
  idleTimerId = setTimeout(() => {
    if (!state.user) return;
    if (isIdleExpired()) {
      performLogout('长时间未操作，已自动安全退出，请重新登录');
    } else {
      scheduleIdleCheck();
    }
  }, remaining);
}

async function performLogout(reason = '') {
  clearTimeout(idleTimerId);
  clearInterval(state.timerId);
  stopTour();
  window.sessionStorage.removeItem(LAST_ACTIVE_KEY);
  await sb.auth.signOut();
  state.user = null;
  state.profile = null;
  $('navbar').classList.add('hidden');
  showView('auth');
  if (reason) {
    const msgEl = $('auth-msg');
    msgEl.className = 'form-msg';
    msgEl.textContent = reason;
  }
}

if (!isMobileDevice) {
  ['click', 'keydown', 'touchstart', 'scroll'].forEach((evt) => {
    window.addEventListener(evt, () => {
      if (state.user) markActive();
    }, { passive: true });
  });

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && state.user && isIdleExpired()) {
      performLogout('长时间未操作，已自动安全退出，请重新登录');
    }
  });
}

// 兜底时间选项（正常情况下直接渲染后端下发的 10 个随机连续时间）
const FALLBACK_TIME_OPTIONS_HTML = '<option value="">选时间</option>' + Array.from({ length: 48 }, (_, i) => {
  const h = String(Math.floor(i / 2)).padStart(2, '0');
  const m = i % 2 === 0 ? '00' : '30';
  const t = `${h}:${m}`;
  return `<option value="${t}">${t}</option>`;
}).join('');

// ========== 2. 视图与导航控制 ==========
function showView(viewName) {
  clearInterval(state.timerId);
  document.body.classList.toggle('is-auth', viewName === 'auth');
  ['auth', 'daily', 'banks', 'play', 'leaderboard', 'admin'].forEach((v) => $(`view-${v}`).classList.add('hidden'));
  $(`view-${viewName}`).classList.remove('hidden');

  document.querySelectorAll('.nav-btn').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.view === viewName);
  });

  if (viewName === 'daily') loadDailyStatus();
  if (viewName === 'banks') loadBanks();
  if (viewName === 'leaderboard') openLeaderboardView(state.rankRange, state.rankCategory);
  if (viewName === 'admin') loadAdminQuestions();
}

document.querySelectorAll('.nav-btn').forEach((btn) => {
  btn.addEventListener('click', () => {
    if (!$('view-play').classList.contains('hidden') && !$('quiz-play').classList.contains('hidden')) {
      const tip = state.quizMode === 'daily'
        ? '当前正在进行每日挑战，切换页面将暂时退出（今日进度会保留），确定切换吗？'
        : '确定离开当前题库练习吗？未完成的练习不会计入排名。';
      if (!confirm(tip)) return;
    }
    const targetView = btn.dataset.view;
    showView(targetView);

    // 若新手引导正等待用户点击该导航按钮，则自动推进到下一步
    if (tour.active) {
      const step = TOUR_STEPS[tour.index];
      if (step && step.mode === 'click' && step.expectView === targetView) {
        setTimeout(() => goTourStep(tour.index + 1), 160);
      }
    }
  });
});

// ========== 游戏式聚光灯新手引导（无跳过按钮） ==========
const TOUR_STEPS = [
  {
    selector: '.nav-btn[data-view="banks"]',
    mode: 'click',
    expectView: 'banks',
    title: '第一步 · 先认识专项题库',
    text: '欢迎加入！请先点击上方高亮的「题库」按钮，酒店各部门的运营标准都按专题整理在这里。'
  },
  {
    selector: '#view-banks .card',
    mode: 'next',
    btnText: '下一步',
    title: '不限次数 · 先练熟再冲榜',
    text: '在题库页可选择任意专题反复练习、不限次数。完成任意 1 个题库后，就能自动解锁「每日挑战」。'
  },
  {
    selector: '.nav-btn[data-view="daily"]',
    mode: 'click',
    expectView: 'daily',
    title: '第二步 · 了解每日挑战',
    text: '现在请点击上方高亮的「每日挑战」按钮，看看每天的统一测试是怎么玩的。'
  },
  {
    selector: '#daily-hero-card',
    mode: 'next',
    btnText: '下一步',
    title: '每日 5 题 · 全员同卷',
    text: '每日挑战从全部题库随机抽取 5 题，全员题目一致、满分 100 分，每人每天仅限 1 次（中途退出会保留进度）。当前为锁定状态，完成任意题库后自动解锁。'
  },
  {
    selector: '.nav-btn[data-view="leaderboard"]',
    mode: 'click',
    expectView: 'leaderboard',
    title: '第三步 · 查看荣誉排行榜',
    text: '最后请点击上方高亮的「排行榜」按钮，看看哪里可以查看大家的实时名次。'
  },
  {
    selector: '#view-leaderboard .card',
    mode: 'next',
    btnText: '前往题库开始练习',
    isFinal: true,
    title: '随时追踪名次 · 冲击领奖台',
    text: '这里可自由切换「挑战日榜」「挑战周榜」和各「题库榜」。推荐你现在先完成一个专项题库熟悉内容，再回来尝试每日挑战！'
  }
];

const tour = { active: false, index: 0 };

function startTour() {
  if (tour.active) return;
  tour.active = true;
  tour.index = 0;
  $('tour-layer').classList.remove('hidden');
  goTourStep(0);
}

function stopTour() {
  tour.active = false;
  $('tour-layer').classList.add('hidden');
}

function goTourStep(idx) {
  if (!tour.active) return;
  if (idx >= TOUR_STEPS.length) {
    finishTour();
    return;
  }
  tour.index = idx;
  const step = TOUR_STEPS[idx];

  $('tour-step-badge').textContent = `新手引导 · ${idx + 1} / ${TOUR_STEPS.length}`;
  $('tour-title').textContent = step.title;
  $('tour-text').textContent = step.text;

  const nextBtn = $('tour-next-btn');
  const clickHint = $('tour-click-hint');
  if (step.mode === 'click') {
    nextBtn.classList.add('hidden');
    clickHint.classList.remove('hidden');
  } else {
    clickHint.classList.add('hidden');
    nextBtn.textContent = step.btnText || '下一步';
    nextBtn.classList.remove('hidden');
  }

  requestAnimationFrame(() => positionTourSpotlight());
}

function positionTourSpotlight() {
  if (!tour.active) return;
  const step = TOUR_STEPS[tour.index];
  const target = document.querySelector(step.selector);
  if (!target) return;

  const rawRect = target.getBoundingClientRect();
  if (rawRect.top < 0 || rawRect.bottom > window.innerHeight) {
    target.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }

  const r = target.getBoundingClientRect();
  const pad = step.mode === 'click' ? 6 : 8;
  const top = Math.max(0, r.top - pad);
  const left = Math.max(0, r.left - pad);
  const width = Math.min(window.innerWidth - left, r.width + pad * 2);
  const height = Math.min(window.innerHeight - top, r.height + pad * 2);
  const right = left + width;
  const bottom = top + height;

  // 四块遮罩围出精准镂空，确保目标按钮可原生点击且不受导航栏层级限制
  Object.assign($('tour-mask-top').style, { top: '0px', left: '0px', width: '100vw', height: `${top}px` });
  Object.assign($('tour-mask-bottom').style, { top: `${bottom}px`, left: '0px', width: '100vw', height: `${Math.max(0, window.innerHeight - bottom)}px` });
  Object.assign($('tour-mask-left').style, { top: `${top}px`, left: '0px', width: `${left}px`, height: `${height}px` });
  Object.assign($('tour-mask-right').style, { top: `${top}px`, left: `${right}px`, width: `${Math.max(0, window.innerWidth - right)}px`, height: `${height}px` });

  const ring = $('tour-ring');
  Object.assign(ring.style, { top: `${top}px`, left: `${left}px`, width: `${width}px`, height: `${height}px` });
  ring.classList.toggle('click-pulse', step.mode === 'click');
  ring.classList.toggle('block-clicks', step.mode !== 'click');

  // 智能定位气泡（优先在下方，空间不足自动切到上方或屏幕底部安全区）
  const pop = $('tour-popover');
  const popW = pop.offsetWidth || 320;
  const popH = pop.offsetHeight || 168;
  const gap = 14;
  let popTop = bottom + gap;
  if (popTop + popH > window.innerHeight - 12) {
    popTop = top - popH - gap;
  }
  if (popTop < 12) {
    popTop = Math.max(12, window.innerHeight - popH - 16);
  }
  let popLeft = left + width / 2 - popW / 2;
  popLeft = Math.max(12, Math.min(popLeft, window.innerWidth - popW - 12));

  pop.style.top = `${popTop}px`;
  pop.style.left = `${popLeft}px`;
}

async function finishTour() {
  stopTour();
  if (state.dailyStatus) state.dailyStatus.has_seen_tutorial = true;
  sb.rpc('mark_tutorial_seen').then(() => {});
  showView('banks');
}

$('tour-next-btn').addEventListener('click', () => {
  const step = TOUR_STEPS[tour.index];
  if (step && step.isFinal) {
    finishTour();
  } else {
    goTourStep(tour.index + 1);
  }
});

window.addEventListener('resize', () => {
  if (tour.active) positionTourSpotlight();
});
window.addEventListener('scroll', () => {
  if (tour.active) positionTourSpotlight();
}, { passive: true });

// ========== 3. 登录页交互、账号登录与修改密码 ==========
(function setAuthGreeting() {
  const h = new Date().getHours();
  const hello = h < 6 ? '夜深了' : h < 12 ? '上午好' : h < 14 ? '中午好' : h < 18 ? '下午好' : '晚上好';
  const el = $('auth-greeting');
  if (el) el.textContent = `${hello}，请使用用户名或工号登录`;
})();

$('toggle-pwd-btn')?.addEventListener('click', () => {
  const inp = $('auth-password');
  const isPwd = inp.type === 'password';
  inp.type = isPwd ? 'text' : 'password';
  $('eye-icon').innerHTML = isPwd
    ? '<path d="M17.94 17.94A10.94 10.94 0 0 1 12 19c-6.5 0-10-7-10-7a20.8 20.8 0 0 1 5.06-5.94"/><path d="M9.9 4.24A10.94 10.94 0 0 1 12 5c6.5 0 10 7 10 7a20.9 20.9 0 0 1-3.17 4.26"/><line x1="1" y1="1" x2="23" y2="23"/>'
    : '<path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7-10-7-10-7Z"/><circle cx="12" cy="12" r="3"/>';
});

function triggerAuthError(text) {
  const msgEl = $('auth-msg');
  msgEl.className = 'form-msg';
  msgEl.textContent = text;
  const card = $('auth-card');
  if (card) {
    card.classList.remove('shake');
    void card.offsetWidth;
    card.classList.add('shake');
  }
}

$('auth-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const identifier = $('auth-email').value.trim();
  const password = $('auth-password').value;
  const msgEl = $('auth-msg');
  const submitBtn = $('auth-submit');

  msgEl.classList.add('hidden');
  submitBtn.disabled = true;
  submitBtn.textContent = '登录中...';

  try {
    let loginEmail = identifier;
    if (!identifier.includes('@')) {
      const { data: resolved, error: resolveErr } = await sb.rpc('resolve_login_email', {
        p_identifier: identifier
      });
      if (resolveErr || !resolved) {
        triggerAuthError('账号或密码错误，请重试');
        return;
      }
      loginEmail = resolved;
    }

    const { error } = await sb.auth.signInWithPassword({ email: loginEmail, password });
    if (error) {
      triggerAuthError('账号或密码错误，请重试');
    } else {
      $('auth-form').reset();
      markActive(true);
      await initSession();
    }
  } finally {
    submitBtn.disabled = false;
    submitBtn.textContent = '登录';
  }
});

$('logout-btn').addEventListener('click', () => performLogout());

$('open-pwd-btn').addEventListener('click', () => {
  $('pwd-form').reset();
  $('pwd-msg').classList.add('hidden');
  $('pwd-modal').classList.remove('hidden');
});
$('close-pwd-btn').addEventListener('click', () => $('pwd-modal').classList.add('hidden'));
$('pwd-modal').addEventListener('click', (e) => {
  if (e.target === $('pwd-modal')) $('pwd-modal').classList.add('hidden');
});

$('pwd-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const newPwd = $('new-pwd').value;
  const confirmPwd = $('confirm-pwd').value;
  const msgEl = $('pwd-msg');

  if (newPwd !== confirmPwd) {
    msgEl.className = 'form-msg';
    msgEl.textContent = '两次输入的新密码不一致';
    return;
  }
  const { error } = await sb.auth.updateUser({ password: newPwd });
  if (error) {
    msgEl.className = 'form-msg';
    msgEl.textContent = `修改失败：${error.message}`;
  } else {
    msgEl.className = 'form-msg ok';
    msgEl.textContent = '密码已更新，下次请使用新密码登录';
    setTimeout(() => $('pwd-modal').classList.add('hidden'), 1200);
  }
});

async function initSession() {
  const { data: { session } } = await sb.auth.getSession();
  if (!session) {
    $('navbar').classList.add('hidden');
    showView('auth');
    return;
  }
  if (!isMobileDevice && isIdleExpired()) {
    await performLogout('长时间未操作，已自动安全退出，请重新登录');
    return;
  }
  state.user = session.user;
  markActive(true);

  const { data: profile } = await sb.from('profiles').select('*').eq('id', state.user.id).single();
  state.profile = profile || { nickname: state.user.email.split('@')[0], role: 'user' };

  $('user-name').textContent = state.profile.nickname;
  $('nav-admin').classList.toggle('hidden', state.profile.role !== 'admin');
  $('navbar').classList.remove('hidden');
  showView('daily');
}

// ========== 4. 每日挑战首页（新手锁定 + 未做题库实时检测） ==========
async function loadDailyStatus() {
  const { data, error } = await sb.rpc('get_daily_status', { p_tz: getTz() });
  const heroCard = $('daily-hero-card');
  const lockPill = $('daily-lock-pill');
  const lockActions = $('daily-lock-actions');
  const newBankBanner = $('daily-new-bank-banner');
  const doneBox = $('daily-done-box');
  const startBtn = $('start-daily-btn');

  doneBox.classList.add('hidden');
  newBankBanner.classList.add('hidden');
  lockPill.classList.add('hidden');
  lockActions.classList.add('hidden');
  heroCard.classList.remove('is-locked');
  startBtn.classList.remove('hidden');
  startBtn.disabled = false;

  if (error || !data) return;
  state.dailyStatus = data;

  $('daily-date-pill').textContent = data.challenge_date;

  const completedBankCount = Number(data.completed_bank_count || 0);
  const hasSeenTutorial = Boolean(data.has_seen_tutorial);
  const unpracticedBanks = Array.isArray(data.unpracticed_banks) ? data.unpracticed_banks : [];

  // 规则 1：从未完成过任何专项题库且今日未开始 -> 灰色锁定每日挑战
  if (completedBankCount === 0 && data.status === 'none') {
    heroCard.classList.add('is-locked');
    lockPill.classList.remove('hidden');
    lockActions.classList.remove('hidden');
    $('daily-title').textContent = '每日挑战（暂未解锁）';
    $('daily-desc').textContent = '请先完成任意 1 个专项题库练习，熟悉运营标准后将自动解锁每日挑战。';
    startBtn.textContent = '完成任意题库后解锁';
    startBtn.disabled = true;

    // 首次登录且未看过教程 -> 自动启动游戏式聚光灯引导
    if (!hasSeenTutorial && !tour.active) {
      setTimeout(() => startTour(), 260);
    } else if (tour.active) {
      setTimeout(() => positionTourSpotlight(), 80);
    }
    return;
  }

  // 规则 2：已解锁且存在完全没做过的题库 -> 页面醒目提示
  if (unpracticedBanks.length > 0 && data.status === 'none') {
    newBankBanner.textContent = `提示：当前有尚未练习的题库「${unpracticedBanks.join('、')}」，直接挑战可能会碰到陌生题目。`;
    newBankBanner.classList.remove('hidden');
  }

  if (data.status === 'done') {
    $('daily-title').textContent = '今日挑战已完成';
    $('daily-desc').textContent = '从全部题库随机抽取 5 道题，全员题目一致，每人每日仅限挑战 1 次。';
    const blankInfo = data.total_blanks ? `（答对 ${data.correct_blanks} / ${data.total_blanks} 空）` : '';
    doneBox.textContent = `今日得分：${data.score} / 100 分${blankInfo}`;
    doneBox.classList.remove('hidden');
    startBtn.classList.add('hidden');
  } else if (data.status === 'in_progress') {
    $('daily-title').textContent = '每日挑战';
    $('daily-desc').textContent = `今日挑战进行中（已完成 ${data.current_index} / ${data.total} 题），点击下方按钮可从断点继续。`;
    startBtn.textContent = '继续今日挑战';
  } else {
    $('daily-title').textContent = '每日挑战';
    $('daily-desc').textContent = '从全部题库随机抽取 5 道题，全员题目一致，每人每日仅限挑战 1 次。';
    startBtn.textContent = '开始今日挑战';
  }
}

$('lock-goto-banks-btn').addEventListener('click', () => showView('banks'));
$('replay-tutorial-btn').addEventListener('click', () => startTour());

// 点击“开始今日挑战”时实时复检未做题库，有则弹窗二次确认
$('start-daily-btn').addEventListener('click', async () => {
  const startBtn = $('start-daily-btn');
  const prevText = startBtn.textContent;
  startBtn.disabled = true;
  startBtn.textContent = '检查题库状态...';

  try {
    const { data } = await sb.rpc('get_daily_status', { p_tz: getTz() });
    if (data) {
      state.dailyStatus = data;
      const completedCount = Number(data.completed_bank_count || 0);
      const unpracticed = Array.isArray(data.unpracticed_banks) ? data.unpracticed_banks : [];

      if (completedCount === 0 && data.status === 'none') {
        loadDailyStatus();
        return;
      }

      if (unpracticed.length > 0 && data.status === 'none') {
        $('new-bank-tags').innerHTML = unpracticed
          .map((cat) => `<span class="new-bank-tag">${escapeHtml(cat)}</span>`)
          .join('');
        $('new-bank-modal').classList.remove('hidden');
        return;
      }
    }
    await startDailyChallenge();
  } finally {
    if (!$('daily-hero-card').classList.contains('is-locked')) {
      startBtn.disabled = false;
      startBtn.textContent = prevText;
    }
  }
});

$('close-new-bank-btn').addEventListener('click', () => $('new-bank-modal').classList.add('hidden'));
$('new-bank-modal').addEventListener('click', (e) => {
  if (e.target === $('new-bank-modal')) $('new-bank-modal').classList.add('hidden');
});
$('modal-goto-banks-btn').addEventListener('click', () => {
  $('new-bank-modal').classList.add('hidden');
  showView('banks');
});
$('modal-continue-daily-btn').addEventListener('click', () => {
  $('new-bank-modal').classList.add('hidden');
  startDailyChallenge();
});

$('daily-rank-btn').addEventListener('click', () => {
  state.rankRange = 'day';
  showView('leaderboard');
});

async function startDailyChallenge() {
  const { data, error } = await sb.rpc('start_daily_challenge', { p_tz: getTz() });
  if (error || !data) {
    alert(`开启每日挑战失败：${error?.message || '未知错误'}`);
    return;
  }
  if (data.empty) {
    alert('题库暂无题目，请管理员先导入题目。');
    return;
  }
  if (data.already_done) {
    loadDailyStatus();
    return;
  }
  launchQuizRunner({
    sessionId: data.session_id,
    mode: 'daily',
    category: null,
    questions: data.questions,
    startIndex: data.current_index || 0,
    combo: data.combo || 0,
    elapsedSec: data.elapsed_sec || 0
  });
}

// ========== 5. 题库列表页 ==========
async function loadBanks() {
  const { data, error } = await sb.rpc('get_question_banks');
  const box = $('banks-list');
  if (error) {
    box.innerHTML = `<p class="muted">加载题库失败：${escapeHtml(error.message)}</p>`;
    return;
  }
  state.banks = data || [];
  if (state.banks.length === 0) {
    box.innerHTML = '<p class="muted" style="text-align:center;padding:24px 0;">暂无可用题库。</p>';
    return;
  }

  box.innerHTML = '';
  state.banks.forEach((b) => {
    const card = document.createElement('div');
    card.className = 'bank-card';
    const bestText = b.best_score !== null && b.best_score !== undefined
      ? ` · 我的最佳：${b.best_score} 分 (${b.best_duration}s)`
      : ' · 尚未挑战';
    card.innerHTML = `
      <div>
        <div class="bank-title">${escapeHtml(b.category)}</div>
        <div class="bank-meta">共 ${b.question_count} 题${bestText}</div>
      </div>
      <div class="bank-actions">
        <button class="btn ghost sm" data-action="rank">查看排名</button>
        <button class="btn primary sm" data-action="start">开始测试</button>
      </div>`;
    card.querySelector('[data-action="start"]').onclick = () => startBankQuiz(b.category);
    card.querySelector('[data-action="rank"]').onclick = () => {
      state.rankRange = 'bank';
      state.rankCategory = b.category;
      showView('leaderboard');
    };
    box.appendChild(card);
  });

  if (tour.active) {
    setTimeout(() => positionTourSpotlight(), 80);
  }
}

async function startBankQuiz(category) {
  const { data, error } = await sb.rpc('start_bank_quiz', { p_category: category });
  if (error || !data || data.empty) {
    alert(error ? `开启题库失败：${error.message}` : '该题库暂无题目。');
    return;
  }
  launchQuizRunner({
    sessionId: data.session_id,
    mode: 'bank',
    category: data.category,
    questions: data.questions,
    startIndex: 0,
    combo: 0,
    elapsedSec: 0
  });
}

// ========== 6. 通用答题界面、动效反馈与退出逻辑 ==========
function launchQuizRunner({ sessionId, mode, category, questions, startIndex, combo, elapsedSec }) {
  ['auth', 'daily', 'banks', 'leaderboard', 'admin'].forEach((v) => $(`view-${v}`).classList.add('hidden'));
  $('view-play').classList.remove('hidden');
  $('quiz-play').classList.remove('hidden');
  $('quiz-result').classList.add('hidden');

  state.sessionId = sessionId;
  state.quizMode = mode;
  state.quizCategory = category;
  state.questions = questions;
  state.quizIndex = startIndex;
  state.lastResult = null;
  state.startTime = Date.now() - elapsedSec * 1000;

  $('quiz-mode-badge').textContent = mode === 'daily' ? '每日挑战' : category;
  updateComboBadge(combo);

  clearInterval(state.timerId);
  const tick = () => {
    const sec = Math.max(0, Math.floor((Date.now() - state.startTime) / 1000));
    const m = String(Math.floor(sec / 60)).padStart(2, '0');
    const s = String(sec % 60).padStart(2, '0');
    $('quiz-timer').textContent = `${m}:${s}`;
  };
  tick();
  state.timerId = setInterval(tick, 500);

  renderQuestion();
}

function updateComboBadge(combo) {
  const el = $('quiz-combo');
  if (combo >= 2) {
    el.textContent = combo >= 3 ? `连对 ${combo} · 手感火热` : `连对 ${combo}`;
    el.classList.remove('hidden', 'combo-pop', 'combo-hot');
    if (combo >= 3) el.classList.add('combo-hot');
    void el.offsetWidth;
    el.classList.add('combo-pop');
  } else {
    el.classList.add('hidden');
    el.classList.remove('combo-hot', 'combo-pop');
  }
}

function triggerCardFeedback(isCorrect) {
  const card = $('quiz-play');
  if (!card) return;
  card.classList.remove('flash-ok', 'flash-bad');
  void card.offsetWidth;
  card.classList.add(isCorrect ? 'flash-ok' : 'flash-bad');
}

$('exit-quiz-btn').addEventListener('click', () => {
  const msg = state.quizMode === 'daily'
    ? '确定暂时退出每日挑战吗？当前进度会保留，今天随时可以继续完成。'
    : '确定退出当前题库测试吗？未完成的作答不会计入排行榜。';
  if (!confirm(msg)) return;
  showView(state.quizMode === 'daily' ? 'daily' : 'banks');
});

function renderQuestion() {
  const q = state.questions[state.quizIndex];
  const total = state.questions.length;
  $('quiz-progress-text').textContent = `${state.quizIndex + 1} / ${total}`;
  $('quiz-progress-bar').style.width = `${((state.quizIndex + 1) / total) * 100}%`;
  $('q-feedback').classList.add('hidden');

  const optBox = $('q-options');
  const fillBox = $('q-fill-box');
  const clozeBox = $('q-cloze-box');
  const clozeSubmit = $('q-cloze-submit');

  optBox.innerHTML = '';
  clozeBox.innerHTML = '';
  optBox.classList.add('hidden');
  fillBox.classList.add('hidden');
  clozeBox.classList.add('hidden');
  clozeSubmit.classList.add('hidden');

  if (q.type === 'choice') {
    $('q-type-tag').textContent = '选择题';
    $('q-content').textContent = q.content;
    optBox.classList.remove('hidden');
    (q.options || []).forEach((opt) => {
      const btn = document.createElement('button');
      btn.className = 'opt-btn';
      btn.textContent = opt;
      btn.onclick = () => submitAnswer(opt, btn);
      optBox.appendChild(btn);
    });
  } else if (q.type === 'fill') {
    $('q-type-tag').textContent = '填空题';
    $('q-content').textContent = q.content;
    fillBox.classList.remove('hidden');
    $('q-fill-input').value = '';
    $('q-fill-input').disabled = false;
    $('q-fill-submit').disabled = false;
    $('q-fill-input').focus();
  } else if (q.type === 'cloze') {
    $('q-type-tag').textContent = '补全信息';
    $('q-content').textContent = '请根据运营标准补全以下空白处：';
    clozeBox.classList.remove('hidden');
    clozeSubmit.classList.remove('hidden');
    clozeSubmit.disabled = false;

    const blanksMeta = Array.isArray(q.options) ? q.options : [];
    const parts = q.content.split(/(\{\{\d+\}\})/g);
    parts.forEach((part) => {
      const match = part.match(/^\{\{(\d+)\}\}$/);
      if (!match) {
        clozeBox.appendChild(document.createTextNode(part));
      } else {
        const idx = Number(match[1]);
        const meta = blanksMeta[idx] || { kind: 'text' };
        if (meta.kind === 'time') {
          const sel = document.createElement('select');
          sel.className = 'cloze-select';
          sel.dataset.idx = idx;
          if (Array.isArray(meta.choices) && meta.choices.length > 0) {
            sel.innerHTML = '<option value="">选时间</option>' +
              meta.choices.map((t) => `<option value="${escapeHtml(t)}">${escapeHtml(t)}</option>`).join('');
          } else {
            sel.innerHTML = FALLBACK_TIME_OPTIONS_HTML;
          }
          clozeBox.appendChild(sel);
        } else {
          const inp = document.createElement('input');
          inp.type = 'text';
          inp.className = `cloze-input ${meta.size || ''}`.trim();
          inp.dataset.idx = idx;
          inp.placeholder = '填写';
          inp.autocomplete = 'off';
          clozeBox.appendChild(inp);
        }
      }
    });
  }
}

$('q-fill-submit').addEventListener('click', () => {
  const val = $('q-fill-input').value.trim();
  if (!val) return;
  submitAnswer(val, null);
});
$('q-fill-input').addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !$('q-fill-submit').disabled) $('q-fill-submit').click();
});

$('q-cloze-submit').addEventListener('click', () => {
  const fields = Array.from($('q-cloze-box').querySelectorAll('[data-idx]'))
    .sort((a, b) => Number(a.dataset.idx) - Number(b.dataset.idx));
  const values = fields.map((el) => el.value.trim());
  if (values.some((v) => !v)) {
    alert('请先完成所有空白处的填写或选择再提交');
    return;
  }
  submitAnswer(JSON.stringify(values), null);
});

async function submitAnswer(userAns, clickedBtn) {
  const q = state.questions[state.quizIndex];

  if (q.type === 'choice') {
    document.querySelectorAll('.opt-btn').forEach((btn) => (btn.disabled = true));
  } else if (q.type === 'fill') {
    $('q-fill-input').disabled = true;
    $('q-fill-submit').disabled = true;
  } else if (q.type === 'cloze') {
    $('q-cloze-box').querySelectorAll('[data-idx]').forEach((el) => (el.disabled = true));
    $('q-cloze-submit').disabled = true;
  }

  const { data, error } = await sb.rpc('submit_quiz_answer', {
    p_session_id: state.sessionId,
    p_question_id: q.id,
    p_user_answer: userAns
  });

  if (error || !data) {
    alert(`判分请求失败：${error?.message || '未知错误'}`);
    return;
  }

  state.lastResult = data;

  if (q.type === 'choice') {
    document.querySelectorAll('.opt-btn').forEach((btn) => {
      if (btn.textContent.trim().toLowerCase() === data.correct_answer.trim().toLowerCase()) {
        btn.classList.add('correct');
      }
    });
    if (!data.is_correct && clickedBtn) clickedBtn.classList.add('wrong');
  } else if (q.type === 'cloze' && Array.isArray(data.blank_results)) {
    $('q-cloze-box').querySelectorAll('[data-idx]').forEach((el) => {
      const idx = Number(el.dataset.idx);
      el.classList.add(data.blank_results[idx] ? 'cloze-correct' : 'cloze-wrong');
    });
  }

  updateComboBadge(data.combo);
  triggerCardFeedback(data.is_correct);

  const fbTitle = $('q-feedback-title');
  fbTitle.textContent = data.is_correct ? '全部正确' : `有误 · 正确内容：${data.correct_answer}`;
  fbTitle.className = `feedback-title ${data.is_correct ? 'ok' : 'bad'}`;
  $('q-feedback-exp').textContent = data.explanation || '已记录本题结果。';
  $('next-q-btn').textContent = data.finished ? '查看成绩' : '下一题';
  $('q-feedback').classList.remove('hidden');
}

$('next-q-btn').addEventListener('click', () => {
  if (state.lastResult && state.lastResult.finished) {
    showResult();
  } else {
    state.quizIndex++;
    renderQuestion();
  }
});

// ========== 结算页分数滚动、礼花与战报 ==========
function animateScoreNumber(el, targetScore) {
  const duration = targetScore > 0 ? 780 : 100;
  const start = performance.now();
  el.classList.remove('score-pop', 'score-gold');

  function frame(now) {
    const progress = Math.min(1, (now - start) / duration);
    const eased = progress === 1 ? 1 : 1 - Math.pow(2, -10 * progress);
    const current = Math.round(eased * targetScore);
    el.textContent = `${current} 分`;
    if (progress < 1) {
      requestAnimationFrame(frame);
    } else {
      el.textContent = `${targetScore} 分`;
      if (targetScore >= 90) el.classList.add('score-gold');
      el.classList.add('score-pop');
    }
  }
  requestAnimationFrame(frame);
}

function launchConfetti(intensity = 'good') {
  const canvas = document.createElement('canvas');
  canvas.className = 'confetti-canvas';
  document.body.appendChild(canvas);
  const ctx = canvas.getContext('2d');
  const dpr = Math.min(window.devicePixelRatio || 1, 2);

  const resize = () => {
    canvas.width = window.innerWidth * dpr;
    canvas.height = window.innerHeight * dpr;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  };
  resize();

  const colors = intensity === 'full'
    ? ['#d4a644', '#f3d27a', '#18181b', '#059669', '#4f46e5', '#f59e0b']
    : ['#d4a644', '#f3d27a', '#4f46e5', '#10b981'];

  const particles = [];
  const spawnBurst = (count, originY = 0.32) => {
    for (let i = 0; i < count; i++) {
      const fromLeft = i % 2 === 0;
      const angle = fromLeft
        ? (-Math.PI / 3) + (Math.random() - 0.5) * 0.9
        : (-2 * Math.PI / 3) + (Math.random() - 0.5) * 0.9;
      const speed = 7 + Math.random() * 9;
      particles.push({
        x: fromLeft ? window.innerWidth * 0.18 : window.innerWidth * 0.82,
        y: window.innerHeight * originY,
        vx: Math.cos(angle) * speed,
        vy: Math.sin(angle) * speed - 2,
        w: 6 + Math.random() * 5,
        h: 4 + Math.random() * 4,
        color: colors[Math.floor(Math.random() * colors.length)],
        rot: Math.random() * Math.PI * 2,
        vRot: (Math.random() - 0.5) * 0.24,
        alpha: 1
      });
    }
  };

  spawnBurst(intensity === 'full' ? 75 : 42, 0.36);
  if (intensity === 'full') {
    setTimeout(() => spawnBurst(55, 0.28), 360);
  }

  const startTime = performance.now();
  const maxDuration = intensity === 'full' ? 3200 : 2300;

  function loop(now) {
    const elapsed = now - startTime;
    ctx.clearRect(0, 0, window.innerWidth, window.innerHeight);

    for (let i = particles.length - 1; i >= 0; i--) {
      const p = particles[i];
      p.x += p.vx;
      p.y += p.vy;
      p.vy += 0.24;
      p.vx *= 0.985;
      p.rot += p.vRot;
      if (elapsed > maxDuration - 700) {
        p.alpha = Math.max(0, p.alpha - 0.035);
      }

      ctx.save();
      ctx.globalAlpha = p.alpha;
      ctx.translate(p.x, p.y);
      ctx.rotate(p.rot);
      ctx.fillStyle = p.color;
      ctx.fillRect(-p.w / 2, -p.h / 2, p.w, p.h);
      ctx.restore();
    }

    if (elapsed < maxDuration) {
      requestAnimationFrame(loop);
    } else {
      canvas.remove();
    }
  }
  requestAnimationFrame(loop);
}

function getScoreTier(score) {
  if (score === 100) return { title: '完美通关 · 运营标杆', sub: '每一处细节都精准无误，直接领跑榜单！' };
  if (score >= 90) return { title: '表现惊艳 · 稳居前列', sub: '离满分仅一步之遥，保持这个状态！' };
  if (score >= 80) return { title: '发挥出色 · 扎实过关', sub: '大部分运营标准已牢记于心，冲榜很有希望。' };
  if (score >= 60) return { title: '稳步提升 · 再刷一轮', sub: '记下刚才标红的几处细节，下一轮轻松突破 90 分。' };
  return { title: '完成热身 · 渐入佳境', sub: '熟悉题型后分数会涨得很快，建议再来一轮巩固。' };
}

function showResult() {
  clearInterval(state.timerId);
  const res = state.lastResult;
  $('quiz-play').classList.add('hidden');
  $('quiz-result').classList.remove('hidden');

  const isDaily = state.quizMode === 'daily';
  $('res-mode-pill').textContent = isDaily ? '每日挑战完成' : `${state.quizCategory} · 练习完成`;

  const scoreEl = $('res-score');
  animateScoreNumber(scoreEl, res.score);

  const tier = getScoreTier(res.score);
  const accuracy = res.total_blanks ? Math.round((res.correct_blanks / res.total_blanks) * 100) : 0;
  $('res-detail').innerHTML = `
    <div class="result-tier-title">${tier.title}</div>
    <div class="result-tier-sub">${tier.sub}</div>
    <div class="result-stats">
      <div class="result-stat-item">
        <div class="result-stat-val mono">${res.correct_blanks} / ${res.total_blanks}</div>
        <div class="result-stat-label">答对空数</div>
      </div>
      <div class="result-stat-item">
        <div class="result-stat-val mono">${accuracy}%</div>
        <div class="result-stat-label">精准度</div>
      </div>
      <div class="result-stat-item">
        <div class="result-stat-val mono">${res.duration_sec}s</div>
        <div class="result-stat-label">本次耗时</div>
      </div>
    </div>`;

  const rankHint = $('res-rank-hint');
  if (!isDaily && res.bank_rank) {
    rankHint.textContent = `你在「${state.quizCategory}」题库当前排名：第 ${res.bank_rank} 名 / 共 ${res.bank_total_users} 人`;
    rankHint.classList.remove('hidden');
  } else {
    rankHint.classList.add('hidden');
  }

  $('retry-quiz-btn').classList.toggle('hidden', isDaily);
  $('goto-rank-btn').textContent = isDaily ? '查看挑战日榜' : '查看本题库排行榜';

  if (res.score === 100) {
    launchConfetti('full');
  } else if (res.score >= 80) {
    launchConfetti('good');
  }
}

$('retry-quiz-btn').addEventListener('click', () => {
  if (state.quizMode === 'bank' && state.quizCategory) {
    startBankQuiz(state.quizCategory);
  }
});

$('goto-rank-btn').addEventListener('click', () => {
  if (state.quizMode === 'bank') {
    state.rankRange = 'bank';
    state.rankCategory = state.quizCategory;
  } else {
    state.rankRange = 'day';
  }
  showView('leaderboard');
});

$('back-home-btn').addEventListener('click', () => {
  showView(state.quizMode === 'daily' ? 'daily' : 'banks');
});

// ========== 7. 排行榜（领奖台荣誉铭牌风：挑战日榜 / 挑战周榜 / 题库榜） ==========
document.querySelectorAll('#rank-tabs .seg-btn').forEach((btn) => {
  btn.addEventListener('click', () => {
    openLeaderboardView(btn.dataset.range, state.rankCategory);
  });
});

$('rank-bank-select').addEventListener('change', (e) => {
  state.rankCategory = e.target.value;
  loadLeaderboard('bank', state.rankCategory);
});

async function openLeaderboardView(range, preferredCategory) {
  state.rankRange = range || 'day';
  document.querySelectorAll('#rank-tabs .seg-btn').forEach((b) => {
    b.classList.toggle('active', b.dataset.range === state.rankRange);
  });

  const bankBar = $('rank-bank-bar');
  if (state.rankRange === 'bank') {
    bankBar.classList.remove('hidden');
    if (state.banks.length === 0) {
      const { data } = await sb.rpc('get_question_banks');
      state.banks = data || [];
    }
    const sel = $('rank-bank-select');
    sel.innerHTML = state.banks.map((b) => `<option value="${escapeHtml(b.category)}">${escapeHtml(b.category)}</option>`).join('');
    if (preferredCategory && state.banks.some((b) => b.category === preferredCategory)) {
      state.rankCategory = preferredCategory;
    } else if (state.banks.length > 0) {
      state.rankCategory = state.banks[0].category;
    }
    sel.value = state.rankCategory || '';
    await loadLeaderboard('bank', state.rankCategory);
  } else {
    bankBar.classList.add('hidden');
    await loadLeaderboard(state.rankRange, null);
  }
}

const CROWN_SVG = `<svg class="podium-crown" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
  <path d="M5 17h14l1.5-9.5-4.7 3.7L12 5l-3.8 6.2L3.5 7.5 5 17zm0 2a1 1 0 0 0 0 2h14a1 1 0 1 0 0-2H5z"/>
</svg>`;

async function loadLeaderboard(range, category) {
  const { data, error } = await sb.rpc('get_leaderboard', {
    p_range: range,
    p_tz: getTz(),
    p_category: range === 'bank' ? category : null
  });

  const podiumEl = $('podium');
  const listEl = $('rank-list');
  const myBar = $('my-rank-bar');

  if (error) {
    podiumEl.classList.add('hidden');
    listEl.innerHTML = `<p class="muted" style="text-align:center;padding:24px 0;">加载排行榜失败：${escapeHtml(error.message)}</p>`;
    myBar.classList.add('hidden');
    return;
  }

  const list = data || [];
  if (list.length === 0) {
    podiumEl.classList.add('hidden');
    listEl.innerHTML = '<p class="muted" style="text-align:center;padding:28px 0;">领奖台虚位以待，完成一轮即可率先登顶！</p>';
    myBar.classList.add('hidden');
    if (tour.active) setTimeout(() => positionTourSpotlight(), 80);
    return;
  }

  podiumEl.classList.remove('hidden');
  // 领奖台视觉顺序：左 2、中 1、右 3
  const top3Order = [1, 0, 2];
  podiumEl.innerHTML = top3Order.map((idx) => {
    const rankNum = idx + 1;
    const item = list[idx];
    if (!item) {
      return `
        <div class="podium-slot rank-${rankNum} empty">
          <div class="podium-user">
            <div class="podium-name">虚位以待</div>
            <div class="podium-time">等你挑战</div>
          </div>
          <div class="podium-base">${rankNum}</div>
        </div>`;
    }
    const isMe = item.user_id === state.user.id;
    return `
      <div class="podium-slot rank-${rankNum} ${isMe ? 'is-me' : ''}">
        <div class="podium-user">
          ${rankNum === 1 ? CROWN_SVG : ''}
          <div class="podium-name-wrap">
            <span class="podium-name" title="${escapeHtml(item.nickname)}">${escapeHtml(item.nickname)}</span>
            ${isMe ? '<span class="me-badge">我</span>' : ''}
          </div>
          <div class="podium-score mono">${item.score}<span>分</span></div>
          <div class="podium-time mono">${item.duration}s</div>
        </div>
        <div class="podium-base">${rankNum}</div>
      </div>`;
  }).join('');

  listEl.innerHTML = list.slice(3).map((item, i) => {
    const isMe = item.user_id === state.user.id;
    return `
      <div class="rank-row ${isMe ? 'me' : ''}">
        <div class="rank-left">
          <span class="rank-num mono">${i + 4}</span>
          <span class="rank-row-name">${escapeHtml(item.nickname)}</span>
          ${isMe ? '<span class="me-badge">我</span>' : ''}
        </div>
        <div class="rank-row-stat mono">
          <strong>${item.score} 分</strong>
          <span class="muted">${item.duration}s</span>
        </div>
      </div>`;
  }).join('');

  const myIdx = list.findIndex((x) => x.user_id === state.user.id);
  if (myIdx !== -1) {
    const me = list[myIdx];
    let gapText = '';
    if (myIdx === 0) {
      if (list[1]) {
        const leadScore = me.score - list[1].score;
        gapText = leadScore > 0
          ? `领先第 2 名 ${leadScore} 分`
          : `与第 2 名同分，快 ${Math.max(1, list[1].duration - me.duration)} 秒`;
      } else {
        gapText = '独占榜首，等待挑战者';
      }
    } else if (myIdx === 3) {
      const third = list[2];
      const diff = third.score - me.score;
      gapText = diff > 0
        ? `距领奖台仅差 ${diff} 分`
        : `距领奖台仅差 ${Math.max(1, me.duration - third.duration)} 秒`;
    } else {
      const prev = list[myIdx - 1];
      const diff = prev.score - me.score;
      gapText = diff > 0
        ? `超越前一名还差 ${diff} 分`
        : `同分差 ${Math.max(1, me.duration - prev.duration)} 秒即可反超`;
    }
    myBar.innerHTML = `<span>我的位置：第 ${myIdx + 1} 名（${me.score} 分 · ${me.duration}s）</span><span class="my-rank-gap">${gapText}</span>`;
    myBar.classList.remove('hidden');
  } else {
    myBar.innerHTML = `<span>当前尚未上榜</span><span class="my-rank-gap">完成一轮即可冲击领奖台</span>`;
    myBar.classList.remove('hidden');
  }

  if (tour.active) {
    setTimeout(() => positionTourSpotlight(), 80);
  }
}

// ========== 8. 管理员题库管理（仅查看筛选与删除） ==========
$('adm-cat-filter').addEventListener('change', renderAdminList);

async function loadAdminQuestions() {
  const { data } = await sb.from('questions').select('*').order('id', { ascending: true });
  state.adminQuestions = data || [];
  const cats = Array.from(new Set(state.adminQuestions.map((q) => q.category || '未分类')));
  const sel = $('adm-cat-filter');
  const prev = sel.value;
  sel.innerHTML = '<option value="ALL">全部题库</option>' +
    cats.map((c) => `<option value="${escapeHtml(c)}">${escapeHtml(c)}</option>`).join('');
  if (prev && (prev === 'ALL' || cats.includes(prev))) sel.value = prev;
  renderAdminList();
}

function renderAdminList() {
  const filter = $('adm-cat-filter').value;
  const list = filter === 'ALL'
    ? state.adminQuestions
    : state.adminQuestions.filter((q) => (q.category || '未分类') === filter);
  const typeLabel = { choice: '选择', fill: '填空', cloze: '复合填空' };
  $('adm-count').textContent = `${list.length} 题`;
  $('adm-list').innerHTML = list.map((q) => `
    <div class="adm-item">
      <div>
        <div class="adm-item-title">[${escapeHtml(q.category || '未分类')} · ${typeLabel[q.type] || q.type}] ${escapeHtml(q.content)}</div>
        <div class="muted">答案：${escapeHtml(q.answer)}</div>
      </div>
      <button class="del-btn" onclick="deleteQuestion(${q.id})">删除</button>
    </div>`).join('');
}

window.deleteQuestion = async (id) => {
  if (!confirm('确定删除这道题吗？')) return;
  await sb.from('questions').delete().eq('id', id);
  loadAdminQuestions();
};

initSession();
