import { MSG_ID_MAGIC_NUMBER } from "mavlink-mappings/dist/lib/magic-numbers.js";
import * as minimal from "mavlink-mappings/dist/lib/minimal.js";
import * as common from "mavlink-mappings/dist/lib/common.js";
import * as standard from "mavlink-mappings/dist/lib/standard.js";
import * as ardupilotmega from "mavlink-mappings/dist/lib/ardupilotmega.js";

const MAVLINK_V2_STX = 0xfd;
const MAVLINK_V1_STX = 0xfe;
const MAVLINK_V2_HEADER_SIZE = 10;
const MAVLINK_V1_HEADER_SIZE = 6;
const CRC_SIZE = 2;
const SIGNATURE_SIZE = 13;
const MAVLINK_IFLAG_SIGNED = 0x01;
const SUPPORTED_INCOMPAT_FLAGS = MAVLINK_IFLAG_SIGNED;

function buildMessageRegistry() {
  const registry = new Map();
  for (const dialect of [minimal, standard, common, ardupilotmega]) {
    for (const value of Object.values(dialect)) {
      if (typeof value !== "function" || !Object.hasOwn(value, "MSG_ID")) continue;
      if (!registry.has(value.MSG_ID)) registry.set(value.MSG_ID, value);
    }
  }
  return registry;
}

const MESSAGE_BY_ID = buildMessageRegistry();

function x25crc(bytes, start, trim, magic) {
  let crc = 0xffff;
  const digest = (byte) => {
    let tmp = (byte & 0xff) ^ (crc & 0xff);
    tmp = (tmp ^ (tmp << 4)) & 0xff;
    crc = (crc >> 8) ^ (tmp << 8) ^ (tmp << 3) ^ (tmp >> 4);
    crc &= 0xffff;
  };
  for (let i = start; i < bytes.length - trim; i++) digest(bytes[i]);
  digest(magic);
  return crc;
}

const READ_SCALAR = {
  char: (view, offset) => view.getUint8(offset),
  int8_t: (view, offset) => view.getInt8(offset),
  uint8_t: (view, offset) => view.getUint8(offset),
  int16_t: (view, offset) => view.getInt16(offset, true),
  uint16_t: (view, offset) => view.getUint16(offset, true),
  int32_t: (view, offset) => view.getInt32(offset, true),
  uint32_t: (view, offset) => view.getUint32(offset, true),
  int64_t: (view, offset) => view.getBigInt64(offset, true),
  uint64_t: (view, offset) => view.getBigUint64(offset, true),
  float: (view, offset) => view.getFloat32(offset, true),
  double: (view, offset) => view.getFloat64(offset, true),
};

function decodeField(field, view) {
  const scalarType = field.type.replace(/\[\]$/, "");
  const read = READ_SCALAR[scalarType];
  if (!read) return undefined;
  if (!field.length) return read(view, field.offset);

  const values = Array.from({ length: field.length }, (_, index) =>
    read(view, field.offset + index * field.size));
  if (scalarType !== "char") return values;

  const end = values.indexOf(0);
  return String.fromCharCode(...values.slice(0, end < 0 ? values.length : end));
}

function decodeMessage(MessageClass, bytes, payloadStart, payloadLength) {
  const paddedLength = Math.max(MessageClass.PAYLOAD_LENGTH, payloadLength);
  const payload = new Uint8Array(paddedLength);
  payload.set(bytes.subarray(payloadStart, payloadStart + payloadLength));
  const view = new DataView(payload.buffer);
  const message = new MessageClass();

  for (const field of MessageClass.FIELDS) {
    const value = decodeField(field, view);
    if (value !== undefined) message[field.name] = value;
  }
  return message;
}

