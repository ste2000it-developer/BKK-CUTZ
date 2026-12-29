import {fileURLToPath} from "node:url";
import {dirname,resolve} from "node:path";
import {mergeConfig} from "vite";
import config from "../vite.config";
const productionClient=fileURLToPath(new URL("../src/shared/firebase/client",import.meta.url));
const localClient=fileURLToPath(new URL("./client.ts",import.meta.url));
if(process.env.VITE_FIREBASE_PROJECT_ID!=="demo-bkk-cutz-acceptance" || process.env.GCLOUD_PROJECT!=="demo-bkk-cutz-acceptance")
  throw new Error("Browser config requires fixed demo project");
export default mergeConfig(config,{
  plugins:[{name:"local-demo-client",enforce:"pre",resolveId(source:string,importer?:string){
    if(importer && source.startsWith(".") && resolve(dirname(importer.split("?")[0]),source).replace(/\.ts$/,"")===productionClient)return localClient;
  }}],
  build:{outDir:"browser-dist",emptyOutDir:true},
  preview:{host:"127.0.0.1",port:4173,strictPort:true}
});
