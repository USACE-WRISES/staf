// A saved photo as a page may draw it. The tools write a photo into the assessment file as image data
// (the page scripts downscale it to a JPEG data address), so an address that is anything else, a web
// address or a path, was not written by them. It is never put in an image tag: opening a file asks no
// other computer for anything, and the file's own photos are drawn as before.

/** An address that carries its own image: ``data:image/...;base64,...``. */
const EMBEDDED_IMAGE = /^data:image\/[a-z0-9.+-]+;base64,/i

/** What a row says in place of a photo that is not saved in the file as an image. */
export const PHOTO_NOT_SHOWN = 'This photo is not saved in the file as an image, so it is not shown.'

/** The tile drawn in its place: a grey square reading "Not shown", an image of its own, so the row's
 * scripts count it with the photos (metric-rows.js counts the strip's images). */
export const NOT_SHOWN_TILE = 'data:image/svg+xml;base64,'
  + 'PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHZpZXdCb3g9IjAgMCA1NCA1NCI+PHJlY3Qgd2lkdGg9IjU0IiBoZWlnaHQ9IjU0IiBmaWxsPSIjZWVm'
  + 'MWY2Ii8+PHRleHQgeD0iMjciIHk9IjI1IiBmb250LWZhbWlseT0iQXJpYWwsIEhlbHZldGljYSwgc2Fucy1zZXJpZiIgZm9udC1zaXplPSI5IiBmaWxsPSIjNGE1NTY3IiB0'
  + 'ZXh0LWFuY2hvcj0ibWlkZGxlIj5Ob3Q8L3RleHQ+PHRleHQgeD0iMjciIHk9IjM2IiBmb250LWZhbWlseT0iQXJpYWwsIEhlbHZldGljYSwgc2Fucy1zZXJpZiIgZm9udC1z'
  + 'aXplPSI5IiBmaWxsPSIjNGE1NTY3IiB0ZXh0LWFuY2hvcj0ibWlkZGxlIj5zaG93bjwvdGV4dD48L3N2Zz4='

/** A saved address as a link may carry it: a web address (http or https), or null. An evidence record's
 * source address is written by the tools as one; a file can hold anything there, and nothing else is
 * made a link, on the page or in a PDF. */
export function webAddress(address: unknown): string | null {
  return typeof address === 'string' && /^https?:\/\/[^\s]+$/i.test(address.trim()) ? address.trim() : null
}

/** True for a photo whose image is in the file itself. */
export function isEmbeddedImage(uri: unknown): uri is string {
  return typeof uri === 'string' && EMBEDDED_IMAGE.test(uri)
}
