import { createHash } from "node:crypto";
import { lstatSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

export const DEMO_PROJECT = "demo-bkk-cutz-recovery";
export function safeDemoEnvironment(env = process.env) {
  for (const name of ["GCLOUD_PROJECT","GOOGLE_CLOUD_PROJECT"]) {
    if (env[name] && env[name] !== DEMO_PROJECT) throw new Error("Refusing non-demo project: " + name);
  }
  for (const name of ["FIRESTORE_EMULATOR_HOST","FIREBASE_AUTH_EMULATOR_HOST","FIREBASE_STORAGE_EMULATOR_HOST"]) {
    if (!/^(127\.0\.0\.1|localhost):[1-9]\d{0,4}$/.test(env[name] || "")) {
      throw new Error("Missing loopback emulator: " + name);
    }
    const port = Number(env[name].split(":").at(-1));
    if (port>65535) throw new Error("Invalid emulator port: " + name);
  }
}
export function sha256(value) { return createHash("sha256").update(value).digest("hex"); }
// File-level verification of the native emulator export, without exposing contents.
export function fingerprintExport(root) {
  const records = [];
  function walk(relative) {
    const path = join(root,relative);
    const info=lstatSync(path);
    if (info.isSymbolicLink()) throw new Error("Unexpected symlink in backup: " + relative);
    if (info.isDirectory()) {
      for (const entry of readdirSync(path).sort()) walk(relative ? relative + "/" + entry : entry);
    } else if (info.isFile()) {
      const bytes=readFileSync(path);
      records.push({path:relative,bytes:bytes.length,sha256:sha256(bytes)});
    } else {
      throw new Error("Unsupported backup file type: " + relative);
    }
  }
  walk("");
  if (!records.some(r=>r.path==="firebase-export-metadata.json")) throw new Error("Backup manifest is missing");
  const metadata=JSON.parse(readFileSync(join(root,"firebase-export-metadata.json"),"utf8"));
  for (const service of ["firestore","auth","storage"]) {
    if (!metadata[service] || !records.some(r=>r.path.startsWith(service+"_export/") || r.path.startsWith(service+"/"))) {
      // Native CLI versions may name export directories different ways; use the manifest path if provided.
      const path=metadata[service]?.path;
      if (typeof path!=="string" || path.startsWith("/") || path.split(/[\\/]/).some(p=>p==="..") ||
          !records.some(r=>r.path===path||r.path.startsWith(path+"/")))
        throw new Error("Missing export for " + service);
    }
  }
  return records.sort((a,b)=>a.path<b.path?-1:a.path>b.path?1:0);
}
export function verifyExport(root, expected) {
  const actual=fingerprintExport(root);
  if(JSON.stringify(actual)!==JSON.stringify(expected)) throw new Error("Backup content changed or is incomplete");
  return actual.length;
}
