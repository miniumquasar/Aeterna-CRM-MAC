import { createHash } from 'node:crypto'
import { copyFileSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import Database from 'better-sqlite3-multiple-ciphers'
import { openCopy, opensWithKey } from '@main/backup/database-copy'
import { applyConnectionPragmas, closeDb, DatabaseOpenError, openDatabase, openMemoryDatabase, optimizeAfterMigrations, reopenDatabase, setDb, type Db } from '@main/db/connection'
import { searchWords, wordsMatchSql } from '@main/db/sql'
import { matches, words } from '@main/records/work/common'

const KEY = '1f'.repeat(32)
const OTHER = '2e'.repeat(32)
const dirs: string[] = []
function tempDir(): string {
  const d = mkdtempSync(join(tmpdir(), 'aeterna-db-'))
  dirs.push(d)
  return d
}
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
})

const digest = (file: string): string => createHash('sha256').update(readFileSync(file)).digest('hex')

function makeDatabase(file: string, key: string): void {
  const opened = openDatabase({ file, key })
  opened.db.exec('CREATE TABLE t (x INTEGER); INSERT INTO t VALUES (42);')
  opened.db.pragma('wal_checkpoint(TRUNCATE)')
  opened.db.close()
}

describe('opening the practice database', () => {
  it('creates an encrypted database with the connection settings', () => {
    const file = join(tempDir(), 'aeterna.db')
    const opened = openDatabase({ file, key: KEY })
    expect(opened.created).toBe(true)
    expect(opened.db.pragma('journal_mode', { simple: true })).toBe('wal')
    expect(opened.db.pragma('foreign_keys', { simple: true })).toBe(1)
    expect(opened.db.pragma('busy_timeout', { simple: true })).toBe(5000)
    opened.db.exec('CREATE TABLE t (x)')
    opened.db.close()
    // Without the key the file is unreadable: it isn't a plain SQLite file.
    expect(readFileSync(file).subarray(0, 16).toString('latin1')).not.toBe('SQLite format 3\u0000')
    const reopened = openDatabase({ file, key: KEY })
    expect(reopened.created).toBe(false)
    reopened.db.close()
  })

  it('leaves a database with the wrong key byte-for-byte untouched, with no side files', () => {
    const dir = tempDir()
    const file = join(dir, 'aeterna.db')
    makeDatabase(file, KEY)
    const before = digest(file)
    const filesBefore = readdirSync(dir).sort()
    expect(() => openDatabase({ file, key: OTHER })).toThrow(DatabaseOpenError)
    expect(() => openDatabase({ file, key: OTHER })).toThrow(/has not been changed/)
    expect(digest(file)).toBe(before)
    expect(readdirSync(dir).sort()).toEqual(filesBefore)
    // …and it still opens with the right key.
    const ok = openDatabase({ file, key: KEY })
    expect(ok.db.prepare('SELECT x FROM t').get()).toEqual({ x: 42 })
    ok.db.close()
  })

  it('never replaces a file that isn’t a database', () => {
    const dir = tempDir()
    const file = join(dir, 'aeterna.db')
    writeFileSync(file, 'this is not a database, but it is someone’s file')
    const before = digest(file)
    expect(() => openDatabase({ file, key: KEY })).toThrow(DatabaseOpenError)
    expect(digest(file)).toBe(before)
    expect(readdirSync(dir)).toEqual(['aeterna.db'])
  })

  it('sets a damaged database aside with its side files and starts a new one', () => {
    const dir = tempDir()
    const file = join(dir, 'aeterna.db')
    makeDatabase(file, KEY)
    writeFileSync(`${file}-wal`, '')
    const opened = openDatabase({ file, key: KEY, quickCheck: () => '*** in database main *** Page 3: btree damaged', now: () => new Date('2026-10-20T10:00:00Z') })
    expect(opened.setAsideAt).toBe(`${file}.damaged-2026-10-20T10-00-00-000Z`)
    expect(existsSync(opened.setAsideAt as string)).toBe(true)
    expect(existsSync(`${opened.setAsideAt}-wal`)).toBe(true)
    expect(opened.notices[0]).toMatch(/set aside/)
    expect(opened.created).toBe(true)
    expect(opened.db.prepare("SELECT count(*) AS n FROM sqlite_master WHERE name = 't'").get()).toEqual({ n: 0 })
    opened.db.close()
    // The set-aside copy still holds the data, under the same key.
    const old = new Database(opened.setAsideAt as string, { readonly: true })
    old.pragma("cipher = 'sqlcipher'")
    old.pragma('legacy = 4')
    old.pragma(`key = "x'${KEY}'"`)
    expect(old.prepare('SELECT x FROM t').get()).toEqual({ x: 42 })
    old.close()
  })

  it('opens a database left mid-write by a crash, keeping what the WAL holds', () => {
    const dir = tempDir()
    const live = join(dir, 'live.db')
    const opened = openDatabase({ file: live, key: KEY })
    opened.db.pragma('wal_autocheckpoint = 0')
    opened.db.exec('CREATE TABLE t (x INTEGER)')
    const insert = opened.db.prepare('INSERT INTO t VALUES (?)')
    for (let i = 0; i < 50; i++) insert.run(i)
    // Copy the files while the connection is still open, as a crash would leave them.
    const crashed = join(dir, 'aeterna.db')
    copyFileSync(live, crashed)
    copyFileSync(`${live}-wal`, `${crashed}-wal`)
    if (existsSync(`${live}-shm`)) copyFileSync(`${live}-shm`, `${crashed}-shm`)
    opened.db.close()
    const reopened = openDatabase({ file: crashed, key: KEY })
    expect(reopened.setAsideAt).toBeNull()
    expect(reopened.db.prepare('SELECT count(*) AS n FROM t').get()).toEqual({ n: 50 })
    reopened.db.close()
  })

  it('leaves a healthy database where it is when the check can’t run because the file is busy', () => {
    const dir = tempDir()
    const file = join(dir, 'aeterna.db')
    makeDatabase(file, KEY)
    const before = digest(file)
    const busy = (): string => {
      throw Object.assign(new Error('database is locked'), { code: 'SQLITE_BUSY' })
    }
    expect(() => openDatabase({ file, key: KEY, quickCheck: busy })).toThrow(/couldn’t be checked just now[\s\S]*has not been changed/)
    expect(digest(file)).toBe(before)
    expect(readdirSync(dir).filter((f) => f.includes('damaged'))).toEqual([])
  })

  it('sets a database aside when the check itself stops on damage', () => {
    const dir = tempDir()
    const file = join(dir, 'aeterna.db')
    makeDatabase(file, KEY)
    const corrupt = (): string => {
      throw Object.assign(new Error('database disk image is malformed'), { code: 'SQLITE_CORRUPT' })
    }
    const opened = openDatabase({ file, key: KEY, quickCheck: corrupt })
    expect(opened.setAsideAt).toMatch(/\.damaged-/)
    opened.db.close()
  })

  it('never starts a new database beside a -wal file whose database is missing', () => {
    const dir = tempDir()
    const file = join(dir, 'aeterna.db')
    writeFileSync(`${file}-wal`, 'frames from a database that has gone')
    expect(() => openDatabase({ file, key: KEY })).toThrow(/without the database itself[\s\S]*Nothing has been changed/)
    expect(readdirSync(dir)).toEqual(['aeterna.db-wal'])
  })

  it('never overwrites an earlier set-aside copy', () => {
    const dir = tempDir()
    const file = join(dir, 'aeterna.db')
    const now = (): Date => new Date('2026-10-20T10:00:00Z')
    const damaged = (): string => 'row 1 missing from index'
    makeDatabase(file, KEY)
    const first = openDatabase({ file, key: KEY, quickCheck: damaged, now })
    first.db.exec('CREATE TABLE second (x)')
    first.db.close()
    const second = openDatabase({ file, key: KEY, quickCheck: damaged, now })
    expect(second.setAsideAt).not.toBe(first.setAsideAt)
    expect(existsSync(first.setAsideAt as string)).toBe(true)
    expect(existsSync(second.setAsideAt as string)).toBe(true)
    second.db.close()
  })
})


