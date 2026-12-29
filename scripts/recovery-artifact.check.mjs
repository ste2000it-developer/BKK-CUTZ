import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync, rmSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { DEMO_PROJECT, safeDemoEnvironment, fingerprintExport, verifyExport } from "./recovery-artifact.mjs";
function fixture() {
  const path=mkdtempSync(join(tmpdir(),"bkk-recovery-test-"));
  const meta={};
  for(const name of ["firestore","auth","storage"]){
    const dir=name+"_export";
    mkdirSync(join(path,dir));
    writeFileSync(join(path,dir,"demo-data"),"synthetic "+name);
    meta[name]={path:dir};
  }
  writeFileSync(join(path,"firebase-export-metadata.json"),JSON.stringify(meta));
  return path;
}
const safe = {GCLOUD_PROJECT:DEMO_PROJECT,FIRESTORE_EMULATOR_HOST:"127.0.0.1:8080",
  FIREBASE_AUTH_EMULATOR_HOST:"127.0.0.1:9099",FIREBASE_STORAGE_EMULATOR_HOST:"127.0.0.1:9199"};
test("recovery guard rejects real projects, absent or remote emulators",()=>{
  assert.doesNotThrow(()=>safeDemoEnvironment(safe));
  for(const bad of [{GCLOUD_PROJECT:"production"},{FIRESTORE_EMULATOR_HOST:""},{FIREBASE_AUTH_EMULATOR_HOST:"example.com:9099"},{FIREBASE_STORAGE_EMULATOR_HOST:"127.0.0.1:99999"},{GOOGLE_CLOUD_PROJECT:"production"}])
    assert.throws(()=>safeDemoEnvironment({...safe,...bad}));
});
test("native export fingerprint catches changed or missing bytes",()=>{
  const path=fixture();
  try{
    const original=fingerprintExport(path);
    assert.equal(verifyExport(path,original),4);
    writeFileSync(join(path,"storage_export","demo-data"),"modified");
    assert.throws(()=>verifyExport(path,original),/changed/);
    rmSync(join(path,"auth_export"),{recursive:true});
    assert.throws(()=>fingerprintExport(path),/Missing export for auth/);
  }finally{rmSync(path,{recursive:true,force:true});}
});
test("native export verification rejects symlinks and missing metadata",()=>{
  const path=fixture();
  try{
    symlinkSync(join(path,"storage_export","demo-data"),join(path,"symlink"));
    assert.throws(()=>fingerprintExport(path),/symlink/);
    rmSync(join(path,"symlink"));
    rmSync(join(path,"firebase-export-metadata.json"));
    assert.throws(()=>fingerprintExport(path),/manifest/);
  }finally{rmSync(path,{recursive:true,force:true});}
});
