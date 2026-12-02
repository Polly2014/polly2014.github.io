(() => {
  const base = 'https://media.polly.wang/kickoff-making-of-20261122/';
  const filmDialog = document.querySelector('#film-dialog');
  const film = document.querySelector('#dialog-film');
  const imageDialog = document.querySelector('#image-dialog');
  const status = document.querySelector('#copy-status');
  let statusTimer;
  let lastFocus;

  function notify(message) {
    status.textContent = message;
    status.classList.add('visible');
    clearTimeout(statusTimer);
    statusTimer = setTimeout(() => status.classList.remove('visible'), 2600);
  }

  // Only load film data after a viewer chooses playback or a chapter time.
  document.addEventListener('play', event => {
    if (!(event.target instanceof HTMLMediaElement)) return;
    document.querySelectorAll('video').forEach(v => {
      if (v !== event.target) v.pause();
    });
  }, true);

  document.addEventListener('click', async event => {
    const opener = event.target.closest('[data-open-film]');
    if (opener) {
      lastFocus = opener;
      document.querySelectorAll('video').forEach(v => v.pause());
      film.src = base + opener.dataset.openFilm + '.mp4';
      document.querySelector('#film-title').textContent = opener.dataset.openFilm === 'final-b' ? '定稿-B · 55.43秒' : '主定稿 · 55.43秒';
      filmDialog.showModal();
      return;
    }
    const closer = event.target.closest('[data-close-dialog]');
    if (closer) {
      document.getElementById(closer.dataset.closeDialog).close();
      return;
    }
    const image = event.target.closest('[data-image]');
    if (image) {
      lastFocus = image;
      const img = image.querySelector('img');
      document.querySelector('#dialog-image').src = image.dataset.image;
      document.querySelector('#dialog-image').alt = img.alt;
      document.querySelector('#image-caption').textContent = img.alt;
      imageDialog.showModal();
      return;
    }
    const copy = event.target.closest('[data-copy]');
    if (copy) {
      const text = document.getElementById(copy.dataset.copy).textContent;
      try {
        await navigator.clipboard.writeText(text);
        notify(copy.dataset.copy === 'practice-prompt' ? '练习指令已复制' : '制作原稿已复制');
      } catch {
        const area = document.createElement('textarea');
        area.value = text;
        area.style.position = 'fixed';
        area.style.opacity = '0';
        document.body.append(area);
        area.select();
        const ok = document.execCommand('copy');
        area.remove();
        notify(ok ? '指令已复制' : '请展开原稿后手动选择复制');
      }
      return;
    }
    const seek = event.target.closest('[data-seek]');
    if (seek) {
      const v = document.getElementById(seek.dataset.seek);
      const jump = () => {
        v.currentTime = Number(seek.dataset.time);
        v.play().catch(() => notify('请点视频播放按钮'));
      };
      if (v.readyState >= 1) jump();
      else {
        v.addEventListener('loadedmetadata', jump, {once: true});
        v.load();
      }
    }
  });
  [filmDialog, imageDialog].forEach(dialog => {
    dialog.addEventListener('close', () => {
      if (dialog === filmDialog) film.pause();
      lastFocus?.focus();
    });
    dialog.addEventListener('click', e => {
      if (e.target === dialog) {
        const r = dialog.getBoundingClientRect();
        if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) dialog.close();
      }
    });
  });

  const links = document.querySelectorAll('.chapter-nav nav a');
  const observer = new IntersectionObserver(entries => {
    for (const entry of entries) {
      if (!entry.isIntersecting) continue;
      links.forEach(a => {
        const active = a.hash === '#' + entry.target.id;
        a.classList.toggle('active', active);
        if (active) a.setAttribute('aria-current', 'location');
        else a.removeAttribute('aria-current');
      });
    }
  }, {rootMargin: '-10% 0px -65% 0px'});
  document.querySelectorAll('.story>.chapter').forEach(ch => observer.observe(ch));
})();
