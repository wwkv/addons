# Ideas & Future Features

Backlog of ideas raised during sessions but deliberately not implemented yet, so they don't derail whatever's currently in progress. Ordered by value-for-effort as of 1.19.1 — reorder as priorities shift.

## 1. Month-to-date pace against the budget
"Day 18 of November, 71% of this month's budget spent." The budget grid already holds a per-month target per subcategory, so this is that target against the part of the month elapsed. Likely the most behaviour-changing number in the app, and one of the cheapest left — it belongs on Overzicht, not Verloop.

## 2. Watch recurring payments for price increases
The detection half is done: `recurring.js` finds recurring payees from three signals (the bank's own direct-debit marker, a monthly cadence with a stable amount, and the vast/variabel tag), and the Overzicht card lists them with a €/month figure and a confidence tier. What is missing is the part that pays for itself — noticing that a payee's amount CHANGED.

Rough shape: per payee, compare the recent amounts against the earlier ones and flag a step up ("Mobile Vikings ging van €23 naar €31 in juli"). Subscriptions that quietly get more expensive are exactly what nobody notices in a transaction list, and the payee grouping needed to spot it already exists.

Note: the obvious trap is a variable bill. Energy moves every month by design and must not be reported as a price rise, so this needs the cadence test's amount stability, not just a difference.

## 3. Projects with their own budget (cross-category)
A "Project" (e.g. wedding, home renovation) as a cross-cutting label with its own budget target and running "€X / €Y spent" total — distinct from a regular category. Today, project-like spending (e.g. the existing "Projecten" category with "Trouw"/"Renovatie" subcategories) is just a normal category, which forces a tradeoff: either lump everything under it and lose the fact that catering money would otherwise count as food budget, or spread costs across normal categories and lose the "total project cost so far" view.

Rough shape: a `projectId` (or array of tags) on a transaction, independent of `categoryId`/`subCategoryId`; a dedicated Projects tab showing budget vs. spent per project; a way to attach a project label from the CatPicker or right-click menu alongside the normal category.

The biggest genuine gap left, and the biggest build: nothing in the existing engines helps, because every one of them groups by category or by payee, and this groups by neither.

## 4. Weekly chart of variable spending only
A weekly view works for groceries, horeca and fuel, and is meaningless for rent and salary — those land monthly and would spike every bar on the 1st. The app already separates the two (`commitmentKeys`, `baseline.fixed` vs `baseline.variable`), so the sharp version of "stacked expenses per week" is: weekly, with the fixed costs stripped out.

Note for whoever builds it: weekly and day-of-week views must key off the PURCHASE date from `parseEvidence()`, not `tx.date`. The bank books card payments 1–6 days late — 331 of 366 card lines disagree — so weekly buckets on booking dates are smeared. The balance chart is the opposite case: it must use the booking date, because that is when the money actually moved.

## 5. Agenda cues outside Home Assistant
The cue itself shipped (see Done): hovering a transaction shows what was on the agenda when it was paid. But it reads Home Assistant's calendars through the Supervisor proxy, so in the Electron desktop build there is no supervisor, no token, and no cue — the routes answer `available: false` and the section hides itself.

Closing that gap means talking to a calendar provider directly, with the app holding the OAuth rather than Home Assistant. That is a real cost (a client secret in a public repo is not an option, so it needs a device-code flow or the user's own credentials) for a feature that already works where most of the categorising happens. Parked deliberately, not forgotten.

## 6. Let a confirmed lookup teach the offline lexicon
Left over from the "?" button (Done, below). When a lookup finds a shop and the user accepts the category, nothing is remembered beyond the ordinary pattern learning — the same shop in another town asks the network again. Writing confirmed hits into `merchants.js`-style local knowledge would make the second branch free.

The reason it was never done: the pattern system already learns the merchant on acceptance, so this only pays off for a chain whose branches differ enough to miss `merchantKey`, and it risks baking one household's guess into what looks like app-wide knowledge.

## Done

### Verloop and analysis (1.16–1.19)
- ~~Bridge chart: why the net changed~~ — shipped in 1.17.0 as "Waarom je netto veranderde". A horizontal waterfall from net-then to net-now; the steps are asserted to sum exactly to the difference between the end posts.
- ~~Rolling 3- and 12-month average~~ — shipped in 1.17.0 as a toggle on the flow chart. Null until the window is full, and the partial month is skipped rather than dragging the mean down.
- ~~Runway~~ — shipped in 1.17.0 in the balance card, with and without savings, built on the same `baseline.total` the spaarbuffer multiplies.
- ~~Stacked monthly expenses by category~~ — shipped in 1.17.0 as "Wat een maand duur maakt". Ranked over the window so bands keep their place, signed so it reconciles with the expense bars.
- ~~Forecast the balance forward~~ — shipped in 1.17.0 as the dashed continuation of the balance line, from the budget when one is filled in and from the measured rhythm otherwise.
- ~~Day-of-week / time-of-day heatmap~~ — shipped in 1.17.0 as "Wanneer je uitgeeft", keyed on the purchase moment. As predicted, more interesting than decisive.
- ~~Savings account beside the current one~~ — shipped in 1.18.0, with a combined line. Derived from the transfers the current account can see, and says so.
- ~~Selectable comparison periods~~ — shipped in 1.19.0/1.19.1 on "Waar je inkomen van komt", driving the waterfall with it.

### Earlier
- ~~Agenda cues on a transaction~~ — shipped as a hover cue and in the sorting flows, reading Home Assistant's own calendars through the Supervisor proxy, so no OAuth and no data leaves the machine. Keyed on the purchase date, not the booking date. See open item 5 for the desktop half.
- ~~AI-assisted category suggestion from counterparty lookup~~ — shipped in 1.8.0 as the `?` button, opt-in in Instellingen › Regels, and extended since with the KBO register and ranked multi-source proposals. Resolved as **OpenStreetMap/Nominatim plus the Belgian register**, not an LLM: a text search would have needed a model to summarise it (the cost rejected at the outset), and Nominatim returns a *structured* business type that maps straight onto a category. Measured before building: ~1 in 4 merchants found, but the ones found map correctly. Town validation is essential — without it "Vroom & Vroom" matched an arts centre in another city. It does not feed the pattern system: every result is a suggestion. See open item 6 for what is still unfinished.
- ~~Mark merged PayPal transactions~~ — merged transactions get `paypalMerged: true`, shown as a small "PP" badge and searchable by typing "paypal".
- ~~Retroactively mark old PayPal merges~~ — re-importing a historical PayPal CSV detects duplicates that match an unmarked existing transaction and offers to backfill the flag. The same mechanism later carried the bank balance onto old rows.
- ~~Delete category from a transaction~~ — right-click → "🚫 Verwijder categorie".
- ~~Tinder mode skip should leave transactions uncategorized~~ — skip sets categoryId/subCategoryId to null instead of the "Nog te verwerken" parking category.
- ~~Rename/delete/archive categories & subcategories~~ — Categories tab has rename, archive toggle and delete (with a transaction-count warning). Archived items are hidden from the picker but remain intact in stats and history.
