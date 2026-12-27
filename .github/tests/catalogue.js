ow.loadOJob()
function check(x,label){if(!x)throw label}
function utility(name,a){
  var j=io.readFileYAML("oJobCatalogue.yaml").jobs.filter(j=>j.name=="oJob "+name)[0]
  new Function("args",j.exec)(a)
  return a.output
}
var text=utility("Catalogue",{}), c=JSON.parse(text)
check(c.jobs.length>=139 && c.issues.length==0,JSON.stringify(c.issues))
check(text===utility("Catalogue",{}),"stable")
check(af.fromYAML(utility("Catalogue",{format:"yaml"})).jobs.length==c.jobs.length,"yaml")
check(utility("Catalogue",{format:"markdown"}).indexOf("## SQL ")>=0,"markdown")
check(JSON.parse(utility("Catalogue",{format:"schema"})).oneOf.length==c.jobs.length,"schema")
var invalid=JSON.parse(utility("Validate",{files:["oJobSQL.yaml"],config:{todo:[{name:"SQL",args:{sql:"select 1",chunkSize:2,transaction:"invalid"}}]}}))
;["missing-connection","invalid-consumer","invalid-transaction"].forEach(k=>check(invalid.issues.some(i=>i.code==k),k))
var emails=c.jobs.filter(j=>j.shortcut && j.shortcut.name=="email")
check(emails.length==1 && emails[0].name=="oJob Send email","email shortcut")
var root=String(java.nio.file.Files.createTempDirectory("catalogue-"))
try {
  io.writeFileString(root+"/bad.yaml",[
    "include: [missing.yaml]","jobs:","- name: A","  deps: [missing]",
    "  typeArgs: {shortcut: {name: dup, keyArg: typo}}",
    "  help: {expects: [{name: value}]}","  exec: global.unsafeStaticRun=true",
    "- name: B","  typeArgs: {shortcut: {name: dup}}","  exec: global.unsafeStaticRun=true"
  ].join("\n"))
  var a={root:root,files:["bad.yaml"],config:{todo:[{name:"A",args:{workers:0}}]}}
  var r=JSON.parse(utility("Validate",a))
  ;["missing-include","duplicate-shortcut","unknown-shortcut-argument","missing-dependency","invalid-size","unknown-argument"].forEach(k=>check(r.issues.some(i=>i.code==k),k))
  a.strict=true
  var threw=false
  try {utility("Validate",a)} catch(e){threw=true}
  check(threw && !global.unsafeStaticRun,"strict static")
  var gen=new Function("args",io.readFileYAML("oJobTest.yaml").jobs.filter(j=>j.name=="oJob Generate JSON results")[0].exec)
  var g={file:root+"/report.json",noProfile:true}
  gen(g)
  check(!isDef(g.results.profile),"noProfile")
  g.noprofile=false
  gen(g)
  check(isDef(g.results.profile),"noprofile precedence")
} finally {io.rm(root)}
print("PASS catalogue")
