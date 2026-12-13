// ========== 1. 替换为你的 Supabase 配置 ==========
const SUPABASE_URL = 'https://ckbitizodmgalipgsueq.supabase.co';
const SUPABASE_ANON_KEY = 'sb_publishable_nNybATbJxy7uMuzRbANXfw_HoacG2uf';
const sb = window.supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY);

// 全局状态
const state = {
  user: null,
  profile: null,
  isRegister: false,
  questions: [],
  quizIndex: 0,
  score: 0,
  correctCount: 0,
  combo: 0,
  startTime: 0,
  timerId: null,
  rankRange: 'day'
};

const $ = (id) => document.getElementById(id);
const escapeHtml = (str = '') =>
  String(str).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// ========== 2. 视图与导航控制 ==========
function showView(viewName) {
  ['auth', 'quiz', 'leaderboard', 'admin'].forEach((v) => $(`view-${v}`).classList.add('hidden'));
  $(`view-${viewName}`).classList.remove('hidden');
  document.querySelectorAll('.nav-btn').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.view === viewName);
  });
  if (viewName === 'leaderboard') loadLeaderboard(state.rankRange);
  if (viewName === 'admin') loadAdminQuestions();
}

document.querySelectorAll('.nav-btn').forEach((btn) => {
  btn.addEventListener('click', () => showView(btn.dataset.view));
});

// ========== 3. 账号登录与注册 ==========
$('auth-switch-btn').addEventListener('click', () => {
  state.isRegister = !state.isRegister;
  $('auth-title').textContent = state.isRegister ? '创建账号' : '欢迎回来';
  $('auth-submit').textContent = state.isRegister ? '注册并登录' : '登录';
  $('auth-switch-text').textContent = state.isRegister ? '已有账号？' : '还没有账号？';
  $('auth-switch-btn').textContent = state.isRegister ? '直接登录' : '立即注册';
  $('nickname-group').classList.toggle('hidden', !state.isRegister);
  $('auth-msg').classList.add('hidden');
});

$('auth-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const email = $('auth-email').value.trim();
  const password = $('auth-password').value;
  const nickname = $('auth-nickname').value.trim();
  const msgEl = $('auth-msg');
  msgEl.classList.add('hidden');

  let res;
  if (state.isRegister) {
    if (!nickname) {
      msgEl.textContent = '请填写用于排行榜展示的昵称';
      msgEl.classList.remove('hidden');
      return;
    }
    res = await sb.auth.signUp({ email, password, options: { data: { nickname } } });
  } else {
    res = await sb.auth.signInWithPassword({ email, password });
  }

  if (res.error) {
    msgEl.textContent = res.error.message;
    msgEl.classList.remove('hidden');
  } else {
    await initSession();
  }
});

$('logout-btn').addEventListener('click', async () => {
  await sb.auth.signOut();
  clearInterval(state.timerId);
  state.user = null;
  state.profile = null;
  $('navbar').classList.add('hidden');
  showView('auth');
});

async function initSession() {
  const { data: { session } } = await sb.auth.getSession();
  if (!session) {
    $('navbar').classList.add('hidden');
    showView('auth');
    return;
  }
  state.user = session.user;
  const { data: profile } = await sb.from('profiles').select('*').eq('id', state.user.id).single();
  state.profile = profile || { nickname: state.user.email.split('@')[0], role: 'user' };

  $('user-name').textContent = state.profile.nickname;
  $('nav-admin').classList.toggle('hidden', state.profile.role !== 'admin');
  $('navbar').classList.remove('hidden');
  showView('quiz');
}

// ========== 4. 快速答题逻辑 ==========
$('start-quiz-btn').addEventListener('click', startQuiz);
$('retry-quiz-btn').addEventListener('click', startQuiz);
$('goto-rank-btn').addEventListener('click', () => showView('leaderboard'));

async function startQuiz() {
  const { data, error } = await sb.from('questions').select('*');
  if (error || !data || data.length === 0) {
    alert('题库暂无题目，请管理员先添加题目。');
    return;
  }
  // 随机打乱并抽取最多 10 题
  state.questions = data.sort(() => Math.random() - 0.5).slice(0, 10);
  state.quizIndex = 0;
  state.score = 0;
  state.correctCount = 0;
  state.combo = 0;
  state.startTime = Date.now();

  $('quiz-start').classList.add('hidden');
  $('quiz-result').classList.add('hidden');
  $('quiz-play').classList.remove('hidden');

  clearInterval(state.timerId);
  state.timerId = setInterval(() => {
    const sec = Math.floor((Date.now() - state.startTime) / 1000);
    const m = String(Math.floor(sec / 60)).padStart(2, '0');
    const s = String(sec % 60).padStart(2, '0');
    $('quiz-timer').textContent = `${m}:${s}`;
  }, 500);

  renderQuestion();
}

