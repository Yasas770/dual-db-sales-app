const $ = (sel) => document.querySelector(sel)
const NODE_LABEL = { sql: 'SQLite', nosql: 'MongoDB' }
const LOCATION_LABEL = { sql: 'SQL', nosql: 'NoSQL', both: 'Both' }
const GROUP_LABEL = {
  order: 'Order',
  customer: 'Customer',
  store: 'Store',
  product: 'Product',
  pricing: 'Pricing',
  fulfilment: 'Payment, shipping and returns',
  other: 'Other',
}
const PAGE_SIZE = 50

const ui = {
  schema: null,
  facets: {},
  scope: 'all',
  q: '',
  filters: {},
  page: 1,
  logTab: 'events',
  result: { total: 0, items: [] },
  status: null,
  editing: null,
  flashKey: null,
}

const esc = (v) =>
  String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c])

const api = async (path, options = {}) => {
  const res = await fetch(`/api${path}`, {
    headers: { 'Content-Type': 'application/json' },
    ...options,
    body: options.body ? JSON.stringify(options.body) : undefined,
  })
  const data = await res.json()
  if (!res.ok) {
    const err = new Error(data.error ?? 'Request failed')
    err.details = data.details
    throw err
  }
  return data
}

let toastTimer
const toast = (msg, bad = false) => {
  const el = $('#toast')
  el.textContent = msg
  el.className = `show${bad ? ' bad' : ''}`
  clearTimeout(toastTimer)
  toastTimer = setTimeout(() => (el.className = ''), 2600)
}

const isNewer = (a, b) =>
  a.version !== b.version ? a.version > b.version : a.updatedAt !== b.updatedAt ? a.updatedAt > b.updatedAt : a.origin > b.origin

// The copy shown for a row: the scoped node's copy, or the newer of the two.
const shownCopy = (item) => {
  if (ui.scope !== 'all' && item[ui.scope]) return item[ui.scope]
  if (item.sql && item.nosql) return isNewer(item.sql, item.nosql) ? item.sql : item.nosql
  return item.sql ?? item.nosql
}

const fmtTime = (iso) => (iso ? new Date(iso).toLocaleTimeString() : '')
const fmtNum = (n) => (n === null || n === undefined ? '' : Number(n).toLocaleString())
const fmtMoney = (n) =>
  n === null || n === undefined ? '' : Number(n).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })

/* ---------- status cards ---------- */

const renderCards = () => {
  const s = ui.status
  if (!s) return
  const node = (n) => `
    <div class="card ${n}">
      <div class="label">${esc(s.nodes[n].label)}</div>
      <div class="big">${fmtNum(s.nodes[n].records)}</div>
      <div class="detail">transactions · ${s.nodes[n].pending} change${s.nodes[n].pending === 1 ? '' : 's'} queued to replicate</div>
    </div>`
  $('#cards').innerHTML = `
    ${node('sql')}
    ${node('nosql')}
    <div class="card both">
      <div class="label">Distinct transactions</div>
      <div class="big">${fmtNum(s.total)}</div>
      <div class="detail">
        <span class="badge sql">SQL only ${fmtNum(s.placement.sql)}</span>
        <span class="badge nosql">NoSQL only ${fmtNum(s.placement.nosql)}</span>
        <span class="badge both">Both ${fmtNum(s.placement.both)}</span>
      </div>
    </div>
    <div class="card">
      <div class="label">Replicas out of sync</div>
      <div class="big ${s.outOfSync ? 'warn' : ''}">${s.outOfSync}</div>
      <div class="detail">applied ${s.replication.stats.applied} · conflicts ${s.replication.stats.conflicts} · repaired ${s.replication.stats.repaired}</div>
    </div>`

  const r = s.replication
  for (const b of document.querySelectorAll('#link-seg button')) {
    const on = String(r.linkUp) === b.dataset.link
    b.classList.toggle('on', on)
    b.classList.toggle('down', on && !r.linkUp)
  }
  for (const b of document.querySelectorAll('#mode-seg button')) b.classList.toggle('on', b.dataset.mode === r.mode)
  $('#repl-summary').textContent = r.linkUp
    ? `${r.mode === 'sync' ? 'Every write replicates before it returns' : `Background sync every ${r.intervalMs / 1000}s`}${r.lastRunAt ? ` · last run ${fmtTime(r.lastRunAt)}` : ''}`
    : 'Link down: both databases accept writes, changes queue until reconnect'
}

