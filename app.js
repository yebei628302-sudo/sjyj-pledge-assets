/* 违规吃喝警示教育暨线上承诺 —— 前端逻辑 */
(function () {
  'use strict';

  /* ============================================================
   * ★★微信内置浏览器兼容层★★
   * ★老版微信（iOS WKWebView / Android X5）★没有 fetch·会抛
   * ★ReferenceError: fetch is not defined ⇒ 题库加载不出来★
   * ★★铁律：★凡用 fetch 的表单·必须内置 XHR 兜底★★
   * ★（XMLHttpRequest 微信全版本都支持★）
   * ============================================================ */
  if (typeof window.fetch !== 'function') {
    window.fetch = function (input, init) {
      init = init || {};
      var method = (init.method || 'GET').toUpperCase();
      var url = typeof input === 'string' ? input : input.url;
      var headers = init.headers || {};
      return new Promise(function (resolve, reject) {
        var xhr = new XMLHttpRequest();
        xhr.open(method, url, true);
        xhr.timeout = init.timeout || 30000;
        Object.keys(headers).forEach(function (k) {
          try { xhr.setRequestHeader(k, headers[k]); } catch (e) {}
        });
        xhr.onload = function () {
          var ok = xhr.status >= 200 && xhr.status < 300;
          var body = xhr.responseText;
          var res = {
            ok: ok, status: xhr.status, statusText: xhr.statusText,
            url: url,
            text: function () { return Promise.resolve(body); },
            json: function () {
              return new Promise(function (res2, rej2) {
                try { res2(JSON.parse(body)); } catch (e) { rej2(e); }
              });
            }
          };
          if (ok) resolve(res);
          else reject(new Error('HTTP ' + xhr.status));
        };
        xhr.onerror = function () { reject(new Error('网络错误')); };
        xhr.ontimeout = function () { reject(new Error('网络超时')); };
        xhr.send(init.body || null);
      });
    };
  }

  var DATA = null;
  var state = {
    step: 0,
    lawAck: false,
    videoDone: {},
    videoBypass: {},      /* ★L-PLEDGE-01：★网络旁路标记·★用于后台区分"完整观看"与"确认已学习"★ */
    quiz: { i: 0, answered: {}, firstTry: {}, wrongCount: 0 },
    form: {},
    sig: '',
    startedAt: Date.now(),
    stepTimes: {}
  };
  var STEPS = 5;
  var $ = function (s, r) { return (r || document).querySelector(s); };
  var $$ = function (s, r) { return Array.prototype.slice.call((r || document).querySelectorAll(s)); };

  function toast(msg, ms) {
    var t = $('#toast'); t.textContent = msg; t.classList.add('show');
    clearTimeout(t._t); t._t = setTimeout(function () { t.classList.remove('show'); }, ms || 2200);
  }

  function setStep(n) {
    state.stepTimes[state.step] = (state.stepTimes[state.step] || 0) + (Date.now() - (state._stepAt || Date.now()));
    state._stepAt = Date.now();
    state.step = n;
    for (var i = 0; i <= 5; i++) { var el = $('#p' + i); if (el) el.hidden = (i !== n); }
    $('#pbar').style.width = Math.min(100, Math.round((n / STEPS) * 100)) + '%';
    window.scrollTo(0, 0);
    if (n === 2) renderVideos();
    if (n === 3) renderQuiz();
    if (n === 4) renderPledge();
    if (n === 5) renderDone();
  }

  /* ---------- 一、学习 ---------- */
  function renderLaws(idx) {
    var tabs = $('#lawTabs'), body = $('#lawBody');
    tabs.innerHTML = DATA.laws.map(function (l, i) {
      return '<div class="tab' + (i === idx ? ' on' : '') + '" data-i="' + i + '">' + esc(l.short || l.title) + '</div>';
    }).join('');
    var law = DATA.laws[idx];
    body.innerHTML = law.items.map(function (it) {
      return '<div class="law-item"><span class="n">' + esc(it.n) + '</span>' + esc(it.text) + '</div>';
    }).join('');
    var readSet = state._readSet || (state._readSet = {});
    readSet[idx] = true;
    var all = DATA.laws.every(function (_, i) { return readSet[i]; });
    var ack = $('#lawAck');
    if (all) { ack.disabled = false; $('.readflag').style.opacity = 1; }
    else { ack.disabled = true; ack.checked = false; state.lawAck = false; $('#toVideo').disabled = true; $('.readflag').style.opacity = .5; }
  }

  function bindLaws() {
    $('#lawTabs').addEventListener('click', function (e) {
      var t = e.target.closest('.tab'); if (!t) return;
      renderLaws(+t.dataset.i);
    });
    $('#lawAck').addEventListener('change', function () {
      state.lawAck = this.checked;
      $('#toVideo').disabled = !this.checked;
    });
    $('#toVideo').addEventListener('click', function () { if (state.lawAck) setStep(2); });
  }

  /* ---------- 二、视频 ---------- */
  function renderVideos() {
    var box = $('#videoList');
    if (box.dataset.done === '1') { refreshVideoState(); return; }
    box.dataset.done = '1';
    box.innerHTML = DATA.videos.map(function (v) {
      return '<div class="vcard" data-vid="' + v.id + '">' +
        '<div class="vwrap"><video controls playsinline preload="metadata" poster="' + v.cover + '">' +
        '<source src="' + v.file + '" type="video/mp4"></video></div>' +
        '<div class="vmeta"><h4>' + esc(v.title) + '</h4><p>' + esc(v.caption) + '</p>' +
        '<span class="vstat" data-stat="' + v.id + '">时长 ' + esc(v.duration) + ' · 未观看</span>' +
        '<span class="vtip">如长时间无画面请刷新页面</span>' +
        '<span class="vchan" data-chan="' + v.id + '"></span>' +
        '<button class="vbypass" data-bypass="' + v.id + '">网络原因无法播放？点这里标记已学习</button>' +
        '</div></div>';
    }).join('');

    /* ★★★L-OSF-07（★2026-12-08 实测★★）：★多通道自动降级★★
       ★★为什么必须有：★★
         ★★① raw.githubusercontent 实测【从 3800 KB/s 掉到 131 KB/s】·★且会随机 ConnectionReset★★
         ★★② github.io Pages 同源实测【963 KB/s】·★稳定·★快 7.3 倍★★
         ★★③ jsDelivr 实测【69 KB/s】·★更慢·★不可作主源★★
         ★★⇒ 单一 CDN 会因运营商/时段限速而【时快时慢】⇒ 必须有多源自动降级★★
       ★★实现：★先试主源·★超时或出错自动换下一个·★并把实际生效的通道显示出来★★ */
    DATA.videos.forEach(function (v) {
      var card = $('[data-vid="' + v.id + '"]');
      if (!card) return;
      var vid = card.querySelector('video');
      var tag = $('[data-chan="' + v.id + '"]');
      var candidates = [v.file].concat(v.fallbacks || []);
      var idx = 0;
      var tried = false;

      function showChan(txt) { if (tag) tag.textContent = txt; }

      /* ★起播超时检测：★8 秒还没出画面 ⇒ 换源★★ */
      var slowTimer = setTimeout(function () {
        if (!tried && vid && vid.readyState < 2) {
          tried = true;
          showChan('当前通道较慢，正在自动切换…');
          next();
        }
      }, 8000);

      function next() {
        clearTimeout(slowTimer);
        if (idx >= candidates.length) {
          showChan('全部通道均慢，可用下方按钮标记已学习');
          return;
        }
        var url = candidates[idx++];
        if (!vid) return;
        vid.innerHTML = '<source src="' + url + '" type="video/mp4">';
        vid.load();
        showChan('正在加载（第 ' + idx + ' 个通道）…');
        slowTimer = setTimeout(function () {
          if (vid && vid.readyState < 2) next();
        }, 8000);
      }

      if (vid) {
        vid.addEventListener('loadedmetadata', function () {
          clearTimeout(slowTimer);
          if (!tried) showChan('已就绪');
        });
        vid.addEventListener('error', function () {
          clearTimeout(slowTimer);
          if (idx < candidates.length) { tried = true; next(); }
          else showChan('视频加载失败，可用下方按钮标记已学习');
        });
      }
    });

    /* ★★L-PLEDGE-01：★网络不可靠时的【文字旁路】★★
       ★★为什么必须有：★本项目走公网隧道·★实测仅 8.2 KB/s·★
          ★★所需码率(2.3~3.0 KB/s)虽≤实测·★但起播要等 7~9 秒·★
          ★★弱网/移动网络切换时更会长时间无画面⇒ ★全员卡在视频门→答题零完成★★
       ★★正解：★给一个【明确的、可审计的】确认入口·★不走视频也能标记已学习★★
       ★★审计：★旁路会记录 bypass 标记·★后台可区分"完整观看"与"确认已学习"★★ */
    $$('#videoList .vbypass').forEach(function (btn) {
      btn.addEventListener('click', function () {
        var id = btn.dataset.bypass;
        if (state.videoDone[id]) return;
        state.videoDone[id] = true;
        state.videoBypass[id] = true;
        var st = $('[data-stat="' + id + '"]');
        st.className = 'vstat ok';
        st.textContent = '已确认学习（网络旁路）';
        btn.disabled = true;
        btn.textContent = '已标记';
        refreshVideoState();
      });
    });

    $$('#videoList video').forEach(function (vid) {
      var card = vid.closest('.vcard'); var id = card.dataset.vid;
      var maxT = 0;
      vid.addEventListener('timeupdate', function () {
        if (vid.currentTime > maxT) maxT = vid.currentTime;
        var d = vid.duration || 1;
        var st = $('[data-stat="' + id + '"]');
        if (maxT / d >= 0.9 && !state.videoDone[id]) {
          state.videoDone[id] = true;
          st.className = 'vstat ok'; st.textContent = '已完整观看';
          refreshVideoState();
        } else if (!state.videoDone[id]) {
          var pct = Math.min(89, Math.round(maxT / d * 100));
          st.className = 'vstat doing'; st.textContent = '观看中 ' + pct + '%（需达 90%）';
        }
      });
      vid.addEventListener('ended', function () {
        var d = vid.duration || 1;
        if (maxT / d >= 0.85) {
          state.videoDone[id] = true;
          var st = $('[data-stat="' + id + '"]');
          st.className = 'vstat ok'; st.textContent = '已完整观看';
          refreshVideoState();
        }
      });
    });
    refreshVideoState();
  }

  function refreshVideoState() {
    var all = DATA.videos.every(function (v) { return state.videoDone[v.id]; });
    $('#toQuiz').disabled = !all;
  }

  /* ---------- 三、答题 ---------- */
  function renderQuiz() {
    var q = DATA.questions[state.quiz.i];
    $('#qidx').textContent = '第 ' + (state.quiz.i + 1) + ' / ' + DATA.questions.length + ' 题';
    var correctFirst = DATA.questions.filter(function (x) { return state.quiz.firstTry[x.id] === true; }).length;
    $('#qscore').textContent = '一次答对 ' + correctFirst + ' 题';
    $('#quizCard').innerHTML =
      '<span class="qtag">情景 ' + (state.quiz.i + 1) + ' · ' + esc(q.tag) + '</span>' +
      '<p class="qscene">' + esc(q.scenario) + '</p>' +
      '<p class="qask">' + esc(q.ask) + '</p>' +
      q.options.map(function (o) {
        return '<div class="opt" data-k="' + o.key + '"><span class="k">' + o.key + '</span><span class="t">' + esc(o.text) + '</span></div>';
      }).join('') +
      '<div class="fb" id="fb"></div>' +
      '<div class="nav" style="margin:14px 0 0"><button class="btn btn-primary" id="qNext" style="display:none">' +
      (state.quiz.i === DATA.questions.length - 1 ? '完成答题' : '下一题') + '</button></div>';

    var locked = state.quiz.answered[q.id] === true;
    if (locked) {
      $$('#quizCard .opt').forEach(function (el) { el.classList.add('lock'); if (el.dataset.k === q.answer) el.classList.add('right'); });
      showFb(true, q);
      var nx = $('#qNext'); nx.style.display = '';
      nx.onclick = nextQuestion;
    } else {
      $$('#quizCard .opt').forEach(function (el) {
        el.addEventListener('click', function () { pick(el.dataset.k, q); });
      });
    }
  }

  function pick(k, q) {
    if (state.quiz.answered[q.id]) return;
    var wasFirst = state.quiz.firstTry[q.id] === undefined;
    if (k === q.answer) {
      state.quiz.answered[q.id] = true;
      if (wasFirst) state.quiz.firstTry[q.id] = true;
      $$('#quizCard .opt').forEach(function (el) {
        el.classList.add('lock');
        if (el.dataset.k === q.answer) el.classList.add('right');
        else if (el.dataset.k === k) el.classList.add('wrong');
      });
      showFb(true, q);
      var nx = $('#qNext'); nx.style.display = ''; nx.onclick = nextQuestion;
      if (navigator.vibrate) navigator.vibrate(12);
    } else {
      if (wasFirst) { state.quiz.firstTry[q.id] = false; state.quiz.wrongCount++; }
      var el = $('#quizCard .opt[data-k="' + k + '"]');
      if (el) el.classList.add('wrong');
      showFb(false, q);
      if (navigator.vibrate) navigator.vibrate([10, 40, 10]);
      $('#qscore').textContent = '一次答对 ' + DATA.questions.filter(function (x) { return state.quiz.firstTry[x.id] === true; }).length + ' 题';
      setTimeout(function () { if (el) el.classList.remove('wrong'); }, 1400);
    }
  }

  function showFb(ok, q) {
    var fb = $('#fb'); if (!fb) return;
    fb.className = 'fb show ' + (ok ? 'ok' : 'no');
    fb.innerHTML = '<b>' + (ok ? '✓ 判断正确' : '✗ 再想一想') + '</b>' + esc(q.explain) +
      '<span class="lawref">依据：' + esc(q.law) + '</span>';
  }

  function nextQuestion() {
    if (state.quiz.i < DATA.questions.length - 1) { state.quiz.i++; renderQuiz(); window.scrollTo(0, 0); }
    else {
      var allRight = DATA.questions.every(function (q) { return state.quiz.answered[q.id]; });
      $('#toPledge').disabled = !allRight;
      if (allRight) { setStep(4); }
    }
  }

  /* ---------- 四、承诺 ---------- */
  function renderPledge() {
    if ($('#pledgeItems').dataset.done === '1') return;
    $('#pledgeItems').dataset.done = '1';
    $('#pledgeTitle').textContent = DATA.pledge.title;
    $('#pledgeLead').textContent = DATA.pledge.lead;
    $('#pledgeItems').innerHTML = DATA.pledge.items.map(function (t) { return '<li>' + esc(t) + '</li>'; }).join('');
    $('#pledgeFooter').textContent = DATA.pledge.footer;
    var shortMap = DATA.unitShort || {};
    $('#fUnit').innerHTML = '<option value="">请选择所属单位</option>' +
      DATA.units.map(function (u) {
        var label = shortMap[u] || u;
        return '<option value="' + esc(u) + '">' + esc(label) + '</option>';
      }).join('');
    initSig();
  }

  function initSig() {
    var cv = $('#sig'), tip = $('#sigTip');
    var dpr = Math.min(window.devicePixelRatio || 1, 3);
    var ctx = cv.getContext('2d');
    var drawing = false, dirty = false, last = null;

    function fit() {
      var r = cv.getBoundingClientRect();
      var w = Math.max(1, Math.round(r.width * dpr)), h = Math.max(1, Math.round(r.height * dpr));
      var saved = dirty ? cv.toDataURL() : null;
      cv.width = w; cv.height = h;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.lineWidth = 2.6; ctx.lineCap = 'round'; ctx.lineJoin = 'round';
      ctx.strokeStyle = '#1a1d21';
      if (saved) { var img = new Image(); img.onload = function () { ctx.drawImage(img, 0, 0, r.width, r.height); }; img.src = saved; }
    }
    fit();
    window.addEventListener('resize', function () { setTimeout(fit, 60); });

    function pos(e) {
      var r = cv.getBoundingClientRect();
      var p = e.touches ? e.touches[0] : e;
      return { x: p.clientX - r.left, y: p.clientY - r.top };
    }
    function start(e) {
      e.preventDefault(); drawing = true; last = pos(e);
      tip.style.display = 'none';
      if (!dirty) { dirty = true; $('#sigTip').dataset.dirty = '1'; checkForm(); }
      ctx.beginPath(); ctx.moveTo(last.x, last.y);
    }
    function move(e) {
      if (!drawing) return; e.preventDefault();
      var p = pos(e);
      ctx.lineTo(p.x, p.y); ctx.stroke();
      last = p;
    }
    function end() {
      if (!drawing) return; drawing = false;
      state.sig = cv.toDataURL('image/png').replace(/^data:image\/png;base64,/, '');
      checkForm();
    }
    /* ★★★保险：★pointerup 偶尔不触发（★手指滑出 canvas / 系统打断 / 微信返回前台★★）
     * ★★★⇒ ★任何"抬手"类事件都补写一次签名·★否则 state.sig 为空·提交按钮永远 disabled★★ */
    function commitSig() {
      if (!dirty) return;
      if (state.sig) return;
      try {
        state.sig = cv.toDataURL('image/png').replace(/^data:image\/png;base64,/, '');
        checkForm();
      } catch (e) {}
    }
    cv.addEventListener('pointerdown', start);
    cv.addEventListener('pointermove', move);
    cv.addEventListener('pointerup', end);
    cv.addEventListener('pointerleave', end);
    cv.addEventListener('pointercancel', end);
    /* ★★touchend / touchcancel 兜底（★老 WebView 无 PointerEvent 时走这里★★） */
    cv.addEventListener('touchend', function () { end(); commitSig(); });
    cv.addEventListener('touchcancel', function () { end(); commitSig(); });
    /* ★★失焦 / 页面隐藏时兜底（★微信切后台再回来·签名不能丢★★） */
    window.addEventListener('blur', commitSig);
    document.addEventListener('visibilitychange', commitSig);

    $('#clearSig').addEventListener('click', function (e) {
      e.preventDefault();
      ctx.clearRect(0, 0, cv.width, cv.height);
      dirty = false; state.sig = ''; tip.style.display = ''; $('#sigTip').dataset.dirty = '';
      checkForm();
    });
  }

  function checkForm() {
    var name = $('#fName').value.trim(), unit = $('#fUnit').value;
    var ok = name.length >= 2 && unit && !!state.sig && $('#fAgree').checked;
    $('#submitBtn').disabled = !ok;
  }

  function collect() {
    var firstA = DATA.questions.map(function (q) {
      return { id: q.id, tag: q.tag, first: state.quiz.firstTry[q.id] === true, answer: q.answer };
    });
    return {
      name: $('#fName').value.trim(),
      unit: $('#fUnit').value,
      dept: $('#fDept').value.trim(),
      tel: $('#fTel').value.trim(),
      sig: state.sig,
      quiz: {
        total: DATA.questions.length,
        firstCorrect: firstA.filter(function (x) { return x.first; }).length,
        wrongTimes: state.quiz.wrongCount,
        detail: firstA
      },
      videoDone: DATA.videos.map(function (v) { return { id: v.id, done: !!state.videoDone[v.id] }; }),
      videoBypass: DATA.videos.map(function (v) { return { id: v.id, bypass: !!state.videoBypass[v.id] }; }),
      lawAck: state.lawAck,
      seconds: Math.round((Date.now() - state.startedAt) / 1000),
      version: DATA.version
    };
  }

  /* ---------- 提交后端发现（★L-PLEDGE-04★） ----------
   * ★★为什么需要动态发现：★★
   *   ★页面托管在 GitHub Pages（★永久域名·★纸海报永不作废★★）
   *   ★但【数据必须回本机】⇒ 提交要走公网隧道 ⇒ 隧道域名会随重连漂移★★
   *   ★⇒ 页面不能把隧道地址写死·★必须每次从 api.json 读【当前】隧道地址★★
   * ★★api.json 由本机 tunnel_guard.py 在隧道重连后自动改写并回传 GitHub★★ */
  var API_BASE = '';       /* ★当前后端基址·★空=同源★★ */
  var API_CANDIDATES = []; /* ★多个候选·★第一个失败自动试下一个★★ */
  var lastPayload = null;  /* ★L-PLEDGE-04：★跨候选重试时复用的请求体★★ */

  function discoverApi() {
    /* ★★★L-PLEDGE-05（★2026-12-08 实战修正★★）：★★
     * ★★★  ★api.json 必须优先读【GitHub raw】而不是 Pages 同源★★
     * ★★★  理由：★Pages 是静态站·★每次改 api.json 都要【重新构建 30~60 秒】★★
     * ★★★        ★这段窗口里 Pages 上的 api.json 是【旧域名】⇒ 提交必失败★★
     * ★★★  而 raw.githubusercontent 直接读 main 分支的【最新内容】·★提交后立即生效★★
     * ★★★  （实测：★Pages 重建约 40 秒·★raw 立即·★差 40 秒就是会不会失败的差别★★）★★
     * ★★注意：★raw 在国内偶有限速（★实测 131 KB/s 但 api.json 只有几百字节·★影响可忽略★★）★★ */
    var urls = ['https://raw.githubusercontent.com/yebei628302-sudo/sjyj-pledge-assets/main/api.json',
                'api.json'];
    function tryOne(i) {
      if (i >= urls.length) return Promise.resolve(null);
      return fetch(urls[i] + '?t=' + Date.now(), { cache: 'no-store' })
        .then(function (r) { return r.ok ? r.json() : null; })
        .catch(function () { return null; })
        .then(function (d) { return d || tryOne(i + 1); });
    }
    return tryOne(0).then(function (d) {
      if (d && d.api) {
        API_BASE = String(d.api).replace(/\/$/, '');
        API_CANDIDATES = (d.fallbacks || []).map(function (x) { return String(x).replace(/\/$/, ''); });
        API_CANDIDATES.unshift(API_BASE);
      } else {
        API_BASE = '';   /* ★读不到 ⇒ 退回同源（★本地直连场景成立★★） */
        API_CANDIDATES = [''];
      }
    });
  }

  function apiUrl(path) {
    /* ★依次尝试各候选后端·★第一个通的即用它★★ */
    var list = API_CANDIDATES.length ? API_CANDIDATES : [API_BASE];
    var idx = 0;
    function attempt() {
      var base = list[Math.min(idx, list.length - 1)];
      var u = (base ? base + '/' : '') + path.replace(/^\//, '');
      return fetch(u, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(lastPayload)
      }).then(function (r) {
        if (!r.ok) throw new Error('HTTP ' + r.status);
        return r.json();
      }).catch(function (err) {
        idx++;
        if (idx < list.length) return attempt();
        throw err;
      });
    }
    return attempt();
  }

  /* ★★★L-PLEDGE-05（★2026-12-08 实战★★）：★提交失败要【重新发现后端】再重试★
   * ★★为什么必须有：★★
   *   ★★serveo 免费版隧道【每 730 秒（12分10秒）硬性重连一次】·★每次换随机域名★★
   *   ★★旧域名在重连后【永久 502】·★不是"暂时不通"★★
   *   ★★⇒ 页面若一直用【打开时读到的旧 api.json】⇒ 恰好在断线窗口内提交 ⇒ ★必然 Load failed★★
   *   ★★⇒ 正解：★失败时【重新拉 api.json（no-store）】拿到最新域名再重试★★
   *   ★★⇒ 再叠加【Pages 重建有 30~60 秒延迟】⇒ 需要持续重试一小段时间★★
   * ★实测（★2026-12-08 10:52 日志★）：★8 次断线间隔 733~739 秒·★中位 727 秒·★规律如定时器★ */
  function refreshApi() {
    /* ★★强制绕过 CDN 缓存拉最新 api.json·★raw 优先（★raw 立即生效·★Pages 要重建 40 秒★★）★★ */
    var urls = ['https://raw.githubusercontent.com/yebei628302-sudo/sjyj-pledge-assets/main/api.json?fresh=' + Date.now(),
                'api.json?fresh=' + Date.now()];
    function tryOne(i) {
      if (i >= urls.length) return Promise.resolve(null);
      return fetch(urls[i], { cache: 'no-store' })
        .then(function (r) { return r.ok ? r.json() : null; })
        .catch(function () { return null; })
        .then(function (d) { return d || tryOne(i + 1); });
    }
    return tryOne(0).then(function (d) {
      if (!d || !d.api) return false;
      API_BASE = String(d.api).replace(/\/$/, '');
      API_CANDIDATES = (d.fallbacks || []).map(function (x) { return String(x).replace(/\/$/, ''); });
      API_CANDIDATES.unshift(API_BASE);
      return true;
    });
  }

  function submit() {
    var payload = collect();
    lastPayload = payload;
    var btn = $('#submitBtn'); btn.disabled = true; btn.textContent = '正在提交…';
    var gid = 'C' + Date.now().toString(36).toUpperCase() + Math.random().toString(36).slice(2, 6).toUpperCase();
    payload.clientId = gid;
    /* ★★★带重试的提交：★公网隧道会 502/断流（★serveo 免费版约 12 分钟一次·★
     * ★★★大文件传输尤其容易断）⇒ ★自动重试·★每次换 gid 避免重复编号★★
     * ★★★L-PLEDGE-05（★2026-12-08★★）：★失败后必须【重新发现后端】·★
     * ★★★  否则页面会一直用【打开时的旧域名】⇒ 旧域名已 502 ⇒ ★永远失败★★
     * ★★★  且 Pages 重建要 30~60 秒 ⇒ ★持续重试到 3 分钟★ */
    var attempt = 0;
    var MAX_TRY = 8;              /* ★8 次·★每次间隔递增·★总计约 2~3 分钟★★ */
    var startedAt = Date.now();
    function doPost() {
      attempt++;
      return apiUrl('api/submit').then(function (res) {
        if (res && res.ok) {
          state.result = res;
          setStep(5);
          return null;
        }
        throw new Error((res && res.error) || '提交失败');
      }).catch(function (err) {
        var elapsed = Date.now() - startedAt;
        /* ★★【关键】★失败后先重新拉 api.json（★绕过 CDN 缓存★）·★再重试★★ */
        if (attempt < MAX_TRY && elapsed < 180000) {
          btn.textContent = '重试中（' + attempt + '/' + MAX_TRY + '）…正在获取最新通道';
          return refreshApi().catch(function () { return false; })
            .then(function () {
              /* ★★递增退避：★2s→3s→5s→8s→12s→15s→20s·★给 Pages 重建留时间★★ */
              var waits = [2000, 3000, 5000, 8000, 12000, 15000, 20000, 25000];
              var w = waits[Math.min(attempt - 1, waits.length - 1)];
              return new Promise(function (res) { setTimeout(res, w); });
            })
            .then(doPost);
        }
        /* ★★铁律：★【绝不伪装成功】★★
         * ★旧版这里会生成"离线-xxx"假编号并显示 ok:true ⇒ 台账里没有这条·
         * ★★人员以为提交成功·★实际数据丢了·★属纪检重大风险★★
         * ★⇒ 改为明确显示"未提交成功"+ 保留本机暂存 + 引导重试★★ */
        payload.offline = true;
        try { localStorage.setItem('pledge_' + gid, JSON.stringify(payload)); } catch (e) {}
        state.result = { ok: false, code: '', offline: true, pending: gid,
                         error: '提交失败：' + ((err && err.message) || err),
                         time: new Date().toISOString() };
        setStep(5);
        toast('提交未成功，请检查网络后重新提交（内容已在本机暂存）', 4000);
        return null;
      });
    }
    doPost();
  }

  function renderDone() {
      var r = state.result || {};
      var p = collect();
      var t = new Date(r.time || Date.now());
      var pad = function (n) { return (n < 10 ? '0' : '') + n; };
      var tstr = t.getFullYear() + '-' + pad(t.getMonth() + 1) + '-' + pad(t.getDate()) + ' ' + pad(t.getHours()) + ' ' + pad(t.getMinutes());
      if (r.ok === false) {
            /* ★提交失败：★显红字·★明确"未提交成功"·★不给假编号★★ */
            var ti = $('#doneIcon'), tt = $('#doneTitle'), ts = $('#doneSub'), tn = $('#doneNote');
            if (ti) { ti.textContent = '✘'; ti.style.color = '#c0392b'; }
            if (tt) { tt.textContent = '提交未成功'; tt.style.color = '#c0392b'; }
            if (ts) ts.textContent = '您的承诺尚未进入台账，请检查网络后重新提交';
            if (tn) tn.textContent = '内容已在本机暂存，不会丢失。请勿以本页作为完成凭证。';
            $('#cert').innerHTML =
              '<div style="padding:14px;border:2px solid #c0392b;border-radius:10px;background:#fdf0ee;margin-bottom:12px">' +
              '<div style="font-size:17px;font-weight:700;color:#c0392b;margin-bottom:6px">✘ 提交未成功</div>' +
              '<div style="font-size:13px;color:#7a3b34;line-height:1.9">' +
              '您的承诺<b>尚未进入台账</b>，请检查手机网络后点击下方按钮重新提交。<br>' +
              '（已在本机暂存，不会丢失）</div></div>' +
              row('姓名', esc(p.name)) +
              row('所属单位', esc(p.unit) + (p.dept ? ' · ' + esc(p.dept) : '')) +
              row('答题情况', '一次答对 ' + p.quiz.firstCorrect + '/' + p.quiz.total + ' 题') +
              row('失败原因', esc(r.error || '网络异常'));
            var rb = $('#retryBtn');
            if (rb) rb.style.display = '';
            return;
          }
          var ti2 = $('#doneIcon'), tt2 = $('#doneTitle'), ts2 = $('#doneSub'), tn2 = $('#doneNote');
          if (ti2) { ti2.textContent = '✓'; ti2.style.color = ''; }
          if (tt2) { tt2.textContent = '承诺已完成'; tt2.style.color = ''; }
          if (ts2) ts2.textContent = '感谢您完成本次警示教育与廉洁承诺';
          if (tn2) tn2.textContent = '请截图保存本页作为完成凭证。您的承诺已记入分公司违规吃喝问题承诺台账。';
          var rb2 = $('#retryBtn');
          if (rb2) rb2.style.display = 'none';
      $('#cert').innerHTML =
        row('承诺编号', esc(r.code || '—'), 'code') +
        row('姓名', esc(p.name)) +
        row('所属单位', esc(p.unit) + (p.dept ? ' · ' + esc(p.dept) : '')) +
        row('答题情况', '一次答对 ' + p.quiz.firstCorrect + '/' + p.quiz.total + ' 题') +
        row('完成时间', esc(tstr));
    }
  function row(l, v, cls) {
    return '<div class="row"><span class="lab">' + l + '</span><span class="val ' + (cls || '') + '">' + v + '</span></div>';
  }

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  /* ---------- 启动 ---------- */
  function boot() {
    /* ★★L-PLEDGE-04：★先发现后端（★Pages 托管⇒ 提交要走隧道·★域名会漂移★★）★ */
    discoverApi();
    fetch('content.json').then(function (r) { return r.json(); }).then(function (d) {
      DATA = d;
      $('#heroNotice').textContent = d.notice || '';
      /* ★★题数动态填（★根治：★HTML 里硬编码题数会与题库不同步★★
       * ★★曾经 index.html 写死"共 8 题"而 content.json 只有 6 题⇒
       * ★★用户看到 8 题·答到第 6 题后流程卡死·★到不了提交★★ */
      var qn = (d.questions && d.questions.length) || 0;
      var qcd = $('#quizCountDesc');
      if (qcd) qcd.textContent = '共 ' + qn + ' 题。选择后立即给出判断与依据；答错须重选，直至全部答对。';
      var qi0 = $('#qidx');
      if (qi0) qi0.textContent = '第 1 / ' + qn + ' 题';
      state._stepAt = Date.now();
      renderLaws(0);
      bindLaws();
      $('#startBtn').addEventListener('click', function () { setStep(1); });
      $('#toQuiz').addEventListener('click', function () { if (!this.disabled) setStep(3); });
      $('#toPledge').addEventListener('click', function () { if (!this.disabled) setStep(4); });
      $('#submitBtn').addEventListener('click', submit);
      ['#fName', '#fUnit', '#fAgree'].forEach(function (s) {
        $(s).addEventListener('input', checkForm);
        $(s).addEventListener('change', checkForm);
      });
      $('#againBtn').addEventListener('click', function () { location.reload(); });
      /* ★★失败重试：★不重置已答内容·★直接重新提交★★
       * ★★L-PLEDGE-05（★2026-12-08★★）：★重试前必须【重新拉 api.json】★★
       * ★★  理由：★隧道每 12 分钟换域名·★失败后那一刻的旧域名已 502★★
       * ★★  ⇒ 不刷新就重试 = 拿同一个死域名再打一次 = ★必然还是失败★★ */
      var rbtn = $('#retryBtn');
      if (rbtn) rbtn.addEventListener('click', function () {
        var b = $('#submitBtn');
        if (b) { b.disabled = false; b.textContent = '重新提交'; }
        refreshApi().catch(function () { return false; }).then(function () { submit(); });
      });
      $$('[data-go]').forEach(function (b) {
        b.addEventListener('click', function () { setStep(+b.dataset.go); });
      });
    }).catch(function (e) {
      document.body.innerHTML = '<div style="padding:24px;font-size:15px;line-height:2">页面数据加载失败，请联系统计人员。' +
        '<br><span style="color:#999;font-size:13px">' + String(e) + '</span></div>';
    });
  }
  boot();
})();
