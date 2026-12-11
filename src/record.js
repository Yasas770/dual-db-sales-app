import { FIELDS, isNumeric } from './schema.js'

// Last-writer-wins ordering. The per-record version counter catches the common
// case; the timestamp and then the node name break ties when both nodes edited
// the same version while the replication link was down.
export const isNewer = (a, b) => {
  if (a.version !== b.version) return a.version > b.version
  if (a.updatedAt !== b.updatedAt) return a.updatedAt > b.updatedAt
  return a.origin > b.origin
}

export const sameContent = (a, b) => a.deleted === b.deleted && FIELDS.every((f) => a[f.name] === b[f.name])

// Numbers arrive as text from the CSV ("28.0") and the HTML form; empty means unknown.
const coerce = (field, value) => {
  if (isNumeric(field)) {
    if (value === null || value === undefined || String(value).trim() === '') return null
    return Number(value)
  }
  return String(value ?? '').trim()
}

export const pickEditable = (input) => Object.fromEntries(FIELDS.map((f) => [f.name, coerce(f, input[f.name])]))

const DATE = /^\d{4}-\d{2}-\d{2}$/
const TIME = /^\d{2}:\d{2}(:\d{2})?$/

export const validateRecord = (rec, { requireKey }) => {
  const errors = []
  if (requireKey && !/^[A-Za-z0-9_-]{1,32}$/.test(rec.key ?? '')) {
    errors.push('Transaction ID must be 1–32 letters, digits, "-" or "_".')
  }
  for (const f of FIELDS) {
    const v = rec[f.name]
    if (v === null || v === '') {
      if (f.required) errors.push(`${f.label} is required.`)
      continue
    }
    if (f.type === 'int' && !Number.isInteger(v)) errors.push(`${f.label} must be a whole number.`)
    if (f.type === 'real' && !Number.isFinite(v)) errors.push(`${f.label} must be a number.`)
    if (f.type === 'date' && !DATE.test(v)) errors.push(`${f.label} must be a date like 2024-06-03.`)
    if (f.type === 'time' && !TIME.test(v)) errors.push(`${f.label} must be a time like 17:06:29.`)
    if (f.type === 'text' && v.length > 200) errors.push(`${f.label} is too long (max 200).`)
    if (f.options && !f.options.includes(v)) errors.push(`${f.label} must be ${f.options.join(' or ')}.`)
  }
  if (Number.isInteger(rec.customerRating) && (rec.customerRating < 1 || rec.customerRating > 5)) {
    errors.push('Customer rating must be between 1 and 5.')
  }
  return errors
}
