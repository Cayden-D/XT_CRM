import { Parser } from 'htmlparser2'
import { platformSaleValues } from '../../shared/1688-skus.js'

/** Album paths and their CDN URLs identify the same picture, even when a CDN query or host differs. */
export function billingImageKey(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  try {
    const url = new URL(raw.startsWith('img/') ? `https://cbu01.alicdn.com/${raw}` : raw.startsWith('//') ? `https:${raw}` : raw)
    if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password) return null
    if (/^cbu\d+\.alicdn\.com$/.test(url.hostname) && url.pathname.startsWith('/img/ibank/')) return url.pathname
    return `${url.hostname}${url.pathname}${url.search}`
  } catch { return null }
}

/** Read only the submitted image fields; titles, source URLs and category metadata cannot add to a bill. */
export function publishedImageKeys(values: Record<string, any>): Set<string> {
  const keys = new Set<string>()
  const add = (value: unknown) => { const key = billingImageKey(value); if (key) keys.add(key) }
  const walk = (value: unknown) => {
    if (typeof value === 'string') {
      if (/^(https?:\/\/|\/\/|img\/)/.test(value)) add(value)
      if (value.includes('<')) {
        const parser = new Parser({ onopentag(name, attrs) { if (name === 'img') add(attrs.src) } }, { decodeEntities: true })
        parser.write(value); parser.end()
      }
    } else if (Array.isArray(value)) value.forEach(walk)
    else if (value && typeof value === 'object') Object.values(value).forEach(walk)
  }
  walk({ primaryPicture: values.primaryPicture?.imageList, description: values.description })
  // The platform attaches SKU pictures to sale values. skuTable picture fields are read-only metadata.
  const { saleProp } = platformSaleValues(values)
  if (saleProp && typeof saleProp === 'object') {
    for (const choices of Object.values(saleProp)) if (Array.isArray(choices)) for (const choice of choices) add(choice?.imgUrl)
  }
  return keys
}
