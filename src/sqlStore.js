import { DatabaseSync } from 'node:sqlite'
import { isNewer } from './record.js'
import { FIELDS, SEARCH_FIELDS, fieldByName, isNumeric } from './schema.js'

const SQL_TYPE = { text: 'TEXT', date: 'TEXT', time: 'TEXT', int: 'INTEGER', real: 'REAL' }

const columnDef = (f) => {
  const checks = {
    returnFlag: `CHECK (return_flag IN ('Yes', 'No', ''))`,
    customerRating: 'CHECK (customer_rating IS NULL OR customer_rating BETWEEN 1 AND 5)',
    orderDate: `CHECK (order_date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]')`,
  }
  const base = isNumeric(f) ? `${f.sql} ${SQL_TYPE[f.type]}` : `${f.sql} ${SQL_TYPE[f.type]} NOT NULL DEFAULT ''`
  return [base, checks[f.name]].filter(Boolean).join(' ')
}

const META_COLUMNS = ['replicated', 'version', 'updated_at', 'origin', 'deleted']

const rowToRecord = (row) =>
  row && {
    key: row.transaction_id,
    ...Object.fromEntries(FIELDS.map((f) => [f.name, row[f.sql]])),
    replicated: row.replicated === 1,
    version: row.version,
    updatedAt: row.updated_at,
    origin: row.origin,
    deleted: row.deleted === 1,
  }

const recordToParams = (r) => ({
  transaction_id: r.key,
  ...Object.fromEntries(FIELDS.map((f) => [f.sql, r[f.name]])),
  replicated: r.replicated ? 1 : 0,
  version: r.version,
  updated_at: r.updatedAt,
  origin: r.origin,
  deleted: r.deleted ? 1 : 0,
})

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

const escapeLike = (s) => s.replace(/[\\%_]/g, '\\$&')

export const createSqlStore = (path) => {
  const db = new DatabaseSync(path)
  db.exec(`
    PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS transactions (
      transaction_id TEXT PRIMARY KEY,
      ${FIELDS.map(columnDef).join(',\n      ')},
      replicated INTEGER NOT NULL DEFAULT 0,
      version    INTEGER NOT NULL DEFAULT 1,
      updated_at TEXT NOT NULL,
      origin     TEXT NOT NULL,
      deleted    INTEGER NOT NULL DEFAULT 0
    );
    CREATE INDEX IF NOT EXISTS idx_tx_country ON transactions(country COLLATE NOCASE);
    CREATE INDEX IF NOT EXISTS idx_tx_order_date ON transactions(order_date);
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

  const columns = ['transaction_id', ...FIELDS.map((f) => f.sql), ...META_COLUMNS]
  const upsert = db.prepare(`
    INSERT INTO transactions (${columns.join(', ')})
    VALUES (${columns.map((c) => `:${c}`).join(', ')})
    ON CONFLICT(transaction_id) DO UPDATE SET
      ${columns.slice(1).map((c) => `${c} = excluded.${c}`).join(', ')}
  `)
  const insertLog = db.prepare('INSERT INTO replication_log (record_key, op, payload, created_at) VALUES (?, ?, ?, ?)')
  const selectOne = db.prepare('SELECT * FROM transactions WHERE transaction_id = ?')

  const saveRow = (r) => upsert.run(recordToParams(r))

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

  return {
    name: 'sql',
    label: 'SQLite (SQL)',

    async get(key) {
      return rowToRecord(selectOne.get(key))
    },

    async getMany(keys) {
      if (!keys.length) return new Map()
      const rows = db.prepare(`SELECT * FROM transactions WHERE transaction_id IN (${keys.map(() => '?').join(',')})`).all(...keys)
      return new Map(rows.map((r) => [r.transaction_id, rowToRecord(r)]))
    },

    // Matching keys only; the service pages through them and fetches full rows.
    async searchKeys({ q = '', filters = {}, includeDeleted = false } = {}) {
      const where = []
      const params = {}
      if (q) {
        params.like = `%${escapeLike(q)}%`
        where.push(`(${['transaction_id', ...SEARCH_FIELDS.map((f) => f.sql)].map((c) => `${c} LIKE :like ESCAPE '\\'`).join(' OR ')})`)
      }
      for (const [name, value] of Object.entries(filters)) {
        if (value === '' || value === undefined) continue
        const f = fieldByName[name]
        params[name] = isNumeric(f) ? Number(value) : value
        where.push(isNumeric(f) ? `${f.sql} = :${name}` : `${f.sql} = :${name} COLLATE NOCASE`)
      }
      if (!includeDeleted) where.push('deleted = 0')
      const sql = `SELECT transaction_id FROM transactions ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY transaction_id`
      return db.prepare(sql).all(params).map((r) => r.transaction_id)
    },

    async distinct(name) {
      const f = fieldByName[name]
      return db.prepare(`SELECT DISTINCT ${f.sql} AS v FROM transactions WHERE deleted = 0`).all().map((r) => r.v)
    },

    // Cheap per-key fingerprint for the status cards; two copies of the same write share it.
    async liveVersions() {
      const rows = db.prepare('SELECT transaction_id, version, updated_at FROM transactions WHERE deleted = 0').all()
      return new Map(rows.map((r) => [r.transaction_id, `${r.version}|${r.updated_at}`]))
    },

    async listReplicated() {
      return db.prepare('SELECT * FROM transactions WHERE replicated = 1').all().map(rowToRecord)
    },

    async count() {
      return db.prepare('SELECT COUNT(*) AS n FROM transactions WHERE deleted = 0').get().n
    },

    async seedMany(records) {
      transaction(() => records.forEach(saveRow))
    },

    async writeLocal(record, op) {
      return transaction(() => {
        saveRow(record)
        if (record.replicated) insertLog.run(record.key, op, JSON.stringify(record), new Date().toISOString())
        return record
      })
    },

    async hardDelete(key) {
      db.prepare('DELETE FROM transactions WHERE transaction_id = ?').run(key)
    },

    async applyRemote(incoming) {
      return transaction(() => {
        const local = rowToRecord(selectOne.get(incoming.key))
        if (local && !isNewer(incoming, local)) return { applied: false, local }
        saveRow(incoming)
        return { applied: true, local }
      })
    },

    async pendingLog() {
      return db.prepare(`SELECT * FROM replication_log WHERE status = 'pending' ORDER BY seq`).all().map(rowToLog)
    },

    async pendingCount() {
      return db.prepare(`SELECT COUNT(*) AS n FROM replication_log WHERE status = 'pending'`).get().n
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
      db.exec(`DELETE FROM transactions; DELETE FROM replication_log; DELETE FROM sqlite_sequence WHERE name = 'replication_log';`)
    },

    async close() {
      db.close()
    },
  }
}
