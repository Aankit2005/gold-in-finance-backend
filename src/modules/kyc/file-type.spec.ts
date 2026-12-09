import { sniffImage } from './file-type';

describe('sniffImage', () => {
  it('recognises JPEG and PNG by their first bytes', () => {
    expect(sniffImage(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]))).toEqual({ mime: 'image/jpeg', ext: 'jpg' });
    expect(sniffImage(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00]))).toEqual({ mime: 'image/png', ext: 'png' });
  });

  it('rejects scripts, PDFs, GIFs, empty and truncated data even if named .jpg', () => {
    expect(sniffImage(Buffer.from('<?php echo 1; ?>'))).toBe(null);
    expect(sniffImage(Buffer.from('%PDF-1.7'))).toBe(null);
    expect(sniffImage(Buffer.from('GIF89a'))).toBe(null);
    expect(sniffImage(Buffer.from('<html><script>alert(1)</script>'))).toBe(null);
    expect(sniffImage(Buffer.alloc(0))).toBe(null);
    expect(sniffImage(Buffer.from([0xff, 0xd8]))).toBe(null);
    expect(sniffImage(Buffer.from([0x89, 0x50, 0x4e, 0x47]))).toBe(null);
  });
});
