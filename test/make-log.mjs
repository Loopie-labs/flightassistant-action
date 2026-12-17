// Writes a tiny file with the PX4 ULog header so the CLI accepts it as a .ulg (self-test only).
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

const MAGIC = Buffer.from([0x55, 0x4c, 0x6f, 0x67, 0x01, 0x12, 0x35, 0x01]);
for (const path of process.argv.slice(2)) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, Buffer.concat([MAGIC, Buffer.alloc(64, path.length % 251)]));
}
