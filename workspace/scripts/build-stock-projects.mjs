/** Build Projects against an independently built, unmodified DSH.
 * This creates a normal plugin tgz. It never patches or packages the host.
 */
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, realpathSync } from 'node:fs'
import { copyFile, cp, link, mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises'
import { createRequire, isBuiltin } from 'node:module'
import { dirname, extname, isAbsolute, relative, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import * as stockToolsModule from '../../scripts/stock-tools.mjs'
import { linkProjectDependencies, projectDependencyInputs } from '../../scripts/project-dependencies.mjs'

/**
 * Strip unused raw `jsonSchema` literals from the browser-bundled copy of
 * `lib/typert.remote-client.js` while preserving Zod `codec`/`strictCodec`
 * factories and leaving the on-disk Node/SDK artifact untouched.
 * `createTypertRemoteInfo` and the DSH client Gateway only require `mode`,
 * `typeSymbol`, `create`, and optional `decode`/`encode`; both `NamedInput`
 * and `ResultValue` handle absent `jsonSchema` gracefully.
 */
export function stripTypertClientJsonSchemas(code, tsLib) {
  const sourceFile = tsLib.createSourceFile('typert.remote-client.js', code, tsLib.ScriptTarget.Latest, true)
  const propertyName = property => {
    if (!tsLib.isPropertyAssignment(property)) return undefined
    if (tsLib.isIdentifier(property.name) || tsLib.isStringLiteral(property.name)) return property.name.text
    return undefined
  }
  const removals = []
  const visit = node => {
    if (tsLib.isPropertyAssignment(node) && propertyName(node) === 'jsonSchema' && tsLib.isObjectLiteralExpression(node.parent)) {
      const siblings = new Set(node.parent.properties.map(propertyName))
      if (siblings.has('mode') && siblings.has('typeSymbol') && siblings.has('create')) {
        let start = node.getStart(sourceFile)
        let end = node.getEnd()
        let after = end
        while (after < code.length && /\s/.test(code[after])) after++
        if (code[after] === ',') {
          end = after + 1
        } else {
          let before = start - 1
          while (before >= 0 && /\s/.test(code[before])) before--
          if (code[before] === ',') start = before
        }
        removals.push({ start, end })
        return
      }
    }
    tsLib.forEachChild(node, visit)
  }
  visit(sourceFile)
  if (removals.length === 0) return { code, strippedCount: 0, bytesRemoved: 0 }
  removals.sort((a, b) => b.start - a.start)
  let output = code
  let bytesRemoved = 0
  for (const { start, end } of removals) {
    bytesRemoved += end - start
    output = output.slice(0, start) + output.slice(end)
  }
  return { code: output, strippedCount: removals.length, bytesRemoved }
}

/**
 * Normalize a host peer range so `@deepseek-ai/dsh*` matches `engines.dsh`
 * and non-`dsh-*` peers preserve `>=` floor ranges instead of exact pins.
 */
export function nativePeerRange(name, versionOrRange, supportedDshRange) {
  if (name === '@deepseek-ai/dsh' || name.startsWith('@deepseek-ai/dsh-')) {
    return supportedDshRange
  }
  const trimmed = String(versionOrRange).trim()
  if (trimmed === '') throw new Error(`Empty peer version range for ${name}`)
  if (/^[><=~^]/.test(trimmed)) return trimmed
  return `>=${trimmed}`
}

/** Extract the npm package name (`@scope/pkg` or `pkg`) from a bare specifier. */
export function normalizePackageName(specifier) {
  if (specifier.startsWith('@')) {
    const parts = specifier.split('/')
    return parts.length >= 2 ? `${parts[0]}/${parts[1]}` : specifier
  }
  return specifier.split('/', 1)[0]
}

/**
 * Collect static `import`/`export ... from` and string-literal `import(...)`/`require(...)`
 * module specifiers from JavaScript source via the TypeScript AST parser.
 */
export function collectAstImportSpecifiers(code, fileName, tsLib) {
  const sourceFile = tsLib.createSourceFile(fileName, code, tsLib.ScriptTarget.Latest, true)
  const specifiers = []
  const visit = node => {
    if ((tsLib.isImportDeclaration(node) || tsLib.isExportDeclaration(node))
      && node.moduleSpecifier && tsLib.isStringLiteralLike(node.moduleSpecifier)) {
      specifiers.push(node.moduleSpecifier.text)
    } else if (tsLib.isCallExpression(node)) {
      if (node.expression.kind === tsLib.SyntaxKind.ImportKeyword) {
        const arg = node.arguments[0]
        if (arg && tsLib.isStringLiteralLike(arg)) specifiers.push(arg.text)
      } else if (tsLib.isIdentifier(node.expression) && node.expression.text === 'require') {
        const arg = node.arguments[0]
        if (arg && tsLib.isStringLiteralLike(arg)) specifiers.push(arg.text)
      }
    }
    tsLib.forEachChild(node, visit)
  }
  visit(sourceFile)
  return specifiers
}

/**
 * Fail-closed post-build AST import gate across all packed Node/Typert JS files
 * and `lib/client.js`. Ensures `peerDependencies`, `dependencies`, and
 * `dsh.client.external` match the exact runtime imports of the emitted package.
 */
export async function verifyEmittedPackageImports({
  packageDir,
  manifest,
  platformModules = [],
  tsLib,
  supportedDshRange = manifest?.engines?.dsh,
}) {
  const libDir = resolve(packageDir, 'lib')
  const filesList = Array.isArray(manifest?.files) ? manifest.files : []
  const excludesTypeJs = filesList.includes('!lib/types/**/*.js')
  const explicitTypeJs = new Set(
    filesList.filter(item => typeof item === 'string' && !item.startsWith('!') && item.startsWith('lib/types/') && /\.[cm]?js$/.test(item)),
  )

  const packedNodeFiles = []
  const walkJs = async directory => {
    for (const item of await readdir(directory, { withFileTypes: true })) {
      const full = resolve(directory, item.name)
      if (item.isDirectory()) {
        await walkJs(full)
      } else if (item.isFile() && /\.[cm]?js$/.test(item.name)) {
        const rel = relative(packageDir, full).replaceAll('\\', '/')
        if (rel === 'lib/client.js') continue
        if (excludesTypeJs && rel.startsWith('lib/types/') && !explicitTypeJs.has(rel)) continue
        packedNodeFiles.push({ full, rel })
      }
    }
  }
  await walkJs(libDir)
  packedNodeFiles.sort((left, right) => left.rel.localeCompare(right.rel))

  const errors = []
  if (packedNodeFiles.length === 0) {
    errors.push(`No packed Node/Typert JS files found under ${libDir}`)
  }

  const importedPeers = new Set()
  const importedDependencies = new Set()
  for (const { full, rel } of packedNodeFiles) {
    const code = await readFile(full, 'utf8')
    for (const specifier of collectAstImportSpecifiers(code, rel, tsLib)) {
      if (specifier.startsWith('.') || specifier.startsWith('/') || isBuiltin(specifier)) continue
      const pkg = normalizePackageName(specifier)
      if (pkg.startsWith('@deepseek-ai/')) importedPeers.add(pkg)
      else importedDependencies.add(pkg)
    }
  }

  const declaredPeers = manifest?.peerDependencies ?? {}
  const missingPeers = [...importedPeers].filter(name => !(name in declaredPeers)).sort()
  if (missingPeers.length > 0) {
    errors.push(`Missing peerDependencies imported by emitted Node/Typert bundle: ${missingPeers.join(', ')}`)
  }
  const stalePeers = Object.keys(declaredPeers).filter(name => !importedPeers.has(name)).sort()
  if (stalePeers.length > 0) {
    errors.push(`Stale/unused peerDependencies not imported by emitted Node/Typert bundle: ${stalePeers.join(', ')}`)
  }
  const invalidPeerRanges = []
  for (const [name, range] of Object.entries(declaredPeers).sort(([a], [b]) => a.localeCompare(b))) {
    const trimmed = typeof range === 'string' ? range.trim() : ''
    if (!trimmed.startsWith('>=')) {
      invalidPeerRanges.push(`${name}@${JSON.stringify(range)} (must use >= floor range)`)
    } else if (supportedDshRange && (name === '@deepseek-ai/dsh' || name.startsWith('@deepseek-ai/dsh-')) && trimmed !== supportedDshRange) {
      invalidPeerRanges.push(`${name}@${trimmed} (expected ${supportedDshRange})`)
    }
  }
  if (invalidPeerRanges.length > 0) {
    errors.push(`Invalid peerDependencies ranges: ${invalidPeerRanges.join(', ')}`)
  }

  const declaredDependencies = manifest?.dependencies ?? {}
  const missingDependencies = [...importedDependencies].filter(name => !(name in declaredDependencies)).sort()
  if (missingDependencies.length > 0) {
    errors.push(`Missing runtime dependencies imported by emitted Node/Typert bundle: ${missingDependencies.join(', ')}`)
  }
  const staleDependencies = Object.keys(declaredDependencies).filter(name => !importedDependencies.has(name)).sort()
  if (staleDependencies.length > 0) {
    errors.push(`Stale/non-Node dependencies not imported by emitted Node/Typert bundle: ${staleDependencies.join(', ')}`)
  }

  const clientPath = resolve(libDir, 'client.js')
  const requestedExternals = Array.isArray(manifest?.dsh?.client?.external) ? manifest.dsh.client.external : []
  const platformSet = new Set(platformModules)
  const allowedClientExternals = new Set([...platformModules, ...requestedExternals])
  const clientImportsSet = new Set()

  if (existsSync(clientPath)) {
    const clientCode = await readFile(clientPath, 'utf8')
    for (const specifier of collectAstImportSpecifiers(clientCode, 'lib/client.js', tsLib)) {
      if (specifier.startsWith('.') || specifier.startsWith('/') || isBuiltin(specifier)) continue
      clientImportsSet.add(specifier)
    }
    const seenRequested = new Set()
    const duplicateExternals = []
    for (const entry of requestedExternals) {
      if (seenRequested.has(entry)) duplicateExternals.push(entry)
      else seenRequested.add(entry)
    }
    if (duplicateExternals.length > 0) {
      errors.push(`Duplicate dsh.client.external entries: ${[...new Set(duplicateExternals)].sort().join(', ')}`)
    }
    const undeclaredClientImports = [...clientImportsSet].filter(spec => !allowedClientExternals.has(spec)).sort()
    if (undeclaredClientImports.length > 0) {
      errors.push(`Undeclared browser modules in lib/client.js: ${undeclaredClientImports.join(', ')}`)
    }
    const unusedClientExternals = requestedExternals
      .filter(spec => !clientImportsSet.has(spec))
      .map(spec => platformSet.has(spec) ? `${spec} (unused; also covered by PLATFORM_MODULES)` : spec)
      .sort()
    if (unusedClientExternals.length > 0) {
      errors.push(`Unused dsh.client.external entries not imported by lib/client.js: ${unusedClientExternals.join(', ')}`)
    }
  } else if (requestedExternals.length > 0) {
    errors.push(`dsh.client.external declared but lib/client.js is missing at ${clientPath}`)
  }

  if (errors.length > 0) {
    throw new Error(`Post-build AST import gate failed:\n- ${errors.join('\n- ')}`)
  }

  const verifiedPeerDependencies = Object.fromEntries(
    [...importedPeers].sort().map(name => [
      name,
      nativePeerRange(name, declaredPeers[name], supportedDshRange ?? declaredPeers[name]),
    ]),
  )

  return {
    packedNodeFiles: packedNodeFiles.map(file => file.rel),
    importedPeers: [...importedPeers].sort(),
    importedDependencies: [...importedDependencies].sort(),
    clientImports: [...clientImportsSet].sort(),
    verifiedPeerDependencies,
  }
}

const isDirectExecution = process.argv[1] !== undefined
  && realpathSync(resolve(process.argv[1])) === realpathSync(fileURLToPath(import.meta.url))

if (isDirectExecution) {

const { getPluginDependenciesRoot, getStockRoot, linkStockModules, prepareStock, stockModule } = stockToolsModule
const workspace = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const repository = dirname(workspace)
// Package prompts are canonical; reject an unsynchronized runtime projection.
execFileSync(process.execPath, [resolve(repository, 'scripts/sync-agent-prompts.mjs'), '--check'], { stdio: 'inherit' })
const original = JSON.parse(await readFile(resolve(workspace, 'packages/projects/package.json'), 'utf8'))
const supportedDshRange = original.engines.dsh
// The manifest owns the installable package identity. Keep Cordis, Typert and
// the browser factory aligned for both local archives and public npm packages.
const packageName = original.name
const isPublic = original.private === false
const stock = getStockRoot()
const stockInputs = prepareStock(stock)
const { build } = await import(pathToFileURL(stockModule('tsdown', stock)).href)
const outputRoot = process.env.DSH_PROJECTS_BUILD_ROOT
  ? resolve(process.env.DSH_PROJECTS_BUILD_ROOT)
  : typeof stockToolsModule.getBuildRoot === 'function'
    ? stockToolsModule.getBuildRoot()
    : resolve(repository, '.build')
const checkOnly = process.argv.includes('--typecheck-only')
// A type check emits declarations and the generated Remote contract. Keep that
// scratch package separate from the last usable build, including with an
// explicit output root, and remove it after success or failure.
await mkdir(outputRoot, { recursive: true })
const buildRoot = checkOnly ? await mkdtemp(resolve(outputRoot, 'typecheck-')) : outputRoot
try {
const project = resolve(buildRoot, 'package')
const generated = resolve(project, 'lib')
const version = process.env.DSH_PROJECTS_STOCK_VERSION ?? original.version
const stockCommit = stockInputs.commit
const { WorkspaceAnalyzer, FaceModelEmitter } = await import(pathToFileURL(resolve(stock, 'packages/typert/generator/lib/index.js')).href)
const { PLATFORM_MODULES } = await import(pathToFileURL(resolve(stock, 'packages/client/web/lib/types/platform.js')).href)
const ts = (await import(pathToFileURL(resolve(stock, 'node_modules/typescript/lib/typescript.js')).href)).default
const { transform: transformCss } = createRequire(resolve(stock, 'package.json'))('lightningcss')

const requested = original.dsh.client.external
const external = [...new Set([...PLATFORM_MODULES, ...requested])]
const inlineNativeWire = /^(?:@deepseek-ai\/dsh-(?:file-reference|session|llm|tools|brand|deque|error|output-retention|typert-protocol|util-crypto|util-values|util-workspace-path)(?:\/|$)|@deepseek-ai\/dsh-token-meter\/client$|@deepseek-ai\/dsh-native-command\/types$|@deepseek-ai\/dsh-host-open-in-app\/shared$|@deepseek-ai\/dsh-plugin-manager\/registry$|@deepseek-ai\/dsh-agent-preset-registry\/(?:display|types)$|@deepseek-ai\/dsh-api-settings-controller\/types$|@deepseek-ai\/dsh-api-workspace-controller\/default-workspace$|@deepseek-ai\/dsh-spill-policy\/notice$)/
// Published keyboard binding/configuration folds have no cross-plugin service
// identity. The private registry imports these functions, not a root registry.
const inlineNativeProtocol = ['@deepseek-ai/dsh-client-shortcuts/protocol']
const inlineNativeHost = [
  '@deepseek-ai/dsh-tool-registry-ptc/src/ptc.ts',
  '@deepseek-ai/dsh-tool-registry-ptc/src/ptc-calls.ts',
]

await mkdir(project, { recursive: true })
await rm(resolve(project, 'src'), { recursive: true, force: true })
await rm(generated, { recursive: true, force: true })
await cp(resolve(workspace, 'packages/projects/src'), resolve(project, 'src'), { recursive: true })
await linkStockModules(project, stock)
// pnpm keeps this normal dependency at its consuming package, not root.
const stockRequire = createRequire(resolve(stock, 'packages/core/agent-loop/package.json'))
await rm(resolve(project, 'node_modules/zod'), { recursive: true, force: true })
await symlink(dirname(stockRequire.resolve('zod/package.json')), resolve(project, 'node_modules/zod'), 'dir')
const { dependencies, dependencyInputs } = projectDependencyInputs(original, stock, getPluginDependenciesRoot())
await linkProjectDependencies(project, stock, dependencyInputs)
const peers = Object.fromEntries(
  Object.entries(original.peerDependencies ?? {})
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([name, range]) => [name, nativePeerRange(name, range, supportedDshRange)]),
)
const packFiles = [
  ...original.files.filter(item => !item.startsWith('!') && item !== 'lib/types/public-types.js' && item !== 'lib/types/stock/types.js'),
  ...new Set([
    ...original.files.filter(item => item.startsWith('!')),
    '!lib/**/*.tsbuildinfo',
    '!lib/types/**/*.d.ts.map',
    '!lib/types/**/*.js',
    '!lib/types/**/*.json',
    '!lib/types/stock/model/provider-sdk/LICENSE',
    '!lib/types/stock/model/provider-sdk/UPSTREAM-NOTICE.md',
  ]),
  'lib/types/public-types.js',
  'lib/types/stock/types.js',
]
const publicMetadata = Object.fromEntries(
  ['description', 'author', 'license', 'repository', 'homepage', 'bugs', 'keywords', 'publishConfig']
    .filter(key => original[key] !== undefined)
    .map(key => [key, original[key]]),
)
const manifest = {
  name: packageName, version, private: original.private ?? true, type: 'module',
  ...publicMetadata,
  engines: { dsh: supportedDshRange },
  main: original.main, types: original.types, exports: original.exports,
  files: packFiles, dsh: original.dsh,
  peerDependencies: peers, dependencies,
}
await writeFile(resolve(project, 'package.json'), JSON.stringify(manifest, null, 2) + '\n')
const defaultDataRoot = isPublic ? 'projects-022' : 'projects-stock'
await writeFile(resolve(project, 'cordis.patch.yml'), `- insert:\n    - id: dsh-projects\n      name: ${JSON.stringify(packageName)}\n      config:\n        dataRoot: !!js dshHomePath(${JSON.stringify(defaultDataRoot)})\n`)
if (isPublic) {
  for (const doc of ['README.md', 'LICENSE', 'THIRD_PARTY_NOTICES.md']) {
    const sourceDoc = resolve(repository, doc)
    if (existsSync(sourceDoc)) await cp(sourceDoc, resolve(project, doc))
  }
}
const noticeHeader = isPublic && existsSync(resolve(workspace, 'packages/projects/NOTICE.md'))
  ? await readFile(resolve(workspace, 'packages/projects/NOTICE.md'), 'utf8') + '\n'
  : ''
await writeFile(resolve(project, 'NOTICE.md'), noticeHeader + `# Native component reuse\n\nTargets DeepSeek Harness ${supportedDshRange}; built with ${stockInputs.version} (${stockCommit}), MIT. Limited Agent driver, inbox, model adapters and private UI algorithms retain their actual source commits and license records under lib/notices. The relative provider-sdk directory is an ordinary SDK copy with its own source record, not a replacement package for DSH or a same-name SDK override. The host and its native components are ordinary peers; this package contains no replacement DSH distribution. Finite upstream PTC transport sources are bundled with their source commit and hashes under lib/notices/native-host-sources.\n`)
const hostConfig = {
  compilerOptions: {
    target: 'ES2024', module: 'NodeNext', moduleResolution: 'NodeNext', strict: true,
    skipLibCheck: true, composite: true, declaration: true, declarationMap: true,
    rootDir: 'src', outDir: 'lib/types', rewriteRelativeImportExtensions: true,
    types: ['node'], lib: ['ES2024'],
    paths: Object.fromEntries(inlineNativeHost.map(specifier => [specifier, [
      resolve(stock, 'packages/core/tool-registry-ptc/lib/types', specifier.split('/').at(-1).replace(/\.ts$/, '.d.ts')),
    ]])),
  }, files: ['src/stock/index.ts', 'src/stock/types.ts'],
}
// A composite project must explicitly list its transitive local sources. Derive
// that real closure from the entry; including all legacy files would compile
// the retired custom-host entry as part of the new stock plugin.
const parsedHost = ts.parseJsonConfigFileContent(hostConfig, ts.sys, project)
const hostProgram = ts.createProgram(parsedHost.fileNames, parsedHost.options)
hostConfig.files = hostProgram.getSourceFiles().filter(file => file.fileName.startsWith(resolve(project, 'src') + '/'))
  .map(file => relative(project, file.fileName))
await writeFile(resolve(project, 'tsconfig.host.json'), JSON.stringify(hostConfig, null, 2))
const tsc = resolve(stock, 'node_modules/typescript/bin/tsc')
// 与所选 SDK 的 Host 编译保持相同堆预算，避免新声明图在默认堆上提前终止。
const tscNodeArgs = ['--max-old-space-size=8192', tsc]
execFileSync(process.execPath, [...tscNodeArgs, '-p', resolve(project, 'tsconfig.host.json')], { cwd: project, stdio: 'inherit' })
const sdkSource = resolve(project, 'src/stock/model/provider-sdk')
const sdkEmissionRewrites = []
if (ts.sys.directoryExists(sdkSource)) {
  const sdkOutput = resolve(generated, 'types/stock/model/provider-sdk')
  await cp(sdkSource, sdkOutput, { recursive: true })
  // The copied SDK is already JS; tsc does not visit it. Apply the same normal
  // relative-extension emit rule to its few typed local accounting imports.
  // Source hashes stay bound to the original private source, not emitted JS.
  async function emitSdk(directory) {
    for (const item of await readdir(directory, { withFileTypes: true })) {
      const file = resolve(directory, item.name)
      if (item.isDirectory()) await emitSdk(file)
      else if (item.name.endsWith('.js')) {
        const source = await readFile(file, 'utf8')
        if (!/(?:from\s*|import\s*\()\s*["']\.\.?\/[^"']*\.ts["']/.test(source)) continue
        const result = ts.transpileModule(source, { fileName: file, compilerOptions: {
          target: ts.ScriptTarget.ES2024, module: ts.ModuleKind.ESNext,
          allowJs: true, rewriteRelativeImportExtensions: true,
        } })
        await writeFile(file, result.outputText)
        sdkEmissionRewrites.push(relative(project, file))
      }
    }
  }
  await emitSdk(sdkOutput)
}

// Hardlink project/src into projected/src to avoid a second full byte-copy while
// preserving distinct realpathSync paths inside projected (required by Typert's
// WorkspaceAnalyzer registrationForFile ownership check).
async function linkOrCopyDir(source, target) {
  await mkdir(target, { recursive: true })
  const entries = await readdir(source, { withFileTypes: true })
  await Promise.all(entries.map(async item => {
    const from = resolve(source, item.name)
    const to = resolve(target, item.name)
    if (item.isDirectory()) {
      await linkOrCopyDir(from, to)
    } else if (item.isFile()) {
      try {
        await link(from, to)
      } catch (error) {
        if (error?.code !== 'EXDEV' && error?.code !== 'EPERM' && error?.code !== 'EMLINK') throw error
        await copyFile(from, to)
      }
    } else {
      await cp(from, to, { recursive: true })
    }
  }))
}

// Use the unmodified official generator and its normal package/project model.
// The temporary package is solely a build input and is removed after generation.
const projected = await mkdtemp(resolve(stock, 'packages/.projects-stock-build-'))
try {
  await linkOrCopyDir(resolve(project, 'src'), resolve(projected, 'src'))
  await cp(resolve(project, 'package.json'), resolve(projected, 'package.json'))
  await cp(resolve(project, 'tsconfig.host.json'), resolve(projected, 'tsconfig.host.json'))
  await symlink(resolve(project, 'node_modules'), resolve(projected, 'node_modules'), 'dir')
  const parsed = ts.readConfigFile(resolve(stock, 'tsconfig.host.json'), ts.sys.readFile)
  if (parsed.error) throw new Error(ts.flattenDiagnosticMessageText(parsed.error.messageText, '\n'))
  const aggregatePath = resolve(buildRoot, 'aggregate.host.json')
  await writeFile(aggregatePath, JSON.stringify({
    extends: resolve(stock, 'tsconfig.host.json'), files: [],
    references: [...(parsed.config.references ?? []).map(item => ({ ...item, path: resolve(stock, item.path) })),
      { path: resolve(projected, 'tsconfig.host.json') }],
  }))
  const model = new WorkspaceAnalyzer({ root: stock, hostConfig: aggregatePath,
    packages: [packageName], faces: ['host'] }).analyze()
  const face = model.faces.find(value => value.face === 'host')
  if (!face) throw new Error('Projects stock Host is absent from the native Typert model')
  const artifact = new FaceModelEmitter(face).emit(packageName)
  if (!artifact?.remote) throw new Error('Projects stock Host did not generate a native Remote contract')
  await mkdir(generated, { recursive: true })
  for (const [file, value] of Object.entries({
    'typert.host.js': artifact.js, 'typert.host.d.ts': artifact.dts,
    'typert.remote-client.js': artifact.remote.js, 'typert.remote-client.d.ts': artifact.remote.dts,
    'typert.remote-client.d.ts.map': artifact.remote.dtsMap,
  })) await writeFile(resolve(generated, file), value)
} finally { await rm(projected, { recursive: true, force: true }) }

const clientBase = JSON.parse(await readFile(resolve(workspace, 'packages/projects/tsconfig.client-base.json'), 'utf8'))
const clientConfig = {
  compilerOptions: {
    ...clientBase.compilerOptions, noEmit: true,
  },
  include: ['src/stock/client/**/*.ts', 'src/stock/client/**/*.tsx'],
}
await writeFile(resolve(project, 'tsconfig.client.json'), JSON.stringify(clientConfig, null, 2))
execFileSync(process.execPath, [...tscNodeArgs, '-p', resolve(project, 'tsconfig.client.json'), '--noEmit'], { cwd: project, stdio: 'inherit' })
if (checkOnly) {
  // Node 测试与浏览器 Client 的全局增强不同；共享参数和本轮源码，分别检查。
  const testFiles = ['memory-notice-ui.test.tsx', 'lifecycle-ui.test.tsx', 'native-controls.fixture.ts', 'sdk-environment.d.mts']
  await mkdir(resolve(project, 'tests'), { recursive: true })
  for (const file of testFiles) await cp(resolve(workspace, 'packages/projects/tests', file), resolve(project, 'tests', file))
  const testConfig = {
    compilerOptions: { ...clientConfig.compilerOptions,
      types: ['node', ...clientBase.compilerOptions.types, '@deepseek-ai/dsh-tool-registry-ptc/types'] },
    files: ['src/client/project-slots.ts', 'src/stock/client/compat/chat/assets.d.ts',
      'tests/memory-notice-ui.test.tsx', 'tests/lifecycle-ui.test.tsx'],
    include: [],
  }
  await writeFile(resolve(project, 'tsconfig.client-tests.json'), JSON.stringify(testConfig, null, 2))
  execFileSync(process.execPath, [...tscNodeArgs, '-p', resolve(project, 'tsconfig.client-tests.json'), '--noEmit'], { cwd: project, stdio: 'inherit' })
  console.log('Stock Host declarations, official Remote, complete Client and retained UI test types passed.')
} else {

// All emitted entry points (including the copied lazy provider SDK) share this
// complete Node runtime. Bundle its transitive code too; never borrow another
// plugin's private Google installation. The SDK's tokenizer/protobuf entry is
// not imported by the Google/Vertex adapters and is not an installation input.
const googleRuntime = resolve(generated, 'vendor/google-genai.js')
const googleRewrites = []
const googleTypeExports = new Set()
async function rewriteGoogleImports(directory) {
  for (const item of await readdir(directory, { withFileTypes: true })) {
    const file = resolve(directory, item.name)
    if (item.isDirectory()) { await rewriteGoogleImports(file); continue }
    if (!item.name.endsWith('.js') && !item.name.endsWith('.d.ts')) continue
    const source = await readFile(file, 'utf8')
    if (!source.includes('@google/genai')) continue
    const parsed = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true)
    const replacements = []
    const visit = node => {
      if (ts.isStringLiteral(node) && node.text === '@google/genai') {
        if (item.name.endsWith('.d.ts')) {
          const bindings = node.parent.importClause?.namedBindings
          if (!bindings || !ts.isNamedImports(bindings)) throw new Error(`Unsupported Google declaration import: ${file}`)
          for (const binding of bindings.elements) googleTypeExports.add((binding.propertyName ?? binding.name).text)
        }
        let specifier = relative(dirname(file), googleRuntime).replaceAll('\\', '/')
        if (!specifier.startsWith('.')) specifier = './' + specifier
        replacements.push({ start: node.getStart(parsed) + 1, end: node.end - 1, specifier })
      }
      ts.forEachChild(node, visit)
    }
    visit(parsed)
    let output = source
    for (const change of replacements.reverse()) output = output.slice(0, change.start) + change.specifier + output.slice(change.end)
    if (output !== source) {
      await writeFile(file, output)
      googleRewrites.push(relative(project, file))
    }
  }
}
await rewriteGoogleImports(generated)
const googleModules = new Set()
const collectGoogleInputs = {
  name: 'projects-google-bundle-inputs',
  generateBundle(_options, bundle) {
    for (const id of this.getModuleIds()) if (isAbsolute(id) && id.includes('/node_modules/')) googleModules.add(id)
    for (const value of Object.values(bundle)) {
      if (value.type !== 'chunk' || value.fileName.endsWith('.d.ts')) continue
      for (const id of [...value.imports, ...value.dynamicImports]) {
        if (!(id in bundle) && !id.startsWith('.') && !isBuiltin(id)) throw new Error(`Unbundled Google runtime dependency: ${id}`)
      }
    }
  },
}
const googleDirectory = dependencyInputs.get('@google/genai').directory
const googleMetadata = JSON.parse(await readFile(resolve(googleDirectory, 'package.json'), 'utf8'))
const googleNodeEntry = googleMetadata.exports?.['.']?.node?.import
if (typeof googleNodeEntry !== 'string') throw new Error('Google GenAI has no declared Node ESM entry')
await build({ config: false, cwd: project, entry: { 'google-genai': resolve(googleDirectory, googleNodeEntry) },
  outDir: dirname(googleRuntime), format: 'esm', platform: 'node', target: 'es2024',
  dts: false, clean: false, fixedExtension: false, minify: true,
  outputOptions: { keepNames: true },
  deps: { alwaysBundle: () => true }, plugins: [collectGoogleInputs],
})
// Preserve the exact upstream declarations reachable from the plugin's Google
// type imports. Declaration tree shaking removes unrelated optional MCP types;
// no hand-written replacement types or external Google packages are needed.
const googleTypeEntry = resolve(project, '.google-genai-types.ts')
const googleNodeTypes = googleMetadata.exports?.['.']?.node?.types
if (typeof googleNodeTypes !== 'string') throw new Error('Google GenAI has no declared Node types entry')
await writeFile(googleTypeEntry, `export { ${[...googleTypeExports].sort().join(', ')} } from ${JSON.stringify(resolve(googleDirectory, googleNodeTypes))};\n`)
try {
  await build({ config: false, cwd: project, entry: { 'google-genai': googleTypeEntry },
    outDir: dirname(googleRuntime), format: 'esm', platform: 'node', target: 'es2024',
    dts: { emitDtsOnly: true, tsconfig: false }, clean: false, fixedExtension: false,
    deps: { alwaysBundle: () => true }, plugins: [collectGoogleInputs],
  })
} finally { await rm(googleTypeEntry, { force: true }) }
const googleDeclarations = await readFile(googleRuntime.replace(/\.js$/, '.d.ts'), 'utf8')
for (const { fileName } of ts.preProcessFile(googleDeclarations).importedFiles) {
  if (!isBuiltin(fileName)) throw new Error(`Unbundled Google declaration dependency: ${fileName}`)
}
const googlePackages = new Map()
for (const id of googleModules) {
  let directory = dirname(id)
  while (directory !== dirname(directory)) {
    try {
      const metadata = JSON.parse(await readFile(resolve(directory, 'package.json'), 'utf8'))
      if (metadata.name) { googlePackages.set(directory, metadata); break }
    } catch (error) { if (error.code !== 'ENOENT' && error.code !== 'ENOTDIR') throw error }
    directory = dirname(directory)
  }
}
const bundledThirdParty = []
for (const [directory, metadata] of [...googlePackages].sort((left, right) => left[1].name.localeCompare(right[1].name))) {
  const noticeRoot = resolve(generated, 'notices/bundled', `${metadata.name.replaceAll('/', '+')}@${metadata.version}`)
  await mkdir(noticeRoot, { recursive: true })
  const packageFiles = await readdir(directory, { withFileTypes: true })
  const notices = packageFiles
    .filter(item => item.isFile() && /^(?:licen[cs]e|copying|notice|copyright)(?:[.-].*)?$/i.test(item.name))
    .map(item => item.name)
  // data-uri-to-buffer 4.x ships its complete MIT grant and copyright in
  // README.md rather than a LICENSE file. Preserve that original text too.
  if (!notices.length && metadata.license === 'MIT') {
    for (const item of packageFiles.filter(item => item.isFile() && /^readme(?:[.-].*)?$/i.test(item.name))) {
      const text = await readFile(resolve(directory, item.name), 'utf8')
      if (/Copyright/i.test(text) && text.includes('Permission is hereby granted')) notices.push(item.name)
    }
  }
  if (!notices.length) throw new Error(`Bundled dependency has no license file: ${metadata.name}@${metadata.version}`)
  for (const file of notices) await cp(resolve(directory, file), resolve(noticeRoot, file))
  await writeFile(resolve(noticeRoot, 'UPSTREAM-PACKAGE.json'), JSON.stringify(metadata, null, 2) + '\n')
  bundledThirdParty.push({ name: metadata.name, version: metadata.version, license: metadata.license,
    notices: notices.map(file => relative(project, resolve(noticeRoot, file))) })
}
await writeFile(resolve(generated, 'notices/bundled/SOURCES.json'), JSON.stringify({
  runtime: relative(project, googleRuntime), googleVersion: googleMetadata.version,
  declarationExports: [...googleTypeExports].sort(),
  packages: bundledThirdParty,
  inputs: Object.fromEntries(await Promise.all([...googleModules].sort().map(async file => [
    [...googlePackages.keys()].filter(directory => file.startsWith(directory + '/')).sort((a, b) => b.length - a.length)
      .map(directory => `${googlePackages.get(directory).name}@${googlePackages.get(directory).version}/${relative(directory, file)}`)[0],
    createHash('sha256').update(await readFile(file)).digest('hex'),
  ]))),
}, null, 2) + '\n')
await writeFile(resolve(project, 'NOTICE.md'), (await readFile(resolve(project, 'NOTICE.md'), 'utf8'))
  + '\nGoogle GenAI Node runtime and its required transitive libraries are bundled under lib/vendor; the Google/Vertex providers remain available. Original package metadata, licenses, notices and input hashes are preserved under lib/notices/bundled. Only Node built-ins and the upstream libraries\' optional acceleration/color probes remain external to that runtime.\n')

const nativeHostInputs = new Set()
const nativeHostSourceRoot = resolve(stock, 'packages/core/tool-registry-ptc/src')
await build({ config: false, cwd: project, entry: { index: 'lib/types/stock/index.js' },
  outDir: generated, format: 'esm', platform: 'node', target: 'es2024',
  dts: false, clean: false, fixedExtension: false, minify: true,
  outputOptions: { keepNames: true },
  deps: {
    neverBundle: specifier => specifier.startsWith('@deepseek-ai/') && !inlineNativeHost.includes(specifier),
    alwaysBundle: specifier => inlineNativeHost.includes(specifier),
  },
  plugins: [{ name: 'projects-native-host-source-inputs', generateBundle(_options, bundle) {
    for (const value of Object.values(bundle)) {
      if (value.type !== 'chunk') continue
      for (const [id, rendered] of Object.entries(value.modules)) {
        if (rendered.renderedLength > 0 && id.startsWith(nativeHostSourceRoot + '/')) nativeHostInputs.add(id)
      }
    }
  } }, { name: 'projects-shared-google-runtime', resolveId(source, importer) {
    if (importer && source.startsWith('.') && resolve(dirname(importer), source) === googleRuntime) {
      return { id: './vendor/google-genai.js', external: true }
    }
  } }],
})
const nativeHostSources = {
  runtime: 'lib/index.js', stockCommit, entries: inlineNativeHost,
  files: Object.fromEntries(await Promise.all([...nativeHostInputs].sort().map(async file => [
    relative(stock, file), createHash('sha256').update(await readFile(file)).digest('hex'),
  ]))),
}
await mkdir(resolve(generated, 'notices/native-host-sources'), { recursive: true })
await writeFile(resolve(generated, 'notices/native-host-sources/SOURCES.json'), JSON.stringify(nativeHostSources, null, 2) + '\n')
if (process.platform === 'darwin') {
  const nativeArgs = [resolve(project, 'src/features/schedule/power-darwin/build.mjs'),
    '--out', resolve(generated, 'power-darwin/power-darwin.node')]
  if (process.env.DSH_PROJECTS_NODE_INCLUDE) nativeArgs.push('--node-include', process.env.DSH_PROJECTS_NODE_INCLUDE)
  execFileSync(process.execPath, nativeArgs, { cwd: project, stdio: 'inherit' })
}
await mkdir(resolve(generated, 'notices'), { recursive: true })
await cp(resolve(stock, 'LICENSE'), resolve(generated, 'notices/DSH-LICENSE.txt'))
async function copyNotices(directory) {
  for (const item of await readdir(directory, { withFileTypes: true })) {
    const file = resolve(directory, item.name)
    if (item.isDirectory()) await copyNotices(file)
    else if (/^(?:LICENSE(?:[.-].+)?|SOURCES\.(?:md|json)|UPSTREAM-(?:NOTICE\.md|PACKAGE\.json))$/i.test(item.name)) {
      const output = resolve(generated, 'notices', relative(resolve(project, 'src'), file))
      await mkdir(dirname(output), { recursive: true })
      await cp(file, output)
    }
  }
}
await copyNotices(resolve(project, 'src/stock'))
const assetMime = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
  '.svg': 'image/svg+xml', '.gif': 'image/gif', '.webp': 'image/webp', '.woff': 'font/woff',
  '.woff2': 'font/woff2', '.ttf': 'font/ttf' }
const cssPrefix = '\0projects-inline-css:'
const assetPrefix = '\0projects-inline-asset:'
const styleRuntimeId = '\0projects-style-runtime.mjs'
const cssInputs = []
const assetInputs = []
async function assetData(file) {
  const mime = assetMime[extname(file)]
  if (mime === undefined) throw new Error(`Unsupported browser asset: ${file}`)
  assetInputs.push(relative(project, file))
  return `data:${mime};base64,${(await readFile(file)).toString('base64')}`
}
async function inlineCssUrls(source, file) {
  const pattern = /url\(\s*(?:"([^"]*)"|'([^']*)'|([^)]*?))\s*\)/g
  let output = '', start = 0
  for (const match of source.matchAll(pattern)) {
    const url = (match[1] ?? match[2] ?? match[3]).trim()
    output += source.slice(start, match.index)
    if (url === '' || url.startsWith('#') || /^(?:data:|https?:|\/\/)/i.test(url)) output += match[0]
    else {
      if (isAbsolute(url)) throw new Error(`Absolute browser asset in ${file}: ${url}`)
      output += `url(${JSON.stringify(await assetData(resolve(dirname(file), url)))})`
    }
    start = match.index + match[0].length
  }
  return output + source.slice(start)
}
function injectStyle(file, css, classes) {
  const key = packageName + '/' + relative(project, file)
  return `import { injectPluginCss } from ${JSON.stringify(styleRuntimeId)};\ninjectPluginCss(${JSON.stringify(key)}, ${JSON.stringify(css)});\n`
    + (classes === undefined ? 'export {};' : `export default ${JSON.stringify(classes)};`)
}
// Match the native ModuleLoader format: all stylesheet and small image assets
// live inside this plugin's factory, including CSS url() dependencies. Virtual
// .mjs IDs keep tsdown from handing styles to a separate unserved CSS output.
const browserAssets = {
  name: 'projects-private-client-assets',
  resolveId(source, importer) {
    if (source === styleRuntimeId) return styleRuntimeId
    const css = source.endsWith('.css') || source.endsWith('.css?inline')
    const asset = extname(source) in assetMime
    if (!css && !asset) return null
    const input = source.replace(/\?inline$/, '')
    const file = importer === undefined || isAbsolute(input) ? input : resolve(dirname(importer), input)
    return (css ? cssPrefix + (source.endsWith('?inline') ? 'text:' : 'style:') : assetPrefix) + file + '.mjs'
  },
  async load(id) {
    if (id === styleRuntimeId) {
      return `const keysSymbol = Symbol.for(${JSON.stringify(packageName + '/css-keys')});
let sheet;
export function injectPluginCss(key, css) {
  if (typeof document === 'undefined') return;
  if (!sheet || !sheet.isConnected) {
    sheet = document.querySelector(${JSON.stringify(`style[data-plugin="${packageName}"][data-plugin-css-bundle="1"]`)});
    if (!sheet) {
      sheet = document.createElement('style');
      sheet.dataset.plugin = ${JSON.stringify(packageName)};
      sheet.dataset.pluginCssBundle = '1';
      (document.head ?? document.documentElement).appendChild(sheet);
    }
  }
  const keys = sheet[keysSymbol] ?? (sheet[keysSymbol] = new Set());
  if (keys.has(key)) return;
  keys.add(key);
  sheet.appendChild(document.createTextNode(css));
}
`
    }
    if (id.startsWith(assetPrefix)) {
      const file = id.slice(assetPrefix.length, -4)
      this.addWatchFile(file)
      return `export default ${JSON.stringify(await assetData(file))};`
    }
    if (!id.startsWith(cssPrefix)) return null
    const text = id.startsWith(cssPrefix + 'text:')
    const file = id.slice(cssPrefix.length + (text ? 5 : 6), -4)
    this.addWatchFile(file)
    cssInputs.push(relative(project, file))
    const source = await inlineCssUrls(await readFile(file, 'utf8'), file)
    const modules = !text && file.endsWith('.module.css')
    const { code, exports } = transformCss({ filename: file, code: Buffer.from(source),
      ...(modules ? { cssModules: { pattern: '[hash]_[local]' } } : {}), minify: true })
    if (text) return `export default ${JSON.stringify(code.toString())};`
    const classes = modules ? Object.fromEntries(Object.entries(exports ?? {}).map(([local, value]) => [local, value.name])) : undefined
    return injectStyle(file, code.toString(), classes)
  },
  transform(code, id) {
    const normalized = id.split('?', 1)[0].replaceAll('\\', '/')
    if (!/\/src\/client\/ui\/styles\/[^/]+\.css\.ts$/.test(normalized)) return null
    const match = code.match(/export const (\w+Styles) = `([\s\S]*?)`;/)
    if (!match) throw new Error(`Expected *Styles template literal in ${id}`)
    if (match[2].includes('${')) throw new Error(`Unsupported template interpolation in ${id}`)
    const minified = transformCss({ filename: id, code: Buffer.from(match[2], 'utf8'), minify: true }).code.toString()
    return code.replace(match[0], `export const ${match[1]} = ${JSON.stringify(minified)};`)
  },
}
await build({ config: false, cwd: project, entry: { client: 'src/stock/client/index.tsx' },
  outDir: resolve(buildRoot, 'client'), format: 'cjs', platform: 'browser', target: 'es2024',
  dts: false, clean: true, fixedExtension: true, minify: true,
  outputOptions: { keepNames: true },
  // Match stock INLINE_SAFE: pure Session/LLM/protocol helpers are bundled;
  // dsh.client.external does not invent a factory for arbitrary value exports.
  deps: { neverBundle: external, alwaysBundle: specifier => !external.includes(specifier) },
  define: { 'process.env.NODE_ENV': '"production"', 'import.meta.env.MODE': '"production"',
    'import.meta.env': '{"MODE":"production"}' },
  inputOptions: { resolve: { conditionNames: ['production', 'browser', 'import', 'module', 'default'] } },
  plugins: [{
    name: 'projects-native-client-module-edges',
    resolveId(source) {
      if (!source.startsWith('@deepseek-ai/') || external.includes(source)) return null
      if (inlineNativeWire.test(source) || inlineNativeProtocol.includes(source) || /^@deepseek-ai\/(?:cosmokit|schemastery)(?:\/|$)/.test(source)
        || /^@deepseek-ai\/dsh-[a-z0-9]+(?:-[a-z0-9]+)*\/remote$/.test(source)) return null
      throw new Error(`Native client value import requires its real ModuleLoader export: ${source}`)
    },
  }, {
    name: 'projects-strip-typert-json-schema',
    transform(code, id) {
      const normalized = id.split('?', 1)[0].replaceAll('\\', '/')
      if (!normalized.endsWith('/lib/typert.remote-client.js') || normalized.includes('/node_modules/')) return null
      const result = stripTypertClientJsonSchemas(code, ts)
      if (result.strippedCount === 0) return null
      return { code: result.code, map: null }
    },
  }, browserAssets],
})
const client = await readFile(resolve(buildRoot, 'client/client.cjs'), 'utf8')
await writeFile(resolve(generated, 'client.js'), `window.__ModuleLoader__.load({id:${JSON.stringify(packageName)},factory(require){const module={exports:{}};const exports=module.exports;\n${client}\nreturn module.exports;}});\n`)
for (const typeSubpathJs of ['lib/types/public-types.js', 'lib/types/stock/types.js']) {
  const source = await readFile(resolve(project, typeSubpathJs), 'utf8')
  const imported = ts.preProcessFile(source).importedFiles
  if (imported.length > 0) {
    throw new Error(`Type-only subpath ${typeSubpathJs} has unexpected runtime imports: ${imported.map(item => item.fileName).join(', ')}`)
  }
}
const gateResult = await verifyEmittedPackageImports({
  packageDir: project,
  manifest,
  platformModules: PLATFORM_MODULES,
  tsLib: ts,
  supportedDshRange,
})
manifest.peerDependencies = gateResult.verifiedPeerDependencies
await writeFile(resolve(project, 'package.json'), JSON.stringify(manifest, null, 2) + '\n')
const packOutput = JSON.parse(execFileSync('npm', ['pack', '--json', '--ignore-scripts', '--pack-destination', buildRoot], { cwd: project, encoding: 'utf8' }))
const packed = Array.isArray(packOutput) ? packOutput[0] : Object.values(packOutput)[0]
const tgz = resolve(buildRoot, packed.filename)
const sourceHashes = {}
async function hashSources(directory) {
  for (const item of await readdir(directory, { withFileTypes: true })) {
    const file = resolve(directory, item.name)
    if (item.isDirectory()) await hashSources(file)
    else if (item.isFile() && item.name !== '.DS_Store' && !item.name.endsWith('.node')) {
      sourceHashes[relative(project, file)] = createHash('sha256').update(await readFile(file)).digest('hex')
    }
  }
}
await hashSources(resolve(project, 'src'))
const sourcesFile = `SOURCES-${version}.json`
await writeFile(resolve(buildRoot, sourcesFile), JSON.stringify({ version, sourceHashes }, null, 2) + '\n')
const report = {
  version, stockCommit, selectedSdk: { version: stockInputs.version, commit: stockCommit },
  enginesDsh: supportedDshRange, tgz, sha256: createHash('sha256').update(await readFile(tgz)).digest('hex'),
  clientImports: gateResult.clientImports,
  verifiedNodePeers: gateResult.importedPeers,
  verifiedNodeDependencies: gateResult.importedDependencies,
  pluginFiles: packed.files.map(value => value.path),
  cssInputs: [...new Set(cssInputs)], assetInputs: [...new Set(assetInputs)],
  sdkEmissionRewrites,
  googleRewrites, bundledThirdParty,
  inlineNativeProtocol,
  nativeHostSources,
  sourceInputs: sourcesFile,
  buildScriptSha256: createHash('sha256').update(await readFile(fileURLToPath(import.meta.url))).digest('hex'),
  buildTools: stockInputs.tools,
  hostPatched: false, phase: 'Full migration candidate; runtime acceptance is separate',
}
await writeFile(resolve(buildRoot, 'BUILD.json'), JSON.stringify(report, null, 2) + '\n')
await writeFile(resolve(buildRoot, `BUILD-${version}.json`), JSON.stringify(report, null, 2) + '\n')
console.log(JSON.stringify({ version, tgz, sha256: report.sha256 }, null, 2))
}
} finally {
  if (checkOnly) await rm(buildRoot, { recursive: true, force: true })
}
}
