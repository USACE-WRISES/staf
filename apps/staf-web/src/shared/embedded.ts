// A saved photo as a page may draw it. The tools write a photo into the assessment file as image data
// (the page scripts downscale it to a JPEG data address), so an address that is anything else, a web
// address or a path, was not written by them. It is never put in an image tag: opening a file asks no
// other computer for anything, and the file's own photos are drawn as before.

/** An address that carries its own image: ``data:image/...;base64,...``. */
const EMBEDDED_IMAGE = /^data:image\/[a-z0-9.+-]+;base64,/i

/** What a row says in place of a photo whose image is not in the file. */
export const PHOTO_NOT_SHOWN = 'This photo is not in the file itself, so it is not shown.'

/** True for a photo whose image is in the file itself. */
export function isEmbeddedImage(uri: unknown): uri is string {
  return typeof uri === 'string' && EMBEDDED_IMAGE.test(uri)
}