function renderQuestion() {
  const q = state.questions[state.quizIndex];
  const total = state.questions.length;
  $('quiz-progress-text').textContent = `${state.quizIndex + 1} / ${total}`;
  $('quiz-progress-bar').style.width = `${((state.quizIndex + 1) / total) * 100}%`;
  $('q-type-tag').textContent = q.type === 'choice' ? '选择题' : '填空题';
  $('q-content').textContent = q.content;
  $('q-feedback').classList.add('hidden');

  const optBox = $('q-options');
  const fillBox = $('q-fill-box');
  optBox.innerHTML = '';

  if (q.type === 'choice') {
    optBox.classList.remove('hidden');
    fillBox.classList.add('hidden');
    (q.options || []).forEach((opt) => {
      const btn = document.createElement('button');
      btn.className = 'opt-btn';
      btn.textContent = opt;
      btn.onclick = () => checkAnswer(opt, btn);
      optBox.appendChild(btn);
    });
  } else {
    optBox.classList.add('hidden');
    fillBox.classList.remove('hidden');
    $('q-fill-input').value = '';
    $('q-fill-input').disabled = false;
    $('q-fill-submit').disabled = false;
    $('q-fill-input').focus();
  }
}

$('q-fill-submit').addEventListener('click', () => {
  const val = $('q-fill-input').value.trim();
  if (!val) return;
  checkAnswer(val, null);
});

$('q-fill-input').addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !$('q-fill-submit').disabled) $('q-fill-submit').click();
});

function checkAnswer(userAns, clickedBtn) {
  const q = state.questions[state.quizIndex];
  const accepted = q.answer.split('|').map((s) => s.trim().toLowerCase());
  const isRight = accepted.includes(userAns.trim().toLowerCase());

  if (q.type === 'choice') {
    document.querySelectorAll('.opt-btn').forEach((btn) => {
      btn.disabled = true;
      if (accepted.includes(btn.textContent.trim().toLowerCase())) btn.classList.add('correct');
    });
    if (!isRight && clickedBtn) clickedBtn.classList.add('wrong');
  } else {
    $('q-fill-input').disabled = true;
    $('q-fill-submit').disabled = true;
  }

  if (isRight) {
    state.correctCount++;
    state.combo++;
    state.score += 10 + (state.combo >= 3 ? 2 : 0); // 3连对起每题额外+2分
  } else {
    state.combo = 0;
  }

  const comboEl = $('quiz-combo');
  if (state.combo >= 2) {
    comboEl.textContent = `连对 ${state.combo}`;
    comboEl.classList.remove('hidden');
  } else {
    comboEl.classList.add('hidden');
  }

  const fbTitle = $('q-feedback-title');
  fbTitle.textContent = isRight ? '回答正确' : `回答有误 · 正确答案：${q.answer.split('|')[0]}`;
  fbTitle.className = `feedback-title ${isRight ? 'ok' : 'bad'}`;
  $('q-feedback-exp').textContent = q.explanation || '已记录本题结果。';
  $('next-q-btn').textContent = state.quizIndex + 1 === state.questions.length ? '查看成绩' : '下一题';
  $('q-feedback').classList.remove('hidden');
}

$('next-q-btn').addEventListener('click', async () => {
  state.quizIndex++;
  if (state.quizIndex < state.questions.length) {
    renderQuestion();
  } else {
    await finishQuiz();
  }
});

async function finishQuiz() {
  clearInterval(state.timerId);
  const durationSec = Math.max(1, Math.floor((Date.now() - state.startTime) / 1000));
  $('quiz-play').classList.add('hidden');
  $('quiz-result').classList.remove('hidden');
  $('res-score').textContent = `${state.score} 分`;
  $('res-detail').textContent = `共 ${state.questions.length} 题，答对 ${state.correctCount} 题，用时 ${durationSec} 秒`;

  await sb.from('quiz_logs').insert([{
    user_id: state.user.id,
    score: state.score,
    duration_sec: durationSec
  }]);
}

// ========== 5. 排行榜（日/周/月榜） ==========
document.querySelectorAll('#rank-tabs .seg-btn').forEach((btn) => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('#rank-tabs .seg-btn').forEach((b) => b.classList.remove('active'));
    btn.classList.add('active');
    state.rankRange = btn.dataset.range;
    loadLeaderboard(state.rankRange);
  });
});