/* ---------- filters ---------- */

const renderFilters = () => {
  $('#filters').innerHTML = Object.entries(ui.facets)
    .map(
      ([name, facet]) => `
      <label>${esc(facet.label)}
        <select data-filter="${esc(name)}">
          <option value="">All</option>
          ${facet.values.map((v) => `<option ${ui.filters[name] === v ? 'selected' : ''}>${esc(v)}</option>`).join('')}
        </select>
      </label>`,
    )
    .join('')
}

/* ---------- results ---------- */

const diffNote = (item) => {
  if (ui.scope !== 'all' || item.location !== 'both' || item.inSync) return ''
  const fields = ui.schema.fields.filter((f) => item.sql[f.name] !== item.nosql[f.name])
  const parts = fields.map((f) => `${esc(f.label)}: SQL “${esc(item.sql[f.name])}” vs NoSQL “${esc(item.nosql[f.name])}”`)
  return `<span class="diff">⚠ Replicas differ${parts.length ? `: ${parts.join('; ')}` : ' (versions only)'}</span>`
}

const locationBadge = (item, rec) => {
  const base = `<span class="badge ${item.location}">${LOCATION_LABEL[item.location]}</span>`
  if (rec.replicated && item.location !== 'both') return `${base} <span class="badge warn" title="Replicated record whose copy has not arrived yet">awaiting replica</span>`
  return base
}

const versionCell = (item) => {
  if (ui.scope === 'all' && item.location === 'both') {
    return item.sql.version === item.nosql.version
      ? `v${item.sql.version}`
      : `<span class="badge warn">SQL v${item.sql.version} · NoSQL v${item.nosql.version}</span>`
  }
  return `v${shownCopy(item).version}`
}

const renderRows = () => {
  const { items, total } = ui.result
  const rows = items.map((item) => {
    const rec = shownCopy(item)
    const canReplicate = !rec.replicated && item.location !== 'both'
    return `
      <tr data-key="${esc(item.key)}" class="${ui.flashKey === item.key ? 'flash' : ''}">
        <td class="key">${esc(item.key)}<span class="sub-cell">${esc(rec.orderId)}</span></td>
        <td class="nowrap">${esc(rec.orderDate)}</td>
        <td>${esc(rec.customerName || rec.customerId)}<span class="sub-cell">${esc(rec.customerSegment)}</span></td>
        <td>${esc(rec.productName || rec.productId)}<span class="sub-cell">${esc(rec.productCategory)}</span>${diffNote(item)}</td>
        <td>${esc(rec.city)}<span class="sub-cell">${esc(rec.country)}</span></td>
        <td class="num">${fmtNum(rec.quantity)}</td>
        <td class="num">${fmtMoney(rec.salesAmount)}</td>
        <td>${esc(rec.orderStatus)}</td>
        <td>${locationBadge(item, rec)}</td>
        <td>${versionCell(item)}</td>
        <td class="actions">
          <button class="link" data-act="edit">Edit</button>
          ${canReplicate ? `<button class="link" data-act="replicate" title="Copy to the other database and keep both in sync">Replicate</button>` : ''}
        </td>
      </tr>`
  })
  $('#rows').innerHTML = rows.join('') || `<tr><td colspan="11" class="empty">No transactions match this search.</td></tr>`
  const where = { all: 'across both databases', sql: 'in SQLite', nosql: 'in MongoDB' }[ui.scope]
  $('#result-count').textContent = `${fmtNum(total)} transaction${total === 1 ? '' : 's'} ${where}`
  const first = total ? (ui.result.page - 1) * ui.result.pageSize + 1 : 0
  const last = Math.min(ui.result.page * ui.result.pageSize, total)
  $('#page-info').textContent = total ? `${fmtNum(first)}–${fmtNum(last)} of ${fmtNum(total)}` : ''
  $('#btn-prev').disabled = ui.result.page <= 1
  $('#btn-next').disabled = last >= total
  ui.flashKey = null
}

