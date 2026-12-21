# Cardmarket.com stock price check

## What is it?

Checks every article in your Magic stock against its **sell price**: the lowest offer
for that product in the article's language and finish, under your saved product
filters, leaving out your own offers and signed or altered cards. When the lowest
offer is more than 20% and at least 0,20 € under the next one, it's one seller's cheap
copy, and the sell price is the next offer's.

* A *Check prices* button on your stock page
  (`/en/Magic/Stock/Offers/Singles`) reads your stock and each article's product
  page, one page every 1.5 s, so a stock of about a hundred articles takes 5 to 6
  minutes. Keep the tab open while it runs.
* Every stock row then shows its sell price and how many offers count. A price more
  than 10% and at least 0,20 € away from it is flagged: red when yours is over, yellow
  when under.
* *Set* on a flagged row opens Cardmarket's own Edit form for that article with the
  sell price filled in. Nothing changes until you press *Edit article* there.
* The bar sums up the last check (its age, how many articles are flagged) and lists
  the flagged ones, largest gap first, each linked to your stock filtered by its
  name. The button turns yellow once the last check is a week old.

## Initial Setup

1. For general Tampermonkey setup see: https://github.com/SevenIndirecto/tampermonkey-scripts
2. Open https://github.com/SevenIndirecto/tampermonkey-scripts/raw/refs/heads/master/cardmarket.com-stock-price-check/cm-stock-price-check.user.js and Tampermonkey should prompt you to install. Otherwise add it manually.

You need to be logged in to Cardmarket. If you saved product filters (seller countries,
minimum condition), Cardmarket's links from your stock carry them, and the check reads
each product with them; the article's own language and finish replace the rest. Use
Cardmarket in English, since the script reads its English labels.

## Usage

* Run the check before a batch goes live, and about weekly after.
* A Cloudflare check or a logout stops it with the reason: pass the check or log in
  on any Cardmarket page, then press *Continue*.
* The last check is kept in your browser; prices you change on the stock page update
  its counts.
* A condition below Near Mint doesn't change the sell price: price played cards
  yourself.
