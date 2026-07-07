# PROJECT-UAV `uav.c2.v1` Wire-Format and Serialization Strategy

**Document version:** 1.0  


## Detailed serialization and wire-format strategy

### 1 Decision in one sentence
Project-UAV shall **not** use text bit strings, hexadecimal/base16 strings, or base64 strings as the primary representation for high-rate telemetry. The system shall keep readable JSON objects for durable HTTP APIs, use compact batched JSON arrays as the initial WSS telemetry format, and move to **raw binary WebSocket payloads encoded with Protocol Buffers** only when a repeatable benchmark shows a real bandwidth or decode-cost problem. A manually designed fixed-width binary codec is a final, telemetry-only optimization—not the default architecture.

This distinction matters because “binary”, “hex”, “bit string”, “compression”, and “encryption” solve different problems. WebSocket provides a two-way message transport and permits both text and application-defined binary frames; the application must still define the bytes in each frame. [REF-02]

### 2 Do not force one format across the whole system
A single representation everywhere looks tidy on a whiteboard but is not a good operational design. Planning entities, commands, live telemetry, database records, audit history, and simulator messages have different requirements for readability, field evolution, latency, and queryability.

| System path | Recommended representation | Why |
|---|---|---|
| Browser → Mission API | HTTPS JSON objects | Human-readable, simple validation errors, stable CRUD semantics, easy browser tooling. |
| Mission API → PostgreSQL/PostGIS | Normal relational columns, JSONB only for bounded extensions, PostGIS geometry | Queryable, constrained, transactional data—not opaque telemetry blobs. |
| Simulator → Adapter | Existing simulator protocol, translated at the adapter boundary | Keeps simulator-specific framing out of the browser and core domain. |
| Adapter → Gateway → Browser telemetry | Compact batched JSON arrays initially; Protobuf binary frames after benchmark | High-rate latest-state delivery needs batching, coalescing, and predictable decode cost. |
| Browser → Command service | HTTPS JSON request initially; typed binary only if later justified | Commands are low-rate but high-consequence; clear validation and auditability outweigh shaving bytes. |
| Command status / alerts → Browser | WSS typed envelope; JSON initially or Protobuf alongside binary telemetry | Must be independently reliable, visible, and never coalesced like telemetry. |
| Historical telemetry/replay | Intentional event/time-series schema | Replay is a retention product decision, not an accidental side effect of live encoding. |

**Rule:** one *logical* `uav.c2.v1` contract may have multiple safe encodings by lane, but it must preserve the same message meaning, version rules, units, and validation behavior.

### 3 Binary bytes versus strings that describe bytes
The proposed `10110` idea is valid as a concept for a field inside a compact binary packet. It becomes inefficient when represented as text.

| Representation of 28 raw bytes | Example representation | Approximate payload before WebSocket/TLS overhead | Decision |
|---|---|---:|---|
| Raw binary bytes | `ArrayBuffer` / `Uint8Array` | 28 bytes | Best raw efficiency. |
| Hex/base16 text | `4F7A01...` | 56 ASCII bytes | Reject for live telemetry; each byte becomes two text characters. [REF-24] |
| Bit-string text | `010011110111...` | 224 ASCII bytes | Reject; each byte becomes eight text characters, plus parser work. |
| Base64 text | `T3oB...` | 40 ASCII bytes | Use only where a text-only channel is unavoidable; not the primary WSS telemetry lane. [REF-24] |
| JSON object | `{"uavId":101,...}` | Variable, commonly much larger | Appropriate for low-rate CRUD/debug, not per-UAV 30 Hz objects. |
| Compact JSON array | `[101,7,410182000,...]` | Variable, but no repeated field names | Recommended MVP telemetry representation. |

A hexadecimal string is useful in logs, packet captures, test vectors, and diagnostics. It is **not** a compression method. It represents the same byte with two readable characters. A bit string is even worse because it represents one byte with eight readable characters. RFC 4648 defines base encodings such as base16 and base64; these are textual representations of binary data, not replacements for a binary WebSocket payload. [REF-24]