describe('SQLite’s temporary storage on every connection to the encrypted database (OD-141)', () => {
  /** SQLite's temp_store: 0 the build's default (SQLITE_TEMP_STORE), 1 files, 2 memory. */
  const tempStore = (db: Db): unknown => db.pragma('temp_store', { simple: true })

  it('is MEMORY on the probe and the connection start-up opens, on a new database and an existing one', () => {
    const file = join(tempDir(), 'aeterna.db')
    const created = openDatabase({ file, key: KEY })
    expect(tempStore(created.db)).toBe(2)
    created.db.exec('CREATE TABLE t (x INTEGER); INSERT INTO t VALUES (42);')
    created.db.close()

    const probed: unknown[] = []
    const reopened = openDatabase({ file, key: KEY, journal: 'delete', quickCheck: (probe) => (probed.push(tempStore(probe)), 'ok') })
    expect(probed).toEqual([2])
    expect(tempStore(reopened.db)).toBe(2)
    reopened.db.close()
  })

  it('is MEMORY on the database opened again after the last sign-out, and on the copies backups and restores open', () => {
    const file = join(tempDir(), 'aeterna.db')
    makeDatabase(file, KEY)
    const again = reopenDatabase({ file, key: KEY })
    expect(tempStore(again)).toBe(2)
    again.close()
    for (const readonly of [true, false]) {
      const copy = openCopy(file, KEY, { readonly })
      expect(tempStore(copy)).toBe(2)
      copy.close()
    }
    expect(opensWithKey(file, KEY)).toBe(true)
  })

  it('would otherwise be the build’s default, which is not memory', () => {
    const file = join(tempDir(), 'aeterna.db')
    makeDatabase(file, KEY)
    const raw = new Database(file, { readonly: true })
    try {
      expect(tempStore(raw)).toBe(0)
      const built = (raw.pragma('compile_options') as Array<{ compile_options: string }>).map((r) => r.compile_options)
      expect(built.filter((o) => o.startsWith('TEMP_STORE='))).toEqual(['TEMP_STORE=1'])
    } finally {
      raw.close()
    }
  })

  it('leaves the tests’ unencrypted in-memory database as it was', () => {
    const db = openMemoryDatabase()
    expect(tempStore(db)).toBe(0)
    db.close()
  })
})

