// 槽位函数。必须是纯函数、必须只依赖 (salt, key)——这两点是 TP050/TP051 的前提。
//
// 用 murmur3 x86_32 而不是 FNV-1a：FNV 的低位分布很差，而槽位恰好取的是 `% buckets`，
// 也就是低位。项目里既然有一条「分布均匀性」的统计规则，就得先让自己过得了它。
const C1 = 0xcc9e2d51;
const C2 = 0x1b873593;
const encoder = new TextEncoder();

export function murmur3_32(input, seed = 0) {
  const bytes = typeof input === 'string' ? encoder.encode(input) : input;
  const len = bytes.length;
  let h = seed >>> 0;

  const nblocks = len >> 2;
  for (let i = 0; i < nblocks; i += 1) {
    const o = i * 4;
    let k = (bytes[o] | (bytes[o + 1] << 8) | (bytes[o + 2] << 16) | (bytes[o + 3] << 24)) >>> 0;
    k = Math.imul(k, C1) >>> 0;
    k = ((k << 15) | (k >>> 17)) >>> 0;
    k = Math.imul(k, C2) >>> 0;
    h = (h ^ k) >>> 0;
    h = ((h << 13) | (h >>> 19)) >>> 0;
    h = (Math.imul(h, 5) + 0xe6546b64) >>> 0;
  }

  let k1 = 0;
  const tail = nblocks * 4;
  switch (len & 3) {
    case 3:
      k1 ^= bytes[tail + 2] << 16;
      k1 ^= bytes[tail + 1] << 8;
      k1 ^= bytes[tail];
      k1 = Math.imul(k1 >>> 0, C1) >>> 0;
      k1 = ((k1 << 15) | (k1 >>> 17)) >>> 0;
      k1 = Math.imul(k1, C2) >>> 0;
      h = (h ^ k1) >>> 0;
      break;
    case 2:
      k1 ^= bytes[tail + 1] << 8;
      k1 ^= bytes[tail];
      k1 = Math.imul(k1 >>> 0, C1) >>> 0;
      k1 = ((k1 << 15) | (k1 >>> 17)) >>> 0;
      k1 = Math.imul(k1, C2) >>> 0;
      h = (h ^ k1) >>> 0;
      break;
    case 1:
      k1 ^= bytes[tail];
      k1 = Math.imul(k1 >>> 0, C1) >>> 0;
      k1 = ((k1 << 15) | (k1 >>> 17)) >>> 0;
      k1 = Math.imul(k1, C2) >>> 0;
      h = (h ^ k1) >>> 0;
      break;
    default:
      break;
  }

  h = (h ^ len) >>> 0;
  h = (h ^ (h >>> 16)) >>> 0;
  h = Math.imul(h, 0x85ebca6b) >>> 0;
  h = (h ^ (h >>> 13)) >>> 0;
  h = Math.imul(h, 0xc2b2ae35) >>> 0;
  h = (h ^ (h >>> 16)) >>> 0;
  return h >>> 0;
}

/** salt 决定「这是哪个 flag 的槽位空间」，key 决定「这个用户落在哪一格」。 */
export function slotOf(salt, key, buckets) {
  if (!Number.isInteger(buckets) || buckets < 2) {
    throw new RangeError(`buckets 必须是 >= 2 的整数，收到 ${buckets}`);
  }
  const seed = murmur3_32(String(salt));
  return murmur3_32(String(key), seed) % buckets;
}
