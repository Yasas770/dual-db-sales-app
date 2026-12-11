import { readFileSync } from 'node:fs'
import { pickEditable } from './record.js'
import { FIELDS, KEY_FIELD } from './schema.js'

// Minimal RFC 4180 parser for quoted fields containing commas.
const parseLine = (line) => {
  const fields = []
  let current = ''
  let inQuotes = false
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]
    if (inQuotes) {
      if (ch === '"' && line[i + 1] === '"') {
        current += '"'
        i++
      } else if (ch === '"') {
        inQuotes = false
      } else {
        current += ch
      }
    } else if (ch === '"') {
      inQuotes = true
    } else if (ch === ',') {
      fields.push(current)
      current = ''
    } else {
      current += ch
    }
  }
  fields.push(current)
  return fields
}

export const readCsv = (path) => {
  const lines = readFileSync(path, 'utf8')
    .replace(/^﻿/, '')
    .split(/\r?\n/)
    .filter((l) => l.trim() !== '')
  const header = parseLine(lines[0])
  return lines.slice(1).map((line) => {
    const values = parseLine(line)
    return Object.fromEntries(header.map((h, i) => [h, values[i] ?? '']))
  })
}

export const csvRowToRecord = (row) => ({
  key: row[KEY_FIELD.csv].trim(),
  ...pickEditable(Object.fromEntries(FIELDS.map((f) => [f.name, row[f.csv]]))),
})
