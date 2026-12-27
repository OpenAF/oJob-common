ow.loadOJob()
ow.loadServer()
function job(file,name) {
  return new Function("args",io.readFileYAML("oJob"+file+".yaml").jobs.filter(j=>j.name==name)[0].exec)
}
function check(v,label) { if (!v) throw new Error(label) }
var sqlResult=job("SQL","SQL Result")
ow.oJob.output=function(){}
var fake={q:function(){sleep(12);return {results:[{}]}},commit:function(){},rollback:function(){}}
sqlResult({_db:fake,observe:"test",metric:"legacy",sql:"secret"})
check(ow.oJob.getMetric("legacy").queryAccTimeMs>=10,"elapsed")
fake.q=function(){throw "secret"}
try {sqlResult({_db:fake,observe:"test",sql:"secret"})} catch(e) {check(e=="secret","exception")}
var exp=job("Metrics","oJob Metrics Export"), out={}
exp(out)
var row=JSON.parse(out.output)[0]
check(row.count==2 && row.success==1 && row.failure==1 && row.items==1 && out.output.indexOf("secret")<0,"safe metrics")
$ch("dest").create()
exp({format:"channel",channel:"dest"})
check($ch("dest").size()==1,"channel")
if(isFunction(ow.metrics.fromObj2OpenMetrics)){
  out={format:"prometheus"}
  exp(out)
  check(out.output.indexOf("common_sql_test")>=0,"OpenMetrics")
}
job("Metrics","oJob Metrics Reset")({})
check(require("ojob-observe.js").snapshot(false).length==0,"reset")
var observe=require("ojob-observe.js")
$doWait($doAll([1,2,3,4].map(function(){
  return $do(function(){
    for(var i=0;i<100;i++) observe.start("workers","test")(true,1)
  })
})))
check(observe.snapshot(true)[0].count==400,"concurrent counts")
print("PASS common")