const loadResults = async () => {
  const params = new URLSearchParams({ scope: ui.scope, q: ui.q, page: ui.page, pageSize: PAGE_SIZE, ...ui.filters })
  ui.result = await api(`/records?${params}`)
  renderRows()
}

const searchFromStart = () => {
  ui.page = 1
  loadResults()
}

/* ---------- log ---------- */

const renderLog = (log) => {
  if (ui.logTab === 'events') {
    const items = log.events.map(
      (e) => `<li><time>${fmtTime(e.time)}</time><span><span class="badge ${esc(e.type)}">${esc(e.type)}</span></span><span>${esc(e.message)}</span></li>`,
    )
    $('#log').innerHTML = items.length ? `<ul class="log-list">${items.join('')}</ul>` : `<p class="empty">No replication activity yet.</p>`
    return
  }
  const entries = log[ui.logTab]
  const rows = entries.map(
    (e) => `<tr><td>#${e.seq}</td><td class="key">${esc(e.key)}</td><td>${esc(e.op)}</td><td>v${e.record.version}</td>
      <td><span class="badge ${esc(e.status)}">${esc(e.status)}</span></td><td>${esc(e.note ?? '')}</td><td>${fmtTime(e.createdAt)}</td></tr>`,
  )
  $('#log').innerHTML = rows.length
    ? `<div class="table-wrap"><table><thead><tr><th>Seq</th><th>Transaction</th><th>Op</th><th>Version</th><th>Status</th><th>Result</th><th>Logged</th></tr></thead><tbody>${rows.join('')}</tbody></table></div>`
    : `<p class="empty">The ${NODE_LABEL[ui.logTab]} outbox is empty. Edit a replicated transaction to add an entry.</p>`
}

const refresh = async () => {
  const [status, log] = await Promise.all([api('/status'), api('/replication/log')])
  ui.status = status
  renderCards()
  renderLog(log)
  if (!$('#editor').open) await loadResults()
}

/* ---------- editor ---------- */

const form = $('#editor-form')

const INPUT_TYPE = { int: 'number', real: 'number', date: 'date', time: 'text', text: 'text' }

const fieldInput = (f) => {
  if (f.options) {
    return `<select name="${f.name}"><option value=""></option>${f.options.map((o) => `<option>${esc(o)}</option>`).join('')}</select>`
  }
  const step = f.type === 'real' ? ' step="any"' : f.type === 'int' ? ' step="1"' : ''
  const hint = f.type === 'time' ? ' placeholder="HH:MM:SS"' : ''
  return `<input name="${f.name}" type="${INPUT_TYPE[f.type]}"${step}${hint} />`
}

const buildEditorFields = () => {
  const groups = new Map()
  for (const f of ui.schema.fields) {
    if (!groups.has(f.group)) groups.set(f.group, [])
    groups.get(f.group).push(f)
  }
  $('#editor-fields').innerHTML = [...groups]
    .map(
      ([group, fields]) => `
      <fieldset class="field-group">
        <legend>${esc(GROUP_LABEL[group] ?? group)}</legend>
        ${fields.map((f) => `<label>${esc(f.label)}${f.required ? ' *' : ''}${fieldInput(f)}</label>`).join('')}
      </fieldset>`,
    )
    .join('')
}

const fillForm = (rec) => {
  form.elements.key.value = rec?.key ?? ''
  for (const f of ui.schema.fields) form.elements[f.name].value = rec?.[f.name] ?? ''
}

const renderCopies = (item) => {
  if (!item || item.location !== 'both') return ''
  const differing = ui.schema.fields.filter((f) => item.sql[f.name] !== item.nosql[f.name])
  const head = `<span class="badge sql">SQLite v${item.sql.version}</span> <span class="badge nosql">MongoDB v${item.nosql.version}</span>`
  if (!differing.length) return `<p class="copies-note">${head} Both copies are identical.</p>`
  return `<div class="copies-note">${head} <b class="badge warn">${differing.length} field${differing.length === 1 ? '' : 's'} differ</b>
    <table><thead><tr><th>Field</th><th>SQLite</th><th>MongoDB</th></tr></thead><tbody>
    ${differing.map((f) => `<tr><td>${esc(f.label)}</td><td>${esc(item.sql[f.name])}</td><td>${esc(item.nosql[f.name])}</td></tr>`).join('')}
    </tbody></table></div>`
}

