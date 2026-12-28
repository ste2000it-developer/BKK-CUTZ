import test from "node:test";
import assert from "node:assert/strict";
import { ACK, REPO, REQUIRED_JOBS, verifyRelease } from "./release-gate.mjs";
const sha = "a".repeat(40), other = "b".repeat(40);
const env = () => ({
  GITHUB_REPOSITORY: REPO, GITHUB_EVENT_NAME:"workflow_dispatch", GITHUB_REF:"refs/heads/main",
  GITHUB_SHA:sha, APPROVED_SHA:sha, APPROVED_PROJECT:"bkk-cutz", CONFIGURED_PROJECT:"bkk-cutz",
  APPROVED_BUCKET:"bkk-cutz.firebasestorage.app", CONFIGURED_BUCKET:"bkk-cutz.firebasestorage.app",
  CUTOVER_ACK:ACK, RELEASE_RECORD:"CUTOVER-001"
});
function fixture() {
  const head = {ref:"refs/heads/main",object:{sha}};
  const pages = {build_type:"workflow"};
  const run = {id:100,run_number:7,run_attempt:2,head_sha:sha,head_branch:"main",event:"push",status:"completed",conclusion:"success"};
  const runs = {total_count:1,workflow_runs:[run]};
  const jobs = {total_count:REQUIRED_JOBS.length,jobs:REQUIRED_JOBS.map(name=>({name,run_id:100,status:"completed",conclusion:"success"}))};
  const data = {head,pages,run,runs,jobs};
  const calls = [];
  const get = path => {
    calls.push(path);
    if(path.endsWith("/git/ref/heads/main")) return data.head;
    if(path.endsWith("/pages")) return data.pages;
    if(path.includes("/workflows/stability-check.yml/runs?")) return data.runs;
    if(path.endsWith("/actions/runs/100/attempts/2/jobs?per_page=100")) return data.jobs;
    throw new Error("Unexpected request");
  };
  return {data,calls,run:(e=env(),project="bkk-cutz",checkout=sha)=>verifyRelease(e,project,checkout,get)};
}
test("exact green main push, current branch, correct project and approved cutover pass",()=>{
  const f=fixture();assert.deepEqual(f.run(),{sha,runId:100,runAttempt:2});
  assert.equal(f.calls.filter(p=>p.endsWith("/git/ref/heads/main")).length,2);
});
for(const [label,patch,message] of [
  ["push", {GITHUB_EVENT_NAME:"push"}, /manual dispatch/],
  ["draft branch",{GITHUB_REF:"refs/heads/stability/phase-1-safety"},/manual dispatch/],
  ["fork",{GITHUB_REPOSITORY:"someone/BKK-CUTZ"},/repository/],
  ["different approval SHA",{APPROVED_SHA:other},/SHAs/],
  ["short SHA",{APPROVED_SHA:"aaaa"},/SHAs/],
  ["wrong Firebase target",{APPROVED_PROJECT:"other-project"},/Firebase project/],
  ["wrong build target",{CONFIGURED_PROJECT:"other-project"},/Firebase project/],
  ["wrong bucket",{CONFIGURED_BUCKET:"other-bucket"},/Storage bucket/],
  ["no owner acknowledgment",{CUTOVER_ACK:"yes"},/acknowledgement/],
  ["missing cutover record",{RELEASE_RECORD:" "},/record reference/]
])test("rejects "+label,()=>{const f=fixture();assert.throws(()=>f.run({...env(),...patch}),message);assert.equal(f.calls.length,0);});
test("rejects different checkout and demo alias",()=>{
  const f=fixture();assert.throws(()=>f.run(env(),"bkk-cutz",other),/SHAs/);
  assert.throws(()=>f.run({...env(),APPROVED_PROJECT:"demo-abc",CONFIGURED_PROJECT:"demo-abc"},"demo-abc"),/Firebase project/);
});
test("rejects branch source even when tests are green",()=>{const f=fixture();f.data.pages.build_type="legacy";assert.throws(()=>f.run(),/Pages source/);});
test("rejects moved main",()=>{const f=fixture();f.data.head.object.sha=other;assert.throws(()=>f.run(),/main advanced/);});
test("rejects obsolete green run if newer exact-commit run is pending or failed",()=>{
  for(const [status,conclusion] of [["in_progress",null],["completed","failure"]]){
    const f=fixture();f.data.runs.workflow_runs.push({...f.data.run,id:101,run_number:8,status,conclusion});f.data.runs.total_count=2;
    assert.throws(()=>f.run(),/Latest exact-commit/);
  }
});
test("rejects no CI, truncated response, wrong SHA and PR check",()=>{
  for(const patch of [{total_count:0,workflow_runs:[]},{total_count:101},{workflow_runs:[{...fixture().data.run,head_sha:other}]},{workflow_runs:[{...fixture().data.run,event:"pull_request"}]}]){
    const f=fixture();Object.assign(f.data.runs,patch);assert.throws(()=>f.run(),/CI run/);
  }
});
test("rejects required security failure even if aggregate says green",()=>{
  const f=fixture();f.data.jobs.jobs.find(j=>j.name==="security-rules").conclusion="failure";assert.throws(()=>f.run(),/CI job failed/);
});
test("rejects missing, duplicate or skipped jobs and mismatched run",()=>{
  for(const change of [
    j=>{j.jobs.pop();j.total_count--;},
    j=>{j.jobs.push({...j.jobs[0]});j.total_count++;},
    j=>{j.jobs[0].conclusion="skipped";},
    j=>{j.jobs[0].run_id=101;},
    j=>{j.total_count=101;}
  ]){const f=fixture();change(f.data.jobs);assert.throws(()=>f.run(),/CI job/);}
});
test("rechecks head immediately before allowing release",()=>{
  const f=fixture();let heads=0;
  const read=path=>{
    if(path.endsWith("/git/ref/heads/main"))return ++heads===1?f.data.head:{...f.data.head,object:{sha:other}};
    if(path.endsWith("/pages"))return f.data.pages;
    if(path.includes("/workflows/"))return f.data.runs;
    return f.data.jobs;
  };
  assert.throws(()=>verifyRelease(env(),"bkk-cutz",sha,read),/main changed/);
});
