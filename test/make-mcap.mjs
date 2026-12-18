// Generates a minimal valid zstd-compressed .mcap with boundary telemetry + bulk camera image frames (self-test only).
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import zlib from "node:zlib";

const MAGIC = Buffer.from([0x89, 0x4d, 0x43, 0x41, 0x50, 0x30, 0x0d, 0x0a]);
const encStr = (s) => {
  const b = Buffer.from(s, "utf8");
  const h = Buffer.allocUnsafe(4);
  h.writeUInt32LE(b.byteLength, 0);
  return Buffer.concat([h, b]);
};
const encRec = (op, p) => {
  const h = Buffer.allocUnsafe(9);
  h.writeUInt8(op, 0);
  h.writeBigUInt64LE(BigInt(p.byteLength), 1);
  return Buffer.concat([h, p]);
};
const encSchema = (id, name) =>
  encRec(3, Buffer.concat([Buffer.from([id & 0xff, (id >> 8) & 0xff]), encStr(name), encStr("ros2msg"), encStr("float32 x\n")]));
const encChannel = (id, schemaId, topic) => {
  const h = Buffer.allocUnsafe(4);
  h.writeUInt16LE(id, 0);
  h.writeUInt16LE(schemaId, 2);
  return encRec(4, Buffer.concat([h, encStr(topic), encStr("cdr"), Buffer.alloc(4)]));
};
const encMsg = (cid, seq, payload) => {
  const h = Buffer.allocUnsafe(22);
  h.writeUInt16LE(cid, 0);
  h.writeUInt32LE(seq, 2);
  h.writeBigUInt64LE(1_000_000_000n + BigInt(seq) * 1000n, 6);
  h.writeBigUInt64LE(1_000_000_000n + BigInt(seq) * 1000n, 14);
  return encRec(5, Buffer.concat([h, payload]));
};

const outPath = process.argv[2] || "flight-logs/companion.mcap";
mkdirSync(dirname(outPath), { recursive: true });

const hdr = encRec(1, Buffer.concat([encStr("ros2"), encStr("selftest")]));
const s1 = encSchema(1, "px4_msgs/msg/VehicleLocalPosition");
const s2 = encSchema(2, "sensor_msgs/msg/Image");
const c1 = encChannel(0, 1, "/fmu/out/vehicle_local_position");
const c2 = encChannel(1, 2, "/camera/image_raw");

const bulkCamera = Buffer.alloc(24 * 1024, 0x55);
const dataSec = Buffer.concat([
  MAGIC,
  hdr,
  s1,
  s2,
  c1,
  c2,
  encMsg(1, 0, bulkCamera),
  encMsg(0, 0, Buffer.from([1, 2, 3, 4])),
  encMsg(0, 1, Buffer.from([5, 6, 7, 8])),
]);
const de = Buffer.allocUnsafe(4);
de.writeUInt32LE(zlib.crc32(dataSec) >>> 0, 0);
const dataEnd = encRec(15, de);
const footPre = Buffer.alloc(25);
footPre.writeUInt8(2, 0);
footPre.writeBigUInt64LE(20n, 1);
const footPay = Buffer.alloc(20);
footPay.writeUInt32LE(zlib.crc32(footPre) >>> 0, 16);

writeFileSync(outPath, Buffer.concat([dataSec, dataEnd, encRec(2, footPay), MAGIC]));
