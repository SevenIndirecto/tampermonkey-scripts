# CM Stock Price Check: your stock against each article's sell price

Date: 2026-12-21
Scope: `cardmarket.com-stock-price-check/` (new)

## Problem

A private seller lists each card at the **sell price**: the lowest offer for that
product, in the card's language and finish, under their saved product filters, past
one seller's outlier. Prices drift after listing: on a 115-article stock checked
against that rule, 5 sat at their sell price, 52 above it and 58 below, by up to half.
Cardmarket shows no such comparison, a private account has no stock export, and its
API takes no new applicants, so checking means opening every product page by hand.
The check belongs before a batch goes live and then about weekly.

## Data source (discovered, verified live 2026-12-21)

- **The stock:** `GET /en/Magic/Stock/Offers/Singles?site=<n>`, 20 articles a page,
  `.pagination` text `"N Hits"` and `"Page X of Y"`. Each article is a
  `.table-body .article-row` with `id="stockRow<idArticle>"`: the product link in
  `.col-seller a`, labels (`aria-label` / `data-bs-original-title` / `title`) for the
  language, condition, `Foil`, `Signed` and `Altered`, the price in
  `.price-container`, the count in `.item-count`. `?name=<full name>` filters it to
  one card's articles.
- **A product's offers:** the stock row's product link already carries the saved
  filters (`sellerCountry`, `language`, `minCondition`). Setting `language=<id>` and
  `isFoil=Y|N` narrows the page to the article's language and finish, server-side.
  Offers are `.table-body .article-row`, sorted by price, cheapest first, 50 on the
  first page. The seller's own offers are among them as `stockRow…` rows, set aside.
  Language, `Foil`, `Signed` and `Altered` are labels under `.product-attributes`.
- **Language ids** (Magic): 1 English, 2 French, 3 German, 4 Spanish, 5 Italian and
  7 Japanese from the Sell form, 6 S-Chinese measured; 8 Portuguese, 9 Russian,
  10 Korean and 11 T-Chinese assumed. A wrong id fails safe: the page then holds no
  offer of that language, and the article reads "no other offer".
- **Editing an article:** the row's `a[data-modal]` (Bootstrap, `#modal`) loads
  `/en/Magic/Modal/Article_EditArticleModal?…&idArticle=<id>`, a form
  `#Edit<idArticle>` posted by Cardmarket's own Ajax (`data-ajax-action=
  Article_EditSingleArticle`), which updates the row in place. Its `editAmount`
  defaults to every copy, so a price change doesn't split the article. A product in
  one finish carries a hidden `isFoil` beside a disabled box; the form as loaded
  sends it right.
- Cloudflare rules from CLAUDE.md apply: browser session only, one request every
  1.5 s. A full check of 115 articles took about 6 minutes (product pages are
  ~350 KB).

## The rules

- **Sell price:** of the product page's offers (the seller's own aside) in the
  article's language and finish, neither signed nor altered, the lowest. **Past an
  outlier:** when the lowest is more than 20% and at least 0,20 € under the next, the
  sell price is the next. In cents, so no float rounding decides it.
- **Flagged:** an article whose price is more than 10% and at least 0,20 € away from
  its sell price, over or under. On the 115 articles, 49 (24 over, 25 under).
- Not checked: signed or altered articles (priced apart), and a language the script
  doesn't know. Condition doesn't change the sell price: the saved filters' minimum
  condition decides which offers compete.

## Architecture

One userscript, `cardmarket.com-stock-price-check/cm-stock-price-check.user.js`,
plain JS, `@grant none`, `@match https://www.cardmarket.com/en/Magic/Stock/Offers/Singles*`
(English labels), version 0.1.0.

- **Bar** above the stock table: a *Check prices* button and the last check's age,
  articles and flagged counts; the button turns yellow when the last check is 7 days
  old or there's none. A *flagged* toggle lists the flagged articles, largest gap in
  euros first, each linked to the stock filtered by its name.
- **Check:** reads every stock page, then each article's product page in turn,
  1.5 s apart, with its progress on the bar. A Cloudflare check, a logout or an HTTP
  error stops it with the reason; *Continue* resumes where it stopped. Results land
  on the rows as they come.
- **Rows:** a stock row is one line high (a second line spills into the next row), so
  each row the check covered gets, at the end of its Info column, the sell price
  (`*` past an outlier) and how far the row's price is from it, the offers that count
  and the outlier in its tooltip; flagged rows get a red (over) or yellow (under)
  badge and a *Set* button. A MutationObserver re-draws rows Cardmarket replaces or
  re-prices.
- **Set:** opens Cardmarket's own Edit form for that row, fills in the sell price,
  and leaves *Edit article* to the user: the script never posts a change itself.
- **Storage:** the last check (23 KB for 115 articles) in IndexedDB
  (`cm-stock-price-check`, store `checks`, key `last`), as Quick History keeps its
  orders: `localStorage` was full (one VWO analytics entry held all 5 MB of it), and
  `sessionStorage` would lose the check with the tab, and the weekly reminder with it.
  The row's live price keeps each article's stored price current, so the counts follow
  the user's edits.

## Verified live (2026-12-21)

- The script's check of all 115 articles matched an independent measurement of the
  same rule on every article: sell price, offers counted, outlier.
- After a reload, the check came back from IndexedDB and drew all 20 rows of a page
  on one line each.
- *Set* opened Cardmarket's Edit form with the sell price filled in and valid; closing
  it changed nothing.
- Installed, the user's first *Set* and *Edit article* saved the sell price (0,29 € to
  0,05 €): the row re-drew as at its sell price, and the stored check and the bar's
  counts followed (49 flagged to 48).

## Not now

- Setting many prices in one go.
- Articles in other games, sealed products, or another language's Cardmarket.