const syncEditorFields = () => {
  const isNew = !ui.editing
  const placement = form.elements.placement.value
  $('#placement-field').hidden = !isNew
  $('#node-field').hidden = isNew ? placement !== 'both' : ui.editing.location !== 'both'
  $('#node-legend').textContent = isNew ? 'Write first to (the replicator copies it to the other)' : 'Edit the copy in'
}

const openEditor = (item) => {
  ui.editing = item
  $('#editor-error').hidden = true
  form.elements.key.readOnly = Boolean(item)
  $('#btn-delete').hidden = !item
  if (item) {
    const node = item.location === 'both' ? (ui.scope === 'nosql' ? 'nosql' : 'sql') : item.location
    form.elements.node.value = node
    fillForm(item[node])
    $('#editor-title').textContent = `Edit ${item.key}`
  } else {
    fillForm(null)
    form.elements.placement.value = 'both'
    form.elements.node.value = 'sql'
    $('#editor-title').textContent = 'New transaction'
  }
  $('#editor-copies').innerHTML = renderCopies(item)
  syncEditorFields()
  $('#editor').showModal()
  form.scrollTop = 0
}

const loadFull = (key) => api(`/records/${encodeURIComponent(key)}`)

const showFormError = (err) => {
  const el = $('#editor-error')
  el.textContent = err.details ? err.details.join(' ') : err.message
  el.hidden = false
  el.scrollIntoView({ block: 'nearest' })
}

form.addEventListener('change', (e) => {
  if (e.target.name === 'placement') syncEditorFields()
  if (e.target.name === 'node' && ui.editing) fillForm(ui.editing[e.target.value])
})

form.addEventListener('submit', async (e) => {
  e.preventDefault()
  const values = Object.fromEntries(ui.schema.fields.map((f) => [f.name, form.elements[f.name].value]))
  try {
    if (ui.editing) {
      const node = form.elements.node.value
      await api(`/records/${encodeURIComponent(ui.editing.key)}?node=${node}`, { method: 'PUT', body: values })
      toast(`Saved ${ui.editing.key} in ${NODE_LABEL[node]}`)
      ui.flashKey = ui.editing.key
    } else {
      const body = { ...values, key: form.elements.key.value.trim(), placement: form.elements.placement.value, writeTo: form.elements.node.value }
      await api('/records', { method: 'POST', body })
      toast(`Created ${body.key}`)
      ui.flashKey = body.key
    }
    $('#editor').close()
    await refresh()
  } catch (err) {
    showFormError(err)
  }
})

$('#btn-delete').addEventListener('click', async () => {
  const { key, location } = ui.editing
  const node = form.elements.node.value
  const scope = location === 'both' ? `both databases (deleted in ${NODE_LABEL[node]}, then replicated)` : NODE_LABEL[node]
  if (!confirm(`Delete ${key} from ${scope}?`)) return
  try {
    await api(`/records/${encodeURIComponent(key)}?node=${node}`, { method: 'DELETE' })
    toast(`Deleted ${key}`)
    $('#editor').close()
    await refresh()
  } catch (err) {
    showFormError(err)
  }
})

$('#btn-cancel').addEventListener('click', () => $('#editor').close())
$('#btn-new').addEventListener('click', () => openEditor(null))

$('#rows').addEventListener('click', async (e) => {
  const btn = e.target.closest('button[data-act]')
  if (!btn) return
  const key = btn.closest('tr').dataset.key
  try {
    if (btn.dataset.act === 'edit') {
      openEditor(await loadFull(key))
    } else {
      const item = ui.result.items.find((r) => r.key === key)
      await api(`/records/${encodeURIComponent(key)}/replicate?from=${item.location}`, { method: 'POST' })
      toast(`${key} will now be kept in both databases`)
      ui.flashKey = key
      await refresh()
    }
  } catch (err) {
    toast(err.message, true)
  }
})

/* ---------- search + replication controls ---------- */

const setTab = (containerSel, attr, value) => {
  for (const b of document.querySelectorAll(`${containerSel} button`)) b.classList.toggle('on', b.dataset[attr] === value)
}