### 4 Encoding, compression, and encryption are independent
| Concern | Question answered | Project-UAV rule |
|---|---|---|
| Serialization / encoding | How is a value represented as bytes? | JSON array, Protobuf, or a fixed-width custom record. |
| Framing | How are messages separated and typed? | WebSocket frame plus `uav.c2.v1` envelope: message type, version, sequence, timestamp, scope. |
| Compression | Can repeated patterns reduce transmitted bytes? | Benchmark first. JSON may compress well; already-compact binary numeric records often compress less and cost CPU. RFC 7692 defines WebSocket compression extensions. [REF-27] |
| Encryption / integrity | Can an observer read or alter traffic? | Use HTTPS/WSS with TLS. Custom bit packing, Protobuf, hex, and base64 are **not** security controls. |
| Authentication / authorization | Who may subscribe or issue a command? | Server-side identity and policy checks; never infer trust from an encoding choice. |

### 5 Candidate encodings and the actual decision

| Option | Advantages | Risks / costs | Project-UAV decision |
|---|---|---|---|
| Ordinary JSON objects | Extremely readable; browser-native; easiest first integration | Repeated property names, allocations, more parse work at high rate | Use for HTTP APIs, low-rate domain deltas, debug fixtures. Do not use one object per UAV per tick. |
| Compact batched JSON arrays | Easy to implement and inspect; avoids repeated property names; aligns with PRD | Positional schema must be rigorously documented | **Adopt now** for telemetry MVP. |
| JSON + WebSocket compression | Can shrink repetitive JSON | CPU, memory, latency, operational/security review; less benefit for random numeric payloads | Disabled by default for telemetry; enable only after benchmark and review. |
| MessagePack | Binary, JSON-like shapes, no `.proto` generation | Weaker compile-time contract than Protobuf; still another codec to own | Valid alternative, but do not introduce beside Protobuf without a clear reason. [REF-04] |
| CBOR | Standardized binary data model, supports typed binary values | Dynamic-map flexibility can dilute strict contract discipline | Optional interoperability format; not the preferred default telemetry contract. [REF-26] |
| Protocol Buffers | Typed schema, code generation, binary wire format, documented field evolution | Requires `.proto` ownership, generated artifacts, binary debugging workflow | **Preferred production binary upgrade**. [REF-03] [REF-25] |
| FlatBuffers | Potentially low allocation / direct access | More complexity than current stated capacity justifies | Defer unless measurement proves Protobuf is insufficient. [REF-05] |
| Custom fixed-width binary | Smallest predictable records; minimal decoder work | Highest specification/testing/evolution burden; easy to decode incorrectly | Conditional final optimization for telemetry only. |
| Arbitrary bit packing | Can shave individual bits | Non-byte alignment, complex signed ranges, fragile evolution, costly diagnostics | Avoid unless a measured byte budget makes it unavoidable. |
| Hex/base16/base64 strings | Easy to put in text logs | Larger than raw bytes; converts decode work into text parsing | Reject for primary telemetry transport. |

### 6 Recommended adoption path

```mermaid
flowchart TB
  decision{Which data path is this?}
  api[Durable API / planning data
Readable JSON object]
  telemetry{High-rate replaceable telemetry?}
  control[Command / status / alerts
Typed JSON first; Protobuf when shared binary contract helps]
  debug{Need fastest implementation and inspection?}
  arrays[Compact batched JSON arrays
MVP baseline]
  benchmark{Benchmark shows bandwidth or decode pressure?}
  proto[Protobuf binary over WSS
Production upgrade]
  fixed{Protobuf still misses measured budget?}
  custom[Fixed-width custom binary codec
Telemetry lane only]
  nohex[Do not use bit strings, hex/base16, or base64
as the primary live telemetry representation]

  decision -->|Planning, bootstrap, CRUD| api
  decision -->|Command, ACK, alert, domain delta| control
  decision -->|Live telemetry snapshot or delta| telemetry
  telemetry --> debug
  debug -->|Yes| arrays
  debug -->|No or later| benchmark
  arrays --> benchmark
  benchmark -->|No| arrays
  benchmark -->|Yes| proto
  proto --> fixed
  fixed -->|No| proto
  fixed -->|Yes, proven by profiling| custom
  decision -. avoid .-> nohex
```

1. **Current integration baseline:** native WSS, `uav.c2.v1`, compact batched JSON arrays, explicit index dictionary, strict schema validation, and binary-ready message abstraction.
2. **Benchmark gate:** measure at least 250 active UAVs, approximately 30 Hz source telemetry, realistic browser subscriptions, command traffic, reconnects, and map interaction.
3. **Production binary upgrade:** switch telemetry snapshot and telemetry delta codecs to Protobuf binary if evidence shows meaningful bandwidth or decode pressure.
4. **Custom codec gate:** only design a fixed-width binary layout if Protobuf still misses an explicitly measured budget and the fleet data model is stable enough to carry the maintenance cost.
5. **Never change by guesswork:** retain a benchmark fixture, decoder tests, test vectors, and a clear rollback path for every format change.

