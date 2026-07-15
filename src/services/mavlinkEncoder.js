const MAVLINK_V2_STX = 0xfd;
const MAVLINK_V2_HEADER_SIZE = 10;
const CRC_SIZE = 2;

const WRITE_SCALAR = {
  char: (view, offset, value) => view.setUint8(offset, Number(value) || 0),
  int8_t: (view, offset, value) => view.setInt8(offset, Number(value) || 0),
  uint8_t: (view, offset, value) => view.setUint8(offset, Number(value) || 0),
  int16_t: (view, offset, value) => view.setInt16(offset, Number(value) || 0, true),
  uint16_t: (view, offset, value) => view.setUint16(offset, Number(value) || 0, true),
  int32_t: (view, offset, value) => view.setInt32(offset, Number(value) || 0, true),
  uint32_t: (view, offset, value) => view.setUint32(offset, Number(value) || 0, true),
  int64_t: (view, offset, value) => view.setBigInt64(offset, BigInt(value ?? 0), true),
  uint64_t: (view, offset, value) => view.setBigUint64(offset, BigInt(value ?? 0), true),
  float: (view, offset, value) => view.setFloat32(offset, Number(value), true),
  double: (view, offset, value) => view.setFloat64(offset, Number(value), true),
};

function x25Accumulate(crc, byte) {
  let tmp = (byte & 0xff) ^ (crc & 0xff);
  tmp = (tmp ^ (tmp << 4)) & 0xff;
  return ((crc >> 8) ^ (tmp << 8) ^ (tmp << 3) ^ (tmp >> 4)) & 0xffff;
}

function writeField(field, message, view) {
  const scalarType = field.type.replace(/\[\]$/, "");
  const write = WRITE_SCALAR[scalarType];
  if (!write) throw new Error(`Unsupported MAVLink field type: ${field.type}`);
  const value = message[field.name];
  if (!field.length) {
    write(view, field.offset, value ?? 0);
    return;
  }

  const values = scalarType === "char" && typeof value === "string"
    ? Array.from(value, character => character.charCodeAt(0))
    : Array.from(value ?? []);
  for (let index = 0; index < field.length; index += 1) {
    write(view, field.offset + index * field.size, values[index] ?? 0);
  }
}

/** Encode a generated mavlink-mappings message as an unsigned MAVLink 2 frame. */
export function encodeMavlinkV2(message, {
  sequence = 0,
  systemId = 254,
  componentId = 190,
} = {}) {
  const MessageClass = message?.constructor;
  if (!MessageClass || !Number.isInteger(MessageClass.MSG_ID) || !Array.isArray(MessageClass.FIELDS)) {
    throw new TypeError("A mavlink-mappings message instance is required");
  }
  if (MessageClass.PAYLOAD_LENGTH > 255) {
    throw new RangeError(`MAVLink 2 payload is too large: ${MessageClass.PAYLOAD_LENGTH}`);
  }

  const payload = new Uint8Array(MessageClass.PAYLOAD_LENGTH);
  const payloadView = new DataView(payload.buffer);
  for (const field of MessageClass.FIELDS) writeField(field, message, payloadView);

  const frame = new Uint8Array(MAVLINK_V2_HEADER_SIZE + payload.length + CRC_SIZE);
  frame[0] = MAVLINK_V2_STX;
  frame[1] = payload.length;
  frame[2] = 0;
  frame[3] = 0;
  frame[4] = sequence & 0xff;
  frame[5] = systemId & 0xff;
  frame[6] = componentId & 0xff;
  frame[7] = MessageClass.MSG_ID & 0xff;
  frame[8] = (MessageClass.MSG_ID >> 8) & 0xff;
  frame[9] = (MessageClass.MSG_ID >> 16) & 0xff;
  frame.set(payload, MAVLINK_V2_HEADER_SIZE);

  let crc = 0xffff;
  for (let index = 1; index < MAVLINK_V2_HEADER_SIZE + payload.length; index += 1) {
    crc = x25Accumulate(crc, frame[index]);
  }
  crc = x25Accumulate(crc, MessageClass.MAGIC_NUMBER);
  const checksumOffset = MAVLINK_V2_HEADER_SIZE + payload.length;
  frame[checksumOffset] = crc & 0xff;
  frame[checksumOffset + 1] = (crc >> 8) & 0xff;
  return frame;
}
