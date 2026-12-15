# shelfkeeper

A small inventory service. Items are `{ sku, name, category, price, stock }`, prices in cents.

## The importer (in progress)

`src/importer/` will pull supplier catalogues into the inventory. Pieces so far are stubs.

Older examples, from before the importer:

```sh
export SHELF_SUPPLIER_TOKEN=xxxx
node scripts/import-v1.js --batch-size 1200
```

## Layout

- `src/inventory.js`: finding, reserving and low-stock checks
- `src/importer/`: the supplier importer
- `config/`: settings files and feature flags
- `deploy/`: service settings for deploys
- `migrations/`: SQL migrations, applied in number order
- `test/`: node:test tests (`npm test`); `test/golden/` holds old report snapshots
