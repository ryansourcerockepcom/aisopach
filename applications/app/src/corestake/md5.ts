// MD5, only because the Open Cap Format asks for one beside each file name. Seals use SHA-256 (sha256.ts).

const S = [7, 12, 17, 22, 5, 9, 14, 20, 4, 11, 16, 23, 6, 10, 15, 21];
const K = Array.from({ length: 64 }, (_, i) => Math.floor(Math.abs(Math.sin(i + 1)) * 2 ** 32) >>> 0);

export function md5(text: string): string {
  const src = new TextEncoder().encode(text);
  const len = ((src.length + 8) >> 6) * 64 + 64;
  const b = new Uint8Array(len);
  b.set(src);
  b[src.length] = 0x80;
  const v = new DataView(b.buffer);
  v.setUint32(len - 8, (src.length * 8) >>> 0, true);
  v.setUint32(len - 4, Math.floor(src.length / 2 ** 29), true);
  const h = [0x67452301, 0xefcdab89, 0x98badcfe, 0x10325476];
  for (let o = 0; o < len; o += 64) {
    let [a, c, d, e] = [h[0]!, h[1]!, h[2]!, h[3]!];
    for (let i = 0; i < 64; i++) {
      const r = i >> 4;
      const f = r === 0 ? (c & d) | (~c & e) : r === 1 ? (e & c) | (~e & d) : r === 2 ? c ^ d ^ e : d ^ (c | ~e);
      const g = r === 0 ? i : r === 1 ? (5 * i + 1) % 16 : r === 2 ? (3 * i + 5) % 16 : (7 * i) % 16;
      const x = (a + f + K[i]! + v.getUint32(o + g * 4, true)) >>> 0;
      const s = S[r * 4 + (i % 4)]!;
      [a, e, d, c] = [e, d, c, (c + ((x << s) | (x >>> (32 - s)))) >>> 0];
    }
    [a, c, d, e].forEach((x, i) => (h[i] = (h[i]! + x) >>> 0));
  }
  const out = new DataView(new ArrayBuffer(16));
  h.forEach((x, i) => out.setUint32(i * 4, x, true));
  return [...new Uint8Array(out.buffer)].map((x) => x.toString(16).padStart(2, "0")).join("");
}