### 7 Data classification: what belongs in a live telemetry record
The most common mistake in compact protocols is to transmit every known field in every high-rate record. A packet should contain only values whose high-frequency change is operationally relevant.

| Put in high-rate telemetry record | Do **not** repeat in every telemetry record |
|---|---|
| UAV ID, swarm ID if dynamic, source sequence, capture timestamp | Tail number, vehicle type, display name, capabilities |
| Latitude, longitude, altitude, heading, ground speed, vertical speed | Route geometry, waypoint list, target metadata, zone polygons |
| Fuel/energy estimate, critical flags, current mode if it changes often | Mission task description, start/end planning window, command history |
| Freshness / health status, warning bitset or compact codes | Static policy, authorization, operator preferences, map styling |

`start`, `end`, route, target, waypoint, task, and area data are usually **durable mission or planning objects**. They should be sent through bootstrap, low-rate domain-change events, or command/task messages. They do not belong in every 30 Hz position record unless a specific real-time feature requires a compact reference such as `activeRouteId` or `activeTaskId`.

### 8 Stable numeric representation and scale factors
Do not send telemetry coordinates as arbitrary text strings or rely blindly on floating-point formatting. For a compact wire format, define a canonical scaled integer representation.

| Field | Recommended wire type | Scale / unit | Notes |
|---|---|---|---|
| `uavId` | `uint32` | Stable numeric identifier | 5 bits supports only 0–31 IDs; use a realistic identifier range. |
| `swarmId` | `uint16` or `uint32` | Stable numeric identifier | `0` may mean unassigned only if the contract reserves it. |
| `latitudeE7` | `int32` | degrees × 10,000,000 | Exact 0.0000001° resolution; validate latitude range separately. |
| `longitudeE7` | `int32` | degrees × 10,000,000 | Exact 0.0000001° resolution; validate longitude range separately. |
| `altitudeCm` | `int32` | centimetres relative to named datum | Contract must state the vertical datum such as EGM96; never leave it implied. |
| `headingCdeg` | `uint16` | centi-degrees, 0–35999 | 36000 is invalid unless a specific sentinel is defined. |
| `groundSpeedCms` | `uint16` or `uint32` | centimetres per second | Choose width from genuine platform maximum, not habit. |
| `verticalSpeedCms` | `int16` or `int32` | centimetres per second | Signed; zero/negative/positive semantics documented. |
| `fuelPermille` | `uint16` | 0–1000 ‰ | Use an explicit unknown sentinel or presence bit; do not overload zero. |
| `flags` | `uint16` / `uint32` bitset | Named bits | Reserve unused bits and publish a per-bit dictionary. |

Scaled integers give deterministic units and simple bounds checks. They also make a custom fixed layout easier to decode than arbitrary float/string fields. Use an explicit sentinel or presence bitmap for an unknown value; do not silently use `0` when zero is a meaningful measurement.

### 9 A byte-aligned fixed-width telemetry frame — only as an advanced option
The following is a candidate **telemetry-only** layout. It is not the baseline implementation and must not be adopted until its performance benefit is measured against Protobuf.

```mermaid
flowchart TB
  subgraph frame["TelemetryFrameV1 — raw binary WebSocket payload, big-endian"]
    header["Frame header<br/>
    magic: uint16, version: uint8, type: uint8, flags: uint16<br/>
    sourceSession: uint32, sequence: uint64, capturedAtMs: int64<br/>
    recordCount: uint16, recordSize: uint16"]

    record["Repeated UavStateV1 record — 28 bytes<br/>
    uavId: uint32, swarmId: uint16, latitudeE7: int32, longitudeE7: int32<br/>
    altitudeCm: int32, headingCdeg: uint16, groundSpeedCms: uint16<br/>
    verticalSpeedCms: int16, fuelPermille: uint16, flags: uint16"]

    extension["Optional extension section<br/>
    Only when frame flags declare it; versioned and length-prefixed"]

    header --> record --> extension
  end

  wire["WebSocket binary frame<br/>ArrayBuffer in browser"] --> header
  record --> decoder["Decoder checks: magic, version, record size, count, byte length, ranges, sequence"]
  decoder --> cache["Latest-state store keyed by UAV ID"]
  cache --> cesium["requestAnimationFrame direct Cesium updates"]
```

