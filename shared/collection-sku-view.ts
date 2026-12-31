import { collectedSkuAttributes, collectedSkuDimensions, isCombinedLabel } from './collected-sku-dimensions.js'

type VariantFields = { label: string; image_url: string | null; attributes: Record<string, string> }
type SkuRow<Variant> = { variant: Variant; label: string; attributes: Record<string, string> }
type SkuGroup<Variant> = { key: string | null; label: string; image: string | null; rows: SkuRow<Variant>[] }
const styleName = /^(款式|色款|颜色|色系|色号|型号|版本|款型|color|colour|style|model)$/i

/** Use the seller's dimension order and visit only combinations that were actually collected. */
export function collectionSkuView<Variant extends VariantFields>(skuProps: unknown, variants: Variant[], source: string) {
  const dimensions = collectedSkuDimensions(skuProps)
  const rows = variants.map(variant => {
    const attributes = Object.fromEntries(Object.entries(variant.attributes ?? {}).filter(([name, value]) =>
      typeof value === 'string' && value.trim() && !isCombinedLabel(name, value, variant.label)))
    return { variant, attributes: { ...attributes, ...collectedSkuAttributes({ sku_props: skuProps }, variant) } }
  })
  const names = [...new Set([...dimensions.map(prop => prop.name), ...rows.flatMap(row => Object.keys(row.attributes))])]
  const style = names.find(name => styleName.test(name)) ?? (dimensions.length > 1 ? dimensions[0].name : null)
  const styleDimension = dimensions.find(prop => prop.name === style)
  const specDimensions = dimensions.filter(prop => prop.name !== style)
  const templateOrder = new Map(styleDimension?.values.map((value, index) => [value.name, index]))
  const orderBySpec = specDimensions.map(prop => [prop.name, new Map(prop.values.map((value, index) => [value.name, index]))] as const)
  const groups = new Map<string | null, SkuGroup<Variant>>()

  const legacyParts = rows.map(({ variant }) => variant.label.split(/[>＞]/).map(part => part.trim()))
  const structuredLegacy = legacyParts.filter(parts => parts.length >= 2 && parts.every(Boolean))
  const legacyStyle = source === '1688' && !style && !dimensions.length &&
    structuredLegacy.length > legacyParts.length / 2 &&
    new Set(structuredLegacy.map(parts => parts[0])).size < structuredLegacy.length

  for (const [index, row] of rows.entries()) {
    const { variant, attributes } = row
    const parts = legacyParts[index]
    const namedStyle = style ? attributes[style]?.trim() || null : null
    const firstDimensionMatches = styleDimension && styleDimension === dimensions[0] && templateOrder.has(parts[0])
    const sourceLabelStyle = !namedStyle && (legacyStyle || firstDimensionMatches) &&
      parts.length >= 2 && parts.every(Boolean) ? parts[0] : null
    const key = namedStyle ?? sourceLabelStyle
    const group = groups.get(key) ?? {
      key, label: key ?? '其他规格',
      image: key === null ? null : styleDimension?.values.find(choice => choice.name === key)?.image ?? null,
      rows: [],
    }
    if (key !== null && !group.image) group.image = variant.image_url
    const specs = key !== null && style ? names.filter(name => name !== style && attributes[name]) : []
    const label = sourceLabelStyle ? parts.slice(1).join(' / ')
      : specs.length === 1 ? attributes[specs[0]]
      : specs.length > 1 ? specs.map(name => `${name}：${attributes[name]}`).join(' · ')
      : key !== null && variant.label.trim() === key ? '默认规格' : variant.label
    group.rows.push({ variant, label, attributes })
    groups.set(key, group)
  }

  const groupPosition = (key: string | null) => key === null ? Number.MAX_SAFE_INTEGER : templateOrder.get(key) ?? Number.MAX_SAFE_INTEGER - 1
  const ordered = [...groups.values()].sort((a, b) => groupPosition(a.key) - groupPosition(b.key))
  for (const group of ordered) group.rows.sort((a, b) => {
    for (const [name, positions] of orderBySpec) {
      const position = (row: SkuRow<Variant>) => positions.get(row.attributes[name]) ?? Number.MAX_SAFE_INTEGER
      const diff = position(a) - position(b)
      if (diff) return diff
    }
    return 0
  })
  const styleCount = ordered.filter(group => group.key !== null).length
  return { groups: ordered, styleCount, styleLabel: style ?? '款式', specLabel: specDimensions.length === 1 ? specDimensions[0].name : '规格' }
}
