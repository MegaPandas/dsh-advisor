import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { builtinModules } from 'node:module'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import * as esbuild from 'esbuild'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const pkg = JSON.parse(readFileSync(resolve(root, 'package.json'), 'utf8'))

const PLATFORM_MODULES = [
  'react',
  'react/jsx-runtime',
  'react-dom',
  'react-dom/client',
  '@deepseek-ai/cordis',
  'zod',
  '@tanstack/react-virtual',
  '@deepseek-ai/dsh-client-store',
  '@deepseek-ai/dsh-client-ui-slots',
  '@deepseek-ai/dsh-client-ui-primitives',
  '@deepseek-ai/dsh-client-ui-dockkit',
]

const nodeBuiltins = [...builtinModules, ...builtinModules.map((m) => `node:${m}`)]

mkdirSync(resolve(root, 'lib'), { recursive: true })

await esbuild.build({
  entryPoints: [resolve(root, 'src/index.ts')],
  outfile: resolve(root, 'lib/index.js'),
  bundle: true,
  format: 'esm',
  platform: 'node',
  target: 'node22',
  sourcemap: true,
  external: ['@deepseek-ai/*', 'zod', ...nodeBuiltins],
})

const clientResult = await esbuild.build({
  entryPoints: [resolve(root, 'src/client/index.ts')],
  outfile: resolve(root, 'lib/client.js'),
  bundle: true,
  format: 'cjs',
  platform: 'browser',
  target: 'es2022',
  jsx: 'automatic',
  sourcemap: true,
  write: false,
  loader: {
    '.css': 'text',
  },
  external: PLATFORM_MODULES,
})

const jsFile = clientResult.outputFiles.find((file) => file.path.endsWith('client.js'))
const mapFile = clientResult.outputFiles.find((file) => file.path.endsWith('client.js.map'))
if (!jsFile) {
  throw new Error('esbuild did not produce lib/client.js')
}

const rawJs = jsFile.text.replace(/\/\/# sourceMappingURL=.*\n?$/u, '').trimEnd()
const wrappedClient = [
  `window.__ModuleLoader__.load({`,
  `  id: ${JSON.stringify(pkg.name)},`,
  `  factory: (require) => {`,
  `    var module = { exports: {} };`,
  `    var exports = module.exports;`,
  rawJs,
  `    return module.exports;`,
  `  }`,
  `});`,
  `//# sourceMappingURL=client.js.map`,
  ``,
].join('\n')

writeFileSync(resolve(root, 'lib/client.js'), wrappedClient, 'utf8')
if (mapFile) {
  writeFileSync(resolve(root, 'lib/client.js.map'), mapFile.text, 'utf8')
}
