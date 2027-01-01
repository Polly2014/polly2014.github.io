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
    const moreMatches = page.querySelector('nav button');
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

    // A single deferred request serves both full-site filtering and subsequent batches.
    // The template keeps all unselected images inert, including on mobile.
    async function readCatalog() {
        const response = await fetch(new URL(page.dataset.catalog).pathname, { cache: 'no-cache' });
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
        empty.hidden = shown > 0;
        status.textContent = matches ? '匹配 ' + rows.length + ' 篇' : '';
        if (!matches) {
            visible = shown;
            if (!next.hidden) next.href = page.dataset.first + 'page/' + ((start + shown) / size + 1) + '/';
        }
        return batch[0];
    }

    async function update({ append = false, restore = false } = {}) {
        const request = ++revision;
        const query = normalize(input.value);
        if (!query && !append && !restore && !matches) {
            status.textContent = '';
            return;
        }
        if (append && query && !matches) return;
        if (!catalog) status.textContent = '加载中…';
        try {
            catalog ||= readCatalog();
            const all = await catalog;
            if (request !== revision) return;
            if (query && !matches && !restore) scrollBeforeSearch = scroller.scrollTop;
            if (!append) matches = query ? all.filter(post => post.text.includes(query)) : null;
            const rows = matches || all.slice(start);
            const count = append ? list.children.length + size : matches ? size : visible;
            const first = render(rows, restore ? saved.shown : count, append);
            if (restore) scroller.scrollTop = saved.top;
            else if (!append) scroller.scrollTop = matches ? 0 : scrollBeforeSearch;
            else first?.querySelector('.post-title a').focus({ preventScroll: true });
        } catch {
            catalog = null;
            if (request !== revision) return;
            if (append && !query) {
                location.assign(next.href);
                return;
            }
            status.textContent = '加载失败，请重试';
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

    // Keep navigation state on this history entry only. A fresh visit starts at page one.
    window.addEventListener('pagehide', () => {
        history.replaceState({ ...history.state, posts: {
            query: input.value, shown: list.children.length, top: scroller.scrollTop,
            visible, scrollBeforeSearch
        } }, '');
    });
    tools.hidden = false;
    if (saved) {
        visible = saved.visible;
        scrollBeforeSearch = saved.scrollBeforeSearch;
        input.value = saved.query;
        if (saved.query) openSearch(true);
        if (saved.query || visible > initialCount) update({ restore: true });
        else scroller.scrollTop = saved.top;
    }
})();