```text
TelemetryFrameV1 - raw WebSocket binary payload
Byte order: big-endian (network byte order)

Offset  Size  Field
0       2     magic                 uint16   0x5531 ("U1")
2       1     version               uint8    1
3       1     messageType           uint8    0x02 = telemetry_delta
4       2     flags                 uint16   presence/feature flags
6       4     sourceSessionId       uint32   changes when simulator source resets
10      8     sequence              uint64   monotonically increasing within source session
18      8     capturedAtUnixMs      int64    source capture time in UTC milliseconds
26      2     recordCount           uint16
28      2     recordSize            uint16   28 for UavStateV1
30      ...   records               repeated fixed-size UavStateV1
```

```text
UavStateV1 - 28 bytes per UAV
Byte order: big-endian

Offset  Size  Field
0       4     uavId                 uint32
4       2     swarmId               uint16
6       4     latitudeE7            int32
10      4     longitudeE7           int32
14      4     altitudeCm            int32
18      2     headingCdeg           uint16
20      2     groundSpeedCms        uint16
22      2     verticalSpeedCms      int16
24      2     fuelPermille          uint16
26      2     flags                 uint16
```

At 28 bytes per record, a 250-UAV full-state frame is about **7,000 bytes plus a 30-byte header**, before WebSocket/TLS overhead. At 30 frames per second, that is roughly **211 KB/s per subscribed browser** before overhead. Hex text would roughly double the raw payload; an ASCII `0`/`1` bit string would grow it by about eight times. These numbers justify binary bytes only when they are needed—but they also show why raw binary is fundamentally different from a hexadecimal string.

### 10 Why byte alignment is usually better than arbitrary bit packing
A bit-packed design might reserve exactly five bits for a small UAV ID, eleven bits for heading, or twelve bits for speed. That can save a few bytes, but it introduces costs:

- 5 bits support only 32 values. The moment the identifier range grows, the field layout changes.
- Bit offsets that cross byte boundaries are harder to implement and inspect in TypeScript, Go, Java, Rust, or Python.
- Signed numbers, sentinel values, optional fields, and schema evolution become fragile.
- Packet captures and test fixtures become harder to debug.
- A single shift in bit position can decode a valid-looking but wrong latitude, altitude, or flag.

Use a byte-aligned fixed layout first. Reserve optional extension flags and version fields. Only introduce non-byte-aligned bit packing when a benchmark shows that the byte savings are material and the field ranges are genuinely stable.

### 11 Decoder behavior and hard validation rules
A binary decoder must reject invalid input *before* it changes Redis latest state or a browser entity. It must check:

1. `magic`, `version`, and `messageType` are supported.
2. The buffer has at least the minimum header length.
3. `recordSize` is known for the declared version and `recordCount × recordSize` matches the remaining bytes exactly.
4. Source session and sequence rules accept the update as newer than the last accepted record or source frame.
5. Every scaled coordinate, heading, speed, fuel, and flag value is within contract bounds.
6. The record belongs to an authorized/known mission scope; unknown IDs follow a controlled discovery policy or are rejected.
7. The decoder imposes maximum frame size and record-count limits before allocating arrays.

```ts
// Illustrative browser-side fixed-width decoder shape.
// Use only if the project adopts the custom binary option.
function decodeTelemetryFrame(buffer: ArrayBuffer): TelemetryFrame {
  const view = new DataView(buffer);
  const BIG_ENDIAN = false;

  assert(view.byteLength >= 30, 'frame too short');
  assert(view.getUint16(0, BIG_ENDIAN) === 0x5531, 'bad magic');
  assert(view.getUint8(2) === 1, 'unsupported version');
  assert(view.getUint8(3) === 0x02, 'unexpected message type');

  const recordCount = view.getUint16(26, BIG_ENDIAN);
  const recordSize = view.getUint16(28, BIG_ENDIAN);
  assert(recordSize === 28, 'unexpected record size');
  assert(30 + recordCount * recordSize === view.byteLength, 'length mismatch');

  // Read fields using fixed offsets, validate ranges, then overwrite
  // only the newest valid state for each UAV ID in the external store.
  // Never place the decoded full fleet in broad React state.
  return parseAndValidate(view, recordCount, BIG_ENDIAN);
}
```

The `DataView` endianness flag must be explicit in every numeric read. The code above uses `false` for big-endian. A future codec change must never silently change byte order, field width, or the meaning of an existing field ID.

