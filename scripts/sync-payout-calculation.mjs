// Generate the Functions-side JavaScript directly from the tested UI domain.
// Never edit the generated files; run this script after domain changes.
import { stripTypeScriptTypes } from "node:module";
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
const root = resolve(import.meta.dirname, "..");
const names = ["payout", "money", "transaction-status"];
for (const name of names) {
  const source = readFileSync(resolve(root, "src/shared/domain/" + name + ".ts"), "utf8");
  const js = "// Generated from src/shared/domain/" + name + ".ts; do not edit.\n" +
    stripTypeScriptTypes(source, {mode:"strip"}).replace(/from "\.\/(money|transaction-status)"/g, 'from "./$1.mjs"') + "\n";
  const target = resolve(root, "functions/generated/payout/" + name + ".mjs");
  if (process.argv.includes("--check")) {
    if (readFileSync(target, "utf8") !== js) throw new Error("Stale generated payout calculation: " + name);
  } else { mkdirSync(dirname(target), {recursive:true}); writeFileSync(target,js); }
}
