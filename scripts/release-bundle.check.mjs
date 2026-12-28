import test from "node:test";
import assert from "node:assert/strict";
import {mkdtempSync,mkdirSync,rmSync,writeFileSync,symlinkSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {buildManifest,writeManifest,verifyManifest} from "./release-bundle.mjs";
const sha="a".repeat(40),project="demo-bkk-cutz-release";
function fixture(t){
  const root=mkdtempSync(join(tmpdir(),"bkk-release-"));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  mkdirSync(join(root,"assets"));
  const html='<script type="module" crossorigin src="/BKK-CUTZ/assets/app.js"></script>';
  for(const file of ["index.html","admin.html"])writeFileSync(join(root,file),html);
  writeFileSync(join(root,"admin.webmanifest"),"{}");
  writeFileSync(join(root,"firebase-messaging-sw.js"),"/* worker */");
  writeFileSync(join(root,"assets/app.js"),'const projectId="'+project+'";');
  return root;
}
test("manifest matches both entrypoints, exact SHA and every artifact hash",t=>{
  const dir=fixture(t);const expected=writeManifest(dir,sha,project);
  assert.equal(expected.files.length,5);
  assert.deepEqual(verifyManifest(dir,sha,project),expected);
  assert.throws(()=>writeManifest(dir,sha,project),/EEXIST/);
});
test("rejects changed artifact or new files",t=>{
  const dir=fixture(t);writeManifest(dir,sha,project);writeFileSync(join(dir,"assets/app.js"),'const projectId="'+project+'"; changed');
  assert.throws(()=>verifyManifest(dir,sha,project),/differs/);
});
test("rejects missing entry or asset and wrong build project",t=>{
  const dir=fixture(t);
  assert.throws(()=>buildManifest(dir,sha,"wrong-project"),/expected Firebase project/);
  rmSync(join(dir,"assets/app.js"));assert.throws(()=>buildManifest(dir,sha,project),/uncompiled module/);
});
test("rejects raw TypeScript and credential-shaped files",t=>{
  const dir=fixture(t);writeFileSync(join(dir,".env.local"),"FAKE=unused");
  assert.throws(()=>buildManifest(dir,sha,project),/Unexpected source/);
  rmSync(join(dir,".env.local"));
  mkdirSync(join(dir,".github"));writeFileSync(join(dir,".github/extra"),"unexpected");
  assert.throws(()=>buildManifest(dir,sha,project),/Unexpected source/);rmSync(join(dir,".github"),{recursive:true});
  writeFileSync(join(dir,"admin.html"),'<script type="module" src="/src/admin/main.tsx"></script>');
  assert.throws(()=>buildManifest(dir,sha,project),/uncompiled module/);
});
test("rejects symlinks, missing files, stale source identity",t=>{
  const dir=fixture(t);writeManifest(dir,sha,project);
  assert.throws(()=>verifyManifest(dir,"b".repeat(40),project),/differs/);
  symlinkSync(join(dir,"index.html"),join(dir,"linked.html"));
  assert.throws(()=>verifyManifest(dir,sha,project),/symlink/);
});
