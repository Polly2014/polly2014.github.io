/**
 * Blog TTS — edge-tts 预生成音频 + 底部悬浮播放器 + Spotify 式段落高亮
 * 有 R2 mp3 → 显示 Listen 按钮；没有 → 不显示
 */
(function () {
  'use strict';

  var state = 'idle';
  var playbackRate = 1;
  var audio = null;
  var triggerBtn = null;
  var playerEl = null;
  var playBtn = null;
  var progressBar = null;
  var progressWrap = null;
  var timeDisplay = null;

  // ═══ 段落高亮 ═══
  var paragraphs = [];
  var totalTextLen = 0;
  var timeline = [];
  var currentHighlight = null;
  var article = null;

  // 朗读会改变空格、标点和大小写，例如 aud → A U D。
  function normalize(text) {
    return text.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{M}\p{N}]/gu, '');
  }

  function buildParagraphMap() {
    article = document.querySelector('.blog-post .content');
    if (!article) return;
    // 文章指定的口播写法也用于定位，如 520 → 五二零。只改索引，不改正文。
    var readings = Object.entries(JSON.parse(document.getElementById('tts-trigger-wrap').dataset.readings || '{}'));
    // 每个文本节点只计一次，避免重复计算引用和列表中的段落。
    var walker = document.createTreeWalker(article, NodeFilter.SHOW_TEXT);
    var last;
    while (walker.nextNode()) {
      var node = walker.currentNode;
      var parent = node.parentElement;
      if (parent.closest('pre,script,style,svg,noscript,.mermaid,[hidden]')) continue;
      var el = parent.closest('p,h1,h2,h3,h4,h5,h6,li,blockquote,td,th,figcaption,dt,dd,summary,div,section,article');
      if (!el || el === article || !article.contains(el)) continue;
      var value = node.data;
      readings.forEach(function (pair) {
        value = value.split(pair[0].replace(/^`|`$/g, '')).join(pair[1]);
      });
      var text = normalize(value);
      if (!text) continue;
      if (!last || last.el !== el) {
        last = { el: el, text: '', plain: '', spoken: '' };
        paragraphs.push(last);
      }
      last.text += text;
      totalTextLen += text.length;
      var code = parent.closest('code');
      if (!code) last.plain += text;
      // 与 generate-tts.py 的 inline 规则一致，术语可读，长表达式略过。
      if (!code || value !== node.data ||
          /^(?:[@-]?[A-Za-z0-9][A-Za-z0-9_.-]{0,48}(?:\(\))?|\d{1,3}(?:,\d{3})+|<\/?[A-Za-z]+>)$/.test(value.trim())) {
        last.spoken += text;
      }
    }
  }

  // 按朗读顺序匹配，重复出现的句子不能跳回上一处。
  function align(cues, field) {
    var text = '';
    var ends = paragraphs.map(function (p) {
      text += p[field];
      return text.length;
    });
    var cursor = 0, matched = 0;
    var positions = cues.map(function (cue) {
      var sentence = cue.text;
      if (!sentence) return -1;
      var start = text.indexOf(sentence, cursor);
      // 短词和数字只能就近匹配，避免跳到很远的章节。
      if (start < 0 || (sentence.length < 6 && start > cursor + 64)) return -1;
      cursor = start + sentence.length;
      matched += sentence.length;
      return start;
    });
    return { positions: positions, ends: ends, matched: matched };
  }

  function buildTimingMap(data) {
    if (!paragraphs.length || !Array.isArray(data)) return [];
    var cues = data.filter(function (c) {
      return c && Number.isFinite(c.offset) && c.offset >= 0 && typeof c.text === 'string';
    }).map(function (c) {
      // Markdown 引用中的编号偶尔也被读出来，浏览器通过 CSS 渲染的序号则不在正文里。
      var sentence = c.text.replace(/^\s*\d+\.\s+(?=\S)/, '');
      return { offset: c.offset, duration: c.duration, text: normalize(sentence) };
    }).sort(function (a, b) { return a.offset - b.offset; });
    var map = align(cues, 'text');
    // 部分旧录音跳过了行内代码，选择能对上更多文字的版本。
    if (paragraphs.some(function (p) { return p.text !== p.plain; })) {
      ['spoken', 'plain'].forEach(function (field) {
        var candidate = align(cues, field);
        if (candidate.matched > map.matched) map = candidate;
      });
    }
    if (!map.matched) return [];
    var result = [], index = 0, next = 0;
    cues.forEach(function (cue, i) {
      // 单独的 emoji 和标点没有可定位文字，保留当前段，避免闪烁。
      if (!cue.text) return;
      var start = map.positions[i];
      if (start < 0) {
        // 老录音偶尔改写了术语。仅在前后两个已知位置之间找相同的句首或句尾。
        var near = -1;
        if (cue.text.length >= 6) {
          next = Math.max(next, i + 1);
          while (next < cues.length && map.positions[next] < 0) next++;
          for (var j = index; j < Math.min(index + 4, paragraphs.length); j++) {
            if (next < cues.length && j && map.ends[j - 1] >= map.positions[next] &&
                map.ends[j] > map.ends[j - 1]) break;
            var p = paragraphs[j];
            // 同一篇中可能混用 HTML code 和 Markdown 行内代码。
            if (p.text.includes(cue.text) || p.spoken.includes(cue.text) || p.plain.includes(cue.text) ||
                (cue.text.length >= 10 &&
                 (p.text.includes(cue.text.slice(0, 8)) || p.text.includes(cue.text.slice(-8))))) {
              near = j;
              break;
            }
          }
        }
        // 没有对应正文的录音片段不强行高亮，也不影响后续句子。
        result.push({ time: cue.offset, el: near < 0 ? null : paragraphs[near].el });
        return;
      }
      while (map.ends[index] <= start) index++;
      result.push({ time: cue.offset, el: paragraphs[index].el });
      // 一条时间标记跨段时，只在这一句内部按字数估计切换点。
      var duration = Math.min(cue.duration, cues[i + 1] ? cues[i + 1].offset - cue.offset : Infinity);
      if (!Number.isFinite(duration) || duration <= 0) return;
      var end = start + cue.text.length;
      while (map.ends[index] < end) {
        var boundary = map.ends[index++];
        if (map.ends[index] > boundary) {
          result.push({ time: cue.offset + duration * (boundary - start) / cue.text.length, el: paragraphs[index].el });
        }
      }
    });
    return result;
  }

  function syncHighlight() {
    if (state === 'idle' || !paragraphs.length || !audio.duration) return;
    var el;
    if (timeline.length) {
      var lo = 0, hi = timeline.length;
      while (lo < hi) {
        var mid = (lo + hi) >> 1;
        if (timeline[mid].time <= audio.currentTime) lo = mid + 1;
        else hi = mid;
      }
      el = timeline[Math.max(0, lo - 1)].el;
    } else {
      // 没有可用的时间文件时，按全文进度估算。
      var remaining = audio.currentTime / audio.duration * totalTextLen;
      for (var i = 0; i < paragraphs.length; i++) {
        el = paragraphs[i].el;
        remaining -= paragraphs[i].text.length;
        if (remaining < 0) break;
      }
    }
    if (el === currentHighlight) return;
    if (!el) return clearAll();
    clearHighlight();
    article.classList.add('tts-active');
    currentHighlight = el;
    el.classList.add('tts-reading');
    el.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }

  function clearHighlight() {
    if (currentHighlight) currentHighlight.classList.remove('tts-reading');
    currentHighlight = null;
  }

  function clearAll() {
    clearHighlight();
    if (article) article.classList.remove('tts-active');
  }

  // ═══ 播放控制 ═══
  function play() {
    audio.play().catch(function (error) {
      if (error.name === 'AbortError') return;
      console.error('TTS playback failed:', error);
      state = 'idle';
      clearAll();
      updateUI();
      triggerBtn.title = '播放失败，请重试';
    });
    state = 'playing';
    updateUI();
  }
  function pause() { audio.pause(); state = 'paused'; updateUI(); }
  function stop() {
    audio.pause(); audio.currentTime = 0; state = 'idle'; updateUI(); clearAll();
    if (progressBar) progressBar.style.width = '0%';
    if (timeDisplay) timeDisplay.textContent = '';
  }
  function toggle() {
    if (state === 'idle' || state === 'paused') play();
    else pause();
  }

  function formatTime(sec) {
    var m = Math.floor(sec / 60), s = Math.floor(sec % 60);
    return m + ':' + (s < 10 ? '0' : '') + s;
  }

  // ═══ UI ═══
  function updateUI() {
    if (triggerBtn) {
      var isCover = triggerBtn.classList.contains('tts-trigger-cover');
      if (isCover) {
        triggerBtn.innerHTML = state === 'playing'
          ? '<svg class="tts-icon-pulse" style="width:20px;height:20px" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M3 9v6h4l5 5V4L7 9H3z"/><path d="M16.5 7.5a5 5 0 010 9" opacity=".6"/><path d="M19.5 4.5a9 9 0 010 15" opacity=".3"/></svg>'
          : '<svg style="width:20px;height:20px" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M3 9v6h4l5 5V4L7 9H3z"/><path d="M16.5 7.5a5 5 0 010 9" opacity=".6"/><path d="M19.5 4.5a9 9 0 010 15" opacity=".3"/></svg>';
        triggerBtn.classList.toggle('tts-trigger-playing', state !== 'idle');
      } else {
        triggerBtn.innerHTML = state === 'idle'
          ? '<svg class="tts-icon" style="width:16px;height:16px;flex-shrink:0" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M3 9v6h4l5 5V4L7 9H3z"/><path d="M16.5 7.5a5 5 0 010 9" opacity=".6"/><path d="M19.5 4.5a9 9 0 010 15" opacity=".3"/></svg>朗读全文'
          : '<svg class="tts-icon tts-icon-pulse" style="width:16px;height:16px;flex-shrink:0" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M3 9v6h4l5 5V4L7 9H3z"/><path d="M16.5 7.5a5 5 0 010 9" opacity=".6"/><path d="M19.5 4.5a9 9 0 010 15" opacity=".3"/></svg>播放中';
      }
    }
    if (playBtn) playBtn.innerHTML = state === 'playing'
      ? '<svg viewBox="0 0 24 24" width="18" height="18" fill="currentColor"><path d="M6 19h4V5H6v14zm8-14v14h4V5h-4z"/></svg>'
      : '<svg viewBox="0 0 24 24" width="18" height="18" fill="currentColor"><path d="M8 5v14l11-7z"/></svg>';
    if (playerEl) {
      if (state === 'idle') playerEl.classList.remove('tts-player-show');
      else playerEl.classList.add('tts-player-show');
    }
  }

  function prepareAudio(audioUrl) {
    audio = new Audio(audioUrl);
    buildParagraphMap();

    // 加载 timing JSON
    fetch(audioUrl.replace(/\.mp3$/, '.json')).then(function(r) {
      if (!r.ok) throw new Error('Timing HTTP ' + r.status);
      return r.json();
    }).then(function(d) {
      timeline = buildTimingMap(d);
      syncHighlight();
    }).catch(function(error) {
      console.warn('TTS using approximate paragraph timing:', error);
    });

    audio.addEventListener('timeupdate', function () {
      if (!audio.duration) return;
      if (progressBar) progressBar.style.width = (audio.currentTime / audio.duration * 100) + '%';
      if (timeDisplay) timeDisplay.textContent = formatTime(audio.currentTime) + ' / ' + formatTime(audio.duration);
      syncHighlight();
    });
    audio.addEventListener('seeked', syncHighlight);
    audio.addEventListener('ended', function () {
      state = 'idle'; updateUI(); clearAll();
      if (progressBar) progressBar.style.width = '100%';
    });
  }

  function buildUI(audioUrl) {
    var wrap = document.getElementById('tts-trigger-wrap');
    if (!wrap) return;
    // Listen 按钮 — 有封面图挂在封面图上，没有则独立行
    var coverEl = document.querySelector('.cover-image');
    var svgIcon = '<svg style="width:20px;height:20px" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M3 9v6h4l5 5V4L7 9H3z"/><path d="M16.5 7.5a5 5 0 010 9" opacity=".6"/><path d="M19.5 4.5a9 9 0 010 15" opacity=".3"/></svg>';
    var svgIconPulse = '<svg class="tts-icon-pulse" style="width:20px;height:20px" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M3 9v6h4l5 5V4L7 9H3z"/><path d="M16.5 7.5a5 5 0 010 9" opacity=".6"/><path d="M19.5 4.5a9 9 0 010 15" opacity=".3"/></svg>';

    triggerBtn = document.createElement('button');
    triggerBtn.title = '朗读全文';
    triggerBtn.setAttribute('aria-label', 'Listen to this article');
    triggerBtn.addEventListener('click', function () {
      if (!audio) prepareAudio(audioUrl);
      if (state === 'idle') toggle();
      else if (playerEl) playerEl.scrollIntoView({ behavior: 'smooth', block: 'end' });
    });

    if (coverEl) {
      // 有封面图 → 圆形喇叭图标浮在右下角
      triggerBtn.className = 'tts-trigger tts-trigger-cover';
      triggerBtn.innerHTML = svgIcon;
      coverEl.appendChild(triggerBtn);
    } else {
      // 没封面图 → 独立行主色按钮
      triggerBtn.className = 'tts-trigger tts-trigger-standalone';
      triggerBtn.innerHTML = '<svg style="width:16px;height:16px;flex-shrink:0" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M3 9v6h4l5 5V4L7 9H3z"/><path d="M16.5 7.5a5 5 0 010 9" opacity=".6"/><path d="M19.5 4.5a9 9 0 010 15" opacity=".3"/></svg>朗读全文';
      wrap.appendChild(triggerBtn);
    }

    // 底部悬浮播放器
    var svgPlay = '<svg viewBox="0 0 24 24" width="18" height="18" fill="currentColor"><path d="M8 5v14l11-7z"/></svg>';
    var svgPause = '<svg viewBox="0 0 24 24" width="18" height="18" fill="currentColor"><path d="M6 19h4V5H6v14zm8-14v14h4V5h-4z"/></svg>';
    var svgClose = '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round"><path d="M18 6L6 18M6 6l12 12"/></svg>';

    playerEl = document.createElement('div');
    playerEl.className = 'tts-player';
    playerEl.innerHTML =
      '<div class="tts-player-inner">' +
        '<button class="tts-p-btn tts-play" title="Play/Pause">' + svgPlay + '</button>' +
        '<div class="tts-p-progress"><div class="tts-p-bar"></div></div>' +
        '<span class="tts-p-time"></span>' +
        '<button class="tts-p-btn tts-speed" title="Speed">1×</button>' +
        '<button class="tts-p-btn tts-close" title="Stop">' + svgClose + '</button>' +
      '</div>';
    document.body.appendChild(playerEl);

    playBtn = playerEl.querySelector('.tts-play');
    progressWrap = playerEl.querySelector('.tts-p-progress');
    progressBar = playerEl.querySelector('.tts-p-bar');
    timeDisplay = playerEl.querySelector('.tts-p-time');

    var speedBtn = playerEl.querySelector('.tts-speed');
    var speeds = [1, 1.25, 1.5, 2], speedIdx = 0;

    playBtn.addEventListener('click', toggle);
    playerEl.querySelector('.tts-close').addEventListener('click', stop);
    speedBtn.addEventListener('click', function () {
      speedIdx = (speedIdx + 1) % speeds.length;
      playbackRate = speeds[speedIdx];
      speedBtn.textContent = playbackRate + '×';
      if (audio) audio.playbackRate = playbackRate;
    });
    progressWrap.addEventListener('click', function (e) {
      if (!audio || !audio.duration) return;
      var r = progressWrap.getBoundingClientRect();
      audio.currentTime = ((e.clientX - r.left) / r.width) * audio.duration;
    });
  }

  // ═══ 初始化 ═══
  function init() {
    var wrap = document.getElementById('tts-trigger-wrap');
    if (!wrap) return;

    var slug = location.pathname.replace(/^\/|\/$/g, '');
    var audioUrl = 'https://audio.polly.wang/' + slug + '/audio.mp3';

    // 探测 mp3 是否存在，有才显示按钮
    // 用 fetch HEAD 探测（R2 CORS 允许新旧博客域名 + GET/HEAD）
    // 避免微信内置浏览器拦截非交互触发的 Audio preload
    // 本地开发时 CORS 不通，fallback 到 no-cors 探测
    var isLocal = location.hostname === 'localhost' || location.hostname === '127.0.0.1';
    fetch(audioUrl, { method: 'HEAD', mode: isLocal ? 'no-cors' : 'cors' })
      .then(function (res) {
        if (res.ok || (isLocal && res.type === 'opaque')) buildUI(audioUrl);
      })
      .catch(function () { /* 没有 mp3 或网络错误 → 不显示 */ });
  }

  requestAnimationFrame(() => setTimeout(init, 0));

  window.addEventListener('pagehide', function () { if (state === 'playing') pause(); });
})();
