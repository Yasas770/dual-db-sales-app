import { csvRowToRecord, readCsv } from './csv.js'
import { pickEditable, sameContent, validateRecord } from './record.js'
import { FACET_FIELDS, FIELDS, KEY_FIELD } from './schema.js'

export class HttpError extends Error {
  constructor(status, message, details) {
    super(message)
    this.status = status
    this.details = details
  }
}

const NODES = ['sql', 'nosql']
const PLACEMENTS = ['sql', 'nosql', 'both']
const MAX_PAGE_SIZE = 200

const assertNode = (node) => {
  if (!NODES.includes(node)) throw new HttpError(400, `node must be one of ${NODES.join(', ')}`)
}

const assertValid = (rec, opts) => {
  const errors = validateRecord(rec, opts)
  if (errors.length) throw new HttpError(400, 'Invalid transaction', errors)
}

const locationOf = (sql, nosql) => (sql && nosql ? 'both' : sql ? 'sql' : 'nosql')

const liveOnly = (rec) => (rec && !rec.deleted ? rec : null)

// The CSV spells some values several ways ("Electronics", "electronics"); offer
// one option per value, ignoring case, using the most readable spelling.
const mergeSpellings = (values) => {
  const byLower = new Map()
  const score = (v) => (v === v.toLowerCase() || v === v.toUpperCase() ? 0 : 1)
  for (const v of values) {
    if (v === null || v === '') continue
    const s = String(v)
    const k = s.toLowerCase()
    if (!byLower.has(k) || score(s) > score(byLower.get(k))) byLower.set(k, s)
  }
  return [...byLower.values()].sort((a, b) => a.localeCompare(b, undefined, { numeric: true }))
}

