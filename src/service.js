import { csvRowToRecord, readCsv } from './csv.js'
import { pickEditable, sameContent, validateRecordInput } from './record.js'

export class HttpError extends Error {
  constructor(status, message, details) {
    super(message)
    this.status = status
    this.details = details
  }
}

const NODES = ['sql', 'nosql']
const PLACEMENTS = ['sql', 'nosql', 'both']

const assertNode = (node) => {
  if (!NODES.includes(node)) throw new HttpError(400, `node must be one of ${NODES.join(', ')}`)
}

const assertValid = (input, opts) => {
  const errors = validateRecordInput(input, opts)
  if (errors.length) throw new HttpError(400, 'Invalid record', errors)
}

const locationOf = (sql, nosql) => (sql && nosql ? 'both' : sql ? 'sql' : 'nosql')

export const createService = (stores, replicator) => {
  const live = async (node, key) => {
    const rec = await stores[node].get(key)
    return rec && !rec.deleted ? rec : null
  }

  const stamp = (base, node) => ({
    ...base,
    version: (base.version ?? 0) + 1,
    updatedAt: new Date().toISOString(),
    origin: node,
  })

  return {
    // Every third row goes to SQL only, NoSQL only, or both (replicated), so the
    // three groups are each exactly one third of the 36 dictionary entries.
    async seed(csvPath) {
      await Promise.all(NODES.map((n) => stores[n].clear()))
      replicator.resetStats()
      const rows = readCsv(csvPath).map(csvRowToRecord)
      const placements = { sql: [], nosql: [], both: [] }
      const now = new Date().toISOString()
      for (const [i, row] of rows.entries()) {
        const placement = PLACEMENTS[i % 3]
        placements[placement].push(row.key)
        const rec = { ...row, replicated: placement === 'both', version: 1, updatedAt: now, origin: 'seed', deleted: false }
        if (placement !== 'nosql') await stores.sql.seed(rec)
        if (placement !== 'sql') await stores.nosql.seed(rec)
      }
      replicator.record('seed', `Loaded ${rows.length} rows: ${placements.sql.length} SQL only, ${placements.nosql.length} NoSQL only, ${placements.both.length} in both`)
      return { total: rows.length, placements }
    },

    async search({ scope = 'all', q = '', dataType = '' }) {
      if (scope !== 'all') {
        assertNode(scope)
        const recs = await stores[scope].search({ q, dataType })
        const otherNode = scope === 'sql' ? 'nosql' : 'sql'
        return Promise.all(
          recs.map(async (r) => ({ key: r.key, location: (await live(otherNode, r.key)) ? 'both' : scope, [scope]: r })),
        )
      }
      const [sqlRecs, nosqlRecs] = await Promise.all(NODES.map((n) => stores[n].search({ q, dataType })))
      const keys = new Set([...sqlRecs, ...nosqlRecs].map((r) => r.key))
      const results = await Promise.all(
        [...keys].sort().map(async (key) => {
          // A key may match the search on one node only (e.g. while copies differ),
          // so fetch both copies rather than relying on the filtered lists.
          const [sql, nosql] = await Promise.all([live('sql', key), live('nosql', key)])
          const location = locationOf(sql, nosql)
          const inSync = location !== 'both' || (sameContent(sql, nosql) && sql.version === nosql.version)
          return { key, location, inSync, sql, nosql }
        }),
      )
      return results.filter((r) => r.sql || r.nosql)
    },

    async getOne(key) {
      const [sql, nosql] = await Promise.all([live('sql', key), live('nosql', key)])
      if (!sql && !nosql) throw new HttpError(404, `No record ${key}`)
      return { key, location: locationOf(sql, nosql), sql, nosql }
    },

    async create(input) {
      assertValid(input, { requireKey: true })
      const placement = input.placement
      if (!PLACEMENTS.includes(placement)) throw new HttpError(400, `placement must be one of ${PLACEMENTS.join(', ')}`)
      const key = input.key.trim()
      if ((await live('sql', key)) || (await live('nosql', key))) throw new HttpError(409, `${key} already exists`)

      const writeTo = placement === 'both' ? (input.writeTo ?? 'sql') : placement
      assertNode(writeTo)
      // Re-creating a deleted replicated key must outrank its tombstone.
      const tombstone = await stores[writeTo].get(key)
      const rec = stamp(
        { key, ...pickEditable(input), replicated: placement === 'both', deleted: false, version: tombstone?.version ?? 0 },
        writeTo,
      )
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
      const [all, sqlCount, nosqlCount, sqlPending, nosqlPending] = await Promise.all([
        this.search({}),
        stores.sql.count(),
        stores.nosql.count(),
        stores.sql.pendingLog(),
        stores.nosql.pendingLog(),
      ])
      const placement = { sql: 0, nosql: 0, both: 0 }
      for (const r of all) placement[r.location]++
      return {
        nodes: {
          sql: { label: stores.sql.label, records: sqlCount, pending: sqlPending.length },
          nosql: { label: stores.nosql.label, records: nosqlCount, pending: nosqlPending.length },
        },
        total: all.length,
        placement,
        outOfSync: all.filter((r) => !r.inSync).length,
        replication: { ...replicator.state, stats: replicator.stats },
      }
    },

    async replicationLog() {
      const [sql, nosql] = await Promise.all([stores.sql.recentLog(40), stores.nosql.recentLog(40)])
      return { sql, nosql, events: replicator.events }
    },
  }
}
