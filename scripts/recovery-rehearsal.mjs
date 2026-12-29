// Never point this command at a real Firebase project. It creates and destroys only
// a fixed local demo emulator, using synthetic receipts, users and slip bytes.
import { spawnSync } from "node:child_process";
import { mkdtempSync, chmodSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { DEMO_PROJECT, fingerprintExport, verifyExport } from "./recovery-artifact.mjs";

if (process.argv.length!==2) throw new Error("This drill accepts no project, credentials or import arguments.");
const root=resolve(import.meta.dirname,"..");
const directory=mkdtempSync(join(tmpdir(),"bkk-cutz-recovery-"));
chmodSync(directory,0o700);
const exportDir=join(directory,"native-backup");
const baseline=join(directory,"baseline.json");
const env={...process.env,GCLOUD_PROJECT:DEMO_PROJECT,GOOGLE_CLOUD_PROJECT:DEMO_PROJECT,BKK_RECOVERY_BASELINE:baseline};
for(const name of ["GOOGLE_APPLICATION_CREDENTIALS","FIREBASE_TOKEN","FIREBASE_CONFIG","GOOGLE_GHA_CREDS_PATH","CLOUDSDK_AUTH_CREDENTIAL_FILE_OVERRIDE",
  "FIRESTORE_EMULATOR_HOST","FIREBASE_AUTH_EMULATOR_HOST","FIREBASE_STORAGE_EMULATOR_HOST","STORAGE_EMULATOR_HOST"]) delete env[name];
function execute(options,mode) {
  const args=["--yes","firebase-tools@14","emulators:exec","--only","auth,firestore,storage",
    "--project",DEMO_PROJECT,"--config","firebase.recovery.json",...options,"node functions/recovery-demo.cjs "+mode];
  const result=spawnSync(process.platform==="win32"?"npx.cmd":"npx",args,{
    cwd:root,env,stdio:"inherit",timeout:360000,shell:false,
  });
  if(result.error)throw result.error;
  if(result.status!==0)throw new Error("Demo emulator "+mode+" failed: "+result.status);
}
try {
  console.log("1/3: seed local demo and export Firestore, Authentication, and Storage");
  execute(["--export-on-exit="+exportDir],"seed");
  if(!existsSync(baseline))throw new Error("Original snapshot fingerprint is missing");
  const manifest=fingerprintExport(exportDir);
  writeFileSync(join(directory,"export-checksums.json"),JSON.stringify(manifest,null,2),{mode:0o600,flag:"wx"});
  console.log("2/3: verify "+verifyExport(exportDir,manifest)+" backup files");
  console.log("3/3: start fresh local demo, import backup, compare records and retry financial operations");
  execute(["--import="+exportDir],"verify");
  verifyExport(exportDir,manifest);
  console.log("RECOVERY REHEARSAL PASSED: export, import, content comparison and restored financial locks");
} finally {
  rmSync(directory,{recursive:true,force:true});
}
