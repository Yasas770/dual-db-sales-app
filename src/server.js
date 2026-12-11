import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import express from 'express'
import { createMongoStore } from './mongoStore.js'
import { createReplicator } from './replicator.js'
import { FACET_FIELDS } from './schema.js'
import { createService, HttpError } from './service.js'
import { createSqlStore } from './sqlStore.js'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const dataDir = join(root, 'data')
const csvPath = join(dataDir, 'Sales_transactions_2022_2025.csv')
const PORT = Number(process.env.PORT ?? 3000)

const sql = createSqlStore(join(dataDir, 'sales.sqlite'))
const nosql = await createMongoStore(join(dataDir, 'mongo'))
const stores = { sql, nosql }
const replicator = createReplicator(stores)
const service = createService(stores, replicator)

if (process.argv.includes('--reset') || ((await sql.count()) === 0 && (await nosql.count()) === 0)) {
  const { total, duplicates, placements } = await service.seed(csvPath)
  console.info(`Seeded ${total} transactions (${duplicates} duplicate rows skipped): SQL only ${placements.sql}, NoSQL only ${placements.nosql}, both ${placements.both}`)
}
replicator.start()

const app = express()
app.use(express.json())
app.use(express.static(join(root, 'public')))

const route = (fn) => (req, res, next) => fn(req, res).then((body) => res.json(body), next)

app.get('/api/status', route(() => service.status()))
app.get('/api/schema', route(async () => service.schema()))
app.get('/api/facets', route(() => service.facets()))
app.get('/api/records', route((req) =>
  service.search({
    scope: req.query.scope,
    q: String(req.query.q ?? '').trim(),
    filters: Object.fromEntries(FACET_FIELDS.map((f) => [f.name, String(req.query[f.name] ?? '')])),
    page: req.query.page,
    pageSize: req.query.pageSize,
  }),
))
app.get('/api/records/:key', route((req) => service.getOne(req.params.key)))
app.post('/api/records', route((req) => service.create(req.body)))
app.put('/api/records/:key', route((req) => service.update(req.params.key, req.query.node, req.body)))
app.delete('/api/records/:key', route((req) => service.remove(req.params.key, req.query.node)))
app.post('/api/records/:key/replicate', route((req) => service.startReplicating(req.params.key, req.query.from)))

app.get('/api/replication/log', route(() => service.replicationLog()))
app.post('/api/replication/run', route(() => replicator.runOnce()))
app.post('/api/replication/link', route(async (req) => {
  await replicator.setLinkUp(Boolean(req.body.up))
  return replicator.state
}))
app.post('/api/replication/mode', route(async (req) => {
  if (!['sync', 'async'].includes(req.body.mode)) throw new HttpError(400, 'mode must be sync or async')
  replicator.setMode(req.body.mode)
  return replicator.state
}))
app.get('/api/replication/check', route(() => replicator.check()))
app.post('/api/replication/repair', route(() => replicator.repair()))
app.post('/api/reset', route(() => service.seed(csvPath)))

app.use((err, _req, res, _next) => {
  const status = err instanceof HttpError ? err.status : 500
  if (status === 500) console.error(err)
  res.status(status).json({ error: err.message, details: err.details })
})

const server = app.listen(PORT, () => {
  console.info(`SQL   : SQLite file ${join(dataDir, 'sales.sqlite')}`)
  console.info(`NoSQL : MongoDB at ${nosql.uri}`)
  console.info(`Open http://localhost:${PORT}`)
})

const shutdown = async () => {
  replicator.stop()
  server.close()
  await Promise.all([sql.close(), nosql.close()])
  process.exit(0)
}
process.on('SIGINT', shutdown)
process.on('SIGTERM', shutdown)
