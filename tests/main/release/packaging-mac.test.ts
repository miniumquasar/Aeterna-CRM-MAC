/**
 * The release domain on a Mac (split out of tests/main/release/packaging.test.ts
 * by topic, P9.77j, to bring that file back to its held length; the set-up
 * below is copied from it): the Mac set-up (one Apple-silicon disk image),
 * the Mac app's Info.plist (P9.72b), and the backup document icon and the
 * disk image's window (P9.72c). Configuration is read as text, as
 * electron-builder reads it; the pictures are checked by their headers.
 */
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
// @ts-expect-error — a plain .mjs script
import { BACKUP_ICON_FILE, BACKUP_ICON_SWITCH, ICNS_TYPES, runMode } from '../../../scripts/release/make-icons.mjs'

const ROOT = resolve(__dirname, '../../..')
const read = (f: string): string => readFileSync(join(ROOT, f), 'utf8')
const bytes = (f: string): Buffer => readFileSync(join(ROOT, f))
const yml = read('electron-builder.yml')

/** The lines of one top-level section of electron-builder.yml. */
const section = (name: string): string => new RegExp(`^${name}:\\n((?:[ #].*\\n|\\n)+)`, 'm').exec(yml)?.[1] ?? ''

const pngSize = (b: Buffer): [number, number] => [b.readUInt32BE(16), b.readUInt32BE(20)]

describe('the Mac set-up (one Apple-silicon disk image)', () => {
  const mac = section('mac')
  it('makes one disk image, for Apple silicon', () => {
    expect(mac).toMatch(/^\s+- target: dmg\n\s+arch:\n\s+- arm64\n(?!\s+- )/m)
  })

  it('uses the hardened runtime with the entitlements file, the Mac icon, and notarisation from the environment', () => {
    expect(mac).toMatch(/^\s+hardenedRuntime: true$/m)
    expect(mac).toMatch(/^\s+entitlements: build\/entitlements\.mac\.plist$/m)
    expect(mac).toMatch(/^\s+entitlementsInherit: build\/entitlements\.mac\.plist$/m)
    expect(mac).toMatch(/^\s+icon: build\/icon\.icns$/m)
    expect(mac).toMatch(/^\s+notarize: true$/m)
    expect(yml).not.toMatch(/appleId|appleIdPassword|teamId/)
  })

  it('asks for JIT only', () => {
    const keys = [...read('build/entitlements.mac.plist').matchAll(/<key>([^<]+)<\/key>/g)].map((m) => m[1])
    expect(keys).toEqual(['com.apple.security.cs.allow-jit'])
  })

  it('without an Apple Developer ID, signs ad hoc (Apple silicon runs nothing unsigned) with no hardened runtime', () => {
    const overlay = read('build/mac-unsigned.yml')
    expect(overlay).toMatch(/^extends: electron-builder\.yml$/m)
    expect(overlay).toMatch(/^mac:\n\s+identity: '-'\n\s+hardenedRuntime: false\n?$/m)
    expect(overlay.split('\n').filter((l) => /^\S/.test(l) && !l.startsWith('#'))).toEqual(['extends: electron-builder.yml', 'mac:'])
  })
})

