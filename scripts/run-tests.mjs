// Automatic test runner: discovers all *.test.mjs, *selftest*.mjs, and apps/projects/test.mjs
// across apps/ and scripts/ without manual package.json lists, so newly added module tests
// can never be silently omitted from CI.
import { spawnSync } from 'node:child_process'
import { readdirSync } from 'node:fs'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = fileURLToPath(new URL('..', import.meta.url))
const SKIP_DIRS = new Set(['.git', '.local', 'node_modules', 'outputs', 'src-tauri', 'target', 'vendor'])
const TEST_FILE_RE = /(?:^|\/)(?:test\.mjs|.+\.(?:test|selftest)\.mjs|.+[-_]selftest\.mjs)$/

function collectTests(dir, into = []) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (SKIP_DIRS.has(entry.name)) continue
    const full = join(dir, entry.name)
    if (entry.isDirectory()) {
      collectTests(full, into)
    } else if (entry.isFile()) {
      const rel = relative(ROOT, full).replace(/\\/g, '/')
      if (TEST_FILE_RE.test(rel)) into.push(rel)
    }
  }
  return into
}

const extraArgs = process.argv.slice(2)
const files = [
  ...collectTests(join(ROOT, 'apps')),
  ...collectTests(join(ROOT, 'scripts')),
].sort()

if (!files.length) {
  console.error('No test files discovered.')
  process.exit(1)
}

const res = spawnSync(process.execPath, ['--test', ...extraArgs, ...files], {
  cwd: ROOT,
  stdio: 'inherit',
})

if (res.error) {
  console.error(res.error)
  process.exit(1)
}
process.exit(res.status ?? 1)
