// One manager per VM, as in the original global queue API. Serialize receives:
// ow.server.queue.receive uses a mutable this.val when returning the envelope.
exports.start = function(a,run) {
  function option(key,fallback,min) {
    var v=isDef(a[key]) ? a[key] : fallback
    if (typeof v!="number" || !isFinite(v) || Math.floor(v)!=v || v<min) throw "Invalid "+key
    return v
  }
  var width=option("workers",1,1), retries=option("maxRetries",0,0)
  var backoff=option("backoffMs",100,0), limit=option("executionTimeout",0,0)
  var period=option("queuePeriod",5000,0), visibility=option("queueTimeout",60000,0)
  var remove=a.queueDelete, observe=a.observe
  if (observe) require("ojob-observe.js").start(observe,"delivery")
  var name=a.deadLetterChannel || "oJob::dead"
  ow.loadServer()
  var queue=new ow.server.queue()
  if (name==queue.name) throw "Dead letters require a separate channel"
  var dead=$ch(name)
  if ($ch().list().indexOf(name)<0) dead.create()
  var running=new java.util.concurrent.atomic.AtomicBoolean(true)
  var remaining=new java.util.concurrent.atomic.AtomicInteger(width)
  var busy={}, stats={active:0,succeeded:0,failed:0,retries:0,timeouts:0,dead:0,errors:0}
  var gate=new java.lang.Object()
  function update(key) { sync(()=>{stats[key]++},gate) }
  function status() {
    var result
    sync(()=>{result=clone(stats)},gate)
    result.running=running.get()
    result.workers=remaining.get()
    result.size=queue.size()
    result.deadLetterChannel=name
    return result
  }
  function receive() {
    var msg
    sync(function(){
      if (!running.get() || !queue.size()) return
      var next=queue.receive(visibility,0,1)
      if (!next || busy[next.idx]) return
      busy[next.idx]=true
      stats.active++
      msg=next
    },gate)
    return msg
  }
  function deliver(msg) {
    var finish=observe ? require("ojob-observe.js").start(observe,"delivery") : null
    var attempt=0, ok=false
    try {
      while (true) {
        var started=nowNano(), failure=false
        try {
          var result=run(msg.obj.job,clone(msg),genUUID(),true)
          if (!isMap(result)) throw "Job did not return arguments"
          ok=true
        } catch(e) { failure=true }
        var late=limit && (nowNano()-started)/1e6>=limit
        if (late) update("timeouts")
        if (!failure) {
          if (remove) queue.delete(msg.idx)
          update("succeeded")
          return
        }
        if (attempt>=retries || !running.get()) break
        var until=now()+Math.min(60000,backoff*Math.pow(2,attempt))
        while(running.get() && now()<until) sleep(Math.max(1,Math.min(50,until-now())),true)
        if (!running.get()) break
        attempt++
        update("retries")
      }
      update("failed")
      dead.set({idx:msg.idx},{idx:msg.idx,obj:msg.obj,attempts:attempt+1,failedAt:now()})
      if (!dead.get({idx:msg.idx})) throw "Dead letter write failed"
      queue.delete(msg.idx)
      update("dead")
      logErr("Queue | Delivery "+msg.idx+" failed after "+(attempt+1)+" attempt(s)")
    } finally {
      sync(()=>{delete busy[msg.idx]; stats.active--},gate)
      if (finish) finish(ok,ok?1:0,attempt)
    }
  }
  function worker() {
    try {
      while(running.get()) {
        var msg=receive()
        if (msg) deliver(msg)
        else {
          var end=now()+Math.max(1,period)
          do { sleep(Math.max(1,Math.min(100,end-now())),true) } while (running.get() && now()<end)
        }
      }
    } catch(e) {
      running.set(false)
      update("errors")
      logErr("Queue | Worker stopped after a queue operation failed. Inspect source and dead letters.")
    } finally { remaining.decrementAndGet() }
  }
  function add(arg) {
    if (!running.get()) throw "Queue stopped"
    if (isDef(arg.job) && isDef(arg.data)) return queue.send({job:arg.job,data:arg.data},void 0,arg.timeout)
  }
  var manager={
    add:add,
    del:function(arg){if (isDef(arg.idx)) queue.delete(arg.idx)},
    status:status,
    retry:function(idx){
      var id
      sync(function(){
        var row=dead.get({idx:idx})
        if (!row) throw "Unknown dead letter"
        id=add(row.obj)
        if (isUnDef(id)) throw "Invalid dead letter"
        dead.unset({idx:idx})
      },gate)
      return id
    },
    wait:function(stop,timeout){
      if (stop) running.set(false)
      var end=now()+_$(timeout).isNumber().default(60000), s
      do {
        s=status()
        s.complete=stop ? s.workers==0 : s.size==0 && s.active==0
        if (s.complete || now()>=end) return s
        sleep(10,true)
      } while(true)
    }
  }
  sync(function(){
    if (global.oJobQueue && global.oJobQueue.status && global.oJobQueue.status().workers) throw "Queue manager already running"
    global.__oJobQueue=queue
    global.oJobQueue=manager
  },global)
  for(var i=0;i<width;i++) $do(worker)
}
