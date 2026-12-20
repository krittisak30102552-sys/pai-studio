import { readFile, readdir } from 'node:fs/promises'
import { join, relative, resolve, sep } from 'node:path'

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

const files = await collectFiles(distRoot)
const scripts = files.filter(file => /\.(?:js|mjs)$/i.test(file))
if (!scripts.length) throw new Error('No JavaScript bundles found in dist')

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

for (const entry of resolvedEntries) {
  try {
    await readFile(entry, 'utf8')
  } catch {
    throw new Error(`Referenced JavaScript asset is missing: ${relative(distRoot, entry)}`)
  }
}

const bundles = await Promise.all(scripts.map(async path => ({
  path,
  content: await readFile(path, 'utf8'),
})))

const workerBundles = bundles.filter(bundle => bundle.content.includes(modelId))
if (!workerBundles.length) {
  throw new Error(`Worker bundle does not include expected model ID: ${modelId}`)
}

if (/^true$/i.test(process.env.CI ?? 'false')) {
  if (!/^[a-f0-9]{40}$/i.test(expectedSha)) {
    throw new Error('CI production build is missing a full 40-character PAI_BUILD_SHA')
  }

  const entryHasSha = resolvedEntries.some(entry => {
    const bundle = bundles.find(item => item.path === entry)
    return bundle?.content.includes(expectedSha)
  })
  if (!entryHasSha) {
    throw new Error('Web entry bundle does not include the exact build SHA')
  }

  const workerHasSha = workerBundles.some(bundle => bundle.content.includes(expectedSha))
  if (!workerHasSha) {
    throw new Error('Whisper Worker bundle does not include the exact build SHA')
  }

  console.log(`Build identity verified: ${expectedSha}`)
} else {
  console.log(`Build identity: ${expectedSha || 'local (non-CI build)'}`)
}

console.log('Web entry bundle:', resolvedEntries.map(path => relative(distRoot, path)))
console.log('Whisper Worker bundle:', workerBundles.map(bundle => relative(distRoot, bundle.path)))
console.log('Build artifact inspection completed')
