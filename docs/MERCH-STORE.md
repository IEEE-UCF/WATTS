# Merch store

Signed-in members request shirts on the website, and officers take each order through four stages: **Requested → Approved → Paid → Delivered**. Payment happens in person; an officer clicks *Mark paid*.

![Merch store walkthrough: a member orders a shirt, an officer takes it from Requested to Delivered](merch-store/walkthrough.gif)

> The screenshots were taken when the store launched (PR #61, October 2026). Since then, products can have several labeled photos (PR #63), so the product cards and the catalog editor have a photo gallery that these images don't show.

## For members: `/merch`

Reach it from the **Merch store** card on the dashboard.

| | |
|---|---|
| ![The store page](merch-store/store.png) | **The store.** Each product shows its price and sizes. Sold-out sizes are crossed out and can't be picked. |
| ![The order form](merch-store/order-form.png) | **The order form.** Shirt, size, quantity and an optional note, with the total. Several shirts can go in one order. |
| ![My orders](merch-store/my-orders.png) | **My orders.** A 4-step progress bar for each order. While an order is open, *Request order* is locked: one open order per person. |

## For officers: `/admin/merch`

Every officer has the `manage_merch` capability (see [PERMISSIONS.md](PERMISSIONS.md)).

| | |
|---|---|
| ![The order queue](merch-store/admin-orders.png) | **Orders tab.** Stock left per size, the request queue, and stage filters. Buttons: *Approve*, *Deny*, *Mark paid*, *Mark delivered*, *Cancel*, plus *Undo* for misclicks. |
| ![The catalog editor](merch-store/catalog.png) | **Catalog tab.** Edit each product's name, price, photos, sizes and stock. A size that's already in orders can be hidden but not deleted. |

### Rules the database enforces

- **No overselling.** Requesting reserves stock. Denying or cancelling gives it back. Stock can't be set below what's already reserved.
- **One open order per person.** A double-click or a second tab gets "You already have an open order".
- **No surprise stage changes.** If two officers act on the same order at once, the second gets "Someone already updated this order".
- **Past orders don't change.** Each order keeps the product name, size and price from when it was placed.

The code is in `packages/core/src/merch.ts`. PR #61 explains each rule and why every write is a single SQL statement.

## Re-recording the walkthrough

`infra/e2e/scripts/merch-walkthrough.mts` drives a running dev server as two fake accounts, a buyer and a non-executive officer, and screenshots each step. Run it after the store changes, then replace the images in `docs/merch-store/`.

```bash
pnpm --filter @watts/web dev                                       # terminal 1
pnpm --filter @watts/e2e walkthrough:merch                         # terminal 2; BASE_URL defaults to https://localhost:3050
python infra/e2e/scripts/frames-to-gif.py infra/e2e/.walkthrough/merch   # needs Pillow
```

- **Local only.** It writes straight to the database, so it refuses to run unless `DATABASE_URL` points at a local one. It needs the merch migrations (0018 and later).
- **Cleans up after itself.** It deletes its two accounts and their orders before and after the run, and returns any stock they reserved.
- **Output.** Frames and `captions.json` go to `infra/e2e/.walkthrough/merch/`, which git ignores. The GIF script writes `walkthrough.gif` next to them.
