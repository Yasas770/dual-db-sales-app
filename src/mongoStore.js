import { mkdirSync } from 'node:fs'
import { MongoClient } from 'mongodb'
import { MongoMemoryServer } from 'mongodb-memory-server'
import { isNewer } from './record.js'

const docToRecord = (doc) =>
  doc && {
    key: doc._id,
    description: doc.description,
    dataType: doc.dataType,
    exampleValue: doc.exampleValue,
    businessMeaning: doc.businessMeaning,
    replicated: doc.meta.replicated,
    version: doc.meta.version,
    updatedAt: doc.meta.updatedAt,
    origin: doc.meta.origin,
    deleted: doc.meta.deleted,
  }

// Documents keep replication metadata in a nested sub-document, the natural
// shape for a document store, while SQL keeps it as flat columns.
const recordToDoc = (r) => ({
  _id: r.key,
  description: r.description,
  dataType: r.dataType,
  exampleValue: r.exampleValue,
  businessMeaning: r.businessMeaning,
  meta: {
    replicated: r.replicated,
    version: r.version,
    updatedAt: r.updatedAt,
    origin: r.origin,
    deleted: r.deleted,
  },
})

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
  const db = client.db('sales_dictionary')
  const records = db.collection('records')
  const log = db.collection('replication_log')
  const counters = db.collection('counters')
  await log.createIndex({ status: 1, _id: 1 })
  await records.createIndex({ dataType: 1 })

  const nextSeq = async () => {
    const res = await counters.findOneAndUpdate(
      { _id: 'replication_log' },
      { $inc: { value: 1 } },
      { upsert: true, returnDocument: 'after' },
    )
    return res.value
  }

  const save = (r) => records.replaceOne({ _id: r.key }, recordToDoc(r), { upsert: true })

  return {
    name: 'nosql',
    label: 'MongoDB (NoSQL)',
    uri,

    async get(key) {
      return docToRecord(await records.findOne({ _id: key }))
    },

    async search({ q = '', dataType = '', includeDeleted = false } = {}) {
      const filter = {}
      if (q) {
        const rx = { $regex: escapeRegex(q), $options: 'i' }
        filter.$or = ['_id', 'description', 'exampleValue', 'businessMeaning', 'dataType'].map((f) => ({ [f]: rx }))
      }
      if (dataType) filter.dataType = dataType
      if (!includeDeleted) filter['meta.deleted'] = false
      const docs = await records.find(filter).sort({ _id: 1 }).toArray()
      return docs.map(docToRecord)
    },

    async count() {
      return records.countDocuments({ 'meta.deleted': false })
    },

    async seed(record) {
      await save(record)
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
      await records.deleteOne({ _id: key })
    },

    async applyRemote(incoming) {
      const local = docToRecord(await records.findOne({ _id: incoming.key }))
      if (local && !isNewer(incoming, local)) return { applied: false, local }
      // Conditional replace guards against a local write racing in between.
      const guard = local ? { _id: incoming.key, 'meta.version': local.version, 'meta.updatedAt': local.updatedAt } : { _id: incoming.key }
      const res = await records.replaceOne(guard, recordToDoc(incoming), { upsert: !local })
      if (local && res.matchedCount === 0) return this.applyRemote(incoming)
      return { applied: true, local }
    },

    async pendingLog() {
      const docs = await log.find({ status: 'pending' }).sort({ _id: 1 }).toArray()
      return docs.map(docToLog)
    },

    async markLog(seq, status, note) {
      await log.updateOne({ _id: seq }, { $set: { status, note: note ?? null, processedAt: new Date().toISOString() } })
    },

    async recentLog(limit = 50) {
      const docs = await log.find().sort({ _id: -1 }).limit(limit).toArray()
      return docs.map(docToLog)
    },

    async clear() {
      await Promise.all([records.deleteMany({}), log.deleteMany({}), counters.deleteMany({})])
    },

    async close() {
      await client.close()
      if (server) await server.stop()
    },
  }
}
