export const PROJECT="demo-bkk-cutz-acceptance";
export function requireLocalDemo(env=process.env) {
  if(env.GCLOUD_PROJECT!==PROJECT || (env.GOOGLE_CLOUD_PROJECT && env.GOOGLE_CLOUD_PROJECT!==PROJECT))
    throw new Error("Acceptance test requires the fixed demo project");
  for(const [name,port] of [["FIRESTORE_EMULATOR_HOST",8080],["FIREBASE_AUTH_EMULATOR_HOST",9099],["FIREBASE_STORAGE_EMULATOR_HOST",9199]]) {
    if(!["127.0.0.1:"+port,"localhost:"+port].includes(env[name])) throw new Error("Acceptance test requires local "+name);
  }
}