$('#scope-tabs').addEventListener('click', (e) => {
  const b = e.target.closest('button')
  if (!b) return
  ui.scope = b.dataset.scope
  setTab('#scope-tabs', 'scope', ui.scope)
  searchFromStart()
})

let searchTimer
$('#q').addEventListener('input', (e) => {
  clearTimeout(searchTimer)
  searchTimer = setTimeout(() => {
    ui.q = e.target.value.trim()
    searchFromStart()
  }, 250)
})

$('#filters').addEventListener('change', (e) => {
  const name = e.target.dataset.filter
  if (!name) return
  if (e.target.value) ui.filters[name] = e.target.value
  else delete ui.filters[name]
  searchFromStart()
})

$('#btn-prev').addEventListener('click', () => {
  ui.page = Math.max(ui.page - 1, 1)
  loadResults()
})
$('#btn-next').addEventListener('click', () => {
  ui.page++
  loadResults()
})

$('#log-tabs').addEventListener('click', (e) => {
  const b = e.target.closest('button')
  if (!b) return
  ui.logTab = b.dataset.log
  setTab('#log-tabs', 'log', ui.logTab)
  refresh()
})

const action = (fn) => async () => {
  try {
    await fn()
    await refresh()
  } catch (err) {
    toast(err.message, true)
  }
}

$('#link-seg').addEventListener('click', (e) => {
  const b = e.target.closest('button')
  if (!b) return
  const up = b.dataset.link === 'true'
  action(async () => {
    await api('/replication/link', { method: 'POST', body: { up } })
    toast(up ? 'Link restored: queued changes replicated' : 'Link cut: databases are now partitioned')
  })()
})

$('#mode-seg').addEventListener('click', (e) => {
  const b = e.target.closest('button')
  if (!b) return
  action(() => api('/replication/mode', { method: 'POST', body: { mode: b.dataset.mode } }))()
})

$('#btn-run').addEventListener('click', action(async () => {
  const r = await api('/replication/run', { method: 'POST' })
  toast(r.skipped ? 'Link is down: nothing can be shipped' : `Shipped ${r.shipped} queued change${r.shipped === 1 ? '' : 's'}`, r.skipped)
}))

$('#btn-check').addEventListener('click', action(async () => {
  const r = await api('/replication/check')
  const el = $('#check-result')
  el.hidden = false
  const shown = r.mismatches.slice(0, 20)
  el.innerHTML = r.mismatches.length
    ? `<b class="badge warn">${r.mismatches.length} of ${fmtNum(r.checked)} replicated transactions differ</b><ul>${shown
        .map((m) => `<li><span class="key">${esc(m.key)}</span>: ${esc(m.problem)}</li>`)
        .join('')}</ul>${r.mismatches.length > shown.length ? `<p class="muted">…and ${r.mismatches.length - shown.length} more</p>` : ''}`
    : `<span class="badge ok">✓ All ${fmtNum(r.checked)} replicated transactions are identical in SQLite and MongoDB</span>`
}))

$('#btn-repair').addEventListener('click', action(async () => {
  const r = await api('/replication/repair', { method: 'POST' })
  toast(r.skipped ? 'Link is down: reconnect before repairing' : `Repaired ${r.repaired} transaction${r.repaired === 1 ? '' : 's'}`, r.skipped)
  $('#check-result').hidden = true
}))

$('#btn-reset').addEventListener('click', action(async () => {
  if (!confirm('Reload the CSV into both databases? All edits will be lost.')) return
  const r = await api('/reset', { method: 'POST' })
  toast(`Loaded ${fmtNum(r.total)} transactions: ${fmtNum(r.placements.sql)} SQL, ${fmtNum(r.placements.nosql)} NoSQL, ${fmtNum(r.placements.both)} both`)
  $('#check-result').hidden = true
  ui.facets = await api('/facets')
  renderFilters()
}))

const init = async () => {
  ;[ui.schema, ui.facets] = await Promise.all([api('/schema'), api('/facets')])
  buildEditorFields()
  renderFilters()
  setTab('#scope-tabs', 'scope', ui.scope)
  setTab('#log-tabs', 'log', ui.logTab)
  await refresh()
  setInterval(() => refresh().catch(() => {}), 2000)
}

init().catch((err) => toast(err.message, true))
