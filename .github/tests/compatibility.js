// Verify every legacy job is still available from the same include.
var modules={}, count=0
io.readFileString(".github/bench/legacy.jsonl").trim().split("\n").forEach(function(line){
  var old=JSON.parse(line)
  var mod=modules[old.file] || (modules[old.file]=io.readFileYAML(old.file))
  var jobs=mod.jobs.filter(j=>j.name==old.name)
  if (jobs.length!=1) throw "Missing or ambiguous job "+old.name
  var j=jobs[0]
  if (old.shortcut && old.name!="SQL Result" && JSON.stringify(old.shortcut)!=JSON.stringify(j.typeArgs.shortcut))
    throw "Shortcut changed for "+old.name
  ;["from","to","deps"].forEach(function(k){
    if (JSON.stringify(j[k])!=JSON.stringify(old[k])) throw "Dependency changed for "+old.name
  })
  if (isMap(old.help)) ["expects","returns"].forEach(function(k){
    ;(old.help[k]||[]).forEach(function(spec){
      if (!j.help[k].some(x=>x.name==spec.name)) throw "Removed "+k+" "+old.name+" "+spec.name
    })
  })
  count++
})
if(count!=127) throw "Incomplete baseline"
print("PASS compatibility")
