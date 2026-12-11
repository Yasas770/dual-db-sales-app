# Dual-DB Sales Transactions

A web app that stores the **18,000 sales transactions** in `Sales_transactions_2022_2025.csv` across a **SQL** database
(SQLite) and a **NoSQL** document database (MongoDB). You can search them, edit them, and replicate them between the two.

**Screen recording (video, 1 min 41 s):** [docs/demo-full-walkthrough.mp4](docs/demo-full-walkthrough.mp4) ·
**GIFs:** [search, edit and replication](docs/demo-1-search-edit-replication.gif) ·
[create, replicate and delete](docs/demo-2-create-replicate-delete.gif) · **Handover guide:** [HANDOVER.md](HANDOVER.md) ·
**Setup:** [Setup and configuration guide](#setup-and-configuration-guide)

![Demo](docs/demo-1-search-edit-replication.gif)

| Requirement | How it is met |
|---|---|
| SQL + NoSQL database | **SQLite** (a `transactions` table with 36 typed columns and `CHECK` constraints) via Node's built-in `node:sqlite`, and **MongoDB** (a `transactions` collection where each document nests `order`, `customer`, `store`, `product`, `pricing` and `fulfilment` sub-documents) |
| ⅓ / ⅓ / ⅓ split | The CSV has 18,045 rows; 45 are exact duplicates, leaving **18,000** unique transactions. They are dealt round-robin: row 1 → SQL only, row 2 → NoSQL only, row 3 → both, … giving **6,000 / 6,000 / 6,000** |
| Search | Free text (transaction, order, customer, product, store, city, sales rep…) plus filters (year, channel, status, segment, country, category), across **all databases** (merged and de-duplicated) or **each database on its own**, 50 per page |
| Modify data | Create, edit and delete transactions in either database from the UI, with validation (types, dates, required fields, rating 1–5) |
| Replication | Multi-master log-shipping with last-writer-wins conflict resolution, sync/async modes, partition simulation, and anti-entropy check/repair |

## Setup and configuration guide

### 1. Prerequisites

| Tool | Version | Check | Install |
|---|---|---|---|
| Node.js | **22.13 or newer** (uses the built-in `node:sqlite`) | `node -v` | https://nodejs.org (LTS installer), or `brew install node` on macOS, or `nvm install 22` |
| Git | any | `git --version` | https://git-scm.com |
| Internet | first run only | | `npm install` downloads the packages and a MongoDB server binary (about 100 MB) |

No database server has to be installed. SQLite is built into Node, and MongoDB is downloaded and started by the app.

### 2. Get the code and install

```bash
git clone https://github.com/Yasas770/dual-db-sales-app.git
cd dual-db-sales-app
npm install
```

### 3. Start the app

```bash
npm start
```

Open **http://localhost:3000**. The terminal prints the SQLite file path and the MongoDB connection string.

- **First start:** the CSV (`data/Sales_transactions_2022_2025.csv`) is loaded automatically, in a few seconds:
  6,000 transactions SQL only, 6,000 NoSQL only, 6,000 in both.
- **Later starts:** your edits are kept (SQLite in `data/sales.sqlite`, MongoDB in `data/mongo/`).
- **Stop:** `Ctrl+C` stops the web server and MongoDB together.

### 4. Configuration

Everything has a working default. Set these only if you need to change something.

| Setting | Default | How to change it |
|---|---|---|
| `PORT` | `3000` | `PORT=4000 npm start` |
| `MONGO_URI` | not set: the app runs its own MongoDB in `data/mongo/` | `MONGO_URI="mongodb://localhost:27017" npm start` |
| Reset the data | | `npm run reset`, or the **Reset data from CSV** button. Reloads the CSV into both databases and clears all edits |
| Replication mode | Asynchronous, every 4 s | **Mode** switch in the UI. The interval is `intervalMs` in `src/replicator.js` |
| Dataset | `data/Sales_transactions_2022_2025.csv` | Replace the file (same 36 column names), then `npm run reset`. Columns are mapped in `src/schema.js` |

On Windows PowerShell set a variable first, then start: `$env:PORT=4000; npm start`.

### 5. Using your own MongoDB (optional)

The app works without this. Use it if you want to look at the data in MongoDB Compass, or use a MongoDB you already run.

- **Local MongoDB:** install MongoDB Community Server, start it, then run `MONGO_URI="mongodb://localhost:27017" npm start`.
- **MongoDB Atlas (cloud):** create a free cluster, add a database user, allow your IP address under *Network Access*, copy
  the connection string, then run `MONGO_URI="mongodb+srv://<user>:<password>@<cluster>/" npm start`.
- The app uses the database `sales` with the collections `transactions`, `replication_log` and `counters`.
  Run `npm run reset` once against a new server, with the same `MONGO_URI`, to load the CSV.

### 6. Looking inside the databases

- **SQLite:** `sqlite3 data/sales.sqlite "select transaction_id, order_date, country, sales_amount, version from transactions limit 5"`,
  or open the file with [DB Browser for SQLite](https://sqlitebrowser.org). Tables: `transactions`, `replication_log`.
- **MongoDB:** connect MongoDB Compass or `mongosh` to the connection string the app prints at start-up, then open
  `sales.transactions`.
- **In the app:** the *SQL only* and *NoSQL only* search tabs, and the *SQL outbox* / *NoSQL outbox* log tabs.

### 7. Troubleshooting

| Problem | Fix |
|---|---|
| `No such built-in module: node:sqlite` | Node is too old. Install Node 22.13 or newer |
| `EADDRINUSE: address already in use :::3000` | Another program uses port 3000. Run `PORT=4000 npm start` |
| First `npm start` hangs or fails before printing `NoSQL : MongoDB at …` | The MongoDB download was blocked (firewall or proxy). Retry on another network, or install MongoDB and set `MONGO_URI` |
| MongoDB fails to start after a crash | Stop the app, delete the `data/mongo/` folder, then `npm run reset` |
| Strange data after experimenting | `npm run reset` |

## Project layout

```
src/
  schema.js       The 36 transaction fields: CSV column, SQL column, MongoDB path, type, label
  server.js       Express API + static front end
  service.js      Search / create / update / delete, CSV seeding and the 1/3 split
  replicator.js   Replication protocol (log shipping, LWW, partition, check & repair)
  sqlStore.js     SQLite: transactions table + replication_log outbox table
  mongoStore.js   MongoDB: transactions collection + replication_log outbox collection
  record.js       Validation, type conversion and the last-writer-wins ordering
  csv.js          CSV parser
public/           Front end (HTML/CSS/JS, no build step)
data/             The CSV, plus the database files created at runtime
```

## Data model

Each record is one sales transaction, keyed by `Transaction_ID`. Its 35 other columns are defined once in
`src/schema.js`, which maps each one to a SQL column and a MongoDB path:

| Group | Fields | MongoDB sub-document |
|---|---|---|
| Order | Order ID, date, time, year, sales channel, status | `order` |
| Customer | Customer ID, name, age, gender, segment | `customer` |
| Store | Store ID, name, country, region, city | `store` |
| Product | Product ID, name, category, subcategory, inventory level | `product` |
| Pricing | Quantity, unit price, discount %, sales amount, cost amount, profit, promotion code | `pricing` |
| Fulfilment | Payment method, shipping method, delivery days, return flag, return reason | `fulfilment` |
| Other | Sales representative, customer rating | top level |

SQLite stores the same transaction as one flat row with typed columns (`INTEGER`, `REAL`, `TEXT`) and `CHECK` constraints
(return flag `Yes`/`No`, rating 1–5, date format). Numbers are stored as numbers in both databases. Empty CSV values
become `NULL` (numbers) or empty text.

The CSV is kept exactly as supplied, apart from the 45 duplicate rows. It has inconsistent spellings (`Electronics` /
`electronics`, `PayPal` / `paypal`) and odd values (negative quantities, 110 % discounts). Search and filters ignore
case, so each filter shows one option per value.

Replication metadata on every record:

| Field | Meaning |
|---|---|
| `replicated` | Whether the record is meant to exist in both databases |
| `version` | Per-record counter, incremented on every write |
| `updatedAt` | Write timestamp |
| `origin` | The node that made the last write (`sql`, `nosql`, `seed`) |
| `deleted` | Tombstone, so a delete can replicate |

SQLite stores these as columns. MongoDB stores them as a `meta` sub-document.

## Replication protocol

1. **Outbox.** A write to a replicated record saves the record and appends an entry to that database's own
   `replication_log`. In SQLite both happen in one transaction.
2. **Log shipping.** The replicator reads each database's pending entries in sequence order and applies them to the
   other database.
   - **Asynchronous mode** (default): runs every 4 seconds.
   - **Synchronous mode**: runs before the write request returns.
3. **Conflict resolution (last-writer-wins).** The receiver applies an entry only if it is newer: higher `version`
   first, then later `updatedAt`, then node name as a final tie-break. Otherwise the entry is marked **conflict** (the
   receiver's copy won) or **duplicate** (same content). Both databases end up with the same winner.
4. **Partition tolerance.** Setting the link to **Partitioned** stops shipping. Both databases keep accepting writes
   and the changes queue up. Reconnecting drains the queues, and any conflicts resolve as in step 3.
5. **Deletes** of replicated records are written as tombstones, so the deletion replicates like any other change.
6. **Anti-entropy.** **Check consistency** compares every replicated record directly. **Repair** copies the newer copy
   over the other. This catches divergence the log can't explain, such as a database edited by hand.
7. **Replicate** on a single-database record marks it as replicated and ships a copy to the other database.

## API

| Method | Path | Purpose |
|---|---|---|
| GET | `/api/records?scope=all\|sql\|nosql&q=&country=&productCategory=&orderYear=&orderStatus=&salesChannel=&customerSegment=&page=&pageSize=` | Search, paged (`{ total, page, pageSize, items }`) |
| GET | `/api/schema` · `/api/facets` | Field definitions; filter options |
| GET | `/api/records/:key` | Both copies of one transaction |
| POST | `/api/records` | Create (`placement`: `sql`, `nosql` or `both`; `writeTo` for `both`) |
| PUT | `/api/records/:key?node=sql\|nosql` | Edit the copy in one database |
| DELETE | `/api/records/:key?node=sql\|nosql` | Delete (tombstone if replicated) |
| POST | `/api/records/:key/replicate?from=…` | Start replicating a single-database record |
| GET | `/api/status` | Counts, queue sizes, replication state |
| POST | `/api/replication/link` `{up}` · `/mode` `{mode}` · `/run` · `/repair` | Replication controls |
| GET | `/api/replication/check` · `/log` | Consistency check, outbox and activity logs |
| POST | `/api/reset` | Reload the CSV |

## Video walkthrough script (≈3 minutes)

The examples use the data as loaded from the CSV (run `npm run reset` first). `T02000001` is stored in both databases,
`T02000000` in SQLite only.

1. **Start:** `npm start`, then show the terminal lines naming the SQLite file and the MongoDB connection.
2. **Split:** the cards show SQLite 12,000, MongoDB 12,000, and 18,000 distinct transactions:
   **SQL only 6,000 · NoSQL only 6,000 · Both 6,000**.
3. **Search:** type `sydney` in *All databases*, then switch to *SQL only* and *NoSQL only*. Add the filters
   *Product category: Electronics* and *Order year: 2024*. Page through the results.
4. **Modify:** edit `T02000001` (Both) in SQLite and change the city and quantity. In sync mode it is replicated at once.
   In async mode, watch *changes queued* go to 0 within 4 seconds. Show the *Activity* and *SQL outbox* tabs.
5. **Create and delete:** add `T09000001` as *Both*, written to MongoDB, and show it appear in SQLite. Delete it and show
   it disappear from both.
6. **Replicate a single record:** click *Replicate* on `T02000000` (SQL only). It becomes *Both*.
7. **Partition and conflict:** click *Partitioned*. Edit the city of `T02000001` in SQLite (`Boston`), then in MongoDB
   (`Chicago`). The row shows ⚠ *Replicas differ* and *Check consistency* reports it. Click *Connected*: the later write
   wins on both sides and the outbox shows the losing entry as **conflict**.
8. **Anti-entropy:** optionally change a row directly with
   `sqlite3 data/sales.sqlite "update transactions set city='hand edited' where transaction_id='T02000004'"`.
   *Check consistency* finds it and *Repair* fixes it.
