import { MavLinkProtocolV1, MavLinkProtocolV2 } from "node-mavlink";
import { common } from "mavlink-mappings";

export function globalPositionMessage(overrides = {}) {
  const message = new common.GlobalPositionInt();
  Object.assign(message, {
    timeBootMs: 1000,
    lat: 409769000,
    lon: 288146000,
    alt: 2500000,
    relativeAlt: 150000,
    vx: 300,
    vy: 400,
    vz: -50,
    hdg: 9000,
    ...overrides,
  });
  return message;
}

export function mavlinkFrame(message, { systemId = 1, componentId = 1, sequence = 0, version = 2 } = {}) {
  const Protocol = version === 1 ? MavLinkProtocolV1 : MavLinkProtocolV2;
  return new Protocol(systemId, componentId).serialize(message, sequence);
}

export function decodedFrame(message, options = {}) {
  return {
    version: options.version ?? 2,
    sequence: options.sequence ?? 0,
    sysid: options.systemId ?? 1,
    compid: options.componentId ?? 1,
    messageName: message.constructor.MSG_NAME,
    message,
    signed: options.signed ?? false,
    signatureVerified: options.signatureVerified ?? false,
  };
}