function frameMetadata(bytes, offset, version) {
  if (version === 2) {
    const incompatFlags = bytes[offset + 2];
    return {
      headerSize: MAVLINK_V2_HEADER_SIZE,
      payloadLength: bytes[offset + 1],
      sequence: bytes[offset + 4],
      sysid: bytes[offset + 5],
      compid: bytes[offset + 6],
      msgid: bytes[offset + 7] | (bytes[offset + 8] << 8) | (bytes[offset + 9] << 16),
      incompatFlags,
      compatFlags: bytes[offset + 3],
      signed: Boolean(incompatFlags & MAVLINK_IFLAG_SIGNED),
    };
  }

  return {
    headerSize: MAVLINK_V1_HEADER_SIZE,
    payloadLength: bytes[offset + 1],
    sequence: bytes[offset + 2],
    sysid: bytes[offset + 3],
    compid: bytes[offset + 4],
    msgid: bytes[offset + 5],
    incompatFlags: 0,
    compatFlags: 0,
    signed: false,
  };
}

/**
 * Decode complete MAVLink frames contained in a WebSocket message.
 *
 * MAVLink 2 is preferred; MAVLink 1 is accepted as a compatibility fallback.
 * Valid messages from the minimal, standard, common, and ArduPilotMega dialects are
 * decoded. Unknown or unsupported messages are skipped without losing frame
 * synchronization. Signed frames are parsed and marked, but signature
 * verification remains the responsibility of the authenticated transport.
 */
export function decodeMavlinkBatch(arrayBuffer) {
  const bytes = arrayBuffer instanceof Uint8Array ? arrayBuffer : new Uint8Array(arrayBuffer);
  const frames = [];
  let offset = 0;

  while (offset < bytes.length) {
    const startByte = bytes[offset];
    const version = startByte === MAVLINK_V2_STX ? 2 : startByte === MAVLINK_V1_STX ? 1 : null;
    if (!version) {
      offset += 1;
      continue;
    }

    const minimumHeader = version === 2 ? MAVLINK_V2_HEADER_SIZE : MAVLINK_V1_HEADER_SIZE;
    if (offset + minimumHeader + CRC_SIZE > bytes.length) break;

    const meta = frameMetadata(bytes, offset, version);
    const signatureLength = meta.signed ? SIGNATURE_SIZE : 0;
    const unsignedFrameSize = meta.headerSize + meta.payloadLength + CRC_SIZE;
    const frameSize = unsignedFrameSize + signatureLength;
    if (offset + frameSize > bytes.length) break;

    if (version === 2 && (meta.incompatFlags & ~SUPPORTED_INCOMPAT_FLAGS) !== 0) {
      offset += frameSize;
      continue;
    }

    const magic = MSG_ID_MAGIC_NUMBER[meta.msgid];
    const checksumFrame = bytes.subarray(offset, offset + unsignedFrameSize);
    const checksumView = new DataView(
      checksumFrame.buffer,
      checksumFrame.byteOffset,
      checksumFrame.byteLength,
    );
    const receivedCrc = checksumView.getUint16(meta.headerSize + meta.payloadLength, true);
    const computedCrc = magic == null ? null : x25crc(checksumFrame, 1, CRC_SIZE, magic);
    if (computedCrc == null || receivedCrc !== computedCrc) {
      offset += 1;
      continue;
    }

    const MessageClass = MESSAGE_BY_ID.get(meta.msgid);
    if (MessageClass) {
      const message = decodeMessage(
        MessageClass,
        bytes,
        offset + meta.headerSize,
        meta.payloadLength,
      );
      frames.push({
        ...meta,
        version,
        messageName: MessageClass.MSG_NAME,
        message,
        signature: meta.signed
          ? bytes.slice(offset + unsignedFrameSize, offset + frameSize)
          : null,
        signatureVerified: false,
      });
    }

    offset += frameSize;
  }

  return frames;
}

export const MAVLINK_DIALECT_SUPPORT = Object.freeze({
  protocolVersions: [2, 1],
  dialects: ["minimal", "standard", "common", "ardupilotmega"],
  decodedMessageCount: MESSAGE_BY_ID.size,
});