describe('the lists’ word search in SQL', () => {
  const dbs: Db[] = []
  function memory(): Db {
    const db = openMemoryDatabase()
    dbs.push(db)
    return db
  }
  afterEach(() => {
    for (const db of dbs.splice(0)) db.close()
  })

  const sqlWords = (db: Db, ...values: unknown[]): unknown =>
    (db.prepare(`SELECT aeterna_words(${values.map(() => '?').join(', ')}) AS w`).get(...values) as { w: unknown }).w

  // Text as clients, references and notes hold it, with what the lists make of it.
  const CASES: Array<[string, string]> = [
    ['Smith & Sons (No. 2) Ltd', 'smith sons no 2 ltd'],
    ['Éloïse Ångström-Müller', 'éloïse ångström müller'],
    // İ lowers to i and a combining dot, which isn't a letter, so the word splits: in both, as today.
    ['ŞAHİN Çelik', 'şahi n çelik'],
    ['O’Brien', 'o brien'],
    ['ΟΔΟΣ Λτδ', 'οδος λτδ'],
    ['株式会社テスト', '株式会社テスト'],
    ['ＡＢＣ１２３', 'ａｂｃ１２３'],
    ['£1,234.50 VAT/2026-27', '1 234 50 vat 2026 27'],
    ['🙂 Bakery', 'bakery'],
    ['  tab\tand\nnew line  ', 'tab and new line'],
    ['—…!?', ''],
    ['', '']
  ]

  it('gives aeterna_words() exactly what words() gives, accents and punctuation included', () => {
    const db = memory()
    for (const [text, expected] of CASES) {
      expect(words(text)).toBe(expected)
      expect(searchWords(text)).toBe(words(text))
      expect(sqlWords(db, text)).toBe(words(text))
    }
  })

  it('reads NULL as empty text, joins several values with spaces and writes numbers as JavaScript does', () => {
    const db = memory()
    expect(sqlWords(db, null)).toBe(words(''))
    expect(sqlWords(db, 'Smith', null, 'AB-12')).toBe(words(['Smith', '', 'AB-12'].join(' ')))
    expect(sqlWords(db, 42, 1.5)).toBe(words('42 1.5'))
    expect(db.prepare('SELECT aeterna_words() AS w').get()).toEqual({ w: '' })
  })

  it('is on an opened practice database, not only the tests’ in-memory one', () => {
    const opened = openDatabase({ file: join(tempDir(), 'aeterna.db'), key: KEY })
    expect(sqlWords(opened.db, 'Smith & Sons')).toBe('smith sons')
    opened.db.close()
  })

  it('can’t be built into the schema, so a copy opened without it still reads', () => {
    const db = memory()
    db.exec('CREATE TABLE t (x TEXT)')
    expect(() => db.exec('CREATE INDEX t_words ON t (aeterna_words(x))')).toThrow(/unsafe use of aeterna_words/)
    expect(() => db.exec('CREATE TABLE g (x TEXT, w TEXT GENERATED ALWAYS AS (aeterna_words(x)))')).toThrow(/unsafe use of aeterna_words/)
  })

  it('builds one instr(aeterna_words(…), ?) > 0 per query word, joined with AND, the words as parameters', () => {
    expect(wordsMatchSql('c.name', 'smi 2')).toEqual({ sql: '(instr(aeterna_words(c.name), ?) > 0 AND instr(aeterna_words(c.name), ?) > 0)', params: ['smi', '2'] })
    expect(wordsMatchSql(['c.name', 'c.trading_name', 'c.code'], 'Smith')).toEqual({ sql: '(instr(aeterna_words(c.name, c.trading_name, c.code), ?) > 0)', params: ['smith'] })
    // Typed text is put in search form first, as searchOf() does for the lists.
    expect(wordsMatchSql('x', '  SMITH,  & Sons ')).toEqual(wordsMatchSql('x', searchWords('  SMITH,  & Sons ')))
    expect(wordsMatchSql('x', '')).toEqual({ sql: '1', params: [] })
    expect(wordsMatchSql('x', '…!?')).toEqual({ sql: '1', params: [] })
    expect(() => wordsMatchSql([], 'smith')).toThrow(/at least one SQL expression/)
  })

  it('finds in SQL exactly the rows matches() finds in JavaScript', () => {
    const db = memory()
    db.exec('CREATE TABLE r (id INTEGER PRIMARY KEY, name TEXT, trading TEXT, code TEXT)')
    const rows: Array<[number, string, string | null, string | null]> = [
      [1, 'Smith & Sons (No. 2) Ltd', 'Smiths Bakery', 'SMI001'],
      [2, 'Éloïse Ångström-Müller', null, 'ANG002'],
      [3, 'O’Brien 100% Ltd', 'OB_Trading', null],
      [4, 'Jones', null, null],
      [5, '—', null, '2'],
      [6, 'Ali Şahin', 'Şahin İnşaat', 'SAH-006']
    ]
    const insert = db.prepare('INSERT INTO r VALUES (?, ?, ?, ?)')
    for (const row of rows) insert.run(...row)
    const found = (typed: string): number[] => {
      const { sql, params } = wordsMatchSql(['name', 'trading', 'code'], typed)
      return (db.prepare(`SELECT id FROM r WHERE ${sql} ORDER BY id`).all(...params) as Array<{ id: number }>).map((r) => r.id)
    }
    expect([found('smi'), found('2 smith'), found("O'Brien"), found('100%'), found('nobody'), found('')]).toEqual([[1], [1], [3], [3], [], [1, 2, 3, 4, 5, 6]])
    const queries = ['', 'smi', 'SMITH sons', '2 smith', 'no 2', 'éloïse', 'eloise', 'ångström müller', 'o brien', "O'Brien", '100%', '%', '_', 'ob trading', 'bakery smi001', 'şahin', 'inşaat', 'nobody', "'); DROP TABLE r; --"]
    for (const typed of queries) {
      const query = searchWords(typed)
      const inSql = found(typed)
      const inJs = rows.filter(([, name, trading, code]) => matches([name, trading ?? '', code ?? ''].join(' '), query)).map(([id]) => id)
      expect(inSql, `search ${JSON.stringify(typed)}`).toEqual(inJs)
    }
    expect(db.prepare('SELECT count(*) AS n FROM r').get()).toEqual({ n: rows.length })
  })
})

