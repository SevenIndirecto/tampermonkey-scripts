// ==UserScript==
// @name         Cardmarket.com Stock Price Check
// @version      0.1.0
// @description  Check your stock's prices against each article's sell price: the lowest offer in its language and finish under your saved filters, past one seller's outlier. Flags the drift, and fills Cardmarket's own Edit form with the price.
// @author       seven
// @namespace    https://github.com/SevenIndirecto/tampermonkey-scripts/raw/refs/heads/master/cardmarket.com-stock-price-check/
// @updateURL    https://github.com/SevenIndirecto/tampermonkey-scripts/raw/refs/heads/master/cardmarket.com-stock-price-check/cm-stock-price-check.user.js
// @downloadURL  https://github.com/SevenIndirecto/tampermonkey-scripts/raw/refs/heads/master/cardmarket.com-stock-price-check/cm-stock-price-check.user.js
// @match        https://www.cardmarket.com/en/Magic/Stock/Offers/Singles*
// @icon         https://www.google.com/s2/favicons?sz=64&domain=cardmarket.com
// @grant        none
// ==/UserScript==

(function () {
    'use strict';

    // Cloudflare fronts cardmarket.com: one request at a time, 1.5 s apart.
    const FETCH_DELAY_MS = 1500;
    const STOCK_PATH = '/en/Magic/Stock/Offers/Singles';
    const STALE_DAYS = 7;
    // Past an outlier: a lowest offer more than 20% and at least 0,20 € under the next
    // is one seller's cheap copy, and the sell price is the next offer's.
    const OUTLIER_PERCENT = 20;
    const OUTLIER_CENTS = 20;
    // Flagged: a price more than 10% and at least 0,20 € away from its sell price.
    const DRIFT_PERCENT = 10;
    const DRIFT_CENTS = 20;
    const DB_NAME = 'cm-stock-price-check';
    const DB_STORE = 'checks';
    const DB_KEY = 'last';
    const MARKER_CLASS = '_cmspc';
    const ID_PREFIX = 'cmspc-';

    // Cardmarket's language ids for Magic: 1-5 and 7 from the Sell form, 6 measured,
    // 8-11 assumed (a wrong id finds no offer of the language, and says so).
    const LANGUAGE_IDS = {
        English: 1, French: 2, German: 3, Spanish: 4, Italian: 5, 'S-Chinese': 6,
        Japanese: 7, Portuguese: 8, Russian: 9, Korean: 10, 'T-Chinese': 11
    };
    const CONDITIONS = ['Mint', 'Near Mint', 'Excellent', 'Good', 'Light Played', 'Played', 'Poor'];

    // ---- The rules, in cents so no float rounding decides them.

    const cents = (euros) => Math.round(euros * 100);

    function isOutlier(lowest, next) {
        const gap = cents(next) - cents(lowest);
        return gap >= OUTLIER_CENTS && gap * 100 > cents(next) * OUTLIER_PERCENT;
    }

    /** The sell price of `article` among a product page's `offers`, or null when none counts. */
    function sellPrice(offers, article) {
        const prices = offers
            .filter((o) => o.lang === article.lang && o.foil === article.foil && !o.signed && !o.altered && o.price > 0)
            .map((o) => o.price)
            .sort((a, b) => a - b);
        if (prices.length === 0) { return null; }
        const [lowest, next] = prices;
        const outlier = next !== undefined && isOutlier(lowest, next);
        return { sell: outlier ? next : lowest, lowest, outlier, offers: prices.length };
    }

    /** How far `mine` is from `sell`: the gap in cents, in percent of the sell price, and whether it's flagged. */
    function drift(mine, sell) {
        const gap = cents(mine) - cents(sell);
        const base = cents(sell);
        return {
            gap,
            percent: base > 0 ? Math.round((gap * 100) / base) : 0,
            flagged: Math.abs(gap) >= DRIFT_CENTS && Math.abs(gap) * 100 > base * DRIFT_PERCENT
        };
    }

    const euro = (x) => `${x.toFixed(2).replace('.', ',')} €`;

    // ---- Reading Cardmarket's pages.

    class Stop extends Error {}

    const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
    let lastFetch = 0;

    async function read(path) {
        const wait = lastFetch + FETCH_DELAY_MS - Date.now();
        if (wait > 0) { await sleep(wait); }
        lastFetch = Date.now();
        let res;
        try {
            res = await fetch(path, { credentials: 'include' });
        } catch (e) {
            throw new Stop(`The network failed (${e.message}).`);
        }
        const doc = new DOMParser().parseFromString(await res.text(), 'text/html');
        if (res.status === 403 || /just a moment/i.test(doc.title)) {
            throw new Stop("Cardmarket's Cloudflare check is in the way: pass it on any Cardmarket page, then Continue.");
        }
        if (!res.ok) { throw new Stop(`Cardmarket answered HTTP ${res.status}.`); }
        if (!doc.querySelector('#account-dropdown')) {
            throw new Stop('You were logged out: log in, then Continue.');
        }
        return doc;
    }

    function labelsOf(el) {
        if (!el) { return []; }
        return [...el.querySelectorAll('[aria-label], [data-bs-original-title], [title]')]
            .map((e) => e.getAttribute('aria-label') || e.getAttribute('data-bs-original-title') || e.getAttribute('title') || '');
    }

    const priceOf = (row) => parseFloat((row.querySelector('.price-container')?.textContent || '')
        .replace(/[^\d,]/g, '').replace(',', '.'));

    const articleId = (row) => row.id.replace('stockRow', '');

    function stockArticle(row, page) {
        const link = row.querySelector('.col-seller a');
        const labels = labelsOf(row.querySelector('.col-sellerProductInfo') || row);
        return {
            id: articleId(row),
            name: link ? link.textContent.trim() : '',
            href: link ? link.getAttribute('href') : null,
            page,
            lang: Object.keys(LANGUAGE_IDS).find((l) => labels.includes(l)) || null,
            cond: CONDITIONS.find((c) => labels.includes(c)) || null,
            foil: labels.includes('Foil'),
            signed: labels.includes('Signed'),
            altered: labels.includes('Altered'),
            price: priceOf(row)
        };
    }

    function pageCount(doc) {
        const match = (doc.querySelector('.pagination')?.textContent || '').match(/Page\s+\d+\s+of\s+(\d+)/);
        return match ? parseInt(match[1], 10) : 1;
    }

    function offersOf(doc) {
        return [...doc.querySelectorAll('.table-body .article-row')]
            .filter((row) => !row.id.startsWith('stockRow'))
            .map((row) => {
                const labels = [...row.querySelectorAll('.product-attributes')].flatMap(labelsOf);
                return {
                    lang: Object.keys(LANGUAGE_IDS).find((l) => labels.includes(l)) || null,
                    foil: labels.includes('Foil'),
                    signed: labels.includes('Signed'),
                    altered: labels.includes('Altered'),
                    price: priceOf(row)
                };
            });
    }

    function productPath(article) {
        const url = new URL(article.href, location.origin);
        url.searchParams.set('language', LANGUAGE_IDS[article.lang]);
        url.searchParams.set('isFoil', article.foil ? 'Y' : 'N');
        return url.pathname + url.search;
    }

    async function checkArticle(article) {
        const result = {
            name: article.name, lang: article.lang, cond: article.cond, foil: article.foil,
            mine: article.price, page: article.page, at: Date.now()
        };
        if (article.signed || article.altered) {
            return { ...result, note: `${article.signed ? 'Signed' : 'Altered'}: not checked` };
        }
        if (!article.href || !LANGUAGE_IDS[article.lang]) {
            return { ...result, note: 'Language unknown: not checked' };
        }
        const doc = await read(productPath(article));
        const price = sellPrice(offersOf(doc), article);
        if (!price) {
            return { ...result, note: `No other ${article.lang}${article.foil ? ' foil' : ''} offer under your filters` };
        }
        return { ...result, ...price, more: !!doc.querySelector('#loadMoreButton') };
    }

    // ---- The last check, kept between visits in IndexedDB: Cardmarket's localStorage
    // can be completely full (a VWO analytics blob held all 5 MB of it on 2026-12-21),
    // and the check must outlive the tab for the weekly reminder.

    let database = null;

    function db() {
        database = database || new Promise((resolve, reject) => {
            const open = indexedDB.open(DB_NAME, 1);
            open.onupgradeneeded = () => open.result.createObjectStore(DB_STORE);
            open.onsuccess = () => resolve(open.result);
            open.onerror = () => reject(open.error);
        });
        return database;
    }

    async function load() {
        try {
            const store = (await db()).transaction(DB_STORE).objectStore(DB_STORE);
            return await new Promise((resolve, reject) => {
                const get = store.get(DB_KEY);
                get.onsuccess = () => resolve(get.result || null);
                get.onerror = () => reject(get.error);
            });
        } catch (e) {
            return null;
        }
    }

    async function save(check) {
        try {
            const tx = (await db()).transaction(DB_STORE, 'readwrite');
            tx.objectStore(DB_STORE).put(check, DB_KEY);
        } catch (e) { /* kept in memory only */ }
    }

    // ---- The run.

    const state = {
        check: { at: null, articles: {} },
        run: null, // {articles, next}, while a check is under way or stopped
        running: false,
        stopped: null,
        progress: '',
        listOpen: false
    };

    async function runCheck() {
        if (state.running) { return; }
        state.running = true;
        state.stopped = null;
        drawBar();
        try {
            if (!state.run) {
                const articles = [];
                let pages = 1;
                for (let page = 1; page <= pages; page++) {
                    progress(`Reading your stock, page ${page}${pages > 1 ? ` of ${pages}` : ''}…`);
                    const doc = await read(`${STOCK_PATH}?site=${page}`);
                    if (page === 1) { pages = pageCount(doc); }
                    articles.push(...[...doc.querySelectorAll('.table-body .article-row')].map((row) => stockArticle(row, page)));
                }
                state.run = { articles, next: 0 };
            }
            const run = state.run;
            for (; run.next < run.articles.length; run.next++) {
                const article = run.articles[run.next];
                progress(`Checking ${run.next + 1} of ${run.articles.length}: ${article.name}`);
                state.check.articles[article.id] = await checkArticle(article);
                drawRows();
            }
            // Articles gone from the stock since the last check go from it too.
            const kept = new Set(run.articles.map((a) => a.id));
            for (const id of Object.keys(state.check.articles)) {
                if (!kept.has(id)) { delete state.check.articles[id]; }
            }
            state.check.at = Date.now();
            state.run = null;
        } catch (e) {
            state.stopped = e instanceof Stop ? e.message : `The check failed: ${e.message}`;
        } finally {
            state.running = false;
            save(state.check);
            drawBar();
            drawRows();
        }
    }

    function progress(text) {
        state.progress = text;
        drawBar();
    }

    // ---- Drawing.

    function el(tag, className, text) {
        const node = document.createElement(tag);
        // The stock's rows sit in Cardmarket's forms, where a button would submit one.
        if (tag === 'button') { node.type = 'button'; }
        if (className) { node.className = className; }
        if (text !== undefined) { node.textContent = text; }
        return node;
    }

    function flaggedArticles() {
        return Object.entries(state.check.articles)
            .filter(([, r]) => r.sell !== undefined && drift(r.mine, r.sell).flagged)
            .map(([id, r]) => ({ id, ...r, drift: drift(r.mine, r.sell) }))
            .sort((a, b) => Math.abs(b.drift.gap) - Math.abs(a.drift.gap));
    }

    function ageText(at) {
        const days = Math.floor((Date.now() - at) / 86400000);
        return days === 0 ? 'today' : days === 1 ? 'yesterday' : `${days} days ago`;
    }

    function drawBar() {
        let bar = document.getElementById(`${ID_PREFIX}bar`);
        if (!bar) {
            const table = document.querySelector('.table.article-table');
            if (!table) { return; }
            bar = el('div', `${MARKER_CLASS} card mb-2`);
            bar.id = `${ID_PREFIX}bar`;
            const anchor = table.previousElementSibling?.classList.contains('pagination') ? table.previousElementSibling : table;
            anchor.before(bar);
        }
        bar.replaceChildren();
        const body = el('div', 'card-body p-2');
        const line = el('div', 'd-flex align-items-center flex-wrap gap-2');
        const check = state.check;
        const stale = !check.at || Date.now() - check.at >= STALE_DAYS * 86400000;

        if (state.running) {
            line.append(el('button', 'btn btn-sm btn-secondary', 'Checking…'), el('span', 'small', state.progress));
            line.firstChild.disabled = true;
        } else if (state.stopped) {
            const resume = el('button', 'btn btn-sm btn-primary', 'Continue');
            resume.addEventListener('click', runCheck);
            const restart = el('button', 'btn btn-sm btn-outline-secondary', 'Start over');
            restart.addEventListener('click', () => { state.run = null; runCheck(); });
            line.append(resume, restart, el('span', 'small text-danger', state.stopped));
        } else {
            const run = el('button', `btn btn-sm ${stale ? 'btn-warning' : 'btn-primary'}`, 'Check prices');
            run.title = 'Reads your stock and each article\'s product page, 1.5 s apart: keep this tab open.';
            run.addEventListener('click', runCheck);
            line.append(run);
        }

        const ids = Object.keys(check.articles);
        if (ids.length > 0 && !state.running) {
            const flagged = flaggedArticles();
            const over = flagged.filter((r) => r.drift.gap > 0).length;
            const parts = [
                check.at ? `Checked ${ageText(check.at)}` : 'Not finished',
                `${ids.length} articles`,
                `${flagged.length} flagged: ${over} over, ${flagged.length - over} under`
            ];
            if (check.at && stale) { parts.push('due for its weekly check'); }
            line.append(el('span', 'small', parts.join(' · ')));
            if (flagged.length > 0) {
                const toggle = el('button', 'btn btn-sm btn-link p-0', state.listOpen ? 'Hide flagged' : 'Show flagged');
                toggle.addEventListener('click', () => { state.listOpen = !state.listOpen; drawBar(); });
                line.append(toggle);
            }
            body.append(line);
            if (state.listOpen && flagged.length > 0) { body.append(flaggedTable(flagged)); }
        } else {
            if (!check.at && !state.running && !state.stopped) {
                line.append(el('span', 'small', 'Not checked yet.'));
            }
            body.append(line);
        }
        bar.append(body);
    }

    function flaggedTable(flagged) {
        const table = el('table', 'table table-sm small mt-2 mb-0');
        const head = el('tr');
        for (const title of ['Card', 'Version', 'Yours', 'Sell price', 'Off by']) { head.append(el('th', '', title)); }
        table.append(el('thead'), el('tbody'));
        table.tHead.append(head);
        for (const r of flagged) {
            const row = el('tr');
            const name = el('td');
            const link = el('a', '', r.name);
            link.href = `${STOCK_PATH}?name=${encodeURIComponent(r.name)}`;
            name.append(link);
            const version = [r.foil ? 'Foil' : null, r.lang, r.cond].filter(Boolean).join(' · ');
            const sell = euro(r.sell) + (r.outlier ? ` (${euro(r.lowest)} skipped)` : '');
            const off = `${r.drift.gap > 0 ? '+' : '−'}${euro(Math.abs(r.drift.gap) / 100)} (${r.drift.gap > 0 ? '+' : ''}${r.drift.percent}%)`;
            row.append(name, el('td', '', version), el('td', '', euro(r.mine)), el('td', '', sell),
                el('td', r.drift.gap > 0 ? 'text-danger' : 'text-warning-emphasis', off));
            table.tBodies[0].append(row);
        }
        return table;
    }

    function drawRows() {
        for (const row of document.querySelectorAll('.table-body .article-row[id^="stockRow"]')) { drawRow(row); }
    }

    function drawRow(row) {
        const id = articleId(row);
        const result = state.check.articles[id];
        const mine = priceOf(row);
        const drawn = row.querySelector(`.${MARKER_CLASS}`);
        const key = result ? `${result.at}|${mine}` : '';
        if (drawn && drawn.dataset.key === key) { return; }
        drawn?.remove();
        if (!result) { return; }
        // The row's price is the article's price now: keep the stored one up to date.
        if (!Number.isNaN(mine) && mine !== result.mine) {
            result.mine = mine;
            save(state.check);
            if (!state.running) { drawBar(); }
        }
        // A row is one line high: the check goes at the end of its Info column, the
        // offers and an outlier skipped in its tooltip.
        const line = el('div', `${MARKER_CLASS} col-auto small d-flex align-items-center gap-1 ps-1`);
        line.dataset.key = key;
        if (result.note) {
            const note = el('span', 'text-muted', 'Not checked');
            note.title = result.note;
            line.append(note);
        } else {
            const offers = `${result.offers}${result.more ? '+' : ''} offer${result.offers === 1 ? '' : 's'}`;
            const sell = el('span', 'text-muted', `Sell ${euro(result.sell)}${result.outlier ? '*' : ''}`);
            sell.title = result.outlier
                ? `Sell price ${euro(result.sell)}: the next of ${offers}, past one seller's ${euro(result.lowest)}`
                : `Sell price ${euro(result.sell)}: the lowest of ${offers}`;
            line.append(sell);
            const d = drift(mine, result.sell);
            if (d.flagged) {
                const over = d.gap > 0;
                line.append(el('span', `badge ${over ? 'text-bg-danger' : 'text-bg-warning'}`,
                    `${Math.abs(d.percent)}% ${over ? 'over' : 'under'}`));
                const set = el('button', 'btn btn-sm btn-outline-primary py-0 px-1', 'Set');
                set.title = `Fill ${euro(result.sell)} into Cardmarket's Edit form`;
                set.addEventListener('click', () => openEdit(row, result));
                line.append(set);
            } else {
                line.append(el('span', 'text-muted', d.gap === 0 ? '=' : `${d.gap > 0 ? '+' : ''}${d.percent}%`));
            }
        }
        (row.querySelector('.col-product > .row') || row).append(line);
    }

    // ---- Set: Cardmarket's own Edit form, filled in; the user presses Edit article.

    async function openEdit(row, result) {
        const id = articleId(row);
        const before = document.getElementById(`Edit${id}`);
        row.querySelector('a[data-modal]')?.click();
        let form = null;
        for (let waited = 0; waited < 10000 && !form; waited += 100) {
            await sleep(100);
            const found = document.getElementById(`Edit${id}`);
            if (found && found !== before) { form = found; }
        }
        const price = form?.querySelector('[name=price]');
        if (!price) {
            row.querySelector(`.${MARKER_CLASS}`)?.append(el('span', 'text-danger', "Cardmarket's Edit form didn't open."));
            return;
        }
        price.value = result.sell.toFixed(2);
        price.dispatchEvent(new Event('input', { bubbles: true }));
        price.dispatchEvent(new Event('change', { bubbles: true }));
        const note = el('div', `${MARKER_CLASS} small text-muted mt-1`,
            `Sell price from the stock check${result.outlier ? `, ${euro(result.lowest)} skipped` : ''}; yours was ${euro(priceOf(row))}. Press Edit article to save it.`);
        price.closest('div')?.after(note);
        price.focus();
    }

    // ---- Start.

    (async () => {
        state.check = (await load()) || state.check;
        drawBar();
        drawRows();
        const stockTable = document.querySelector('.table.article-table');
        if (stockTable) {
            // Cardmarket re-draws a row after an edit: draw it again.
            let pending = false;
            new MutationObserver(() => {
                if (pending) { return; }
                pending = true;
                setTimeout(() => { pending = false; drawRows(); }, 100);
            }).observe(stockTable, { childList: true, subtree: true, characterData: true });
        }
    })();
})();
