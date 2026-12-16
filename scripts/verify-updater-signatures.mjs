// Verify every updater signature (*.sig) under the given folder against the public key in
// src-tauri/tauri.conf.json, the way the installed app will. Fails if the signing secret
// in CI and the committed public key are not a pair, before a release can go out.
//
//   node scripts/verify-updater-signatures.mjs src-tauri/target
import { createHash, createPublicKey, verify } from "node:crypto";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";

const conf = JSON.parse(readFileSync(new URL("../src-tauri/tauri.conf.json", import.meta.url), "utf8"));
const b64lines = (s) => Buffer.from(s.trim(), "base64").toString("utf8").trim().split(/\r?\n/);

// minisign public key: "Ed" + key id (8) + Ed25519 key (32)
const pk = Buffer.from(b64lines(conf.plugins.updater.pubkey)[1], "base64");
const keyId = pk.subarray(2, 10);
const publicKey = createPublicKey({ key: Buffer.concat([Buffer.from("302a300506032b6570032100", "hex"), pk.subarray(10)]), format: "der", type: "spki" });
const hex = (b) => Buffer.from(b).reverse().toString("hex").toUpperCase();

function* sigs(dir) {
  for (const e of readdirSync(dir)) {
    const p = join(dir, e);
    if (statSync(p).isDirectory()) yield* sigs(p);
    else if (e.endsWith(".sig") && p.includes(join("release", "bundle"))) yield p;
  }
}

let n = 0;
let bad = 0;
for (const file of sigs(process.argv[2] ?? "src-tauri/target")) {
  n++;
  const [, sigLine, trusted, globalLine] = b64lines(readFileSync(file, "utf8"));
  const sig = Buffer.from(sigLine, "base64"); // alg (2) + key id (8) + signature (64)
  const alg = sig.subarray(0, 2).toString();
  const data = readFileSync(file.slice(0, -4));
  const message = alg === "ED" ? createHash("blake2b512").update(data).digest() : data;
  const comment = trusted.replace(/^trusted comment: /, "");
  const problems = [];
  if (!sig.subarray(2, 10).equals(keyId)) problems.push(`signed with key ${hex(sig.subarray(2, 10))}, but tauri.conf.json has key ${hex(keyId)}`);
  else if (!verify(null, message, publicKey, sig.subarray(10))) problems.push("signature does not match the file");
  else if (!verify(null, Buffer.concat([sig.subarray(10), Buffer.from(comment)]), publicKey, Buffer.from(globalLine, "base64"))) problems.push("trusted comment signature is invalid");
  if (problems.length) {
    bad++;
    console.log(`::error::${file}: ${problems.join("; ")}`);
  } else console.log(`ok  ${file}`);
}
if (!n) {
  console.log("::error::no updater signatures found");
  process.exit(1);
}
if (bad) {
  console.log(`${bad} of ${n} signatures failed. The TAURI_SIGNING_PRIVATE_KEY secret must be the private half of plugins.updater.pubkey (see docs/releasing.md).`);
  process.exit(1);
}
console.log(`${n} signature(s) verified with key ${hex(keyId)}.`);
