// Opt-in article diagnostics (#perf). Keep observations on the reader's device.
(() => {
    const panel = document.createElement('aside');
    panel.setAttribute('aria-label', '本次文章加载');
    panel.style.cssText = 'position:fixed;bottom:calc(12px + env(safe-area-inset-bottom,0px));right:12px;z-index:1010;padding:12px 16px;border-radius:14px;background:#172637ee;color:white;font:13px/1.8 system-ui;box-shadow:0 4px 24px #0002;font-variant-numeric:tabular-nums';
    panel.innerHTML = '<button type="button" aria-label="关闭测速" style="float:right;background:none;color:inherit;border:none;font-size:16px">×</button><strong>本次加载 · 仅本机</strong><div style="white-space:pre;min-width:170px"></div>';
    document.body.append(panel);
    const rows = panel.querySelector('div');
    const observers = [];
    const metrics = { '收到首字节': null, '首次显示内容': null, '最大内容显示': null, '布局偏移': null };
    function draw() {
        rows.textContent = Object.entries(metrics).map(([name, value]) =>
            name + '　' + (value ?? '—')).join('\n');
    }
    function observe(type, update) {
        if (!window.PerformanceObserver?.supportedEntryTypes?.includes(type)) return;
        const observer = new PerformanceObserver(list => {
            list.getEntries().forEach(update);
            draw();
        });
        observer.observe({ type, buffered: true });
        observers.push(observer);
    }
    const ms = time => Math.round(time) + ' ms';
    const nav = performance.getEntriesByType('navigation')[0];
    if (nav) metrics['收到首字节'] = ms(nav.responseStart);
    observe('paint', entry => {
        if (entry.name === 'first-contentful-paint') metrics['首次显示内容'] = ms(entry.startTime);
    });
    observe('largest-contentful-paint', entry => {
        metrics['最大内容显示'] = ms(entry.startTime);
    });
    let first = 0, last = 0, score = 0, peak = 0;
    if (window.PerformanceObserver?.supportedEntryTypes?.includes('layout-shift')) metrics['布局偏移'] = '0.000';
    observe('layout-shift', entry => {
        if (entry.hadRecentInput) return;
        if (entry.startTime - last >= 1000 || entry.startTime - first >= 5000 || !score) {
            first = entry.startTime;
            score = 0;
        }
        last = entry.startTime;
        score += entry.value;
        peak = Math.max(peak, score);
        metrics['布局偏移'] = peak.toFixed(3);
    });
    draw();
    panel.querySelector('button').onclick = () => {
        observers.forEach(observer => observer.disconnect());
        panel.remove();
        if (location.hash === '#perf') history.replaceState(history.state, '', location.pathname + location.search);
    };
})();
