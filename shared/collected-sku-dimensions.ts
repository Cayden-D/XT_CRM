export type CollectedSkuDimension = { name: string; values: { name: string; image: string | null }[] }

export function collectedSkuDimensions(raw: unknown): CollectedSkuDimension[] {
  if (!Array.isArray(raw)) return []
  return raw.flatMap(dimension => {
    const name = typeof dimension?.name === 'string' ? dimension.name.trim() : ''
    if (!name || !Array.isArray(dimension.values)) return []
    const values = (dimension.values as { name?: unknown; image?: unknown }[]).flatMap(choice => {
      const name = typeof choice?.name === 'string' ? choice.name.trim() : ''
      return name ? [{ name, image: typeof choice.image === 'string' ? choice.image : null }] : []
    })
    return [{ name, values }]
  })
}

// Collector snapshots often store the entire combination in the generic 规格 field.
export const isCombinedLabel = (name: string, value: unknown, label: string) =>
  name === '规格' && typeof value === 'string' && value.trim() === label.trim()

export function collectedSkuAttributes(source: { sku_props?: unknown }, variant: { label?: unknown; attributes?: Record<string, string> | null }): Record<string, string> {
  if (!Array.isArray(source.sku_props) || !source.sku_props.length || typeof variant.label !== 'string') return {}
  const dimensions = collectedSkuDimensions(source.sku_props)
  const parts = variant.label.split(/[>＞]/).map(part => part.trim())
  if (dimensions.length !== source.sku_props.length || parts.length !== dimensions.length || parts.some(part => !part)) return {}
  const result = new Map<string, string>()
  for (const [index, dimension] of dimensions.entries()) {
    const { name } = dimension, value = parts[index]
    if (result.has(name) || dimension.values.filter(choice => choice.name === value).length !== 1) return {}
    const current = variant.attributes?.[name]
    if (current && current !== value && !isCombinedLabel(name, current, variant.label)) return {}
    result.set(name, value)
  }
  return Object.fromEntries(result)
}
