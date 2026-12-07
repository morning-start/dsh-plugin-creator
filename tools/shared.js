import { join } from 'node:path'
/** Small helpers several tools need. */

export function definedOnly(args) {
  return Object.fromEntries(Object.entries(args).filter(([, value]) => value !== undefined && value !== null))
}

export function folderName(packageName) {
  const base = packageName.includes('/') ? packageName.slice(packageName.lastIndexOf('/') + 1) : packageName
  return base.length > 0 ? base : 'dsh-plugin-new'
}

export function renderCheck(value) {
  const lines = [`${value.target}: ${value.summary.fail} fail, ${value.summary.warn} warn, ${value.summary.pass} pass`]
  const findings = value.checks.filter(check => check.status !== 'pass')
  if (findings.length === 0) {
    lines.push('Every structural check passed.')
  } else {
    for (const check of findings) lines.push(`${check.status.toUpperCase()} ${check.id}: ${check.message}`)
  }
  return lines.join('\n')
}

export function renderNew(value) {
  const lines = [
    `Created ${value.dest}`,
    `Files: ${value.files.join(', ')}`,
    `Check: ${value.checks.fail} fail, ${value.checks.warn} warn, ${value.checks.pass} pass`,
  ]
  for (const finding of value.checks.findings) lines.push(`  ${finding}`)
  if (value.warnings.length > 0) {
    lines.push('Before shipping:')
    for (const warning of value.warnings) lines.push(`  - ${warning}`)
  }
  return lines.join('\n')
}
