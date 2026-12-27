// Store only fixed counters and caller-chosen series names. Publish on snapshot.
function locked(fn) {
  sync(function() {
    if (!global.__commonCounters) global.__commonCounters = {}
    fn(global.__commonCounters)
  }, global)
}
exports.start = function(name, kind) {
  if (typeof name != "string" || !/^[a-zA-Z_][a-zA-Z_0-9]{0,80}$/.test(name)) throw "Invalid observe name"
  var start = nowNano(), id = "common_" + kind + "_" + name
  return function(ok, items, bytes, retries) {
    var elapsed = (nowNano() - start) / 1e6
    locked(function(all) {
      var m = all[id] || (all[id] = {id:id,type:"ojob_common",count:0,success:0,failure:0,
        elapsedMs:0,items:0,bytes:0,retries:0,lastSuccess:0,lastFailure:0})
      m.count++
      m[ok ? "success" : "failure"]++
      m[ok ? "lastSuccess" : "lastFailure"] = now()
      m.elapsedMs += elapsed
      m.items += items || 0
      m.bytes += bytes || 0
      m.retries += retries || 0
    })
  }
}
exports.snapshot = function(reset) {
  var rows = []
  ow.loadOJob()
  locked(function(all) {
    Object.keys(all).sort().forEach(function(id) {
      var row = clone(all[id])
      rows.push(row)
      if (reset) {
        ow.oJob.getMetricsCh().unset({id:id})
        delete all[id]
      } else ow.oJob.setMetric(id,row)
    })
  })
  return rows
}
exports.exportRows = function(args) {
  var rows = exports.snapshot(false)
  switch (args.format || "json") {
    case "json": return JSON.stringify(rows)
    case "channel":
      _$(args.channel,"channel").isString().$_()
      $ch(args.channel).setAll(["id"],rows)
      return rows
    case "prometheus":
      ow.loadMetrics()
      if (!isFunction(ow.metrics.fromObj2OpenMetrics)) throw "OpenMetrics unavailable"
      return rows.map(function(row) {
        var prefix = row.id
        delete row.id
        delete row.type
        return ow.metrics.fromObj2OpenMetrics(row,prefix)
      }).join("\n")
    default: throw "Unknown metrics format"
  }
}

// Preserve legacy exception text only on the explicit legacy metric path.
exports.sql = function(id,delta) {
  sync(function() {
    var m = ow.oJob.getMetric(id) || {}
    Object.keys(delta).forEach(function(k) {
      m[k] = k == "connTime" || k == "exception" ? delta[k] : (Number(m[k]) || 0) + delta[k]
    })
    m.id = id
    m.type = "sql"
    ow.oJob.setMetric(id,m)
  },global)
}
