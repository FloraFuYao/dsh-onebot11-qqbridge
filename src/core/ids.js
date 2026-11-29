/** Helpers shared by uid/uin resolution. */

export function mapValue(container, key) {
  if (!container || key === undefined || key === null) return ''
  try {
    if (typeof container.get === 'function') {
      const hit = container.get(key) ?? container.get(String(key))
      return hit ?? ''
    }
    return container[key] ?? ''
  } catch {
    return ''
  }
}

export function validId(value) {
  const text = String(value ?? '')
  if (!text || text === '0' || text.includes('*')) return ''
  return text
}
