# Handover: Dual-DB Sales Transactions

This guide hands the project over. It covers what was built, where everything is, how to run and demo it, and what is
left to do before submitting.

- **Repository:** https://github.com/Yasas770/dual-db-sales-app
- **Screen recording (video):** [docs/demo-full-walkthrough.mp4](docs/demo-full-walkthrough.mp4), both parts below in
  one file
- **Setup:** the [setup and configuration guide](README.md#setup-and-configuration-guide) in the README
- **Technical detail:** [README.md](README.md) explains the architecture, data model, replication protocol and API.

---

## 1. Status at handover

| Assignment requirement | Status | Where to see it |
|---|---|---|
| Uses a SQL **and** a NoSQL database | ✅ SQLite (SQL) + MongoDB (NoSQL) | `src/sqlStore.js`, `src/mongoStore.js` |
| CSV loaded: ⅓ NoSQL only, ⅓ SQL only, ⅓ in both | ✅ `Sales_transactions_2022_2025.csv`: 18,000 unique transactions → 6,000 / 6,000 / 6,000 (45 duplicate rows skipped) | Status cards at the top of the app; `seed()` in `src/service.js` |
| Search all data, and each database on its own | ✅ | *All databases / SQL only / NoSQL only* tabs, free-text search, six filters, 50 results per page |
| User can modify the data | ✅ Create, edit and delete, with validation | **Edit** and **+ New record** buttons |
| Replication protocol | ✅ Outbox log shipping, last-writer-wins conflicts, sync/async modes, partition simulation, consistency check and repair | Replication panel and replication log; `src/replicator.js` |
| Source code shared online | ✅ Public GitHub repo | Link above |
| Short video of everything working | ✅ Silent screen recording as an MP4 video, plus the same as GIFs (below). Record a narrated one if the course requires sound. | `docs/demo-full-walkthrough.mp4` |

## 2. Demo recordings

Both were recorded in Chrome against the running app with the transactions dataset. GitHub plays them inline, so
nothing needs downloading.

**Part 1: search, editing, replication, and a conflict during a network partition**

![Search, edit and replication demo](docs/demo-1-search-edit-replication.gif)

What it shows:
1. The status cards: SQLite 12,000, MongoDB 12,000, 18,000 distinct transactions split
   **6,000 SQL only / 6,000 NoSQL only / 6,000 both**.
2. A search for `sydney` across *All databases*, then *SQL only* and *NoSQL only*, then the filters *Electronics* and
   *2024*. Each result says where it is stored.
3. Editing transaction `T02000001` in SQLite (city → *Toronto*). Within 4 seconds the async replicator copies it to
   MongoDB and the version becomes v2 in both.
4. **Partitioned:** the city is edited in SQLite (*Boston*) and in MongoDB (*Chicago*) while the link is down. The row
   shows ⚠ *Replicas differ*, and **Check consistency** reports 1 mismatch.
5. **Connected:** the queues drain. The later write (*Chicago*) wins in both databases.
6. The **SQL outbox** shows the SQLite change marked **conflict**, meaning it lost to the newer MongoDB write.

**Part 2: creating, replicating and deleting**

![Create, replicate and delete demo](docs/demo-2-create-replicate-delete.gif)

What it shows:
1. **+ New record** creates transaction `T09000001` as *Both (replicated)*, written first to MongoDB. It appears in
   SQLite automatically, and the counts go to 12,001 / 12,001.
2. **Replicate** on `T02000000`, which was SQL only, copies it to MongoDB. It becomes *Both*.
3. **Delete** of `T09000001` from SQLite replicates as a tombstone and removes it from MongoDB too.
4. The SQL outbox lists every shipped change with its result.

## 3. Running it

Requires **Node.js 22.13 or newer**. No database servers need to be installed.

```bash
git clone https://github.com/Yasas770/dual-db-sales-app.git
cd dual-db-sales-app
npm install
npm start
```

Open **http://localhost:3000**.

- **First run:** `npm install` downloads a MongoDB server binary (about 100 MB). The app starts it automatically and keeps
  its data in `data/mongo/`.
- **Your own MongoDB:** set `MONGO_URI=mongodb://…` before `npm start` to use an existing server instead.
- **SQLite:** the database file is `data/sales.sqlite`. Open it with any SQLite tool to inspect the tables `transactions`
  and `replication_log`.
- **Full setup guide:** prerequisites, configuration, your own MongoDB and troubleshooting are in the
  [README](README.md#setup-and-configuration-guide).
- **Clean start:** `npm run reset`, or the **Reset data from CSV** button, reloads the CSV and discards all edits.
- **Stop:** `Ctrl+C` stops the app and MongoDB together.

## 4. Recording a narrated video (if required)

The GIFs have no sound. If the course needs a spoken walkthrough:

1. Run `npm run reset` and open http://localhost:3000 in a browser window about 1440 px wide.
2. On a Mac, press `Cmd+Shift+5` and choose **Record Selected Portion** with the microphone on. On Windows, use
   `Win+Alt+R` (Xbox Game Bar) or OBS.
3. Follow the *Video walkthrough script* at the end of the [README](README.md). It's the same steps as the GIFs, about
   3 minutes, and covers each grading criterion in order.
4. Upload it so it can be watched without downloading, for example YouTube (unlisted), OneDrive or Google Drive with
   "anyone with the link can view".
5. Put the link at the top of this file and of the README.

## 5. Code map

| File | Responsibility |
|---|---|
| `src/schema.js` | The 36 transaction fields in one place: CSV column, SQL column, MongoDB path, type and label. The editor and filters are built from it |
| `src/server.js` | Starts both databases, seeds on first run, and serves the REST API and the front end |
| `src/service.js` | Business logic: CSV seeding and the ⅓ split, search (merged or per database), create / update / delete |
| `src/replicator.js` | The replication protocol. The comment at the top describes it step by step |
| `src/sqlStore.js` | SQLite schema and queries. Each record change and its outbox entry commit in one transaction |
| `src/mongoStore.js` | MongoDB collections. Each transaction is a document with nested `order`, `customer`, `store`, `product`, `pricing`, `fulfilment` and `meta` sub-documents |
| `src/record.js` | Type conversion, input validation and the last-writer-wins ordering (`isNewer`) |
| `src/csv.js` | CSV parsing, including quoted fields |
| `public/` | Front end: plain HTML, CSS and JavaScript, no build step |
| `data/Sales_transactions_2022_2025.csv` | The supplied dataset (18,045 rows, 36 columns) |

## 6. Likely questions

- **Why SQLite and MongoDB?** SQLite is a real relational database with a typed schema, constraints and transactions,
  and needs no server. MongoDB is the most widely used document NoSQL database. Both run with just `npm install`,
  so a reviewer can run the project without setting up infrastructure.
- **How is the ⅓ split decided?** The rows are dealt in turn: row 1 → SQL, row 2 → NoSQL, row 3 → both, and so on.
  The split is deterministic and spreads each group evenly across the dataset. 45 rows in the CSV are exact duplicates
  of other rows (same Transaction ID), so they are skipped: a transaction ID must be unique in both databases.
- **Why are there both `Electronics` and `electronics` in the data?** The CSV is loaded as supplied. Search and filters
  ignore case, so this doesn't affect results.
- **What happens if both copies are edited at once?** Last-writer-wins. The higher per-record version wins, then the
  later timestamp. The losing change is kept in the outbox, marked `conflict`, so it can be audited.
- **What if the link is down?** Both databases keep accepting writes and the changes queue in each outbox. When the
  link comes back, the queues drain and both databases converge.
- **What about changes made outside the app?** **Check consistency** compares every replicated record directly, and
  **Repair** fixes any differences. The *Replicas out of sync* card compares versions only, so a hand edit shows up in
  *Check consistency*, not on the card.

## 7. Known limits

- The dataset is loaded as supplied: inconsistent spellings and odd values (negative quantities, 110 % discounts) are kept.
- Conflict resolution is record-level last-writer-wins. Field-level merging is not implemented.
- There is no authentication. It's a local coursework demo, not a production service.