async function loadLeaderboard(range) {
  const now = new Date();
  let start = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  if (range === 'week') {
    const day = now.getDay() || 7;
    start.setDate(now.getDate() - day + 1);
  } else if (range === 'month') {
    start = new Date(now.getFullYear(), now.getMonth(), 1);
  }

  const { data } = await sb
    .from('quiz_logs')
    .select('score, duration_sec, user_id, profiles(nickname)')
    .gte('created_at', start.toISOString());

  const map = new Map();
  (data || []).forEach((row) => {
    const uid = row.user_id;
    const nick = Array.isArray(row.profiles) ? row.profiles[0]?.nickname : row.profiles?.nickname;
    const cur = map.get(uid) || { user_id: uid, nickname: nick || '匿名成员', score: 0, duration: 0 };
    cur.score += row.score;
    cur.duration += row.duration_sec;
    map.set(uid, cur);
  });

  // 按总分降序，同分按总耗时升序
  const list = Array.from(map.values()).sort((a, b) => b.score - a.score || a.duration - b.duration);

  const podiumEl = $('podium');
  const listEl = $('rank-list');
  const myBar = $('my-rank-bar');

  if (list.length === 0) {
    podiumEl.innerHTML = '';
    listEl.innerHTML = '<p class="muted" style="text-align:center;padding:24px 0;">该时段暂无答题记录，快去抢占榜首吧！</p>';
    myBar.classList.add('hidden');
    return;
  }

  // 前三名领奖台（展示顺序：第2名、第1名、第3名）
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

  // 第 4 名及以后
  listEl.innerHTML = list.slice(3).map((item, i) => `
    <div class="rank-row ${item.user_id === state.user.id ? 'me' : ''}">
      <div class="rank-left">
        <span class="rank-num">${i + 4}</span>
        <span>${escapeHtml(item.nickname)}</span>
      </div>
      <span class="mono"><strong>${item.score} 分</strong> · ${item.duration}s</span>
    </div>`).join('');

  // 底部“我的排名”激励条
  const myIdx = list.findIndex((x) => x.user_id === state.user.id);
  if (myIdx !== -1) {
    const me = list[myIdx];
    const gapText = myIdx === 0 ? '当前稳居第一' : `距离前一名还差 ${Math.max(1, list[myIdx - 1].score - me.score)} 分`;
    myBar.innerHTML = `<span>我的排名：第 ${myIdx + 1} 名（${me.score} 分）</span><span>${gapText}</span>`;
    myBar.classList.remove('hidden');
  } else {
    myBar.innerHTML = `<span>本时段尚未上榜</span><span>完成一轮答题即可参与排名</span>`;
    myBar.classList.remove('hidden');
  }
}

// ========== 6. 管理员题库管理 ==========
$('adm-type').addEventListener('change', (e) => {
  $('adm-options-group').classList.toggle('hidden', e.target.value !== 'choice');
});

$('admin-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const type = $('adm-type').value;
  const content = $('adm-content').value.trim();
  const answer = $('adm-answer').value.trim();
  const explanation = $('adm-exp').value.trim();
  const options = type === 'choice'
    ? $('adm-options').value.split('\n').map((s) => s.trim()).filter(Boolean)
    : null;

  const msgEl = $('adm-msg');
  if (type === 'choice' && (!options || options.length < 2)) {
    msgEl.className = 'form-msg';
    msgEl.textContent = '选择题请至少输入 2 个选项（每行一个）';
    return;
  }

  const { error } = await sb.from('questions').insert([{ type, content, options, answer, explanation }]);
  if (error) {
    msgEl.className = 'form-msg';
    msgEl.textContent = `添加失败：${error.message}`;
  } else {
    msgEl.className = 'form-msg ok';
    msgEl.textContent = '题目已成功加入题库';
    $('admin-form').reset();
    $('adm-options-group').classList.remove('hidden');
    loadAdminQuestions();
  }
});

async function loadAdminQuestions() {
  const { data } = await sb.from('questions').select('*').order('id', { ascending: false });
  const list = data || [];
  $('adm-count').textContent = `${list.length} 题`;
  $('adm-list').innerHTML = list.map((q) => `
    <div class="adm-item">
      <div>
        <div class="adm-item-title">[${q.type === 'choice' ? '选择' : '填空'}] ${escapeHtml(q.content)}</div>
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

// 启动初始化
initSession();
