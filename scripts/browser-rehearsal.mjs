import {spawnSync} from "node:child_process";
import {resolve} from "node:path";
import {PROJECT} from "../acceptance/safety.mjs";
if(process.argv.length!==2)throw new Error("Browser rehearsal only supports fixed demo project");
const env={...process.env,GCLOUD_PROJECT:PROJECT,GOOGLE_CLOUD_PROJECT:PROJECT,VITE_FIREBASE_PROJECT_ID:PROJECT,
  VITE_FIREBASE_API_KEY:"demo-key",VITE_FIREBASE_AUTH_DOMAIN:PROJECT+".firebaseapp.com",VITE_FIREBASE_STORAGE_BUCKET:PROJECT+".appspot.com",
  VITE_FIREBASE_MESSAGING_SENDER_ID:"1234567890",VITE_FIREBASE_APP_ID:"1:1234567890:web:demo",VITE_FIREBASE_VAPID_KEY:""};
for(const name of ["GOOGLE_APPLICATION_CREDENTIALS","FIREBASE_TOKEN","FIREBASE_CONFIG","GOOGLE_GHA_CREDS_PATH","CLOUDSDK_AUTH_CREDENTIAL_FILE_OVERRIDE",
  "FIRESTORE_EMULATOR_HOST","FIREBASE_AUTH_EMULATOR_HOST","FIREBASE_STORAGE_EMULATOR_HOST","STORAGE_EMULATOR_HOST"])delete env[name];
const output=spawnSync(process.platform==="win32"?"npx.cmd":"npx",["--yes","firebase-tools@14","emulators:exec","--only","auth,firestore,functions,storage",
  "--config","firebase.acceptance.json","--project",PROJECT,"node functions/acceptance-seed.cjs && node browser/flow.mjs"],
  {cwd:resolve(import.meta.dirname,".."),env,stdio:"inherit",timeout:480000,shell:false});
if(output.error)throw output.error;
if(output.status!==0)throw new Error("Browser rehearsal failed: "+output.status);
