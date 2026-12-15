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
    showView(btn.dataset.view);
  });
});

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

// ========== 4. 每日挑战首页 ==========
async function loadDailyStatus() {
  const { data, error } = await sb.rpc('get_daily_status', { p_tz: getTz() });
  const doneBox = $('daily-done-box');
  const startBtn = $('start-daily-btn');
  doneBox.classList.add('hidden');
  startBtn.classList.remove('hidden');

  if (error || !data) return;

  $('daily-date-pill').textContent = data.challenge_date;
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

$('start-daily-btn').addEventListener('click', startDailyChallenge);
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

// ========== 6. 通用答题界面与退出逻辑 ==========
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
    el.textContent = `连对 ${combo}`;
    el.classList.remove('hidden');
  } else {
    el.classList.add('hidden');
  }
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

function showResult() {
  clearInterval(state.timerId);
  const res = state.lastResult;
  $('quiz-play').classList.add('hidden');
  $('quiz-result').classList.remove('hidden');

  const isDaily = state.quizMode === 'daily';
  $('res-mode-pill').textContent = isDaily ? '每日挑战完成' : `${state.quizCategory} · 练习完成`;
  $('res-score').textContent = `${res.score} 分`;
  $('res-detail').textContent = `满分 100 分 · 共 ${state.questions.length} 题（${res.total_blanks} 空），答对 ${res.correct_blanks} 空，用时 ${res.duration_sec} 秒`;

  const rankHint = $('res-rank-hint');
  if (!isDaily && res.bank_rank) {
    rankHint.textContent = `你在「${state.quizCategory}」题库当前排名：第 ${res.bank_rank} 名 / 共 ${res.bank_total_users} 人`;
    rankHint.classList.remove('hidden');
  } else {
    rankHint.classList.add('hidden');
  }

  $('retry-quiz-btn').classList.toggle('hidden', isDaily);
  $('goto-rank-btn').textContent = isDaily ? '查看挑战日榜' : '查看本题库排行榜';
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

// ========== 7. 排行榜（挑战日榜 / 挑战周榜 / 题库榜） ==========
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
    podiumEl.innerHTML = '';
    listEl.innerHTML = `<p class="muted" style="text-align:center;padding:24px 0;">加载排行榜失败：${escapeHtml(error.message)}</p>`;
    myBar.classList.add('hidden');
    return;
  }

  const list = data || [];
  if (list.length === 0) {
    podiumEl.innerHTML = '';
    listEl.innerHTML = '<p class="muted" style="text-align:center;padding:24px 0;">暂无答题记录，快去抢占榜首吧！</p>';
    myBar.classList.add('hidden');
    return;
  }

  const top3Order = [1, 0, 2];
  podiumEl.innerHTML = top3Order.map((idx) => {
    const item = list[idx];
    if (!item) return '<div></div>';
    return `
      <div class="podium-card ${idx === 0 ? 'first' : ''}">
        <div class="podium-rank">NO.${idx + 1}</div>
        <div class="podium-name">${escapeHtml(item.nickname)}</div>
        <div class="podium-score">${item.score}</div>
        <div class="muted">${item.duration}s</div>
      </div>`;
  }).join('');

  listEl.innerHTML = list.slice(3).map((item, i) => `
    <div class="rank-row ${item.user_id === state.user.id ? 'me' : ''}">
      <div class="rank-left">
        <span class="rank-num">${i + 4}</span>
        <span>${escapeHtml(item.nickname)}</span>
      </div>
      <span class="mono"><strong>${item.score} 分</strong> · ${item.duration}s</span>
    </div>`).join('');

  const myIdx = list.findIndex((x) => x.user_id === state.user.id);
  if (myIdx !== -1) {
    const me = list[myIdx];
    let gapText = '当前稳居第一';
    if (myIdx > 0) {
      const prev = list[myIdx - 1];
      const scoreDiff = prev.score - me.score;
      gapText = scoreDiff > 0
        ? `距离前一名还差 ${scoreDiff} 分`
        : `与前一名同分，用时多 ${Math.max(1, me.duration - prev.duration)} 秒`;
    }
    myBar.innerHTML = `<span>我的排名：第 ${myIdx + 1} 名（${me.score} 分 · ${me.duration}s）</span><span>${gapText}</span>`;
    myBar.classList.remove('hidden');
  } else {
    myBar.innerHTML = `<span>当前尚未上榜</span><span>完成一轮测试即可参与排名</span>`;
    myBar.classList.remove('hidden');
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
