export const DATA_TYPES = ['Text', 'Integer', 'Decimal', 'Date', 'Time']

export const EDITABLE_FIELDS = ['description', 'dataType', 'exampleValue', 'businessMeaning']

// Last-writer-wins ordering. The per-record version counter catches the common
// case; the timestamp and then the node name break ties when both nodes edited
// the same version while the replication link was down.
export const isNewer = (a, b) => {
  if (a.version !== b.version) return a.version > b.version
  if (a.updatedAt !== b.updatedAt) return a.updatedAt > b.updatedAt
  return a.origin > b.origin
}

export const sameContent = (a, b) =>
  a.deleted === b.deleted && EDITABLE_FIELDS.every((f) => a[f] === b[f])

export const validateRecordInput = (input, { requireKey }) => {
  const errors = []
  if (requireKey && !/^[A-Za-z][A-Za-z0-9_]{0,63}$/.test(input.key ?? '')) {
    errors.push('Column name must start with a letter and contain only letters, digits and underscores (max 64).')
  }
  if (!input.description?.trim()) errors.push('Description is required.')
  if (!DATA_TYPES.includes(input.dataType)) errors.push(`Data type must be one of ${DATA_TYPES.join(', ')}.`)
  for (const f of EDITABLE_FIELDS) {
    if (input[f] !== undefined && typeof input[f] !== 'string') errors.push(`${f} must be text.`)
    if (typeof input[f] === 'string' && input[f].length > 500) errors.push(`${f} is too long (max 500).`)
  }
  return errors
}

export const pickEditable = (input) =>
  Object.fromEntries(EDITABLE_FIELDS.map((f) => [f, (input[f] ?? '').trim()]))
