const $ = (sel) => document.querySelector(sel)
const NODE_LABEL = { sql: 'SQLite', nosql: 'MongoDB' }
const LOCATION_LABEL = { sql: 'SQL', nosql: 'NoSQL', both: 'Both' }
const FIELDS = ['description', 'dataType', 'exampleValue', 'businessMeaning']
const FIELD_LABEL = { description: 'Description', dataType: 'Type', exampleValue: 'Example', businessMeaning: 'Meaning' }

const ui = { scope: 'all', q: '', dataType: '', logTab: 'events', results: [], status: null, editing: null, flashKey: null }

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
  if (ui.scope !== 'all') return item[ui.scope]
  if (item.sql && item.nosql) return isNewer(item.sql, item.nosql) ? item.sql : item.nosql
  return item.sql ?? item.nosql
}

const fmtTime = (iso) => (iso ? new Date(iso).toLocaleTimeString() : '')

/* ---------- status cards ---------- */

const renderCards = () => {
  const s = ui.status
  if (!s) return
  const node = (n) => `
    <div class="card ${n}">
      <div class="label">${esc(s.nodes[n].label)}</div>
      <div class="big">${s.nodes[n].records}</div>
      <div class="detail">records · ${s.nodes[n].pending} change${s.nodes[n].pending === 1 ? '' : 's'} queued to replicate</div>
    </div>`
  $('#cards').innerHTML = `
    ${node('sql')}
    ${node('nosql')}
    <div class="card both">
      <div class="label">Distinct records</div>
      <div class="big">${s.total}</div>
      <div class="detail">
        <span class="badge sql">SQL only ${s.placement.sql}</span>
        <span class="badge nosql">NoSQL only ${s.placement.nosql}</span>
        <span class="badge both">Both ${s.placement.both}</span>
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

/* ---------- results ---------- */

const diffNote = (item) => {
  if (ui.scope !== 'all' || item.location !== 'both' || item.inSync) return ''
  const fields = FIELDS.filter((f) => item.sql[f] !== item.nosql[f])
  const parts = fields.map((f) => `${FIELD_LABEL[f]}: SQL “${esc(item.sql[f])}” vs NoSQL “${esc(item.nosql[f])}”`)
  return `<span class="diff">⚠ Replicas differ${parts.length ? ` — ${parts.join('; ')}` : ' (versions only)'}</span>`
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
  const rows = ui.results.map((item) => {
    const rec = shownCopy(item)
    const canReplicate = !rec.replicated && item.location !== 'both'
    return `
      <tr data-key="${esc(item.key)}" class="${ui.flashKey === item.key ? 'flash' : ''}">
        <td class="key">${esc(item.key)}</td>
        <td>${esc(rec.description)}${diffNote(item)}</td>
        <td>${esc(rec.dataType)}</td>
        <td>${esc(rec.exampleValue)}</td>
        <td>${esc(rec.businessMeaning)}</td>
        <td>${locationBadge(item, rec)}</td>
        <td>${versionCell(item)}</td>
        <td class="actions">
          <button class="link" data-act="edit">Edit</button>
          ${canReplicate ? `<button class="link" data-act="replicate" title="Copy to the other database and keep both in sync">Replicate</button>` : ''}
        </td>
      </tr>`
  })
  $('#rows').innerHTML = rows.join('') || `<tr><td colspan="8" class="empty">No records match this search.</td></tr>`
  const where = { all: 'across both databases', sql: 'in SQLite', nosql: 'in MongoDB' }[ui.scope]
  $('#result-count').textContent = `${ui.results.length} record${ui.results.length === 1 ? '' : 's'} ${where}`
  ui.flashKey = null
}

const loadResults = async () => {
  const params = new URLSearchParams({ scope: ui.scope, q: ui.q, dataType: ui.dataType })
  ui.results = await api(`/records?${params}`)
  renderRows()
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
    ? `<div class="table-wrap"><table><thead><tr><th>Seq</th><th>Record</th><th>Op</th><th>Version</th><th>Status</th><th>Result</th><th>Logged</th></tr></thead><tbody>${rows.join('')}</tbody></table></div>`
    : `<p class="empty">The ${NODE_LABEL[ui.logTab]} outbox is empty. Edit a replicated record to add an entry.</p>`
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

const fillForm = (rec) => {
  for (const f of ['key', ...FIELDS]) form.elements[f].value = rec?.[f] ?? ''
}

const renderCopies = (item) => {
  if (!item || item.location !== 'both') return ''
  const copy = (n) => `
    <div class="copy"><span class="badge ${n}">${NODE_LABEL[n]} · v${item[n].version}</span>
      <dl>${FIELDS.map((f) => `<dt>${FIELD_LABEL[f]}</dt><dd>${esc(item[n][f])}</dd>`).join('')}</dl></div>`
  return `<div class="copies">${copy('sql')}${copy('nosql')}</div>`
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
    form.elements.dataType.value = 'Text'
    form.elements.placement.value = 'both'
    form.elements.node.value = 'sql'
    $('#editor-title').textContent = 'New record'
  }
  $('#editor-copies').innerHTML = renderCopies(item)
  syncEditorFields()
  $('#editor').showModal()
}

const loadFull = async (key) => {
  const item = await api(`/records/${encodeURIComponent(key)}`)
  return { ...item, inSync: true }
}

const showFormError = (err) => {
  const el = $('#editor-error')
  el.textContent = err.details ? err.details.join(' ') : err.message
  el.hidden = false
}

form.addEventListener('change', (e) => {
  if (e.target.name === 'placement') syncEditorFields()
  if (e.target.name === 'node' && ui.editing) fillForm(ui.editing[e.target.value])
})

form.addEventListener('submit', async (e) => {
  e.preventDefault()
  const values = Object.fromEntries(FIELDS.map((f) => [f, form.elements[f].value]))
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
      const item = ui.results.find((r) => r.key === key)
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
  loadResults()
})

let searchTimer
$('#q').addEventListener('input', (e) => {
  clearTimeout(searchTimer)
  searchTimer = setTimeout(() => {
    ui.q = e.target.value.trim()
    loadResults()
  }, 200)
})
$('#dataType').addEventListener('change', (e) => {
  ui.dataType = e.target.value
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
  el.innerHTML = r.mismatches.length
    ? `<b class="badge warn">${r.mismatches.length} of ${r.checked} replicated records differ</b><ul>${r.mismatches
        .map((m) => `<li><span class="key">${esc(m.key)}</span>: ${esc(m.problem)}</li>`)
        .join('')}</ul>`
    : `<span class="badge ok">✓ All ${r.checked} replicated records are identical in SQLite and MongoDB</span>`
}))

$('#btn-repair').addEventListener('click', action(async () => {
  const r = await api('/replication/repair', { method: 'POST' })
  toast(r.skipped ? 'Link is down: reconnect before repairing' : `Repaired ${r.repaired} record${r.repaired === 1 ? '' : 's'}`, r.skipped)
  $('#check-result').hidden = true
}))

$('#btn-reset').addEventListener('click', action(async () => {
  if (!confirm('Reload the CSV into both databases? All edits will be lost.')) return
  const r = await api('/reset', { method: 'POST' })
  toast(`Loaded ${r.total} rows: ${r.placements.sql.length} SQL, ${r.placements.nosql.length} NoSQL, ${r.placements.both.length} both`)
  $('#check-result').hidden = true
}))

setTab('#scope-tabs', 'scope', ui.scope)
setTab('#log-tabs', 'log', ui.logTab)
refresh()
setInterval(() => refresh().catch(() => {}), 2000)
