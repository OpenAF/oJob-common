ow.loadOJob()
function check(x,label){if(!x)throw label}
function body(file,name){return io.readFileYAML("oJob"+file+".yaml").jobs.filter(j=>j.name==name)[0].exec}
var bounded=require("ojob-parallel.js"), active=new java.util.concurrent.atomic.AtomicInteger()
var input=Array.from({length:100},(_,i)=>i)
var rows=bounded.run(input,{maxConcurrency:4,continueOnError:true},function(v){
  var width=active.incrementAndGet()
  try { sleep(2); if(v%10==0) throw "expected"; return width }
  finally {active.decrementAndGet()}
})
check(rows.length==100 && rows.every((r,i)=>r.index==i && (i%10==0?r.status=="failed":r.value<=4)) && active.get()==0,"workers")
rows=bounded.run([1,2,3],{timeoutMs:10,continueOnError:true},()=>sleep(30))
check(rows[0].status=="timeout" && rows[2].status=="cancelled","deadline")
var shell=new Function("args","sh",body("Basics","oJob sh"))
var a={cmd:["a","b","c"],quiet:true,detailed:true,maxConcurrency:2,continueOnError:true}
shell(a,cmd=>({stdout:cmd,stderr:cmd,exitcode:cmd=="b"?1:0}))
check(a.stdout=="abc" && a.stderr=="abc" && a.results[1].status=="failed","shell")
var ssh=new Function("args","SSH","$ch","plugin",body("SSH","SSH Exec"))
var closed=new java.util.concurrent.atomic.AtomicInteger()
var hosts=input.map(i=>({host:String(i)}))
var s={chHosts:"test",quiet:true,cmd:"test",parallel:true,maxConcurrency:4,detailed:true}
ssh(s,function(host){
  this.exec=()=>({stdout:host+",",stderr:"!",exitcode:0})
  this.close=()=>closed.incrementAndGet()
},()=>({getAll:()=>hosts}),()=>{})
check(s.stdout==input.join(",")+"," && s.stderr.length==100 && closed.get()==100 && !hosts[0].port,"SSH isolation")
var net=new Function("args","ow",body("Net","NET Port test"))
var n={targets:[{host:"fixture",port:80},{host:"fixture",port:90}],maxConcurrency:2}
net(n,{loadFormat:()=>{},format:{testPort:(h,p)=>p==80}})
check(n.__netPortTest.fixture[80] && n.__netPortTest.fixture[90]===false,"ports")
;["SSH Send file","SSH Get file"].forEach(function(name){
  var transfer=new Function("args","SSH","$ch","plugin","log",body("SSH",name))
  var a={chHosts:"test",maxConcurrency:3,detailed:true,continueOnError:true}
  closed.set(0)
  transfer(a,function(host){
    this.put=this.get=function(){if(host=="2")throw "transfer failed"}
    this.close=()=>closed.incrementAndGet()
  },()=>({getAll:()=>hosts.slice(0,10)}),()=>{},()=>{})
  check(a.results.length==10 && a.results[2].status=="failed" && closed.get()==10,name)
})
$ch("items").create()
$ch("items").set({k:1},{n:3})
var argsForJob={channel:"items",job:"double",maxConcurrency:2}
new Function("args","oJobRunJob",body("Basics","oJob Parallel"))(argsForJob,(name,a)=>({output:a.item.n*2}))
check(argsForJob.output[0]==6,"channel")
print("PASS parallel")