**JavaScript `uint64` note:** decode a `uint64` source session or sequence with `DataView.getBigUint64()` and retain it as a `bigint` (or a decimal string at API boundaries). A JavaScript `number` cannot represent every possible `uint64` value exactly.

### 12 Schema evolution rules
**For compact JSON arrays:** never reorder an existing index. Add a new envelope version or an explicit extension array/object. Publish the index dictionary with units, bounds, and compatibility rules.

**For Protobuf:** never reuse a field number for a different meaning; reserve removed field numbers/names; add optional fields rather than rewriting existing semantics. The Protocol Buffers encoding documentation describes how field numbers and wire types form the binary representation. [REF-25]

**For fixed-width custom binary:** a new version gets a new `version` value and a separately documented record layout. Existing version layouts remain decodable during the supported migration window. New optional data must use a declared extension mechanism or a new record version; do not insert bytes into the middle of a previously released record.

Every version must provide:

- A human-readable field dictionary.
- Formal schema/codec source and generated types where applicable.
- Valid and invalid test vectors.
- Golden binary/hex diagnostic fixtures for cross-language tests.
- Clear source-session, sequence, timestamp, and unknown-field behavior.
- Rollout and rollback compatibility notes for simulator, adapter, gateway, and browser versions.

### 13 Compact JSON baseline example

```json
[
  "telemetry_frame",
  1,
  942199,
  1720325663420,
  7,
  [
    [101, 7, 410182000, 289643000, 84250, 12340, 4480, -35, 721, 5],
    [102, 7, 410183000, 289645000, 84410, 12400, 4420, -28, 718, 1]
  ]
]
```

```text
Envelope indexes:
0=messageType, 1=version, 2=sequence, 3=capturedAtUnixMs, 4=missionNumericId, 5=records

Record indexes:
0=uavId, 1=swarmId, 2=latitudeE7, 3=longitudeE7, 4=altitudeCm,
5=headingCdeg, 6=groundSpeedCms, 7=verticalSpeedCms, 8=fuelPermille, 9=flags
```

This structure is the recommended initial implementation because it is easy to inspect in WebSocket tools and fixtures while avoiding repeated names such as `"latitude"`, `"longitude"`, and `"heading"` 250 times per frame. The contract must make the positional indexes as explicit as a binary layout.

### 14 Protobuf binary upgrade example

```proto
syntax = "proto3";
package uav.c2.v1;

message TelemetryFrame {
  uint32 version = 1;
  uint64 source_session_id = 2;
  uint64 sequence = 3;
  int64 captured_at_unix_ms = 4;
  uint32 mission_numeric_id = 5;
  repeated UavState uavs = 6;
}

message UavState {
  uint32 uav_id = 1;
  uint32 swarm_id = 2;
  sint32 latitude_e7 = 3;
  sint32 longitude_e7 = 4;
  sint32 altitude_cm = 5;
  uint32 heading_cdeg = 6;
  uint32 ground_speed_cms = 7;
  sint32 vertical_speed_cms = 8;
  uint32 fuel_permille = 9;
  uint32 flags = 10;
}
```

Protobuf is not automatically “the smallest possible format” for every data distribution. It is a better default binary upgrade because it formalizes schema ownership, provides generated codecs, and supports compatible evolution better than an improvised array of bit positions. Benchmark it against compact JSON arrays using the actual fleet fixtures and browser runtime.

### 15 Commands, alerts, and planning changes must not inherit telemetry shortcuts
Telemetry may keep only the newest state. Commands and alerts cannot. A command envelope needs at least `commandId`, `idempotencyKey`, issuer/context, target, command type, parameters, issue time, and response/status correlation. Its payload may vary by command type; this favors validated JSON or Protobuf/typed messages over one universal fixed-width telemetry record.

Planning mutations also need readable validation errors and optimistic-locking/version behavior. Keep them as HTTPS JSON objects initially. There is no material benefit in serializing a route polygon, a target name, a version conflict, and an HTTP validation error as a handcrafted bit string.

```mermaid
flowchart LR
  browser[Browser]
  api[Mission API]
  gateway[Realtime Gateway]
  adapter[Simulator Adapter]
  db[(PostgreSQL/PostGIS)]
  redis[(Redis latest state)]
  simulator[Simulator / UAV source]

  browser -->|HTTPS JSON objects
planning, routes, targets, bootstrap| api
  api -->|relational rows + geometry
not serialized telemetry blobs| db
  browser <-->|WSS compact JSON arrays initially
or Protobuf binary after benchmark| gateway
  gateway <-->|snapshot + current state| redis
  adapter -->|normalize + validate
canonical telemetry frame| redis
  adapter <-->|simulator-specific protocol| simulator
  browser -->|HTTPS JSON command request
or typed binary later if justified| api
  api -->|canonical command + ACK correlation| adapter
```

