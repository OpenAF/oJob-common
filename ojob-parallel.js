// Fixed worker loops avoid one future per item. Only the caller merges outputs.
exports.run = function(items,a,fn,mergeResult) {
  var width = isDef(a.maxConcurrency) ? a.maxConcurrency : a.parallel ? getNumberOfCores() : 1
  if (typeof width!="number" || width<1 || !isFinite(width) || Math.floor(width)!=width) throw "Invalid maxConcurrency"
  if (isDef(a.timeoutMs) && (!(a.timeoutMs>0) || !isFinite(a.timeoutMs))) throw "Invalid timeoutMs"
  var next=new java.util.concurrent.atomic.AtomicInteger()
  var stop=new java.util.concurrent.atomic.AtomicBoolean(false)
  var done=new java.util.concurrent.ConcurrentLinkedQueue()
  var deadline=a.timeoutMs ? nowNano()+a.timeoutMs*1e6 : Infinity
  function worker() {
    while (!stop.get() && nowNano()<deadline) {
      var i=next.getAndIncrement()
      if (i>=items.length) break
      var start=nowNano(), row={index:i,status:"success"}
      try {
        row.value=fn(items[i],i,row,deadline)
      } catch(e) {
        row.status="failed"
        row.error=String(e)
        row.cause=e
      }
      var end=nowNano()
      row.durationMs=(end-start)/1e6
      if (end>=deadline) row.status="timeout"
      if (row.status!="success" && !a.continueOnError) stop.set(true)
      done.add(row)
    }
  }
  if (width==1 || items.length<2) worker()
  else {
    var workers=[]
    for(var i=0;i<Math.min(items.length,width);i++) workers.push($do(worker))
    $doWait($doAll(workers))
  }
  var rows=[], failure, failed=false
  while(!done.isEmpty()) {
    var r=done.poll()
    if (r.status!="success" && !failed) {
      failed=true
      failure=isDef(r.cause) ? r.cause : "Execution timeout"
    }
    delete r.cause
    rows.push(r)
  }
  var assigned=Math.min(next.get(),items.length)
  if (rows.length!=assigned) throw "Incomplete worker results"
  for(var i=assigned;i<items.length;i++) rows.push({index:i,status:"cancelled",durationMs:0})
  if (a.ordered!==false) rows.sort((x,y)=>x.index-y.index)
  if (mergeResult) rows.forEach(mergeResult)
  if (a.detailed || a.continueOnError) a.results=rows
  if (!a.continueOnError && (failed || assigned<items.length)) throw failed ? failure : "Execution timeout"
  return rows
}

exports.commands = function(items,a,fn) {
  var out=[],err=[]
  try {
    return exports.run(items,a,fn,function(r) {
      if (r.stdout) out.push(r.stdout)
      if (r.stderr) err.push(r.stderr)
    })
  } finally {
    a.stdout=out.join("")
    a.stderr=err.join("")
  }
}
