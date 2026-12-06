// Dev helper for app updates (Node 22.18+ runs the TypeScript import directly).
//   node update-tools.mjs key <keys folder> <update.config.json>
//       creates the Ed25519 update key (refuses to replace one) and puts its public half into the app config
//   node update-tools.mjs sign <keys folder> <version> <apk url> <sha256> <notes file> <out file>
//       writes the signed manifest; signs with the same code the app verifies with
import { randomBytes } from 'node:crypto'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { ed25519 } from '@noble/curves/ed25519.js'
import { signManifest, versionCode } from '../src/update-check.ts'

const bytesToHex = (b) => Buffer.from(b).toString('hex')
const [cmd, ...a] = process.argv.slice(2)
if (cmd === 'key') {
  const [dir, configPath] = a
  const file = join(dir, 'update-key.json')
  if (existsSync(file)) {
    console.error(`The update key already exists: ${file}. Not replacing it.`)
    process.exit(1)
  }
  const secretKey = randomBytes(32)
  const publicKey = bytesToHex(ed25519.getPublicKey(secretKey))
  writeFileSync(file, JSON.stringify({ secretKey: bytesToHex(secretKey), publicKey }, null, 2) + '\n')
  const config = JSON.parse(readFileSync(configPath, 'utf8'))
  config.publicKey = publicKey
  writeFileSync(configPath, JSON.stringify(config, null, 2) + '\n')
  console.log(publicKey)
} else if (cmd === 'sign') {
  const [dir, version, url, sha256, notesFile, out] = a
  const { secretKey, publicKey } = JSON.parse(readFileSync(join(dir, 'update-key.json'), 'utf8'))
  const notes = readFileSync(notesFile, 'utf8').replace(/^﻿/, '').trim()
  const env = signManifest({ version, code: versionCode(version), url, sha256: sha256.toLowerCase(), notes, date: new Date().toISOString().slice(0, 10) }, secretKey)
  writeFileSync(out, env + '\n')
  console.log(`signed ${version} (${versionCode(version)}) with ${publicKey.slice(0, 12)}...`)
} else {
  console.error('usage: key <dir> <config> | sign <dir> <version> <url> <sha256> <notes file> <out>')
  process.exit(1)
}
