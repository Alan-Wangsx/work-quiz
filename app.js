// ========== 1. 替换为你的 Supabase 配置 ==========
const SUPABASE_URL = 'https://ckbitizodmgalipgsueq.supabase.co';
const SUPABASE_ANON_KEY = 'sb_publishable_nNybATbJxy7uMuzRbANXfw_HoacG2uf';
const sb = window.supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY);

const state = {
  user: null,
  profile: null,
  sessionId: null,
  questions: [],
  quizIndex: 0,
  lastResult: null,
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

// ========== 3. 账号登录与修改密码 ==========
$('auth-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const email = $('auth-email').value.trim();
  const password = $('auth-password').value;
  const msgEl = $('auth-msg');
  msgEl.classList.add('hidden');

  const { error } = await sb.auth.signInWithPassword({ email, password });
  if (error) {
    msgEl.textContent = '账号或密码错误，请重试';
    msgEl.classList.remove('hidden');
  } else {
    $('auth-form').reset();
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

// 修改密码弹窗交互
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
  state.user = session.user;
  const { data: profile } = await sb.from('profiles').select('*').eq('id', state.user.id).single();
  state.profile = profile || { nickname: state.user.email.split('@')[0], role: 'user' };

  $('user-name').textContent = state.profile.nickname;
  $('nav-admin').classList.toggle('hidden', state.profile.role !== 'admin');
  $('navbar').classList.remove('hidden');
  showView('quiz');
}

// ========== 4. 服务端 RPC 抽题与判分 ==========
$('start-quiz-btn').addEventListener('click', startQuiz);
$('retry-quiz-btn').addEventListener('click', startQuiz);
$('goto-rank-btn').addEventListener('click', () => showView('leaderboard'));

async function startQuiz() {
  const { data, error } = await sb.rpc('start_quiz_session', { p_limit: 10 });
  if (error || !data || !data.questions || data.questions.length === 0) {
    alert(error ? `开启测验失败：${error.message}` : '题库暂无题目，请管理员先添加题目。');
    return;
  }

  state.sessionId = data.session_id;
  state.questions = data.questions;
  state.quizIndex = 0;
  state.lastResult = null;
  state.startTime = Date.now();

  $('quiz-combo').classList.add('hidden');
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
      btn.onclick = () => submitAnswer(opt, btn);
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
  submitAnswer(val, null);
});

$('q-fill-input').addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !$('q-fill-submit').disabled) $('q-fill-submit').click();
});

async function submitAnswer(userAns, clickedBtn) {
  const q = state.questions[state.quizIndex];

  // 立即锁定输入，防止重复点击
  if (q.type === 'choice') {
    document.querySelectorAll('.opt-btn').forEach((btn) => (btn.disabled = true));
  } else {
    $('q-fill-input').disabled = true;
    $('q-fill-submit').disabled = true;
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
  }

  const comboEl = $('quiz-combo');
  if (data.combo >= 2) {
    comboEl.textContent = `连对 ${data.combo}`;
    comboEl.classList.remove('hidden');
  } else {
    comboEl.classList.add('hidden');
  }

  const fbTitle = $('q-feedback-title');
  fbTitle.textContent = data.is_correct ? '回答正确' : `回答有误 · 正确答案：${data.correct_answer}`;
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
  $('res-score').textContent = `${res.score} 分`;
  $('res-detail').textContent = `共 ${state.questions.length} 题，答对 ${res.correct_count} 题，服务端计时 ${res.duration_sec} 秒`;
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

initSession();
