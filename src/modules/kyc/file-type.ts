export interface DetectedImage {
  mime: 'image/jpeg' | 'image/png';
  ext: 'jpg' | 'png';
}

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

/**
 * Decides what a file really is by reading its first bytes. The filename and the Content-Type sent
 * by the client are ignored because both can be faked. Only JPEG and PNG photos are accepted.
 */
export function sniffImage(buf: Buffer): DetectedImage | null {
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return { mime: 'image/jpeg', ext: 'jpg' };
  }
  if (buf.length >= 8 && PNG_SIGNATURE.every((byte, i) => buf[i] === byte)) {
    return { mime: 'image/png', ext: 'png' };
  }
  return null;
}
