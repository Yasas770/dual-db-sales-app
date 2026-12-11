import { isNewer, sameContent } from './record.js'

const MAX_EVENTS = 100

/*
 * Replication protocol: multi-master, log-shipping, last-writer-wins.
 *
 * 1. A write to a replicated record commits the change and an outbox entry
 *    (replication_log) on the node that took the write.
 * 2. The replicator reads each node's pending outbox entries in sequence order
 *    and applies them to the other node.
 * 3. The receiving node applies an entry only if it is newer (isNewer: version,
 *    then timestamp, then node name). Otherwise the entry is marked as a
 *    conflict that the receiver won, or a duplicate if the content is equal.
 * 4. While the link is down, entries stay pending and both nodes keep accepting
 *    writes; reconnecting drains the queues and both sides converge.
 * 5. Anti-entropy check/repair compares every replicated record directly, for
 *    divergence the log cannot explain (e.g. someone edited a database by hand).
 */
export const createReplicator = (stores, { intervalMs = 4000 } = {}) => {
  const state = { linkUp: true, mode: 'async', lastRunAt: null, intervalMs }
  const stats = { applied: 0, conflicts: 0, duplicates: 0, repaired: 0 }
  const events = []
  let timer = null
  let running = Promise.resolve()

  const other = (name) => (name === 'sql' ? stores.nosql : stores.sql)

  const record = (type, message, key = null) => {
    events.unshift({ time: new Date().toISOString(), type, message, key })
    events.length = Math.min(events.length, MAX_EVENTS)
  }

  const shipEntry = async (source, entry) => {
    const target = other(source.name)
    const { applied, local } = await target.applyRemote(entry.record)
    const v = `v${entry.record.version}`
    if (applied) {
      stats.applied++
      const what = entry.op === 'delete' ? 'deletion' : entry.op
      await source.markLog(entry.seq, 'applied', `${what} ${v} applied on ${target.name}`)
      record('applied', `${entry.key}: ${what} ${v} replicated ${source.name} → ${target.name}`, entry.key)
    } else if (sameContent(local, entry.record)) {
      stats.duplicates++
      await source.markLog(entry.seq, 'duplicate', `${target.name} already had this content`)
    } else {
      stats.conflicts++
      const note = `${target.name} kept newer v${local.version} (${local.origin}, ${local.updatedAt})`
      await source.markLog(entry.seq, 'conflict', note)
      record('conflict', `${entry.key}: ${source.name} ${v} lost to ${note}`, entry.key)
    }
  }

  const drain = async () => {
    if (!state.linkUp) return { shipped: 0, skipped: true }
    let shipped = 0
    for (const source of [stores.sql, stores.nosql]) {
      for (const entry of await source.pendingLog()) {
        await shipEntry(source, entry)
        shipped++
      }
    }
    state.lastRunAt = new Date().toISOString()
    return { shipped, skipped: false }
  }

  // Serialise runs so the timer, sync writes and manual runs never interleave.
  const runOnce = () => {
    const next = running.then(drain, drain)
    running = next.catch(() => {})
    return next
  }

  const replicatedPairs = async () => {
    const [sqlRecs, nosqlRecs] = await Promise.all([stores.sql.listReplicated(), stores.nosql.listReplicated()])
    const byKey = new Map()
    for (const r of sqlRecs) byKey.set(r.key, { key: r.key, sql: r, nosql: null })
    for (const r of nosqlRecs) {
      const pair = byKey.get(r.key) ?? { key: r.key, sql: null, nosql: null }
      pair.nosql = r
      byKey.set(r.key, pair)
    }
    // A copy that is not (yet) flagged as replicated on its side still counts.
    const pairs = [...byKey.values()]
    const [sqlExtra, nosqlExtra] = await Promise.all([
      stores.sql.getMany(pairs.filter((p) => !p.sql).map((p) => p.key)),
      stores.nosql.getMany(pairs.filter((p) => !p.nosql).map((p) => p.key)),
    ])
    for (const p of pairs) {
      p.sql ??= sqlExtra.get(p.key) ?? null
      p.nosql ??= nosqlExtra.get(p.key) ?? null
    }
    return pairs
  }

  const describeDiff = ({ sql, nosql }) => {
    if (!sql) return 'missing in SQL'
    if (!nosql) return 'missing in NoSQL'
    if (!sameContent(sql, nosql)) return `content differs (SQL v${sql.version}, NoSQL v${nosql.version})`
    if (sql.version !== nosql.version) return `version differs (SQL v${sql.version}, NoSQL v${nosql.version})`
    return null
  }

  const check = async () => {
    const pairs = await replicatedPairs()
    const mismatches = pairs
      .map((p) => ({ key: p.key, problem: describeDiff(p), sql: p.sql, nosql: p.nosql }))
      .filter((m) => m.problem)
    return { checked: pairs.length, mismatches }
  }

  const repair = async () => {
    if (!state.linkUp) return { repaired: 0, skipped: true }
    const { mismatches } = await check()
    for (const m of mismatches) {
      const winner = !m.sql ? m.nosql : !m.nosql ? m.sql : isNewer(m.sql, m.nosql) ? m.sql : m.nosql
      const winnerNode = winner === m.sql ? 'sql' : 'nosql'
      const loser = other(winnerNode)
      // Bump the version so the repaired copy is strictly newer on both sides.
      const fixed = { ...winner, version: Math.max(m.sql?.version ?? 0, m.nosql?.version ?? 0) + 1, updatedAt: new Date().toISOString() }
      await stores[winnerNode].hardDelete(fixed.key)
      await stores[winnerNode].seedMany([fixed])
      await loser.applyRemote(fixed)
      stats.repaired++
      record('repaired', `${m.key}: ${m.problem} → repaired from ${winnerNode}`, m.key)
    }
    return { repaired: mismatches.length, skipped: false }
  }

  const startTimer = () => {
    stopTimer()
    if (state.mode === 'async') timer = setInterval(() => runOnce().catch((e) => record('error', e.message)), intervalMs)
  }
  const stopTimer = () => {
    if (timer) clearInterval(timer)
    timer = null
  }

  return {
    state,
    stats,
    events,
    runOnce,
    check,
    repair,
    record,
    start: startTimer,
    stop: stopTimer,

    async afterWrite() {
      if (state.mode === 'sync' && state.linkUp) await runOnce()
    },

    async setLinkUp(up) {
      state.linkUp = up
      record('link', up ? 'Replication link restored, draining queued changes' : 'Replication link cut (network partition simulated)')
      if (up) await runOnce()
    },

    setMode(mode) {
      state.mode = mode
      record('mode', mode === 'sync' ? 'Synchronous: writes return after replicating' : `Asynchronous: replicating every ${intervalMs / 1000}s`)
      startTimer()
    },

    resetStats() {
      Object.assign(stats, { applied: 0, conflicts: 0, duplicates: 0, repaired: 0 })
      events.length = 0
    },
  }
}
