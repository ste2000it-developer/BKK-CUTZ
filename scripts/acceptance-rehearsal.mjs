import {spawnSync} from "node:child_process";
import {resolve} from "node:path";
import {PROJECT} from "../acceptance/safety.mjs";
if(process.argv.length!==2)throw new Error("Acceptance rehearsal only supports its fixed local demo project.");
const env={...process.env,GCLOUD_PROJECT:PROJECT,GOOGLE_CLOUD_PROJECT:PROJECT};
for(const name of ["GOOGLE_APPLICATION_CREDENTIALS","FIREBASE_TOKEN","FIREBASE_CONFIG","GOOGLE_GHA_CREDS_PATH","CLOUDSDK_AUTH_CREDENTIAL_FILE_OVERRIDE",
  "FIRESTORE_EMULATOR_HOST","FIREBASE_AUTH_EMULATOR_HOST","FIREBASE_STORAGE_EMULATOR_HOST","STORAGE_EMULATOR_HOST"])delete env[name];
const result=spawnSync(process.platform==="win32"?"npx.cmd":"npx",["--yes","firebase-tools@14","emulators:exec","--only","auth,firestore,functions,storage",
  "--config","firebase.acceptance.json","--project",PROJECT,
  "node functions/acceptance-seed.cjs && npx vitest run --config acceptance/vitest.config.ts"],
  {cwd:resolve(import.meta.dirname,".."),env,stdio:"inherit",timeout:480000,shell:false});
if(result.error)throw result.error;
if(result.status!==0)throw new Error("Local acceptance rehearsal failed: "+result.status);
