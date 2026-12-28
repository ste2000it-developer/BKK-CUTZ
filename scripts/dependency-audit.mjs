// Read-only lockfile review. No installs, application data, secrets, or deploy.
import {spawnSync} from "node:child_process";
import {readFileSync} from "node:fs";
import {fileURLToPath,pathToFileURL} from "node:url";
import {resolve} from "node:path";

export const SCOPES = [".", "functions", "browser"];
const severities=["info","low","moderate","high","critical"];
export function interpretAudit(stdout,status) {
  const report=JSON.parse(stdout);
  if(report?.error || report?.auditReportVersion!==2 || !report?.metadata?.vulnerabilities
      || !report.vulnerabilities || Array.isArray(report.vulnerabilities) || typeof report.vulnerabilities!=="object")
    throw new Error("Registry did not return a complete npm audit report");
  const counts=report.metadata.vulnerabilities;
  if([...severities,"total"].some(key=>!Number.isSafeInteger(counts[key])||counts[key]<0)
      || severities.reduce((n,key)=>n+counts[key],0)!==counts.total
      || Object.keys(report.vulnerabilities).length!==counts.total)
    throw new Error("Inconsistent npm audit counts");
  const findings=Object.entries(report.vulnerabilities).map(([name,item])=>{
    if(!severities.includes(item?.severity))throw new Error("Malformed npm audit finding");
    return {name,severity:item.severity};
  });
  return {counts, findings, ok:status===0&&counts.total===0};
}
export function auditDependencies(root, run=spawnSync) {
  let ok=true;
  for(const scope of SCOPES) {
    try {
      const cwd=resolve(root,scope);
      const lock=JSON.parse(readFileSync(resolve(cwd,"package-lock.json"),"utf8"));
      if(lock.lockfileVersion!==3||!lock.packages?.[""])throw new Error("Expected a committed npm v3 lockfile");
      const npmCli=process.env.npm_execpath;
      const command=npmCli?process.execPath:"npm";
      const args=[...(npmCli?[npmCli]:[]),"audit","--package-lock-only","--include=dev","--json","--audit-level=low","--registry=https://registry.npmjs.org"];
      const result=run(command,args,{cwd,encoding:"utf8",maxBuffer:8*1024*1024,timeout:120000});
      if(result.error||result.signal)throw new Error("npm audit could not complete");
      const review=interpretAudit(result.stdout,result.status);
      console.log("DEPENDENCY AUDIT "+scope+": "+JSON.stringify(review.counts));
      for(const finding of review.findings)console.log("  "+finding.severity+" "+finding.name);
      if(!review.ok){console.error("BLOCKED: "+scope+" audit not clean");ok=false;}
    } catch(error) {
      console.error("BLOCKED: "+scope+": "+error.message);ok=false;
    }
  }
  return ok;
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  if(!auditDependencies(fileURLToPath(new URL("../",import.meta.url))))process.exitCode=1;
}