describe('a Mac’s database settings: saves that reach the SSD, and fresh statistics (P9.75l)', () => {
  /** A database that writes down every PRAGMA run on it, in order, and runs it. */
  function recorded(db: Db = new Database(':memory:')): { db: Db; ran: string[] } {
    const ran: string[] = []
    const watching = new Proxy(db, {
      get(target, prop) {
        if (prop === 'pragma')
          return (sql: string, options?: Database.PragmaOptions) => {
            ran.push(sql)
            return target.pragma(sql, options)
          }
        const value = Reflect.get(target, prop) as unknown
        return typeof value === 'function' ? (value as (...a: unknown[]) => unknown).bind(target) : value
      }
    })
    return { db: watching, ran }
  }
  /** The settings every connection had before this task (P6.2e's list), for a local folder, a network folder and the tests' in-memory database. */
  const BASE = {
    local: ['busy_timeout = 5000', 'journal_mode = WAL', 'foreign_keys = ON', 'synchronous = NORMAL'],
    network: ['busy_timeout = 5000', 'journal_mode = DELETE', 'foreign_keys = ON', 'synchronous = FULL'],
    memory: ['busy_timeout = 5000', 'foreign_keys = ON', 'synchronous = NORMAL']
  }
  afterEach(() => setDb(null))

  it('on Windows and Linux runs exactly the statements it ran before: no fullfsync and no optimize, at opening, after migrations or at close', () => {
    for (const platform of ['win32', 'linux'] as const) {
      const local = recorded()
      applyConnectionPragmas(local.db, { journal: 'wal', platform })
      expect(local.ran).toEqual(BASE.local)
      const network = recorded()
      applyConnectionPragmas(network.db, { journal: 'delete', platform })
      expect(network.ran).toEqual(BASE.network)
      const memory = recorded()
      applyConnectionPragmas(memory.db, { wal: false, platform })
      expect(memory.ran).toEqual(BASE.memory)
      optimizeAfterMigrations(local.db, platform)
      setDb(local.db)
      closeDb(platform)
      expect(local.ran).toEqual(BASE.local)
      expect(local.db.open).toBe(false)
      expect([...local.ran, ...network.ran, ...memory.ran].filter((sql) => /fullfsync|optimize/.test(sql))).toEqual([])
    }
  })

  it('on a Mac asks for a full sync at each checkpoint, and at every sync in a network folder', () => {
    const local = recorded()
    applyConnectionPragmas(local.db, { journal: 'wal', platform: 'darwin' })
    expect(local.ran).toEqual([...BASE.local, 'checkpoint_fullfsync = ON'])
    const network = recorded()
    applyConnectionPragmas(network.db, { journal: 'delete', platform: 'darwin' })
    expect(network.ran).toEqual([...BASE.network, 'checkpoint_fullfsync = ON', 'fullfsync = ON'])
    // SQLite keeps each setting: it is the connection's, whatever the computer.
    expect(local.db.pragma('checkpoint_fullfsync', { simple: true })).toBe(1)
    expect(local.db.pragma('fullfsync', { simple: true })).toBe(0)
    expect(network.db.pragma('fullfsync', { simple: true })).toBe(1)
    const windows = recorded()
    applyConnectionPragmas(windows.db, { journal: 'wal', platform: 'win32' })
    expect(windows.db.pragma('checkpoint_fullfsync', { simple: true })).toBe(0)
  })

  it('on a Mac refreshes the statistics once the database is migrated, and again before it closes', () => {
    const { db, ran } = recorded()
    db.exec('CREATE TABLE t (x INTEGER PRIMARY KEY, y TEXT); CREATE INDEX t_y ON t (y)')
    const add = db.prepare('INSERT INTO t (y) VALUES (?)')
    for (let i = 0; i < 400; i++) add.run(`made-up ${i % 7}`)
    optimizeAfterMigrations(db, 'darwin')
    expect(ran).toEqual(['optimize = 0x10002'])
    // It looked at every table and analysed the one that had none: SQLite now holds statistics for the index.
    expect(db.prepare("SELECT count(*) AS n FROM sqlite_master WHERE name = 'sqlite_stat1'").get()).toEqual({ n: 1 })
    expect(db.prepare("SELECT idx FROM sqlite_stat1 WHERE tbl = 't' AND idx = 't_y'").all()).toEqual([{ idx: 't_y' }])
    setDb(db)
    closeDb('darwin')
    expect(ran).toEqual(['optimize = 0x10002', 'optimize'])
    expect(db.open).toBe(false)
  })

  it('never lets the statistics stop the app: a database that refuses them is left as it is, and still closes', () => {
    const real = new Database(':memory:')
    const ran: string[] = []
    const refusing = new Proxy(real, {
      get(target, prop) {
        if (prop === 'pragma')
          return (sql: string) => {
            ran.push(sql)
            throw new Error('database is locked')
          }
        const value = Reflect.get(target, prop) as unknown
        return typeof value === 'function' ? (value as (...a: unknown[]) => unknown).bind(target) : value
      }
    })
    expect(() => optimizeAfterMigrations(refusing, 'darwin')).not.toThrow()
    setDb(refusing)
    expect(() => closeDb('darwin')).not.toThrow()
    expect(ran).toEqual(['optimize = 0x10002', 'optimize'])
    expect(real.open).toBe(false)
  })

  it('is asked for by start-up straight after the migrations, on the database it opened', () => {
    const startup = readFileSync(join(__dirname, '../../src/main/index.ts'), 'utf8')
    expect(startup).toMatch(/\n {4}const result = migrate\(opened\.db, MIGRATIONS, log\(\)\.child\('migrate'\)\)\n {4}optimizeAfterMigrations\(opened\.db\)\n/)
  })

  it('reaches the database start-up opens and the one opened again after the last sign-out, on a Mac only', () => {
    const real = Object.getOwnPropertyDescriptor(process, 'platform') as PropertyDescriptor
    const file = join(tempDir(), 'aeterna.db')
    try {
      for (const [platform, set] of [['darwin', 1], ['win32', 0], ['linux', 0]] as const) {
        Object.defineProperty(process, 'platform', { ...real, value: platform })
        const opened = openDatabase({ file, key: KEY })
        expect(opened.db.pragma('checkpoint_fullfsync', { simple: true }), platform).toBe(set)
        opened.db.close()
        const again = reopenDatabase({ file, key: KEY })
        expect(again.pragma('checkpoint_fullfsync', { simple: true }), platform).toBe(set)
        expect(again.pragma('fullfsync', { simple: true }), platform).toBe(0)
        again.close()
        const network = reopenDatabase({ file, key: KEY, journal: 'delete' })
        expect(network.pragma('fullfsync', { simple: true }), platform).toBe(set)
        network.close()
      }
    } finally {
      Object.defineProperty(process, 'platform', real)
    }
  })
})
