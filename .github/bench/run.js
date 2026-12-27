ow.loadOJob()
ow.loadServer()
var root = (getEnv("SOURCE") || ".") + "/", mode = getEnv("MODE") || "base"
var modules = io.readFileYAML(root+".package.yaml").files.filter(f=>/^oJob.*yaml$/.test(f)).sort()
function inventory() {
  var rows=[]
  modules.forEach(function(file){
    var m=io.readFileYAML(root+file)
    ;(m.jobs||[]).forEach(function(j){
      var code=String(j.exec||"")
      rows.push({file:file,name:j.name,shortcut:(j.typeArgs||{}).shortcut,help:j.help,
        args:Array.from(new Set((code.match(/\bargs\.\w+/g)||[]))).sort(),
        writes:Array.from(new Set(code.match(/\bargs\.\w+\s*=(?!=)/g)||[])).sort(),
        from:j.from,to:j.to,deps:j.deps,include:m.include,opacks:(m.ojob||{}).opacks})
    })
  })
  return rows
}
function body(file,name,extra) {
  return new Function("args",extra||"unused",io.readFileYAML(root+"oJob"+file+".yaml").jobs.filter(j=>j.name==name)[0].exec)
}
var pools=java.lang.management.ManagementFactory.getMemoryPoolMXBeans().toArray()
function measure(label,n,fn) {
  for(var i=-1;i<3;i++){
    java.lang.System.gc()
    for(var p of pools) p.resetPeakUsage()
    var t=nowNano(), count=fn(), ms=(nowNano()-t)/1e6, peak=0
    for(var p of pools) if(String(p.getType()).startsWith("Heap")) peak+=Number(p.getPeakUsage().getUsed())
    if(count!==n) throw label+" expected "+n+" got "+count
    print("SAMPLE "+JSON.stringify([label,n,i,ms,peak]))
  }
}
print(getVersion()+" "+java.lang.System.getProperty("java.version")+" "+java.lang.Runtime.getRuntime().maxMemory())
if(mode=="inventory") io.writeFileJSON(getEnv("DEST"),inventory())
if(mode=="base" || mode=="final" || mode=="workers"){
  if(mode!="workers"){
  measure("inventory",modules.length,()=>{print(inventory().length);return modules.length})
  var net=body("Net","NET Port test","ow"), mock={loadFormat:function(){},format:{testPort:()=>true}}
  function ports(enabled){
    var a={host:"local",port:80}
    if(enabled) a.observe="bench"
    for(var k=0;k<100000;k++) net(a,mock)
    return a.__netPortTest.local[80]?k:0
  }
  measure("disabled",100000,()=>ports(false))
  if(mode=="final") {
    measure("enabled",100000,()=>ports(true))
    var metric=require("ojob-observe.js").snapshot(true)[0]
    if(metric.count!=400000 || metric.failure!=0) throw "Incorrect metric count"
  }
  }
  var shell=body("Basics","oJob sh","sh")
  ;[100,1000].forEach(n=>{
    var cmds=Array(n).fill("true")
    function run(width){
      var a={cmd:cmds,quiet:true}
      if(width) {a.maxConcurrency=width;a.detailed=true;a.continueOnError=true}
      shell(a,function(){sleep(2);return {stdout:"x",stderr:"",exitcode:0}})
      return a.stdout.length
    }
    measure("serial",n,()=>run())
    if(mode!="base") {
      measure("parallel",n,()=>run(8))
      measure("mixed",n,()=>{
        var a={cmd:cmds,quiet:true,maxConcurrency:8,detailed:true,continueOnError:true}
        var index=new java.util.concurrent.atomic.AtomicInteger()
        shell(a,function(){sleep(2);return {stdout:"x",stderr:"",exitcode:index.getAndIncrement()%10==0?1:0}})
        if (a.results.length!=n || a.results.filter(r=>r.status=="failed").length!=n/10) throw "Invalid failure count"
        return a.stdout.length
      })
    }
  })
}
if(mode=="sql" || mode=="stream"){
  var db=new DB("jdbc:h2:mem:bench","sa",""), sql=body("SQL","SQL Result")
  ow.oJob.output=function(){}
  db.u("create table t(x bigint)")
  ;(getEnv("ROWS") ? [Number(getEnv("ROWS"))] : [10000,100000,1000000]).forEach(n=>{
    if (!getEnv("INSERT_ONLY")) measure(mode,n,()=>{
      var rows=0,a={_db:db,sql:"select x, cast(x as varchar) as label from system_range(1,"+n+")"}
      if(mode=="stream"){a.chunkSize=512;a.consume=chunk=>{rows+=chunk.length}}
      sql(a)
      return mode=="stream"?rows:a.output.length
    })
    if (!getEnv("READ_ONLY")) measure(mode=="stream"?"batch":"individual",n,()=>{
      db.u("truncate table t")
      if(mode=="stream"){
        var block=Array.from({length:1000},(_,i)=>[i])
        for(var i=0;i<n;i+=1000) sql({_db:db,sql:"insert into t values(?)",batchParams:block,batchSize:500,execute:true,transaction:"external"})
      } else {
        for(var i=0;i<n;i++) db.u("insert into t values("+i%1000+")")
      }
      db.commit()
      return Number(db.q("select count(*) as c from t").results[0].C)
    })
  })
  db.close()
}
if(mode=="queue" || mode=="legacyQueue"){
  var source=io.readFileYAML(root+"oJobQueue.yaml").jobs.filter(j=>j.name=="oJob Queue Manager")[0].exec
  var manager=new Function("args","oJobRunJob","Threads","sleep",source)
  var legacy=mode=="legacyQueue", total=10000
  measure(mode,total,function(){
    var loop, sent=0, seen={}, attempts={}, completed=0, quarantined=0
    // Capture the original infinite loop and stop it at its idle sleep.
    function FixtureThreads(){
      this.addSingleThread=fn=>{loop=fn}
      this.startNoWait=()=>{}
    }
    function send(){
      if(sent<total) global.oJobQueue.add({job:"bench",data:{id:++sent}})
    }
    function consume(name,msg){
      var id=msg.obj.data.id
      attempts[id]=(attempts[id]||0)+1
      if(id%100==0 && attempts[id]==1) throw "transient"
      if(seen[id]) throw "duplicate"
      seen[id]=true
      send()
      if(id%1000==0){
        // The baseline has no terminal state. The harness must explicitly quarantine.
        if(legacy) {global.__oJobQueue.delete(msg.idx); quarantined++}
        throw "permanent"
      }
      completed++
      return {}
    }
    manager({queuePeriod:1,queueTimeout:1,workers:1,maxRetries:1,backoffMs:0},consume,FixtureThreads,()=>{throw "idle"})
    send()
    if(legacy){
      try {loop()} catch(e){if(e!="idle")throw e}
    }else{
      var s
      try {s=global.oJobQueue.wait(false,900000)}
      finally {if(!global.oJobQueue.wait(true,30000).complete)throw "Shutdown failed"}
      if(!s.complete || s.retries!=100 || s.errors || s.dead!=10)throw JSON.stringify(s)
      quarantined=$ch(s.deadLetterChannel).size()
      $ch(s.deadLetterChannel).unsetAll(["idx"],$ch(s.deadLetterChannel).getAll())
    }
    if(completed!=9990 || quarantined!=10 || global.__oJobQueue.size() || Object.keys(seen).length!=total)
      throw JSON.stringify([sent,completed,quarantined])
    return completed+quarantined
  })
  print("QUEUE DONE")
}
if(mode=="catalogue"){
  var util=require("ojob-catalogue.js"), last
  measure("inventory",modules.length,()=>{print(inventory().length);return modules.length})
  measure("catalogue",modules.length,()=>{
    last=JSON.parse(util.render({root:root},false))
    return last.modules.length
  })
  measure("validate",modules.length,()=>{
    var r=JSON.parse(util.render({root:root},true))
    if (r.checked!=last.jobs.length) throw "incomplete"
    return last.modules.length
  })
  var coverage={jobs:last.jobs.length,diagnostics:last.issues.length}
  ;["help","arguments","outputs","effects","capabilities","example","shortcut"].forEach(k=>{
    coverage[k]=last.jobs.filter(j=>!!j[k] && (!isArray(j[k]) || j[k].length>0)).length
  })
  print(JSON.stringify(coverage))
}
print("DONE")
