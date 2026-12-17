import assert from 'node:assert/strict'
import { readFile, realpath, stat } from 'node:fs/promises'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'

const root = new URL('../', import.meta.url)
const members = [
  { id: 'dsh-vcs-panel', name: '@miorin/dsh-repo-atelier', dir: 'dsh-repo-atelier', enabled: true, config: { enabled: true } },
  { id: 'dsh-sideby-note', name: '@miorin/dsh-sideby-note', dir: 'dsh-sideby-note', enabled: true },
  { id: 'dsh-resonance', name: '@miorin/dsh-resonance', dir: 'dsh-resonance', enabled: false },
]

const read = (path: string) => readFile(new URL(path, root), 'utf8')

type PatchRow = {
  id: string
  name: string
  disabled?: boolean
  config?: Record<string, boolean | string>
}

function unquote(value: string): string {
  return value.trim().replace(/^['"]|['"]$/gu, '')
}

function parseScalar(value: string): boolean | string {
  const trimmed = value.trim()
  if (trimmed === 'true') return true
  if (trimmed === 'false') return false
  return unquote(trimmed)
}

function parseInsertRows(patch: string): PatchRow[] {
  const rows: PatchRow[] = []
  let current: PatchRow | undefined
  let inConfig = false
  let configIndent = 0
  let sawInsert = false

  for (const rawLine of patch.split(/\r?\n/u)) {
    const line = rawLine.trim()
    if (line === '' || line.startsWith('#')) continue
    if (line === '- insert:') {
      sawInsert = true
      continue
    }
    const indent = rawLine.length - rawLine.trimStart().length
    const idMatch = line.match(/^- id:\s*(.+)$/u)
    if (idMatch) {
      if (current !== undefined) rows.push(current)
      current = { id: unquote(idMatch[1]!), name: '' }
      inConfig = false
      continue
    }
    if (current === undefined) continue
    if (inConfig && indent > configIndent) {
      const entryMatch = line.match(/^([^:]+):\s*(.+)$/u)
      if (entryMatch) {
        current.config ??= {}
        current.config[entryMatch[1]!.trim()] = parseScalar(entryMatch[2]!)
      }
      continue
    }
    inConfig = false
    const nameMatch = line.match(/^name:\s*(.+)$/u)
    if (nameMatch) {
      current.name = unquote(nameMatch[1]!)
      continue
    }
    const disabledMatch = line.match(/^disabled:\s*(true|false)$/u)
    if (disabledMatch) {
      current.disabled = disabledMatch[1] === 'true'
      continue
    }
    if (line === 'config:') {
      inConfig = true
      configIndent = indent
      current.config = {}
    }
  }
  assert.equal(sawInsert, true, 'cordis.patch.yml should contain - insert:')
  if (current !== undefined) rows.push(current)
  return rows
}

test('inserts the three member plugin rows in order plus the aggregate runtime row', async () => {
  const manifest = JSON.parse(await read('package.json'))
  const names = members.map(({ name }) => name)
  assert.notEqual(manifest.private, true)
  assert.equal(manifest.publishConfig?.access, 'public')
  assert.equal(manifest.exports['.'], './index.js')
  assert.equal(manifest.exports['./client'], './client.js')
  assert.deepEqual(manifest.dsh.bundle, { patch: './cordis.patch.yml' })
  assert.equal(manifest.dsh.client.platform, 'web')
  assert.equal(manifest.dsh.client.immediately, true)
  assert.deepEqual(manifest.dsh.aggregate, {
    version: 1,
    runtimeRowId: 'dsh-atlas-continuity',
    plugins: names,
    defaults: Object.fromEntries(members.map(({ name, enabled }) => [name, enabled])),
  })
  assert.deepEqual(parseInsertRows(await read(manifest.dsh.bundle.patch)), [
    ...members.map(({ id, name, dir: _dir, enabled, ...fields }) => ({
      id,
      name,
      ...(enabled ? {} : { disabled: true }),
      ...fields,
    })),
    { id: 'dsh-atlas-continuity', name: '@miorin/dsh-atlas-continuity' },
  ])
})

for (const { id, name, dir } of members) {
  test(`resolves ${name} runtime exports`, async () => {
    const pkg = JSON.parse(await read('package.json'))
    const spec = pkg.dependencies?.[name]
    const installed = await realpath(new URL(`node_modules/${name}/`, root))
    if (typeof spec === 'string' && spec.startsWith('link:')) {
      const checkout = await realpath(new URL(`../${dir}/`, root))
      assert.equal(installed, checkout)
    }
    const manifest = JSON.parse(await read(`node_modules/${name}/package.json`))
    assert.equal(manifest.name, name)
    const entries = [
      name,
      `${name}/client`,
      `${name}/locale/en.json`,
      `${name}/icon`,
      ...(id === 'dsh-resonance' ? [`${name}/preset`] : []),
    ]
    for (const entry of entries) {
      assert.ok((await stat(fileURLToPath(import.meta.resolve(entry)))).isFile(), entry)
    }
  })
}

test('declares packaged English and Chinese meta.detail documents', async () => {
  const manifest = JSON.parse(await read('package.json'))
  const en = JSON.parse(await read('locale/en.json'))
  const zh = JSON.parse(await read('locale/zh.json'))
  assert.equal(en.meta.detail, 'docs/DETAIL.md')
  assert.equal(zh.meta.detail, 'docs/DETAIL.zh.md')
  for (const detail of [en.meta.detail, zh.meta.detail]) {
    assert.ok(manifest.files.includes(detail), `${detail} should be listed in package.json files`)
    assert.ok((await stat(fileURLToPath(new URL(detail, root)))).isFile(), detail)
  }
})

test('loads built index.js and client.js via ModuleLoader envelope', async () => {
  const hostMod = await import(new URL('index.js', root).href) as { name?: unknown; apply?: unknown }
  assert.equal(hostMod.name, '@miorin/dsh-atlas-continuity')
  assert.equal(typeof hostMod.apply, 'function')

  const clientCode = await read('client.js')
  let loaded: { id: string; factory: (req: (id: string) => unknown) => Record<string, unknown> } | undefined
  vm.runInNewContext(clientCode, {
    window: { __ModuleLoader__: { load(payload: typeof loaded) { loaded = payload } } },
  })
  assert.equal(loaded?.id, '@miorin/dsh-atlas-continuity')
  const mod = loaded!.factory(id => {
    if (id === 'react') {
      return {
        Fragment: Symbol('Fragment'),
        createElement: () => null,
        useEffect: () => {},
        useId: () => 'id',
        useRef: (v: unknown) => ({ current: v }),
        useState: (v: unknown) => [v, () => {}],
        useSyncExternalStore: (_sub: unknown, get: () => unknown) => get(),
      }
    }
    if (id === '@deepseek-ai/dsh-client-ui-primitives') {
      return {
        Button: () => null,
        IconChevronRightOutlineRegular: () => null,
        IconChevronsUpDownOutlineMedium: () => null,
        Modal: () => null,
        PluginArtworkSubagent: () => null,
        Switch: () => null,
        Tooltip: ({ children }: { children: unknown }) => children,
      }
    }
    throw new Error(`unexpected require: ${id}`)
  }) as { inject: readonly string[]; apply: (ctx: unknown) => void }
  assert.deepEqual([...mod.inject], ['locale', 'slots', 'remote', 'remote.pluginManager'])
  assert.equal(typeof mod.apply, 'function')
})
