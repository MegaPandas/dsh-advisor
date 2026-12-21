import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import test from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { runCli } from '../src/cli.ts'
import { installCli } from './cli-fixture.mjs'

const prompt = '  --model "hello"\n$(pwd) 确认一下？\n'
const capture = `
  const fs = require('node:fs')
  const args = process.argv.slice(2)
  const stdin = fs.readFileSync(0, 'utf8')
  fs.writeFileSync('request', JSON.stringify({ args, stdin }))
  console.error('progress...')
  process.stdout.write('  独立意见 🥭  \\n')
`

test('Codex receives the full prompt on stdin in the session directory and returns only stdout', async t => {
  const dir = await installCli(t, 'codex', capture)
  const answer = await runCli({ source: 'codex', model: 'test', reasoningEffort: 'high' }, prompt, dir, AbortSignal.timeout(5000))
  assert.equal(answer, '  独立意见 🥭  \n')
  const request = JSON.parse(await readFile(join(dir, 'request')))
  assert.equal(request.stdin, prompt)
  assert.deepEqual(request.args, [
    'exec', '--sandbox', 'read-only', '-c', 'approval_policy="never"', '--ephemeral', '--skip-git-repo-check',
    '--model', 'test', '-c', 'model_reasoning_effort="high"', '-',
  ])
})

test('AGY receives one literal prompt argument and native session permissions with CLI defaults', async t => {
  const dir = await installCli(t, 'agy', capture)
  const answer = await runCli({ source: 'agy', model: '' }, prompt, dir, AbortSignal.timeout(5000))
  assert.equal(answer, '  独立意见 🥭  \n')
  const request = JSON.parse(await readFile(join(dir, 'request')))
  assert.equal(request.stdin, '')
  assert.deepEqual(request.args, ['--mode', 'plan', '--settings',
    '{"permissions":{"deny":["write_file(*)","command(*)","mcp(*)"]}}', '-p', prompt])
})

test('missing executable and nonzero exit with partial stdout both fail', async t => {
  const dir = await installCli(t, 'agy', 'console.log("partial"); process.exitCode = 7')
  process.env.PATH = dir
  const signal = AbortSignal.timeout(5000)
  await assert.rejects(runCli({ source: 'codex', model: '' }, prompt, dir, signal), { code: 'ENOENT' })
  await assert.rejects(runCli({ source: 'agy', model: '' }, prompt, dir, signal), /agy exited with code 7/)
})

test('cancelling a running consultation waits for process exit and preserves the reason', { timeout: 5000 }, async t => {
  const dir = await installCli(t, 'codex', `
    require('node:fs').writeFileSync('pid', String(process.pid))
    setTimeout(() => {}, 10000)
  `)
  const ac = new AbortController()
  const pending = runCli({ source: 'codex', model: '' }, prompt, dir, ac.signal)
  let pid
  while (!pid) {
    await delay(10)
    try {
      pid = Number(await readFile(join(dir, 'pid')))
    } catch (error) {
      if (error.code !== 'ENOENT') throw error
    }
  }
  ac.abort(new Error('caller stopped'))
  await assert.rejects(pending, /caller stopped/)
  assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' })
})
