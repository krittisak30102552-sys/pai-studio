import { readFile } from 'node:fs/promises'

for (const [label, path] of [
  ['All dependencies', process.argv[2]],
  ['Production dependencies only', process.argv[3]],
]) {
  if (!path) continue
  let report
  try {
    report = JSON.parse(await readFile(path, 'utf8'))
  } catch (error) {
    console.log(`\n${label}: audit report unavailable (${error.message})`)
    continue
  }

  const metadata = report.metadata?.vulnerabilities ?? {}
  console.log(`\n${label}`)
  console.log(
    `Totals: info=${metadata.info ?? 0}, low=${metadata.low ?? 0}, moderate=${metadata.moderate ?? 0}, high=${metadata.high ?? 0}, critical=${metadata.critical ?? 0}`
  )

  for (const [name, item] of Object.entries(report.vulnerabilities ?? {})) {
    const via = (item.via ?? [])
      .map(entry => typeof entry === 'string' ? entry : entry.title ?? entry.name ?? 'advisory')
      .join('; ')
    console.log(
      `- ${name}: severity=${item.severity}; direct=${item.isDirect}; range=${item.range}; fixAvailable=${JSON.stringify(item.fixAvailable ?? null)}; via=${via}`
    )
  }
}
