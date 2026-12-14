import fs from "node:fs";
import ts from "typescript";
import { PGlite } from "@electric-sql/pglite";
const db = new PGlite();
for(const file of fs.readdirSync("database").filter(f=>f.endsWith(".sql")).sort()){
  try {await db.exec(fs.readFileSync("database/"+file,"utf8"))}
  catch(e){console.error(file,e.message);process.exit(1)}
}
let count=0;
for (const file of fs.readdirSync("src",{recursive:true}).filter(f=>/\.tsx?$/.test(f))){
 const source=ts.createSourceFile(file,fs.readFileSync("src/"+file,"utf8"),ts.ScriptTarget.Latest,true);
 function visit(node){
  if(ts.isTaggedTemplateExpression(node)&&node.tag.getText()==="sql"){
    const t=node.template;
    const query=t.text??(t.head.text+t.templateSpans.map((s,i)=>"$"+(i+1)+s.literal.text).join(""));
    queries.push([file,source.getLineAndCharacterOfPosition(node.getStart()).line+1,query]);
  }
  ts.forEachChild(node,visit);
 }
 const queries=[];
 visit(source);
 for(const [name,line,q] of queries){
  try{await db.exec("PREPARE stmt"+(++count)+" AS "+q)}
  catch(e){console.error(name,line,e.message);process.exitCode=1}
 }
}
console.log(count,"SQL templates");
await db.close();