### 16 Compression policy
WebSocket compression should not be enabled merely because payloads are JSON. RFC 7692 specifies compression extensions for WebSocket, but compression shifts cost from bandwidth to CPU/memory and can make tail latency and resource behavior harder to reason about. [REF-27]

- Benchmark **JSON with compression off**, **JSON with compression on**, and **Protobuf with compression off** under the same 250-UAV / 30 Hz workload.
- Measure p50/p95/p99 encode/decode time, bytes on wire, browser main-thread time, gateway CPU, memory, queue depth, and command-status latency.
- Do not allow a compression setting to make command or alert traffic wait behind a large telemetry compression job.
- Treat compression configuration as a deployable, observable feature flag with a rollback path.

### 17 Benchmark and adoption gates
A format change is accepted only with reproducible evidence.

| Benchmark question | Measure | Upgrade decision |
|---|---|---|
| Is compact JSON array telemetry within browser budget? | Frame decode + validation + store update p95; requestAnimationFrame p95; React render count | Keep JSON if map remains responsive and telemetry processing is comfortably inside budget. |
| Is network delivery the actual bottleneck? | Serialized bytes/frame, egress per subscribed browser, queue/coalescing count | Consider Protobuf only if payload volume is a meaningful source of pressure. |
| Is binary decoding cheaper in the real browser? | Decode p95/p99, GC/allocation profile, CPU while panning/zooming/selecting | Adopt Protobuf only when the end-to-end profile improves—not merely message size. |
| Does a custom fixed codec beat Protobuf enough to justify ownership? | Payload size, decode cost, implementation complexity, test burden, rollout risk | Adopt only with clear material benefit and stable field model. |
| Does compression improve the system end-to-end? | Bytes saved versus CPU, latency, memory, operational predictability | Enable only with documented gain and no command/control regression. |

**Initial quantitative gates:** do not change format until the 250-UAV / 30 Hz test shows a material issue such as sustained browser frame degradation, p95 telemetry processing outside the project’s per-frame budget, persistent gateway queue growth, or egress limits that cannot be addressed by subscription scoping/coalescing. Before adopting a custom codec, prove that Protobuf does not meet the required budget under the same test conditions.

### 18 Final serialization decision

```text
Use now:
- HTTPS JSON objects for durable mission API, planning CRUD, and initial commands.
- Native WSS + compact batched JSON arrays for live telemetry.
- Explicit `uav.c2.v1` envelope, numeric scales, field-index dictionary, version, session, sequence, timestamp, and validation rules.

Use after measured need:
- Protobuf binary payloads over WSS for telemetry snapshots and delta frames.

Use only after stronger measured need:
- A byte-aligned fixed-width custom telemetry codec, isolated behind the codec package.

Do not use as primary live telemetry:
- ASCII bit strings, hex/base16 strings, base64 strings, per-UAV JSON objects, or database-row writes at 30 Hz.
```

The architecture must optimize the **end-to-end operational path**, not only byte count. Batching, scoped subscriptions, newest-state coalescing, direct Cesium rendering, safe command lanes, and clear durable ownership usually produce more value than inventing a bit layout too early.

### 19 References
- **[REF-02]** [RFC 6455: The WebSocket Protocol](https://www.rfc-editor.org/rfc/rfc6455)
- **[REF-03]** [Protocol Buffers Documentation: Overview](https://protobuf.dev/overview/)
- **[REF-04]** [MessagePack format specification](https://github.com/msgpack/msgpack/blob/master/spec.md)
- **[REF-05]** [FlatBuffers Documentation](https://flatbuffers.dev/)
- **[REF-24]** [RFC 4648: The Base16, Base32, and Base64 Data Encodings](https://www.rfc-editor.org/rfc/rfc4648)
- **[REF-25]** [Protocol Buffers Encoding Guide](https://protobuf.dev/programming-guides/encoding/)
- **[REF-26]** [RFC 8949: Concise Binary Object Representation (CBOR)](https://www.rfc-editor.org/rfc/rfc8949)
- **[REF-27]** [RFC 7692: Compression Extensions for WebSocket](https://www.rfc-editor.org/rfc/rfc7692)

