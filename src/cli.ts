import { spawn } from 'node:child_process'

const MAX_DIAGNOSTIC_CHARS = 1024

export interface CliSelection {
  source: 'codex' | 'agy'
  model: string
  reasoningEffort?: string
}

function commandArgs({ source, model, reasoningEffort }: CliSelection, prompt: string): string[] {
  const selection = model ? ['--model', model] : []
  if (source === 'codex') {
    return [
      'exec', '--sandbox', 'read-only', '-c', 'approval_policy="never"',
      '--ephemeral', '--skip-git-repo-check', ...selection,
      ...(reasoningEffort ? ['-c', `model_reasoning_effort=${JSON.stringify(reasoningEffort)}`] : []),
      '-',
    ]
  }

  // Plan mode alone guides the response. Use AGY's per-session permissions for writes.
  return [
    '--mode', 'plan', '--settings', JSON.stringify({
      permissions: { deny: ['write_file(*)', 'command(*)', 'mcp(*)'] },
    }),
    ...selection, ...(reasoningEffort ? ['--effort', reasoningEffort] : []),
    '-p', prompt,
  ]
}

export async function runCli(
  selection: CliSelection,
  prompt: string,
  cwd: string | undefined,
  signal: AbortSignal,
): Promise<string> {
  signal.throwIfAborted()
  const { source } = selection
  return new Promise((resolve, reject) => {
    // The npm Codex launcher can start a separate binary. Cancel the group on POSIX.
    const group = process.platform !== 'win32'
    const child = spawn(source, commandArgs(selection, prompt), {
      cwd, detached: group, windowsHide: true, stdio: 'pipe',
    })
    let failure: Error | undefined
    let answer = ''
    let stderrTail = ''
    const stop = () => {
      if (!child.pid) return
      if (!group) {
        child.kill('SIGKILL')
        return
      }
      try {
        process.kill(-child.pid, 'SIGKILL')
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ESRCH') reject(error)
      }
    }
    const fail = (error: Error) => {
      failure ??= error
      stop()
    }
    child.on('error', fail)
    child.stdout.setEncoding('utf8').on('data', chunk => { answer += chunk }).on('error', fail)
    // stderr can include the whole transcript. Keep only a short tail for failed calls.
    child.stderr.setEncoding('utf8').on('data', chunk => {
      stderrTail = (stderrTail + chunk).slice(-MAX_DIAGNOSTIC_CHARS)
    }).on('error', fail)
    child.stdin.on('error', fail)
    signal.addEventListener('abort', stop, { once: true })
    child.once('close', (code, exitSignal) => {
      signal.removeEventListener('abort', stop)
      if (signal.aborted) return reject(signal.reason)
      if (failure) return reject(failure)
      if (code !== 0) {
        const status = `${source} exited with ${exitSignal ?? `code ${code}`}`
        const detail = stderrTail.trim().split(/\r?\n/).at(-1)
        return reject(new Error(detail ? `${status}\n${detail}` : status))
      }
      resolve(answer)
    })
    child.stdin.end(source === 'codex' ? prompt : undefined)
  })
}
