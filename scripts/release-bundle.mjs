// Static artifact integrity check. Does not contact any service or publish files.
import { createHash } from "node:crypto";
import { lstatSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
const MARKER = "release-info.json";
const digest = data => createHash("sha256").update(data).digest("hex");
const validateIdentity = (sha, project) => {
  if(!/^[a-f0-9]{40}$/.test(sha) || !/^[a-z][a-z0-9-]{4,28}[a-z0-9]$/.test(project))
    throw new Error("Exact source SHA and Firebase project are required");
};
function scan(root) {
  if (!lstatSync(root).isDirectory()) throw new Error("Build root must be a directory");
  const files = [];
  function walk(dir, prefix="") {
    for (const item of readdirSync(dir,{withFileTypes:true})) {
      const path=prefix+item.name, absolute=join(dir,item.name);
      if(item.isSymbolicLink()) throw new Error("Artifact contains symlink: "+path);
      if(item.isDirectory()) {walk(absolute,path+"/");continue;}
      if(!item.isFile()) throw new Error("Artifact contains non-file: "+path);
      if(path===MARKER) continue;
      if (/(?:^|\/)(?:\.env(?:\.|$)|\.git(?:\/|$)|\.github(?:\/|$)|node_modules(?:\/|$))|\.(?:rules|tsx?|pem|key)$/i.test(path))
        throw new Error("Unexpected source or credential-shaped file: "+path);
      const data=readFileSync(absolute);
      files.push({path,bytes:data.length,sha256:digest(data)});
    }
  }
  walk(root);
  return files.sort((a,b)=>a.path<b.path?-1:a.path>b.path?1:0);
}
function verifyEntrypoints(root, files, project) {
  const paths = new Set(files.map(f=>f.path));
  for (const path of ["index.html","admin.html","admin.webmanifest","firebase-messaging-sw.js"])
    if (!paths.has(path)) throw new Error("Missing required build entry: "+path);
  for (const path of ["index.html","admin.html"]) {
    const html=readFileSync(join(root,path),"utf8");
    const scripts=[...html.matchAll(/<script\b[^>]*\btype=["']module["'][^>]*>/gi)];
    if(!scripts.length) throw new Error("Missing built module script in "+path);
    for (const [tag] of scripts) {
      const src=tag.match(/\bsrc=["']([^"']+)["']/i)?.[1];
      if(!src?.startsWith("/BKK-CUTZ/assets/") || !src.endsWith(".js") || !paths.has(src.slice("/BKK-CUTZ/".length)))
        throw new Error("Missing or uncompiled module in "+path);
    }
  }
  if(!files.some(f=>f.path.startsWith("assets/") && f.path.endsWith(".js") &&
    readFileSync(join(root,f.path),"utf8").includes(project)))
    throw new Error("Built JavaScript does not contain expected Firebase project");
}
export function buildManifest(root, sha, project) {
  validateIdentity(sha,project);
  const files=scan(root);
  verifyEntrypoints(root,files,project);
  return {formatVersion:1,sourceCommit:sha,projectId:project,files};
}
export function writeManifest(root,sha,project) {
  const manifest=buildManifest(root,sha,project);
  // Do not overwrite an existing release marker. Always build from a clean dist.
  writeFileSync(join(root,MARKER),JSON.stringify(manifest,null,2)+"\n",{flag:"wx"});
  return manifest;
}
export function verifyManifest(root,sha,project) {
  const actual=buildManifest(root,sha,project);
  const path=join(root,MARKER);
  if(!lstatSync(path).isFile())throw new Error("Missing regular release marker");
  const expected=JSON.parse(readFileSync(path,"utf8"));
  if(JSON.stringify(actual)!==JSON.stringify(expected))throw new Error("Release manifest differs from built files or identity");
  return actual;
}
if(process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  try{
    const [mode,dir,sha,project,...extra]=process.argv.slice(2);
    if(!["create","verify"].includes(mode)||!dir||!sha||!project||extra.length)throw new Error("Usage: node scripts/release-bundle.mjs create|verify dist FULL_SHA PROJECT_ID");
    const result=(mode==="create"?writeManifest:verifyManifest)(resolve(dir),sha,project);
    console.log("Release bundle "+mode+" passed: "+result.files.length+" files, "+result.sourceCommit+" / "+result.projectId);
  }catch(e){console.error("Release bundle blocked: "+e.message);process.exitCode=1;}
}
