// Which Instagram media types become articles on the site.
//
// The posting pipeline publishes each article as an image carousel. Anything
// posted by hand as a reel/video is not an article, so it never enters the
// journal — but it is still *reported* by the sync (never silently dropped).
export const VIDEO_MEDIA_TYPES = new Set(['VIDEO', 'REELS'])

export function isVideoMedia(mediaType) {
  // A missing type is treated as a still image (the Graph API omits the field
  // for plain images in some edge cases).
  if (!mediaType) return false
  return VIDEO_MEDIA_TYPES.has(String(mediaType).toUpperCase())
}
