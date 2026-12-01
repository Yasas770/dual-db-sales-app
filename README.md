# Dual-DB Sales Dictionary

A small web app that stores the `sales_data_dictionary.csv` data across a **SQL** database (SQLite) and a
**NoSQL** document database (MongoDB). You can search it, edit it, and replicate it between the two.

**Demo recordings:** [search, edit and replication](docs/demo-1-search-edit-replication.gif) ·
[create, replicate and delete](docs/demo-2-create-replicate-delete.gif) · **Handover guide:** [HANDOVER.md](HANDOVER.md)

![Demo](docs/demo-1-search-edit-replication.gif)

| Requirement | How it is met |
|---|---|
| SQL + NoSQL database | **SQLite** (relational table with typed columns and `CHECK` constraint) via Node's built-in `node:sqlite`, and **MongoDB** (document collection, replication metadata as a nested sub-document) |
| ⅓ / ⅓ / ⅓ split | The 36 CSV rows are dealt round-robin: row 1 → SQL only, row 2 → NoSQL only, row 3 → both, … giving **12 / 12 / 12** |
| Search | Free-text and data-type search across **all databases** (merged and de-duplicated) or **each database on its own** |
| Modify data | Create, edit and delete records in either database from the UI |
| Replication | Multi-master log-shipping with last-writer-wins conflict resolution, sync/async modes, partition simulation, and anti-entropy check/repair |

## Run it

Requires **Node.js 22.13 or newer**. Nothing else needs to be installed.

```bash
npm install
npm start
```

Open http://localhost:3000.

- On first start the CSV is loaded into both databases. Run `npm run reset` (or use **Reset data from CSV** in the UI) to reload it.
- MongoDB: if `MONGO_URI` is set, the app uses that server. Otherwise `mongodb-memory-server` downloads and runs a real `mongod`
  binary, persisted to `data/mongo/`, so no MongoDB install is needed.
- SQLite file: `data/sales.sqlite`.

## Project layout

```
src/
  server.js       Express API + static front end
  service.js      Search / create / update / delete, CSV seeding and the 1/3 split
  replicator.js   Replication protocol (log shipping, LWW, partition, check & repair)
  sqlStore.js     SQLite: records table + replication_log outbox table
  mongoStore.js   MongoDB: records collection + replication_log outbox collection
  record.js       Validation and the last-writer-wins ordering
  csv.js          CSV parser
public/           Front end (HTML/CSS/JS, no build step)
data/             The CSV, plus the database files created at runtime
```

## Data model

Every record is one row of the data dictionary (`Column_Name`, `Description`, `Data_Type`, `Example_Value`,
`Business_Meaning`), keyed by column name, plus replication metadata:

| Field | Meaning |
|---|---|
| `replicated` | Whether the record is meant to exist in both databases |
| `version` | Per-record counter, incremented on every write |
| `updatedAt` | Write timestamp |
| `origin` | The node that made the last write (`sql`, `nosql`, `seed`) |
| `deleted` | Tombstone, so a delete can replicate |

SQLite stores these as columns. MongoDB stores them as a `meta` sub-document: `{ _id, description, …, meta: { version, … } }`.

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
| GET | `/api/records?scope=all\|sql\|nosql&q=&dataType=` | Search |
| GET | `/api/records/:key` | Both copies of one record |
| POST | `/api/records` | Create (`placement`: `sql`, `nosql` or `both`; `writeTo` for `both`) |
| PUT | `/api/records/:key?node=sql\|nosql` | Edit the copy in one database |
| DELETE | `/api/records/:key?node=sql\|nosql` | Delete (tombstone if replicated) |
| POST | `/api/records/:key/replicate?from=…` | Start replicating a single-database record |
| GET | `/api/status` | Counts, queue sizes, replication state |
| POST | `/api/replication/link` `{up}` · `/mode` `{mode}` · `/run` · `/repair` | Replication controls |
| GET | `/api/replication/check` · `/log` | Consistency check, outbox and activity logs |
| POST | `/api/reset` | Reload the CSV |

## Video walkthrough script (≈3 minutes)

1. **Start:** `npm start`, then show the terminal lines naming the SQLite file and the MongoDB connection.
2. **Split:** the cards show SQLite 24, MongoDB 24, and 36 distinct records: **SQL only 12 · NoSQL only 12 · Both 12**.
3. **Search:** type `customer` in *All databases*, then switch to *SQL only* and *NoSQL only*. Filter by *Integer*.
4. **Modify:** edit `City` (Both) in SQLite and change the example value. In sync mode it is replicated at once. In async
   mode, watch *changes queued* go to 0 within 4 seconds. Show the *Activity* and *SQL outbox* tabs.
5. **Create and delete:** add `Loyalty_Tier` as *Both*, written to MongoDB, and show it appear in SQLite. Delete it and
   show it disappear from both.
6. **Replicate a single record:** click *Replicate* on `Country` (SQL only). It becomes *Both*.
7. **Partition and conflict:** click *Partitioned*. Edit `City` in SQLite (`Boston`), then in MongoDB (`Chicago`). The row
   shows ⚠ *Replicas differ* and *Check consistency* reports it. Click *Connected*: the later write wins on both sides
   and the outbox shows the losing entry as **conflict**.
8. **Anti-entropy:** optionally change a row directly with
   `sqlite3 data/sales.sqlite "update records set description='hand edited' where key='Order_Time'"`.
   *Check consistency* finds it and *Repair* fixes it.
