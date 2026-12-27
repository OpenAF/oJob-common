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
function fails(fn,label){var failed=false;try{fn()}catch(e){failed=true}check(failed,label)}
var db=new DB("jdbc:h2:mem:common","sa",""),batch=job("SQL","SQL Batch")
try {
  db.u("create table t(x int primary key, v varchar)")
  var a={_db:db,execute:true,sql:"insert into t values(?,?)",batchParams:[[1,null],[2,"x"]],batchSize:1}
  sqlResult(a)
  check(a.output==2,"prepared")
  var q={_db:db,sql:"select * from t where x=?",params:[1]}
  sqlResult(q)
  check(q.output.length==1 && q.output[0].V==null,"nullable")
  fails(()=>sqlResult(a),"duplicate batch")
  check(db.getStatements().length==0,"failed batch statement cleanup")
  sqlResult({_db:db,execute:true,transaction:"external",params:[8],sql:"insert into t values(?,null)"})
  db.rollback()
  check(db.q("select * from t where x=8").results.length==0,"external transaction")
  var chunks=[]
  q.chunkSize=1
  q.consume=rows=>chunks.push(rows)
  sqlResult(q)
  check(chunks.length==1 && chunks[0][0].V===null,"stream null")
  q.params=[3]
  sqlResult(q)
  check(q.output.rows===0 && chunks.length==1,"empty")
  q.params=[2]
  q.consume=()=>{throw "abort"}
  fails(()=>sqlResult(q),"consumer error")
  check(!db.getConnect().isClosed(),"borrowed")
  var b={_db:db,SQLs:["insert into t values(3,null)","insert into t values(1,null)"],transaction:"atomic",continueOnError:true}
  batch(b)
  check(b.output[1].error && db.q("select * from t").results.length==2,"atomic rollback")
  b.sqls=["insert into t values(4,null)"]
  batch(b)
  check(b.output.length==1 && db.q("select * from t").results.length==3,"lowercase precedence")
  $ch("sqlChunks").create()
  var c={_db:db,sql:"select x from system_range(1,10000)",chunkSize:512,consumeChannel:"sqlChunks"}
  sqlResult(c)
  check(c.output.rows==10000 && c.output.chunks==20 && $ch("sqlChunks").size()==1,"bounded channel")
} finally { db.close() }
var owned={DBURL:"jdbc:h2:mem:owned",DBUser:"sa",DBPass:"",sql:"select 1",retainDB:false}
job("SQL","SQL")(owned)
var conn=owned._db.getConnect()
sqlResult(owned)
check(conn.isClosed() && !owned._db,"owned close")
var partial={DBURL:"jdbc:h2:mem:partial",DBUser:"sa",DBPass:"",continueOnError:true,
  sqls:["create table t(x int primary key)","insert into t values(1)","insert into t values(1)","insert into t values(2)"]}
batch(partial)
try {
  check(partial.output[2].error && partial.output[3].result==1 && partial._db.getConnect().getAutoCommit(),"legacy partial failure")
} finally { partial._db.close() }
print("PASS common")
