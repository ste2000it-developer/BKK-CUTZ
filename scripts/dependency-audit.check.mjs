import test from "node:test";
import assert from "node:assert/strict";
import {interpretAudit} from "./dependency-audit.mjs";

const clean=()=>({auditReportVersion:2,vulnerabilities:{},metadata:{vulnerabilities:{info:0,low:0,moderate:0,high:0,critical:0,total:0}}});
test("correct empty registry report passes",()=>assert.equal(interpretAudit(JSON.stringify(clean()),0).ok,true));
test("any known vulnerability blocks even if npm exits successfully",()=>{
  const r=clean();r.vulnerabilities.example={severity:"moderate"};r.metadata.vulnerabilities.moderate=1;r.metadata.vulnerabilities.total=1;
  const result=interpretAudit(JSON.stringify(r),0);assert.equal(result.ok,false);assert.deepEqual(result.findings,[{name:"example",severity:"moderate"}]);
});
test("nonzero or missing status blocks even with empty report",()=>{for(const status of [1,null,2])assert.equal(interpretAudit(JSON.stringify(clean()),status).ok,false);});
test("network failure or incomplete report cannot pass",()=>{for(const r of [{error:{code:"E503"}},{},{auditReportVersion:2,vulnerabilities:{}}])assert.throws(()=>interpretAudit(JSON.stringify(r),0),/complete/);});
test("invalid counts and malformed JSON cannot pass",()=>{const r=clean();r.metadata.vulnerabilities.total=1;assert.throws(()=>interpretAudit(JSON.stringify(r),0),/counts/);assert.throws(()=>interpretAudit("<html>",0));});
test("inconsistent finding count cannot pass",()=>{const r=clean();r.vulnerabilities.example={severity:"high"};assert.throws(()=>interpretAudit(JSON.stringify(r),0),/counts/);});
