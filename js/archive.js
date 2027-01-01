(() => {
    const page = document.querySelector('.archive-page');
    const scroller = page.parentElement;
    const header = page.querySelector('.archive-header');
    const input = header.querySelector('input');
    const find = header.querySelector('.archive-find');
    const modes = header.querySelectorAll('[data-mode]');
    const bars = header.querySelectorAll('[data-month]');
    const empty = page.querySelector('.archive-empty');
    const mobile = matchMedia('(max-width: 768px)');
    const normalize = text => text.normalize('NFKC').trim().toLowerCase();
    const years = Array.from(header.querySelectorAll('.archive-years a'), link => {
        const section = document.getElementById(link.hash.slice(1));
        const groups = Array.from(section.querySelectorAll('.archive-group'), node => {
            const posts = Array.from(node.querySelectorAll('li'), item => {
                const title = item.querySelector('b').textContent;
                item.querySelector('a').title = title;
                return { item, text: normalize(title) };
            });
            return { node, month: node.dataset.month, posts, first: posts[0].item, count: posts.length };
        });
        return { link, section, groups, year: section.id.slice(5) };
    });

    let currentYear, currentGroup, lastJump;
    function activate(year, group) {
        if (year === currentYear && group === currentGroup) return;
        if (year !== currentYear) {
            currentYear?.link.removeAttribute('aria-current');
            year.link.setAttribute('aria-current', 'location');
            const strip = year.link.parentElement;
            const { left, right } = year.link.getBoundingClientRect();
            const bounds = strip.getBoundingClientRect();
            if (left < bounds.left || right > bounds.right) {
                strip.scrollLeft += left - bounds.left - (strip.clientWidth - year.link.offsetWidth) / 2;
            }
            const max = Math.max(...year.groups.map(g => g.count));
            for (const bar of bars) {
                const month = bar.dataset.month;
                const count = year.groups.find(g => g.month === month)?.count || 0;
                bar.disabled = !count;
                bar.title = year.year + ' 年 ' + month + ' 月 · ' + count + ' 篇';
                bar.setAttribute('aria-label', bar.title);
                bar.style.setProperty('--bar', count ? (3 + 15 * count / max) + 'px' : '2px');
            }
        }
        for (const bar of bars) {
            if (bar.dataset.month === group.month) bar.setAttribute('aria-current', 'location');
            else bar.removeAttribute('aria-current');
        }
        currentYear = year;
        currentGroup = group;
    }

    const top = node => node.getBoundingClientRect().top;
    const edge = () => header.getBoundingClientRect().bottom;
    // Month wrappers have no layout box in the continuous grid.
    const target = group => page.dataset.view === 'overview' ? group.first : group.node;
    function jump(year, group) {
        const node = group ? target(group) : year.section;
        scroller.scrollTop += top(node) - edge();
        // A short final year can share the same bottom position with its neighbours.
        lastJump = { position: scroller.scrollTop, year, group };
        activate(year, group || year.groups.find(g => g.count));
    }
    for (const year of years) {
        year.link.addEventListener('click', event => {
            if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
            event.preventDefault();
            jump(year);
        });
    }
    for (const bar of bars) {
        bar.addEventListener('click', () => jump(currentYear,
            currentYear.groups.find(g => g.month === bar.dataset.month)));
    }

    function followScroll() {
        if (lastJump?.position === scroller.scrollTop || !empty.hidden) return;
        lastJump = undefined;
        const bottom = scroller.scrollTop > 0 &&
            scroller.scrollHeight - scroller.clientHeight - scroller.scrollTop < 1;
        const line = bottom ? Infinity : edge() + 18;
        const year = years.findLast(y => !y.section.hidden && top(y.section) <= line)
            || years.find(y => !y.section.hidden);
        const group = year.groups.findLast(g => g.count && top(target(g)) <= line)
            || year.groups.find(g => g.count);
        activate(year, group);
    }
    let frame;
    function scheduleUpdate() {
        if (frame) return;
        frame = requestAnimationFrame(() => {
            frame = null;
            followScroll();
        });
    }
    scroller.addEventListener('scroll', scheduleUpdate, { passive: true });
    window.addEventListener('resize', scheduleUpdate);

    const preference = () => 'polly.archive.view.' + (mobile.matches ? 'mobile' : 'desktop');
    function setView(view) {
        const line = edge();
        const anchor = !lastJump && scroller.scrollTop > 0 &&
            Array.from(page.querySelectorAll('li:not([hidden])'))
                .find(item => item.getBoundingClientRect().bottom > line);
        const offset = anchor && top(anchor) - line;
        page.dataset.view = view;
        modes.forEach(button => button.setAttribute('aria-pressed', button.dataset.mode === view));
        if (lastJump) jump(lastJump.year, lastJump.group);
        else if (anchor) scroller.scrollTop += top(anchor) - edge() - offset;
        scheduleUpdate();
    }
    function restoreView() {
        let view;
        try { view = localStorage.getItem(preference()); } catch {}
        setView(view === 'overview' || view === 'timeline' ? view : mobile.matches ? 'timeline' : 'overview');
    }
    for (const button of modes) {
        button.addEventListener('click', () => {
            setView(button.dataset.mode);
            try { localStorage.setItem(preference(), page.dataset.view); } catch {}
        });
    }
    mobile.addEventListener('change', () => {
        if (mobile.matches && input.value) {
            header.classList.add('searching');
            find.setAttribute('aria-expanded', 'true');
        }
        restoreView();
    });

    function filter() {
        const query = normalize(input.value);
        let total = 0;
        for (const year of years) {
            let count = 0;
            for (const group of year.groups) {
                const matches = group.posts.filter(({ item, text }) => {
                    item.hidden = !text.includes(query);
                    return !item.hidden;
                });
                group.count = matches.length;
                group.first = matches[0]?.item;
                group.node.hidden = !group.count;
                group.node.querySelector('h3 small').textContent = group.count + ' 篇';
                count += group.count;
            }
            year.section.hidden = year.link.hidden = !count;
            year.link.querySelector('small').textContent = count;
            year.section.classList.toggle('is-first', !total && count > 0);
            total += count;
        }
        header.querySelector('output').textContent = (query ? '匹配 ' : '共 ') + total + ' 篇';
        header.querySelector('.archive-nav').hidden = !total;
        empty.hidden = total > 0;
        currentYear?.link.removeAttribute('aria-current');
        currentYear = currentGroup = lastJump = undefined;
        scroller.scrollTop = 0;
        followScroll();
    }
    function showSearch(open) {
        header.classList.toggle('searching', open);
        find.setAttribute('aria-expanded', open);
        if (open) input.focus();
        else {
            find.focus();
            if (input.value) {
                input.value = '';
                filter();
            }
        }
    }
    find.addEventListener('click', () => showSearch(!header.classList.contains('searching')));
    input.addEventListener('input', filter);
    input.addEventListener('keydown', event => {
        if (event.key !== 'Escape') return;
        event.preventDefault();
        if (mobile.matches) showSearch(false);
        else {
            input.value = '';
            filter();
        }
    });
    empty.querySelector('button').addEventListener('click', () => {
        input.value = '';
        filter();
        input.focus();
    });
    header.querySelector('.archive-tools').hidden = false;
    header.querySelector('.archive-months').hidden = false;
    restoreView();
    if (input.value || !years.length) filter();
    else followScroll();
})();
