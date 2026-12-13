// Which Instagram media types become articles on the site.
//
// Every post is an article, in the same carousel format: image posts, carousel
// albums, and reels/videos (a reel is a one-slide story with an inline video
// player). Nothing published on Instagram is silently left out.
export const VIDEO_MEDIA_TYPES = new Set(['VIDEO', 'REELS'])

export function isVideoMedia(mediaType) {
  // A missing type is treated as a still image (the Graph API omits the field
  // for plain images in some edge cases).
  if (!mediaType) return false
  return VIDEO_MEDIA_TYPES.has(String(mediaType).toUpperCase())
}

// A slide is playable video when the entry says so, or when its stored file is
// an mp4 (older entries did not carry a media_type).
export function slideIsVideo(slide, entry) {
  if (slide?.kind === 'video') return true
  if (isVideoMedia(entry?.media_type)) return true
  return /\.mp4$/i.test(String(slide?.file || ''))
}
