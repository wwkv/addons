# Ideas & Future Features

Backlog of ideas raised during sessions but deliberately not implemented yet, so they don't derail whatever's currently in progress. Roughly ordered by priority — reorder as priorities shift.

## 1. Google Calendar integration
Connect to Google Calendar so that, when reviewing an uncategorized or unclear transaction, you can see what was happening on that date without switching to a separate calendar app. Today this means manually checking the agenda to remember what a transaction was for.

Rough shape: show calendar events for a transaction's date inline (e.g. in the CatPicker or a hover tooltip), likely read-only, likely via Google Calendar API with OAuth.

## 2. ~~AI-assisted category suggestion from counterparty lookup~~ — shipped in 1.8.0
Shipped as a `?` button on each transaction row, opt-in in Instellingen › Regels.

The open questions resolved as: **OpenStreetMap/Nominatim**, not an LLM or a web
search — a text search would need a model to summarise it (the cost that was
rejected at the outset), and DuckDuckGo's free API returned nothing for every
local business tested. Nominatim is free, keyless, and returns a *structured*
business type that maps straight onto a category, which is more useful than
prose. It does **not** feed the pattern-learning system: every result is a
suggestion the user accepts or ignores.

Measured before building: ~1 in 4 merchants is found, but the ones found map
correctly. Town validation is essential — without it "Vroom & Vroom" matched an
arts centre in another city.

Still open: whether a confirmed lookup should extend the offline lexicon in
`merchants.js`, so the same shop is recognised without a request next time.

## 3. Projects with their own budget (cross-category)
A "Project" (e.g. wedding, home renovation) as a cross-cutting label with its own budget target and running "€X / €Y spent" total — distinct from a regular category. Today, project-like spending (e.g. the existing "Projecten" category with "Trouw"/"Renovatie" subcategories) is just a normal category, which forces a tradeoff: either lump everything under it and lose the fact that catering money would otherwise count as food budget, or spread costs across normal categories and lose the "total project cost so far" view.

Rough shape: a `projectId` (or array of tags) on a transaction, independent of `categoryId`/`subCategoryId`; a dedicated Projects tab showing budget vs. spent per project; a way to attach a project label from the CatPicker or right-click menu alongside the normal category.

## 4. Subscriptions watcher
Automatically detect recurring subscription-style transactions (same counterparty, similar amount, roughly monthly/yearly interval) and surface them in one place instead of them blending into the regular transaction list. Useful for spotting price increases, subscriptions nobody uses anymore, and a single "total recurring spend per month" figure.

Rough shape: reuse the existing pattern-detection logic (`rules.js`/Patronen) to flag recurring counterparties; a dedicated view listing each detected subscription with last-seen amount, frequency, and a trend indicator if the amount changed; a manual "dit is geen abonnement" override for false positives.

## 5. Bridge chart: why the net changed between two periods
A waterfall reading "net six months ago → +income → −wonen → −boodschappen → … → net now", each bar a contribution to the change. The Verloop tab now *states* that spending rose alongside income; this would show exactly which categories absorbed it, in one picture.

Most of the engine exists: `compareDatasets()` in `utils/comparison.js` already produces per-category deltas between two datasets, sorted biggest mover first, and `{ perMonth: true }` normalises windows of unequal length. What is missing is only the cumulative rendering.

## 6. Rolling 3- and 12-month average on the flow chart
An overlay line on the Verloop income/expense chart showing the rolling mean, so a month-to-month comparison stops being dominated by annual bills landing. Cheap: the per-month rows already exist in `monthlyFlows()`, so this is a windowed mean over them plus one more `<polyline>`.

## 7. Runway: "how long could we last"
Current balance ÷ average monthly necessary spend. Both halves now exist — `balanceSeries()` gives an absolute balance and `computeSavings()` already computes `baseline.total`. One line of arithmetic, and probably the most reassuring number a household can see. Belongs on Overzicht, not Verloop.

## 8. Month-to-date pace against the budget
"Day 18 of November, 71% of this month's budget spent." The budget grid already holds a per-month target per subcategory, so this is that target against the part of the month elapsed. Likely the most behaviour-changing number in the app, and also an Overzicht item.

## 9. Weekly chart of variable spending only
A weekly view works for groceries, horeca and fuel, and is meaningless for rent and salary — those land monthly and would spike every bar on the 1st. The app already separates the two (`commitmentKeys`, `baseline.fixed` vs `baseline.variable`), so the sharp version of "stacked expenses per week" is: weekly, with the fixed costs stripped out.

Note for whoever builds it: weekly and day-of-week views must key off the PURCHASE date from `parseEvidence()`, not `tx.date`. The bank books card payments 1–6 days late — 331 of 366 card lines disagree — so weekly buckets on booking dates are smeared. The balance chart is the opposite case: it must use the booking date, because that is when the money actually moved.

## 10. Stacked monthly expenses by category
Composition over time, aligned with the budget grid: twelve bars, the six biggest categories plus "overige". Colour discrimination fails past about seven series, so the long tail has to collapse into one band.

## 11. Forecast the balance forward from the budget
Continue the Verloop balance line past today as a dashed projection, driven by the budget grid and `classifyRhythm()`, including the annual bills still to come. This is the thing a banking app structurally cannot do, because the bank does not know your budget. Bigger build, and it depends on the budget being filled in and trusted first.

## 12. Day-of-week / time-of-day heatmap
`parseEvidence()` already extracts the purchase time, so a day × hour grid of spending is available. Honest assessment: more fun than decisive — it reveals "we always order takeaway on Friday evening", which is interesting but rarely changes a decision. Lowest priority of this group.

## Done

- ~~Mark merged PayPal transactions~~ — merged transactions now get `paypalMerged: true`, shown as a small "PP" badge next to the counterparty in the Transactions list, and searchable by typing "paypal" in the search box.
- ~~Retroactively mark old PayPal merges~~ — re-importing a historical PayPal CSV now detects duplicates that match an unmarked existing transaction and offers to backfill `paypalMerged: true` on them, shown as "🏷️ Markeer als PayPal" in the import preview.
- ~~Delete category from a transaction~~ — right-click → "🚫 Verwijder categorie" clears categoryId/subCategoryId, making it uncategorized again.
- ~~Tinder mode skip should leave transactions uncategorized~~ — skip now sets categoryId/subCategoryId to null instead of the "Nog te verwerken" parking category.
- ~~Rename/delete/archive categories & subcategories~~ — Categories tab now has ✏️ rename, 🗄️/📤 archive toggle, and 🗑️ delete (with transaction count warning) for both categories and subcategories. Archived items are hidden from the category picker but still show (dimmed) in the Categories tab and remain intact in stats/history.
