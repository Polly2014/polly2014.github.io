(() => {
    const page = document.querySelector('.updates-page');
    const scroller = page.parentElement;
    const header = page.querySelector('header');
    const links = Array.from(header.querySelectorAll('nav a'));
    const sections = links.map(link => document.getElementById(link.hash.slice(1)));
    let active;
    function followYear() {
        const edge = header.getBoundingClientRect().bottom;
        const atEnd = scroller.scrollTop > 0 && scroller.scrollHeight - scroller.clientHeight - scroller.scrollTop < 2;
        // On tall screens several year anchors can share the same scroll limit.
        const target = atEnd && sections.find(s => s.matches(':target') && s.getBoundingClientRect().top >= edge - 1);
        const index = atEnd ? sections.indexOf(target || sections.at(-1))
            : sections.findLastIndex(s => s.getBoundingClientRect().top <= edge + 12);
        const link = links[Math.max(0, index)];
        if (active === link) return;
        active?.removeAttribute('aria-current');
        active = link;
        link.setAttribute('aria-current', 'location');
        const nav = link.parentElement;
        const bounds = nav.getBoundingClientRect();
        const rect = link.getBoundingClientRect();
        if (rect.left < bounds.left || rect.right > bounds.right) {
            nav.scrollLeft += rect.left - bounds.left - (bounds.width - rect.width) / 2;
        }
    }
    scroller.addEventListener('scroll', followYear, { passive: true });
    window.addEventListener('hashchange', followYear);
    window.addEventListener('resize', followYear);
    followYear();
})();
