import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'

export async function installCli(t, source, body) {
  const dir = await mkdtemp(join(tmpdir(), 'advisor-cli-'))
  const previous = process.env.PATH
  t.after(async () => {
    process.env.PATH = process.env.PATH === dir ? previous : process.env.PATH.split(delimiter).filter(entry => entry !== dir).join(delimiter)
    await rm(dir, { recursive: true, force: true })
  })
  await writeFile(join(dir, source), `#!${process.execPath}\n${body}\n`, { mode: 0o755 })
  process.env.PATH = dir + delimiter + previous
  return dir
}