export const createService = (stores, replicator) => {
  const live = async (node, key) => liveOnly(await stores[node].get(key))

  const stamp = (base, node) => ({
    ...base,
    version: (base.version ?? 0) + 1,
    updatedAt: new Date().toISOString(),
    origin: node,
  })

  return {
    schema() {
      return { key: KEY_FIELD, fields: FIELDS }
    },

    // Rows are dealt in turn to SQL only, NoSQL only, or both (replicated), so
    // each group is exactly one third of the transactions.
    async seed(csvPath) {
      await Promise.all(NODES.map((n) => stores[n].clear()))
      replicator.resetStats()
      const seen = new Set()
      const rows = []
      let duplicates = 0
      for (const row of readCsv(csvPath).map(csvRowToRecord)) {
        if (seen.has(row.key)) {
          duplicates++
          continue
        }
        seen.add(row.key)
        rows.push(row)
      }
      const now = new Date().toISOString()
      const groups = { sql: [], nosql: [], both: [] }
      for (const [i, row] of rows.entries()) {
        const placement = PLACEMENTS[i % 3]
        groups[placement].push({ ...row, replicated: placement === 'both', version: 1, updatedAt: now, origin: 'seed', deleted: false })
      }
      await Promise.all([
        stores.sql.seedMany([...groups.sql, ...groups.both]),
        stores.nosql.seedMany([...groups.nosql, ...groups.both]),
      ])
      const counts = { sql: groups.sql.length, nosql: groups.nosql.length, both: groups.both.length }
      replicator.record(
        'seed',
        `Loaded ${rows.length} transactions: ${counts.sql} SQL only, ${counts.nosql} NoSQL only, ${counts.both} in both` +
          (duplicates ? ` (${duplicates} duplicate rows skipped)` : ''),
      )
      return { total: rows.length, duplicates, placements: counts }
    },

    async facets() {
      const entries = await Promise.all(
        FACET_FIELDS.map(async (f) => {
          const [a, b] = await Promise.all(NODES.map((n) => stores[n].distinct(f.name)))
          return [f.name, { label: f.label, values: mergeSpellings([...a, ...b]) }]
        }),
      )
      return Object.fromEntries(entries)
    },

    async search({ scope = 'all', q = '', filters = {}, page = 1, pageSize = 50 }) {
      if (scope !== 'all') assertNode(scope)
      const size = Math.min(Math.max(Number(pageSize) || 50, 1), MAX_PAGE_SIZE)
      const pageNo = Math.max(Number(page) || 1, 1)

      const nodes = scope === 'all' ? NODES : [scope]
      const keyLists = await Promise.all(nodes.map((n) => stores[n].searchKeys({ q, filters })))
      const keys = [...new Set(keyLists.flat())].sort()
      const pageKeys = keys.slice((pageNo - 1) * size, pageNo * size)

      // Fetch both copies of the page: a key may match on one node only, e.g.
      // while the copies differ, and the location badge needs both anyway.
      const [sqlMap, nosqlMap] = await Promise.all(NODES.map((n) => stores[n].getMany(pageKeys)))
      const items = pageKeys.map((key) => {
        const sql = liveOnly(sqlMap.get(key))
        const nosql = liveOnly(nosqlMap.get(key))
        const location = locationOf(sql, nosql)
        const inSync = location !== 'both' || (sameContent(sql, nosql) && sql.version === nosql.version)
        return { key, location, inSync, sql, nosql }
      })
      return { total: keys.length, page: pageNo, pageSize: size, items }
    },

    async getOne(key) {
      const [sql, nosql] = await Promise.all([live('sql', key), live('nosql', key)])
      if (!sql && !nosql) throw new HttpError(404, `No transaction ${key}`)
      return { key, location: locationOf(sql, nosql), sql, nosql }
    },

    async create(input) {
      const placement = input.placement
      if (!PLACEMENTS.includes(placement)) throw new HttpError(400, `placement must be one of ${PLACEMENTS.join(', ')}`)
      const key = String(input.key ?? '').trim()
      const fields = pickEditable(input)
      assertValid({ key, ...fields }, { requireKey: true })
      if ((await live('sql', key)) || (await live('nosql', key))) throw new HttpError(409, `${key} already exists`)

      const writeTo = placement === 'both' ? (input.writeTo ?? 'sql') : placement
      assertNode(writeTo)
      // Re-creating a deleted replicated key must outrank its tombstone.
      const tombstone = await stores[writeTo].get(key)
      const rec = stamp({ key, ...fields, replicated: placement === 'both', deleted: false, version: tombstone?.version ?? 0 }, writeTo)
      await stores[writeTo].writeLocal(rec, 'insert')
      await replicator.afterWrite()
      return rec
    },

    async update(key, node, input) {
      assertNode(node)
      const current = await live(node, key)
      if (!current) throw new HttpError(404, `${key} does not exist in ${node}`)
      const merged = { ...current, ...pickEditable({ ...current, ...input }) }
      assertValid(merged, { requireKey: false })
      if (sameContent(current, merged)) return current
      const rec = stamp(merged, node)
      await stores[node].writeLocal(rec, 'update')
      await replicator.afterWrite()
      return rec
    },

    async remove(key, node) {
      assertNode(node)
      const current = await live(node, key)
      if (!current) throw new HttpError(404, `${key} does not exist in ${node}`)
      if (current.replicated) {
        // Replicated records are tombstoned so the deletion itself can replicate.
        await stores[node].writeLocal(stamp({ ...current, deleted: true }, node), 'delete')
        await replicator.afterWrite()
      } else {
        await stores[node].hardDelete(key)
      }
      return { key, node, deleted: true }
    },

    // Turns a single-node record into a replicated one; the outbox ships the copy.
    async startReplicating(key, from) {
      assertNode(from)
      const current = await live(from, key)
      if (!current) throw new HttpError(404, `${key} does not exist in ${from}`)
      if (current.replicated) throw new HttpError(409, `${key} is already replicated`)
      const rec = stamp({ ...current, replicated: true }, from)
      await stores[from].writeLocal(rec, 'insert')
      await replicator.afterWrite()
      return rec
    },

    async status() {
      const [sqlVersions, nosqlVersions, sqlPending, nosqlPending] = await Promise.all([
        stores.sql.liveVersions(),
        stores.nosql.liveVersions(),
        stores.sql.pendingCount(),
        stores.nosql.pendingCount(),
      ])
      const placement = { sql: 0, nosql: 0, both: 0 }
      let outOfSync = 0
      for (const [key, fp] of sqlVersions) {
        if (!nosqlVersions.has(key)) placement.sql++
        else {
          placement.both++
          if (nosqlVersions.get(key) !== fp) outOfSync++
        }
      }
      placement.nosql = nosqlVersions.size - placement.both
      return {
        nodes: {
          sql: { label: stores.sql.label, records: sqlVersions.size, pending: sqlPending },
          nosql: { label: stores.nosql.label, records: nosqlVersions.size, pending: nosqlPending },
        },
        total: placement.sql + placement.nosql + placement.both,
        placement,
        outOfSync,
        replication: { ...replicator.state, stats: replicator.stats },
      }
    },

    async replicationLog() {
      const [sql, nosql] = await Promise.all([stores.sql.recentLog(40), stores.nosql.recentLog(40)])
      return { sql, nosql, events: replicator.events }
    },
  }
}
