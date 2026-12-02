// Lightweight, zero-dependency read-only Protobuf wire-format decoder
// for Antigravity conversation `steps.metadata` and `gen_metadata.data`.

const utf8Decoder = new TextDecoder('utf-8', { fatal: false });

/**
 * Decode an unsigned varint from `buf` starting at `offset` using BigInt
 * so 64-bit timestamps and large integer values never overflow JS 32-bit bitwise ops.
 * @param {Uint8Array} buf
 * @param {number} offset
 * @returns {{ value: number, nextOffset: number } | null}
 */
export function decodeVarint(buf, offset) {
  let result = 0n;
  let shift = 0n;
  let pos = offset;
  const len = buf.length;

  while (pos < len) {
    const byte = buf[pos++];
    result |= BigInt(byte & 0x7f) << shift;
    if ((byte & 0x80) === 0) {
      return { value: Number(result), nextOffset: pos };
    }
    shift += 7n;
    if (shift > 70n) {
      return null;
    }
  }
  return null;
}

/**
 * Decode UTF-8 bytes to string safely.
 * @param {Uint8Array} buf
 * @returns {string}
 */
export function bytesToUtf8(buf) {
  if (!buf || buf.length === 0) return '';
  return utf8Decoder.decode(buf);
}

/**
 * Decode top-level protobuf wire fields from a Buffer/Uint8Array.
 * @param {Uint8Array | Buffer | null | undefined} buffer
 * @returns {Array<{ field: number, wireType: number, value: number | Uint8Array }>}
 */
export function decodeFields(buffer) {
  if (!buffer || buffer.length === 0) return [];
  const buf = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
  const fields = [];
  let pos = 0;
  const len = buf.length;

  while (pos < len) {
    const tagRes = decodeVarint(buf, pos);
    if (!tagRes) break;
    pos = tagRes.nextOffset;
    const tag = tagRes.value;
    if (!Number.isFinite(tag) || tag <= 0) break;

    const field = Math.floor(tag / 8);
    const wireType = tag & 7;

    if (wireType === 0) {
      const valRes = decodeVarint(buf, pos);
      if (!valRes) break;
      pos = valRes.nextOffset;
      fields.push({ field, wireType, value: valRes.value });
    } else if (wireType === 1) {
      if (pos + 8 > len) break;
      fields.push({ field, wireType, value: buf.subarray(pos, pos + 8) });
      pos += 8;
    } else if (wireType === 2) {
      const lenRes = decodeVarint(buf, pos);
      if (!lenRes || lenRes.value < 0) break;
      pos = lenRes.nextOffset;
      if (pos + lenRes.value > len) break;
      fields.push({ field, wireType, value: buf.subarray(pos, pos + lenRes.value) });
      pos += lenRes.value;
    } else if (wireType === 5) {
      if (pos + 4 > len) break;
      fields.push({ field, wireType, value: buf.subarray(pos, pos + 4) });
      pos += 4;
    } else {
      break;
    }
  }
  return fields;
}

/**
 * Parse `steps.metadata` protobuf blob.
 * @param {Uint8Array | Buffer | null | undefined} blob
 */
export function parseStepMetadata(blob) {
  const result = {
    createdAtSec: null,
    modelEnum: null,
    inputTokens: 0,
    outputTokens: 0,
    cacheReadTokens: 0,
    responseId: '',
    hasUsage: false,
  };
  if (!blob || blob.length === 0) return result;

  let stepModelEnum = null;
  let stepResponseId = '';
  let usageModelEnum = null;
  let usageResponseId = '';

  for (const f of decodeFields(blob)) {
    if (f.field === 1 && f.wireType === 2) {
      for (const tf of decodeFields(f.value)) {
        if (tf.field === 1 && tf.wireType === 0) {
          result.createdAtSec = tf.value;
          break;
        }
      }
    } else if (f.field === 9 && f.wireType === 2) {
      result.hasUsage = true;
      for (const uf of decodeFields(f.value)) {
        if (uf.field === 1 && uf.wireType === 0) {
          usageModelEnum = uf.value;
        } else if (uf.field === 2 && uf.wireType === 0) {
          result.inputTokens = uf.value;
        } else if (uf.field === 3 && uf.wireType === 0) {
          result.outputTokens = uf.value;
        } else if (uf.field === 5 && uf.wireType === 0) {
          result.cacheReadTokens = uf.value;
        } else if (uf.field === 7 && uf.wireType === 2 && !usageResponseId) {
          usageResponseId = bytesToUtf8(uf.value);
        }
      }
    } else if (f.field === 11 && f.wireType === 0) {
      stepModelEnum = f.value;
    } else if (f.field === 35 && f.wireType === 2) {
      stepResponseId = bytesToUtf8(f.value);
    }
  }

  result.modelEnum = usageModelEnum ?? stepModelEnum;
  result.responseId = usageResponseId || stepResponseId;
  return result;
}

/**
 * Parse `gen_metadata.data` protobuf blob.
 * @param {Uint8Array | Buffer | null | undefined} blob
 */
export function parseGenMetadata(blob) {
  if (!blob || blob.length === 0) return [];
  const entries = [];

  for (const f of decodeFields(blob)) {
    if (f.field !== 1 || f.wireType !== 2) continue;

    let modelEnum = null;
    let usageEnum = null;
    let responseId = '';
    let rawModelId = '';
    let displayName = '';

    for (const sf of decodeFields(f.value)) {
      if (sf.field === 3 && sf.wireType === 0) {
        modelEnum = sf.value;
      } else if (sf.field === 19 && sf.wireType === 2) {
        rawModelId = bytesToUtf8(sf.value);
      } else if (sf.field === 21 && sf.wireType === 2) {
        displayName = bytesToUtf8(sf.value);
      } else if (sf.field === 4 && sf.wireType === 2) {
        for (const uf of decodeFields(sf.value)) {
          if (uf.field === 1 && uf.wireType === 0 && usageEnum === null) {
            usageEnum = uf.value;
          } else if (uf.field === 7 && uf.wireType === 2 && !responseId) {
            responseId = bytesToUtf8(uf.value);
          }
        }
      }
    }

    const resolvedEnum = modelEnum ?? usageEnum;
    if (rawModelId || displayName || responseId || resolvedEnum !== null) {
      entries.push({
        modelEnum: resolvedEnum,
        responseId,
        rawModelId,
        displayName,
      });
    }
  }

  return entries;
}
