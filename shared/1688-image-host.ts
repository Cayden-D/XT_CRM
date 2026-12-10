/** The 1688 detail editor also stores raster pictures on this exact CDN host. */
export function isGviewProductImage(url: URL) {
  return url.hostname === 'gview.alicdn.com' && /\.(?:jpe?g|png|webp|gif|avif|bmp)$/i.test(url.pathname)
}