describe('the Mac app’s Info.plist: folder reasons, British English, the link name and the backup file type (P9.72b)', () => {
  const mac = section('mac')
  /** The lines of one key's block inside the mac section (two-space indent), up to the next key at that indent. */
  const macKey = (name: string): string => new RegExp(`^  ${name}:\\n((?:    .*\\n|      .*\\n)+)`, 'm').exec(mac)?.[1] ?? ''

  it('gives each folder question macOS asks one plain sentence, and makes British English the app’s own language (M-030, M-153)', () => {
    const info = macKey('extendInfo')
    expect(info).toMatch(/^ {4}CFBundleDevelopmentRegion: en_GB$/m)
    for (const key of [
      'NSDocumentsFolderUsageDescription',
      'NSDesktopFolderUsageDescription',
      'NSDownloadsFolderUsageDescription',
      'NSNetworkVolumesUsageDescription',
      'NSRemovableVolumesUsageDescription'
    ]) {
      const sentence = new RegExp(`^    ${key}: (.+)$`, 'm').exec(info)?.[1] ?? ''
      expect(sentence, key).toMatch(/^AETERNA CRM [^.]+\.$/)
      expect(sentence, key).not.toMatch(/: |#/)
    }
    expect(info.split('\n').filter((l) => l.trim() !== '')).toHaveLength(6)
  })

  it('names the aeterna-crm link scheme, separate from the page’s own aeterna://app/ (M-109)', () => {
    expect(macKey('protocols')).toBe('    - name: AETERNA CRM link\n      schemes:\n        - aeterna-crm\n')
    expect(yml.match(/- aeterna-crm$/gm)).toHaveLength(1)
  })

  it('registers .aeterna backups as the app’s own file type, opened as a viewer (M-112)', () => {
    expect(macKey('fileAssociations')).toMatch(/^ {4}- ext: aeterna\n {6}name: AETERNA CRM backup\n {6}role: Viewer\n/)
  })

  it('gives the backup file type its own document icon, committed in build/ before the configuration names it (P9.72ca, M-104)', () => {
    // electron-builder finds a named icon in build/ and refuses the build when it is missing.
    expect(macKey('fileAssociations')).toMatch(/^ {6}icon: backup\.icns$/m)
    expect(yml.match(/backup\.icns/g)).toHaveLength(1)
    expect(existsSync(join(ROOT, 'build/backup.icns'))).toBe(true)
    const icns = bytes('build/backup.icns')
    expect(icns.subarray(0, 4).toString()).toBe('icns')
    expect(icns.readUInt32BE(4)).toBe(icns.length)
    const kinds: Array<[string, number]> = []
    for (let at = 8; at < icns.length; at += icns.readUInt32BE(at + 4)) kinds.push([icns.subarray(at, at + 4).toString(), pngSize(icns.subarray(at + 8))[0]])
    expect(kinds).toEqual(ICNS_TYPES)
    expect(icns.equals(bytes('build/icon.icns'))).toBe(false)
  })

  it('keeps all of it under mac alone: no other section, and build/mac-unsigned.yml names none of its own, since electron-builder joins arrays across extends', () => {
    for (const key of ['extendInfo', 'protocols', 'fileAssociations', 'CFBundleDevelopmentRegion', 'UsageDescription']) {
      expect(yml.replace(mac, '').includes(key), key).toBe(false)
      expect(read('build/mac-unsigned.yml').includes(key), key).toBe(false)
    }
  })

  it('leaves the win and nsis sections exactly as they were at the base, 3fe6939 (Windows unchanged)', () => {
    const sha = (text: string): string => createHash('sha256').update(text).digest('hex')
    expect(sha(section('win'))).toBe('4e64da8180fdd8711a2aa257fb26f8d5f88cbd8e2fa855ebbdc933f17b29cfe3')
    expect(sha(section('nsis'))).toBe('3ea880c55c0b38aaa991a5936b9f22a4504bd53ed6976e66afe267e2ea77518f')
  })
})

describe('the backup document icon and the disk image’s window (P9.72c)', () => {
  const sha = (f: string): string => createHash('sha256').update(bytes(f)).digest('hex')
  /** The Windows pictures as they were at the base, 3fe6939: the --backup-icon mode never touches them. */
  const WINDOWS_PICTURES: Record<string, string> = {
    'build/icon.ico': '577ae67d373aafecd3aee25b4f08c2cb7996cc507d18d12dd919a1843add9b6e',
    'build/installerSidebar.bmp': 'e19cadd3a4846684b78f95dc546c4c1b9673fd9f47302bbf678604e2cff1be40',
    'build/uninstallerSidebar.bmp': 'e19cadd3a4846684b78f95dc546c4c1b9673fd9f47302bbf678604e2cff1be40',
    'build/installerHeader.bmp': 'dc6e6c54838e8971da2aedfec859f4000ba94552df123f68833c4ebaf42e42a9'
  }

  it('keeps the Windows icon and installer pictures byte for byte as they were at the base (Windows unchanged)', () => {
    for (const [file, hash] of Object.entries(WINDOWS_PICTURES)) expect(sha(file), file).toBe(hash)
  })

  it('reads its mode from the arguments: everything into build/ as before, or --backup-icon into the folder given (build/ when none)', () => {
    const build = join(ROOT, 'build')
    expect(BACKUP_ICON_SWITCH).toBe('--backup-icon')
    expect(BACKUP_ICON_FILE).toBe('backup.icns')
    expect(runMode([], build)).toEqual({ mode: 'all', folder: build })
    expect(runMode(['--backup-icon'], build)).toEqual({ mode: 'backup-icon', folder: build })
    expect(runMode(['--backup-icon', '/tmp/somewhere'], build)).toEqual({ mode: 'backup-icon', folder: resolve('/tmp/somewhere') })
    expect(runMode(['--no-sandbox', 'make-icons.mjs', '--backup-icon', '--other'], build)).toEqual({ mode: 'backup-icon', folder: build })
  })

  it('--backup-icon draws backup.icns, every Apple size, into a scratch folder and writes nothing else', async () => {
    const folder = mkdtempSync(join(tmpdir(), 'aeterna-backup-icon-'))
    const listBuild = (): string[] => readdirSync(join(ROOT, 'build')).sort()
    const before = listBuild()
    const hashes = Object.fromEntries(before.filter((f) => /\.(ico|icns|png|bmp)$/.test(f)).map((f) => [f, sha(`build/${f}`)]))
    // From Node (ELECTRON_RUN_AS_NODE under the test runner's Electron), as `node scripts/release/make-icons.mjs --backup-icon <folder>`.
    const code = await new Promise<number | null>((done) => {
      const child = spawn(process.execPath, [join(ROOT, 'scripts/release/make-icons.mjs'), '--backup-icon', folder], {
        cwd: ROOT,
        env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
        stdio: 'ignore'
      })
      child.on('exit', (exit) => done(exit))
      child.on('error', () => done(-1))
    })
    expect(code).toBe(0)
    expect(readdirSync(folder)).toEqual(['backup.icns'])
    const icns = readFileSync(join(folder, 'backup.icns'))
    expect(icns.subarray(0, 4).toString()).toBe('icns')
    expect(icns.readUInt32BE(4)).toBe(icns.length)
    const kinds: Array<[string, number]> = []
    for (let at = 8; at < icns.length; at += icns.readUInt32BE(at + 4)) kinds.push([icns.subarray(at, at + 4).toString(), pngSize(icns.subarray(at + 8))[0]])
    expect(kinds).toEqual(ICNS_TYPES)
    // Not the app's own icon: a different picture.
    expect(icns.equals(bytes('build/icon.icns'))).toBe(false)
    // build/ is as it was: no new file, and every picture byte for byte the same.
    expect(listBuild()).toEqual(before)
    for (const [f, hash] of Object.entries(hashes)) expect(sha(`build/${f}`), f).toBe(hash)
    rmSync(folder, { recursive: true, force: true })
  }, 120_000)

  it('lays the disk image out tidily: a 540 × 380 window, 96 px icons, the app on the left and Applications on the right', () => {
    const dmg = section('dmg')
    expect(dmg).toMatch(/^ {2}window:\n {4}width: 540\n {4}height: 380$/m)
    expect(dmg).toMatch(/^ {2}iconSize: 96$/m)
    const contents = /^ {2}contents:\n((?: {4}.*\n?)+)/m.exec(dmg)?.[1] ?? ''
    const entries = contents.split(/^ {4}- /m).filter((e) => e.trim() !== '')
    expect(entries).toHaveLength(2)
    const [app, link] = entries
    expect(app).toMatch(/type: file/)
    expect(link).toMatch(/type: link/)
    expect(link).toMatch(/path: \/Applications/)
    const x = (entry: string): number => Number(/x: (\d+)/.exec(entry)?.[1])
    expect(x(app)).toBeLessThan(270)
    expect(x(link)).toBeGreaterThan(270)
  })
})
