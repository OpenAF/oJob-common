function size(n, fallback) {
  if (isUnDef(n)) return fallback
  if (typeof n != "number" || !isFinite(n) || n < 1 || Math.floor(n) != n) throw "Invalid SQL size"
  return n
}

// The default SQL path retains the historical rollback before the statement.
// A borrowed transaction is never implicitly committed or rolled back.
exports.transaction = function(a,batch,fn) {
  var db=a._db, mode=a.transaction || (batch ? "auto" : "legacy")
  if (mode=="external") {
    if (a.__sqlOwned) throw "External transaction requires a supplied DB"
    return fn()
  }
  if (mode=="legacy" && !batch) {
    db.rollback()
    try {
      var result=fn()
      db.commit()
      return result
    } catch(e) { db.rollback(); throw e }
  }
  if (mode!="auto" && mode!="atomic") throw "Invalid transaction mode"
  var conn=db.getConnect(), old=conn.getAutoCommit(), auto=mode=="auto"
  if (auto && !old && !a.__sqlOwned) throw "Use external for a borrowed manual transaction"
  if (old!=auto) conn.setAutoCommit(auto)
  try {
    var result=fn()
    if (!auto) {
      if (batch && result.some(r=>isDef(r.error))) db.rollback(true)
      else db.commit()
    }
    return result
  } catch(e) {
    if (!auto) db.rollback(true)
    throw e
  } finally {
    if (old!=auto && !a.__sqlOwned) conn.setAutoCommit(old)
  }
}

function stream(a) {
  var limit=size(a.chunkSize,500), fetch=size(a.fetchSize,limit)
  if ([isFunction(a.consume),isString(a.consumeJob),isString(a.consumeChannel)].filter(Boolean).length!=1)
    throw "Specify one synchronous SQL consumer"
  var channel
  if (isString(a.consumeChannel)) {
    if ($ch().list().indexOf(a.consumeChannel)<0) throw "Unknown SQL channel"
    channel=$ch(a.consumeChannel)
  }
  var rows=[], summary={rows:0,chunks:0}
  function flush() {
    var msg={rows:rows,index:summary.chunks}
    if (channel) {
      channel.set({id:"sql"},msg)
      channel.waitForJobs()
    } else if (isString(a.consumeJob)) {
      var result=oJobRunJob(a.consumeJob,msg,__,true)
      if (!result || result.accepted!==true) throw "SQL consumer did not acknowledge chunk"
    } else a.consume(rows,summary.chunks)
    summary.rows+=rows.length
    summary.chunks++
    rows=[]
  }
  ow.loadObj()
  // qsRS exposes the statement only after executeQuery, too late to set fetch size.
  var ps=a._db.getConnect().prepareStatement(a.sql)
  try {
    ps.setFetchSize(fetch)
    ;(a.params||[]).forEach((value,i)=>ps.setObject(i+1,value))
    var rs=ps.executeQuery()
    try {
      while(rs.next()) {
        if (java.lang.Thread.currentThread().isInterrupted()) throw "SQL interrupted"
        rows.push(ow.obj.fromDBRS2Obj(rs,true))
        if (rows.length==limit) flush()
      }
      if (rows.length) flush()
    } finally { rs.close() }
  } finally { ps.close() }
  return summary
}

// On older runtimes keepStatement=false only closes after a successful call.
// Register our statement so we can also release it after a failed bind or batch.
function prepared(a,fn) {
  var cached=a._db.getStatements().some(sql=>String(sql)==a.sql)
  try { return fn() }
  finally { if (!cached) a._db.closeStatement(a.sql) }
}

exports.statement = function(a) {
  if (isDef(a.params) && !isArray(a.params)) throw "params must be an array"
  if (isDef(a.batchParams)) {
    if (!a.execute || isDef(a.params) || !isArray(a.batchParams) || !a.batchParams.every(isArray))
      throw "batchParams requires execute and an array of arrays"
    if (a.batchParams.some(row=>row.length!=a.batchParams[0].length)) throw "Unequal batch widths"
    var n=size(a.batchSize,500)
    return prepared(a,()=>Number(a._db.usArray(a.sql,a.batchParams,n,true)))
  }
  if (a.execute) return a.params ? prepared(a,()=>a._db.us(a.sql,a.params,true)) : a._db.u(a.sql)
  if (a.stream || isDef(a.chunkSize) || isDef(a.fetchSize)) return stream(a)
  return (a.params ? prepared(a,()=>a._db.qs(a.sql,a.params,true)) : a._db.q(a.sql)).results
}
