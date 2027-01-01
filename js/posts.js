(() => {
    const page = document.querySelector('.posts-page');
    const scroller = page.parentElement;
    const header = page.querySelector('header');
    const tools = header.querySelector('.posts-tools');
    const toggle = tools.querySelector('button');
    const input = tools.querySelector('input');
    const status = header.querySelector('output');
    const list = page.querySelector('.posts-list');
    const empty = page.querySelector('.posts-empty');
    const previous = page.querySelector('nav [rel=prev]');
    const next = page.querySelector('nav [rel=next]');
    const moreMatches = page.querySelector('.posts-more');
    const end = page.querySelector('.posts-end');
    const size = Number(page.dataset.size);
    const start = (Number(page.dataset.page) - 1) * size;
    const normalize = text => text.normalize('NFKC').trim().toLowerCase();
    const initialCount = list.children.length;
    const saved = history.state?.posts;
    let visible = initialCount;
    let scrollBeforeSearch = 0;
    let matches = null;
    let catalog;
    let revision = 0;
    let pending = false;
    let autoFailures = 0;

    // A single deferred request serves both full-site filtering and subsequent batches.
    // The template keeps all unselected images inert, including on mobile.
    async function readCatalog() {
        const response = await fetch(new URL(page.dataset.catalog).pathname, {
            cache: 'no-cache', signal: AbortSignal.timeout?.(10000)
        });
        if (!response.ok) throw new Error('Posts unavailable');
        const doc = new DOMParser().parseFromString(await response.text(), 'text/html');
        const rows = doc.querySelector('#posts-catalog').content.children;
        return Array.from(rows, row => ({
            row,
            text: normalize(row.textContent + ' ' + (row.dataset.tags || ''))
        }));
    }

    function render(rows, count, append = false) {
        if (!append) list.replaceChildren();
        const offset = list.children.length;
        const batch = rows.slice(offset, count).map(({ row }) => row.cloneNode(true));
        list.append(...batch);
        const shown = list.children.length;
        if (previous) previous.hidden = !!matches;
        next.hidden = !!matches || shown >= rows.length;
        moreMatches.hidden = !matches || shown >= rows.length;
        end.hidden = shown < rows.length || (matches && shown <= size);
        end.querySelector('p').textContent = matches ? '已显示全部匹配文章' : '已读至最早的文章';
        empty.hidden = shown > 0;
        status.textContent = matches ? '匹配 ' + rows.length + ' 篇' : '';
        if (!matches) {
            visible = shown;
            if (!next.hidden) next.href = page.dataset.first + 'page/' + ((start + shown) / size + 1) + '/';
        }
        return batch[0];
    }

    async function update({ append = false, restore = false, automatic = false } = {}) {
        const query = normalize(input.value);
        if (append && (pending || (query && !matches))) return;
        const request = ++revision;
        if (!query && !append && !restore && !matches) {
            pending = false;
            status.textContent = '';
            return;
        }
        pending = true;
        if (!catalog && !automatic) status.textContent = '加载中…';
        if (automatic && !catalog) next.textContent = '加载中…';
        try {
            catalog ||= readCatalog();
            const all = await catalog;
            if (request !== revision) return;
            autoFailures = 0;
            if (query && !matches && !restore) scrollBeforeSearch = scroller.scrollTop;
            if (!append) matches = query ? all.filter(post => post.text.includes(query)) : null;
            const rows = matches || all.slice(start);
            const count = append ? list.children.length + size : matches ? size : visible;
            const first = render(rows, restore ? saved.shown : count, append);
            if (restore) scroller.scrollTop = saved.top;
            else if (!append) scroller.scrollTop = matches ? 0 : scrollBeforeSearch;
            else if (!automatic) first?.querySelector('.post-title a').focus({ preventScroll: true });
        } catch {
            catalog = null;
            if (request !== revision) return;
            if (automatic) {
                // Retry a transient failure once, unless a search or click took over.
                if (++autoFailures === 1) {
                    setTimeout(() => {
                        if (request === revision) loadNearEnd(true);
                    }, 1000);
                }
                return;
            }
            if (append && !query) {
                location.assign(next.href);
                return;
            }
            status.textContent = '加载失败，请重试';
        } finally {
            if (automatic) next.textContent = '加载更多';
            if (request === revision) pending = false;
        }
    }

    function openSearch(open) {
        header.classList.toggle('searching', open);
        toggle.setAttribute('aria-expanded', open);
    }
    function clearSearch() {
        input.value = '';
        update();
    }
    toggle.addEventListener('click', () => {
        const open = !header.classList.contains('searching');
        openSearch(open);
        if (open) input.focus({ preventScroll: true });
        else if (input.value) clearSearch();
    });
    input.addEventListener('input', () => update());
    input.addEventListener('keydown', event => {
        if (event.key !== 'Escape') return;
        event.preventDefault();
        clearSearch();
        if (toggle.offsetWidth) {
            openSearch(false);
            toggle.focus({ preventScroll: true });
        }
    });
    empty.querySelector('button').addEventListener('click', () => {
        clearSearch();
        input.focus({ preventScroll: true });
    });
    next.addEventListener('click', event => {
        if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
        event.preventDefault();
        update({ append: true });
    });
    moreMatches.addEventListener('click', () => update({ append: true }));
    end.querySelector('button').addEventListener('click', () => {
        header.querySelector('h1').focus({ preventScroll: true });
        scroller.scrollTo({ top: 0, behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth' });
    });

    // A fast second scroll can reach the new end before an intersection
    // observer has seen the footer leave the viewport. Check remaining distance.
    function loadNearEnd(retry = false) {
        if (pending || (next.hidden && moreMatches.hidden)) return;
        const remaining = scroller.scrollHeight - scroller.clientHeight - scroller.scrollTop;
        const net = navigator.connection;
        // A slow estimate delays the initial download until the footer. Once
        // the catalog is in memory, subsequent batches need no catalog request.
        const slow = net?.effectiveType && net.effectiveType !== '4g';
        const threshold = !catalog && slow ? 100 : 600;
        if (remaining > threshold) {
            autoFailures = 0;
            return;
        }
        if (autoFailures && !retry) return;
        if (!navigator.onLine || net?.saveData) return;
        update({ append: true, automatic: true });
    }
    scroller.addEventListener('scroll', () => loadNearEnd(), { passive: true });
    window.addEventListener('online', () => loadNearEnd(true));

    // Keep navigation state on this history entry only. A fresh visit starts at page one.
    window.addEventListener('pagehide', () => {
        history.replaceState({ ...history.state, posts: {
            query: input.value, shown: list.children.length, top: scroller.scrollTop,
            visible, scrollBeforeSearch
        } }, '');
    });
    tools.hidden = false;
    end.hidden = !next.hidden || !initialCount;
    if (saved) {
        visible = saved.visible;
        scrollBeforeSearch = saved.scrollBeforeSearch;
        input.value = saved.query;
        if (saved.query) openSearch(true);
        if (saved.query || visible > initialCount) update({ restore: true });
        else scroller.scrollTop = saved.top;
    }
})();
