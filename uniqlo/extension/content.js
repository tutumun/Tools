(() => {
    'use strict';

    const { local, onChanged } = (globalThis.browser ?? chrome).storage;
    const HIDDEN_CLASS = 'tools-limited-offers-hidden';
    const COLLECTION_SELECTOR = '.fr-ec-product-collection';
    const GRID_SELECTOR = '.fr-ec-product-collection--type-grid';
    const COUNT_SELECTOR = 'span[data-testid="ITOTypography"], p[data-testid="ITOTypography"]';
    const countStates = new Map();
    let enabled = false;
    let scheduled = false;
    let navigationTimer;

    function getPageGender() {
        const [, region = '', language, section = '', ...subpath] = location.pathname.toLowerCase().split('/');
        const isJapaneseSite = region === 'jp' && language === 'ja';
        const isEnglishUniqlo = location.hostname === 'www.uniqlo.com'
            && /^[a-z]{2}$/.test(region) && language === 'en';
        if (!isJapaneseSite && !isEnglishUniqlo) return;

        if (section === 'men' || section === 'women') return section;

        if (['feature', 'spl', 'special-feature', 'contents'].includes(section)) {
            const genders = new Set(subpath.filter((part) => part === 'men' || part === 'women'));
            if (genders.size === 1) return genders.values().next().value;
        }

        if (section === '' || section === 'search') {
            const params = new URLSearchParams(location.search);
            const gender = (params.get('gender') ?? (section === '' ? params.get('type') : null))
                ?.toLowerCase();
            if (gender === 'men' || gender === 'women') return gender;
        }
    }

    function updateCounts(hiddenCount) {
        const active = hiddenCount > 0;
        // 更新済みの件数を再度引かず、サイト側が書き換えた場合は新しい値を使う。
        for (const [node, state] of countStates) {
            if (!node.isConnected || !active) {
                if (node.nodeValue === state.rendered) node.nodeValue = state.original;
                countStates.delete(node);
            }
        }
        if (!active) return;

        for (const element of document.querySelectorAll(COUNT_SELECTOR)) {
            const node = element.firstChild;
            if (element.childNodes.length !== 1 || node.nodeType !== Node.TEXT_NODE) continue;

            const previous = countStates.get(node);
            const original = previous && node.nodeValue === previous.rendered
                ? previous.original : node.nodeValue;
            const japanese = original.match(/^\s*([\d,]+)\s*件\s*$/);
            const english = original.match(/^\s*(Results:\s*)?([\d,]+)\s+item(?:s|\(s\))?\s*$/i);
            if (!japanese && !english) {
                countStates.delete(node);
                continue;
            }

            const total = Number((japanese?.[1] ?? english[2]).replace(/,/g, ''));
            const remaining = Math.max(0, total - hiddenCount);
            const rendered = english
                ? `${english[1] ?? ''}${remaining.toLocaleString('en')} ${remaining === 1 ? 'item' : 'items'} (${hiddenCount.toLocaleString('en')} hidden)`
                : `${remaining}件 (消した数${hiddenCount}件)`;
            countStates.set(node, { original, rendered });
            if (node.nodeValue !== rendered) node.nodeValue = rendered;
        }
    }

    function addSpecialOffers(hiddenElements) {
        for (const heading of document.querySelectorAll('[_type="CmsHeading"]')) {
            if (heading.textContent.trim() !== '待望の特別価格') continue;
            const headingBlock = heading.closest('[_type="CmsContentsCard"]');
            const carouselBlock = headingBlock?.nextElementSibling;
            if (!carouselBlock?.querySelector('.fr-ec-carousel')
                || carouselBlock.querySelector(GRID_SELECTOR)) continue;
            hiddenElements.add(headingBlock);
            hiddenElements.add(carouselBlock);
        }
    }

    function updatePage() {
        const pageGender = enabled ? getPageGender() : undefined;
        const hiddenElements = new Set();
        const hiddenProducts = new Set();

        if (pageGender) {
            if (location.hostname === 'www.uniqlo.com'
                && location.pathname.replace(/\/+$/, '') === '/jp/ja/feature/limited-offers/men') {
                addSpecialOffers(hiddenElements);
            }

            const excludedGender = pageGender === 'men' ? 'women' : 'men';
            for (const link of document.querySelectorAll('a.product-tile__link[href]')) {
                const label = link.querySelector('.product-tile__content-area')?.firstElementChild;
                const gender = label?.textContent.trim().match(/^(MEN|WOMEN)\s*(?:[,，]|$)/i)?.[1];
                if (gender?.toLowerCase() !== excludedGender) continue;

                // グリッド直下の外枠を隠して空白のマスを残さない。
                const collection = link.closest(COLLECTION_SELECTOR);
                let card = link;
                if (collection) {
                    while (card.parentElement !== collection) card = card.parentElement;
                }
                hiddenElements.add(card);
                if (collection?.matches(GRID_SELECTOR)) {
                    hiddenProducts.add(new URL(link.href).pathname);
                }
            }
        }

        for (const element of document.querySelectorAll(`.${HIDDEN_CLASS}`)) {
            if (!hiddenElements.has(element)) element.classList.remove(HIDDEN_CLASS);
        }
        for (const element of hiddenElements) element.classList.add(HIDDEN_CLASS);
        updateCounts(hiddenProducts.size);
    }

    function scheduleUpdate() {
        if (scheduled) return;
        scheduled = true;
        requestAnimationFrame(() => {
            scheduled = false;
            updatePage();
        });
    }

    const observer = new MutationObserver(scheduleUpdate);
    function applyEnabled(value) {
        if (enabled === value) return;
        enabled = value;
        if (enabled) {
            observer.observe(document.documentElement, {
                childList: true,
                subtree: true,
                characterData: true,
                attributes: true,
                attributeFilter: ['href'],
            });
            if (!window.navigation) {
                // Navigation API がない Firefox でも、URL だけ変わる画面遷移を拾う。
                let previousUrl = location.href;
                navigationTimer = window.setInterval(() => {
                    if (location.href === previousUrl) return;
                    previousUrl = location.href;
                    scheduleUpdate();
                }, 500);
            }
        } else {
            observer.disconnect();
            window.clearInterval(navigationTimer);
        }
        updatePage();
    }

    window.addEventListener('popstate', scheduleUpdate);
    window.addEventListener('pageshow', scheduleUpdate);
    window.navigation?.addEventListener('currententrychange', scheduleUpdate);

    let receivedChange = false;
    onChanged.addListener((changes, area) => {
        if (area !== 'local' || !changes.enabled) return;
        receivedChange = true;
        applyEnabled(changes.enabled.newValue ?? true);
    });
    local.get({ enabled: true }).then((settings) => {
        if (!receivedChange) applyEnabled(settings.enabled);
    }).catch(console.error);
})();
