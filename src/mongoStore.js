import { mkdirSync } from 'node:fs'
import { MongoClient } from 'mongodb'
import { MongoMemoryServer } from 'mongodb-memory-server'
import { isNewer } from './record.js'
import { FIELDS, SEARCH_FIELDS, fieldByName, isNumeric } from './schema.js'

const getPath = (doc, path) => path.split('.').reduce((o, k) => o?.[k], doc)

const setPath = (doc, path, value) => {
  const parts = path.split('.')
  let o = doc
  for (const p of parts.slice(0, -1)) o = o[p] ??= {}
  o[parts.at(-1)] = value
}

const docToRecord = (doc) =>
  doc && {
    key: doc._id,
    ...Object.fromEntries(FIELDS.map((f) => [f.name, getPath(doc, f.path) ?? (isNumeric(f) ? null : '')])),
    replicated: doc.meta.replicated,
    version: doc.meta.version,
    updatedAt: doc.meta.updatedAt,
    origin: doc.meta.origin,
    deleted: doc.meta.deleted,
  }

// A transaction is one document with customer, store, product, pricing and
// fulfilment as nested sub-documents, the natural shape for a document store.
// SQLite holds the same data as one flat row of typed columns.
const recordToDoc = (r) => {
  const doc = { _id: r.key }
  for (const f of FIELDS) setPath(doc, f.path, r[f.name])
  doc.meta = { replicated: r.replicated, version: r.version, updatedAt: r.updatedAt, origin: r.origin, deleted: r.deleted }
  return doc
}

const docToLog = (doc) => ({
  seq: doc._id,
  key: doc.recordKey,
  op: doc.op,
  record: doc.record,
  createdAt: doc.createdAt,
  status: doc.status,
  note: doc.note ?? null,
  processedAt: doc.processedAt ?? null,
})

const escapeRegex = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

const startMongo = async (dbPath) => {
  if (process.env.MONGO_URI) return { uri: process.env.MONGO_URI, server: null }
  // No MongoDB installed: run a real mongod binary managed by mongodb-memory-server,
  // persisted to disk so edits survive a restart.
  mkdirSync(dbPath, { recursive: true })
  const server = await MongoMemoryServer.create({ instance: { dbPath, storageEngine: 'wiredTiger' } })
  return { uri: server.getUri(), server }
}

export const createMongoStore = async (dbPath) => {
  const { uri, server } = await startMongo(dbPath)
  const client = await new MongoClient(uri).connect()
  const db = client.db('sales')
  const transactions = db.collection('transactions')
  const log = db.collection('replication_log')
  const counters = db.collection('counters')
  await log.createIndex({ status: 1, _id: 1 })
  await transactions.createIndex({ 'store.country': 1 })
  await transactions.createIndex({ 'meta.replicated': 1 })

  const nextSeq = async () => {
    const res = await counters.findOneAndUpdate(
      { _id: 'replication_log' },
      { $inc: { value: 1 } },
      { upsert: true, returnDocument: 'after' },
    )
    return res.value
  }

  const save = (r) => transactions.replaceOne({ _id: r.key }, recordToDoc(r), { upsert: true })

  return {
    name: 'nosql',
    label: 'MongoDB (NoSQL)',
    uri,

    async get(key) {
      return docToRecord(await transactions.findOne({ _id: key }))
    },

    async getMany(keys) {
      const docs = await transactions.find({ _id: { $in: keys } }).toArray()
      return new Map(docs.map((d) => [d._id, docToRecord(d)]))
    },

    async searchKeys({ q = '', filters = {}, includeDeleted = false } = {}) {
      const and = []
      if (q) {
        const rx = { $regex: escapeRegex(q), $options: 'i' }
        and.push({ $or: ['_id', ...SEARCH_FIELDS.map((f) => f.path)].map((p) => ({ [p]: rx })) })
      }
      for (const [name, value] of Object.entries(filters)) {
        if (value === '' || value === undefined) continue
        const f = fieldByName[name]
        and.push({ [f.path]: isNumeric(f) ? Number(value) : { $regex: `^${escapeRegex(value)}$`, $options: 'i' } })
      }
      if (!includeDeleted) and.push({ 'meta.deleted': false })
      const docs = await transactions
        .find(and.length ? { $and: and } : {}, { projection: { _id: 1 } })
        .sort({ _id: 1 })
        .toArray()
      return docs.map((d) => d._id)
    },

    async distinct(name) {
      return transactions.distinct(fieldByName[name].path, { 'meta.deleted': false })
    },

    async liveVersions() {
      const docs = await transactions
        .find({ 'meta.deleted': false }, { projection: { 'meta.version': 1, 'meta.updatedAt': 1 } })
        .toArray()
      return new Map(docs.map((d) => [d._id, `${d.meta.version}|${d.meta.updatedAt}`]))
    },

    async listReplicated() {
      return (await transactions.find({ 'meta.replicated': true }).toArray()).map(docToRecord)
    },

    async count() {
      return transactions.countDocuments({ 'meta.deleted': false })
    },

    async seedMany(records) {
      if (records.length) await transactions.insertMany(records.map(recordToDoc), { ordered: false })
    },

    async writeLocal(record, op) {
      await save(record)
      if (record.replicated) {
        await log.insertOne({
          _id: await nextSeq(),
          recordKey: record.key,
          op,
          record,
          createdAt: new Date().toISOString(),
          status: 'pending',
        })
      }
      return record
    },

    async hardDelete(key) {
      await transactions.deleteOne({ _id: key })
    },

    async applyRemote(incoming) {
      const local = docToRecord(await transactions.findOne({ _id: incoming.key }))
      if (local && !isNewer(incoming, local)) return { applied: false, local }
      // Conditional replace guards against a local write racing in between.
      const guard = local ? { _id: incoming.key, 'meta.version': local.version, 'meta.updatedAt': local.updatedAt } : { _id: incoming.key }
      const res = await transactions.replaceOne(guard, recordToDoc(incoming), { upsert: !local })
      if (local && res.matchedCount === 0) return this.applyRemote(incoming)
      return { applied: true, local }
    },

    async pendingLog() {
      const docs = await log.find({ status: 'pending' }).sort({ _id: 1 }).toArray()
      return docs.map(docToLog)
    },

    async pendingCount() {
      return log.countDocuments({ status: 'pending' })
    },

    async markLog(seq, status, note) {
      await log.updateOne({ _id: seq }, { $set: { status, note: note ?? null, processedAt: new Date().toISOString() } })
    },

    async recentLog(limit = 50) {
      const docs = await log.find().sort({ _id: -1 }).limit(limit).toArray()
      return docs.map(docToLog)
    },

    async clear() {
      await Promise.all([transactions.deleteMany({}), log.deleteMany({}), counters.deleteMany({})])
    },

    async close() {
      await client.close()
      if (server) await server.stop()
    },
  }
}
