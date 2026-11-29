/**
 * Compare two native-core surfaces and explain what an upgrade broke.
 */

function levenshtein(a, b) {
  const rows = a.length + 1
  const cols = b.length + 1
  const matrix = Array.from({ length: rows }, () => new Array(cols).fill(0))
  for (let i = 0; i < rows; i += 1) matrix[i][0] = i
  for (let j = 0; j < cols; j += 1) matrix[0][j] = j
  for (let i = 1; i < rows; i += 1) {
    for (let j = 1; j < cols; j += 1) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1
      matrix[i][j] = Math.min(matrix[i - 1][j] + 1, matrix[i][j - 1] + 1, matrix[i - 1][j - 1] + cost)
    }
  }
  return matrix[rows - 1][cols - 1]
}

/** Suggest a rename when a removed method has a close replacement in the same class. */
export function suggestRenames(removed, added) {
  const suggestions = []
  for (const method of removed) {
    let best = null
    for (const candidate of added) {
      const distance = levenshtein(method, candidate)
      const longest = Math.max(method.length, candidate.length)
      const score = 1 - distance / longest
      if (score >= 0.7 && (!best || score > best.score)) best = { method, candidate, score }
    }
    if (best) suggestions.push(best)
  }
  return suggestions
}

export function diffSurfaces(baseline, current) {
  const report = {
    baseline: { capturedAt: baseline.capturedAt, corePath: baseline.corePath },
    current: { capturedAt: current.capturedAt, corePath: current.corePath },
    exports: { removed: [], added: [] },
    classes: { removed: [], added: [] },
    methods: { removed: [], added: [] },
    suggestions: [],
  }

  const baseExports = new Set(baseline.exports ?? [])
  const nextExports = new Set(current.exports ?? [])
  for (const name of baseExports) if (!nextExports.has(name)) report.exports.removed.push(name)
  for (const name of nextExports) if (!baseExports.has(name)) report.exports.added.push(name)

  const baseClasses = baseline.classes ?? {}
  const nextClasses = current.classes ?? {}
  for (const name of Object.keys(baseClasses)) if (!nextClasses[name]) report.classes.removed.push(name)
  for (const name of Object.keys(nextClasses)) if (!baseClasses[name]) report.classes.added.push(name)

  const removedMethods = []
  const addedMethods = []
  for (const [className, baseMethods] of Object.entries(baseClasses)) {
    const next = nextClasses[className]
    if (!next) continue
    for (const scope of ['static', 'proto']) {
      const before = new Set(baseMethods[scope] ?? [])
      const after = new Set(next[scope] ?? [])
      for (const method of before) {
        if (!after.has(method)) {
          removedMethods.push({ class: className, scope, method })
          report.methods.removed.push(`${className}.${method}`)
        }
      }
      for (const method of after) {
        if (!before.has(method)) {
          addedMethods.push({ class: className, scope, method })
          report.methods.added.push(`${className}.${method}`)
        }
      }
    }
  }

  for (const className of Object.keys(baseClasses)) {
    const removed = removedMethods.filter((entry) => entry.class === className).map((entry) => entry.method)
    const added = addedMethods.filter((entry) => entry.class === className).map((entry) => entry.method)
    if (!removed.length || !added.length) continue
    for (const suggestion of suggestRenames(removed, added)) {
      report.suggestions.push({ class: className, from: suggestion.method, to: suggestion.candidate, score: Number(suggestion.score.toFixed(2)) })
    }
  }

  report.ok = report.classes.removed.length === 0 && report.methods.removed.length === 0
  return report
}
