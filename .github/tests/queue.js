ow.loadOJob()
ow.loadServer()
function check(x,label){if(!x)throw label}
function body(name){return io.readFileYAML("oJobQueue.yaml").jobs.filter(j=>j.name=="oJob Queue "+name)[0].exec}
var start=new Function("args","oJobRunJob",body("Manager"))
function call(name,a){
  a=a||{}
  new Function("args",body(name))(a)
  return a.output
}
var attempts=new java.util.concurrent.ConcurrentHashMap()
var active=new java.util.concurrent.atomic.AtomicInteger()
var peak=new java.util.concurrent.atomic.AtomicInteger()
var permit=false
function run(name,msg){
  var count=active.incrementAndGet()
  try {
    if(count>peak.get())peak.set(count)
    var id=String(msg.obj.data.id)
    var seen=attempts.put(id,"1")
    if(id=="bad" && !permit || id=="once" && !seen) throw "expected"
    if(id=="slow") sleep(120)
    return {}
  } finally {active.decrementAndGet()}
}
var opts={workers:2,queuePeriod:2,queueTimeout:10,executionTimeout:20,maxRetries:1,backoffMs:2,observe:"test"}
start(opts,run)
try {
  ;["slow","once","bad","ok"].forEach(id=>call("Add",{job:"fixture",data:{id:id}}))
  var s=call("Drain",{timeout:20000})
  print(JSON.stringify(s))
  check(s.complete && s.succeeded==3 && s.retries==2 && s.failed==1 && s.dead==1 && s.timeouts>=1 && peak.get()<=2,"accounting")
  permit=true
  call("Retry",{idx:$ch(s.deadLetterChannel).getAll()[0].idx})
  check(call("Drain").succeeded==4 && !$ch(s.deadLetterChannel).size(),"retry")
  call("Add",{job:"fixture",data:{id:"slow"}})
  var end=now()+5000
  while(!active.get() && now()<end)sleep(1)
  check(active.get()>0,"active during stop")
} finally {
  var stopped=call("Stop",{timeout:10000})
  check(stopped.complete && !stopped.active && !stopped.workers && !stopped.errors,"shutdown")
}
check(stopped.succeeded==5,"shutdown delivery")
var manual=0
start({queueDelete:false,queuePeriod:1,queueTimeout:15},function(name,msg) {
  manual++
  if(manual==2)call("Delete",{idx:msg.idx})
  return {}
})
try {
  call("Add",{job:"manual",data:{}})
  check(call("Drain",{timeout:5000}).complete && manual==2,"manual ack after expiry")
} finally {check(call("Stop").complete,"manual stop")}
function processJob(name){
  return new Function("args","sh",io.readFileYAML("oJobBasics.yaml").jobs.filter(j=>j.name=="oJob Process "+name)[0].exec)
}
var launch=processJob("Launch")
global.processErrors=new java.util.concurrent.atomic.AtomicInteger()
for(var i=0;i<20;i++) launch({cmd:"fixture",error:"global.processErrors.incrementAndGet()"},function(){throw "expected"})
processJob("Wait")({})
var state={}
processJob("Status")(state)
check(!state.output.active && state.output.failed==20 && global.processErrors.get()==20,"process cleanup")
var exceeded=new java.util.concurrent.atomic.AtomicBoolean(false)
for(var i=0;i<8;i++) launch({cmd:"fixture",maxProcesses:2},function(){
  if(active.incrementAndGet()>2)exceeded.set(true)
  try { sleep(20); return {exitcode:0} } finally {active.decrementAndGet()}
})
processJob("Wait")({})
processJob("Status")(state)
check(!exceeded.get() && state.output.succeeded==8 && !state.output.active,"process limit")
print("PASS queue")
