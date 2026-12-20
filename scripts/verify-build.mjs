import { readFile, readdir } from 'node:fs/promises'
import { dirname, join, relative, resolve, sep } from 'node:path'

const expectedSha = (
  process.env.PAI_BUILD_SHA ??
  process.env.GITHUB_SHA ??
  ''
).trim().toLowerCase()

const modelId = 'onnx-community/whisper-tiny_timestamped'
const distRoot = resolve('dist')

async function collectFiles(directory) {
  const entries = await readdir(directory, { withFileTypes: true })
  const output = []

  for (const entry of entries) {
    const path = join(directory, entry.name)
    if (entry.isDirectory()) output.push(...await collectFiles(path))
    else output.push(path)
  }

  return output
}

async function collectImportGraph(entry, knownFiles, visited = new Set()) {
  if (visited.has(entry)) return []
  visited.add(entry)

  const content = await readFile(entry, 'utf8')
  const output = [{ path: entry, content }]
  const importPattern = /\b(?:from\s*|import\s*\(\s*)["']([^"']+\.js(?:\?[^"']*)?)["']/g

  for (const match of content.matchAll(importPattern)) {
    const specifier = match[1].split('?')[0]
    if (!specifier.startsWith('.')) continue

    const imported = resolve(dirname(entry), specifier)
    if (!knownFiles.has(imported)) continue
    output.push(...await collectImportGraph(imported, knownFiles, visited))
  }

  return output
}

const files = await collectFiles(distRoot)
const scripts = files.filter(file => /\.(?:js|mjs)$/i.test(file))
if (!scripts.length) throw new Error('No JavaScript bundles found in dist')

const knownScripts = new Set(scripts)
const htmlPath = join(distRoot, 'index.html')
const html = await readFile(htmlPath, 'utf8')
const scriptRefs = [...html.matchAll(/<script[^>]+src=["']([^"']+\.js)["']/gi)]
if (!scriptRefs.length) throw new Error('index.html does not reference a JavaScript entry bundle')

const resolvedEntries = scriptRefs.map(match => {
  const raw = match[1]
  const clean = raw.replace(/^\/pai-studio\//, '').replace(/^\//, '')
  const path = resolve(distRoot, clean)
  if (!path.startsWith(distRoot + sep)) throw new Error(`Unsafe asset path: ${raw}`)
  return path
})

const webGraph = []
for (const entry of resolvedEntries) {
  if (!knownScripts.has(entry)) {
    throw new Error(`Referenced JavaScript asset is missing: ${relative(distRoot, entry)}`)
  }
  webGraph.push(...await collectImportGraph(entry, knownScripts))
}

const allBundles = await Promise.all(scripts.map(async path => ({
  path,
  content: await readFile(path, 'utf8'),
})))

const workerCandidates = allBundles.filter(bundle => bundle.content.includes(modelId))
if (!workerCandidates.length) {
  throw new Error(`No active Worker bundle includes expected model ID: ${modelId}`)
}

const workerGraph = []
for (const candidate of workerCandidates) {
  workerGraph.push(...await collectImportGraph(candidate.path, knownScripts))
}

if (/^true$/i.test(process.env.CI ?? 'false')) {
  if (!/^[a-f0-9]{40}$/i.test(expectedSha)) {
    throw new Error('CI production build is missing a full 40-character PAI_BUILD_SHA')
  }

  if (!webGraph.some(bundle => bundle.content.includes(expectedSha))) {
    throw new Error('Web entry dependency graph does not include the exact build SHA')
  }

  if (!workerGraph.some(bundle => bundle.content.includes(expectedSha))) {
    throw new Error('Whisper Worker dependency graph does not include the exact build SHA')
  }

  console.log(`Build identity verified: ${expectedSha}`)
} else {
  console.log(`Build identity: ${expectedSha || 'local (non-CI build)'}`)
}

console.log('Web entry bundles:', resolvedEntries.map(path => relative(distRoot, path)))
console.log('Whisper Worker bundles:', workerCandidates.map(bundle => relative(distRoot, bundle.path)))
console.log('Build artifact inspection completed')
