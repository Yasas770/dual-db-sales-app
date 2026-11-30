import { DatabaseSync } from 'node:sqlite'
import { isNewer } from './record.js'

const rowToRecord = (row) =>
  row && {
    key: row.key,
    description: row.description,
    dataType: row.data_type,
    exampleValue: row.example_value,
    businessMeaning: row.business_meaning,
    replicated: row.replicated === 1,
    version: row.version,
    updatedAt: row.updated_at,
    origin: row.origin,
    deleted: row.deleted === 1,
  }

const rowToLog = (row) => ({
  seq: row.seq,
  key: row.record_key,
  op: row.op,
  record: JSON.parse(row.payload),
  createdAt: row.created_at,
  status: row.status,
  note: row.note,
  processedAt: row.processed_at,
})

export const createSqlStore = (path) => {
  const db = new DatabaseSync(path)
  db.exec(`
    PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS records (
      key              TEXT PRIMARY KEY,
      description      TEXT NOT NULL,
      data_type        TEXT NOT NULL CHECK (data_type IN ('Text','Integer','Decimal','Date','Time')),
      example_value    TEXT NOT NULL DEFAULT '',
      business_meaning TEXT NOT NULL DEFAULT '',
      replicated       INTEGER NOT NULL DEFAULT 0,
      version          INTEGER NOT NULL DEFAULT 1,
      updated_at       TEXT NOT NULL,
      origin           TEXT NOT NULL,
      deleted          INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS replication_log (
      seq          INTEGER PRIMARY KEY AUTOINCREMENT,
      record_key   TEXT NOT NULL,
      op           TEXT NOT NULL,
      payload      TEXT NOT NULL,
      created_at   TEXT NOT NULL,
      status       TEXT NOT NULL DEFAULT 'pending',
      note         TEXT,
      processed_at TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_log_status ON replication_log(status, seq);
  `)

  const upsert = db.prepare(`
    INSERT INTO records (key, description, data_type, example_value, business_meaning, replicated, version, updated_at, origin, deleted)
    VALUES (:key, :description, :dataType, :exampleValue, :businessMeaning, :replicated, :version, :updatedAt, :origin, :deleted)
    ON CONFLICT(key) DO UPDATE SET
      description = excluded.description, data_type = excluded.data_type, example_value = excluded.example_value,
      business_meaning = excluded.business_meaning, replicated = excluded.replicated, version = excluded.version,
      updated_at = excluded.updated_at, origin = excluded.origin, deleted = excluded.deleted
  `)
  const insertLog = db.prepare(`
    INSERT INTO replication_log (record_key, op, payload, created_at) VALUES (?, ?, ?, ?)
  `)

  const saveRow = (r) =>
    upsert.run({
      key: r.key,
      description: r.description,
      dataType: r.dataType,
      exampleValue: r.exampleValue,
      businessMeaning: r.businessMeaning,
      replicated: r.replicated ? 1 : 0,
      version: r.version,
      updatedAt: r.updatedAt,
      origin: r.origin,
      deleted: r.deleted ? 1 : 0,
    })

  // Record change and outbox entry commit together, so a crash can never lose a
  // change that still has to reach the other node.
  const transaction = (fn) => {
    db.exec('BEGIN')
    try {
      const result = fn()
      db.exec('COMMIT')
      return result
    } catch (err) {
      db.exec('ROLLBACK')
      throw err
    }
  }

  const get = async (key) => rowToRecord(db.prepare('SELECT * FROM records WHERE key = ?').get(key))

  return {
    name: 'sql',
    label: 'SQLite (SQL)',

    get,

    async search({ q = '', dataType = '', includeDeleted = false } = {}) {
      const like = `%${q}%`
      const rows = db
        .prepare(
          `SELECT * FROM records
           WHERE (:q = '' OR key LIKE :like OR description LIKE :like OR example_value LIKE :like
                  OR business_meaning LIKE :like OR data_type LIKE :like)
             AND (:dataType = '' OR data_type = :dataType)
             AND (:includeDeleted = 1 OR deleted = 0)
           ORDER BY key`,
        )
        .all({ q, like, dataType, includeDeleted: includeDeleted ? 1 : 0 })
      return rows.map(rowToRecord)
    },

    async count() {
      return db.prepare('SELECT COUNT(*) AS n FROM records WHERE deleted = 0').get().n
    },

    async seed(record) {
      saveRow(record)
    },

    async writeLocal(record, op) {
      return transaction(() => {
        saveRow(record)
        if (record.replicated) insertLog.run(record.key, op, JSON.stringify(record), new Date().toISOString())
        return record
      })
    },

    async hardDelete(key) {
      db.prepare('DELETE FROM records WHERE key = ?').run(key)
    },

    async applyRemote(incoming) {
      return transaction(() => {
        const local = rowToRecord(db.prepare('SELECT * FROM records WHERE key = ?').get(incoming.key))
        if (local && !isNewer(incoming, local)) return { applied: false, local }
        saveRow(incoming)
        return { applied: true, local }
      })
    },

    async pendingLog() {
      return db.prepare(`SELECT * FROM replication_log WHERE status = 'pending' ORDER BY seq`).all().map(rowToLog)
    },

    async markLog(seq, status, note) {
      db.prepare('UPDATE replication_log SET status = ?, note = ?, processed_at = ? WHERE seq = ?').run(
        status,
        note ?? null,
        new Date().toISOString(),
        seq,
      )
    },

    async recentLog(limit = 50) {
      return db.prepare('SELECT * FROM replication_log ORDER BY seq DESC LIMIT ?').all(limit).map(rowToLog)
    },

    async clear() {
      db.exec('DELETE FROM records; DELETE FROM replication_log; DELETE FROM sqlite_sequence;')
    },

    async close() {
      db.close()
    },
  }
}
