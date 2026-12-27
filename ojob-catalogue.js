// Static data only. Do not loadFile, expand templates, follow includes or compile exec.
var extra={
  "SQL":{required:["sql"],defaults:{format:"json",execute:false,batchSize:500},capabilities:["bind","stream","transaction"],effects:["database"],example:{DBURL:"jdbc:h2:mem:demo",DBUser:"sa",DBPass:"",sql:"select x from system_range(1, ?)",params:[10]}},
  "SQL Result":{required:["sql","_db"],defaults:{format:"pm"},effects:["database"]},
  "SQL Batch":{defaults:{continueOnError:false},effects:["database"]},
  "oJob sh":{required:["cmd"],defaults:{exitcode:0,quiet:false},effects:["process"]},
  "oJob Parallel":{required:["job"],defaults:{maxConcurrency:1,ordered:true},capabilities:["parallel"],effects:["job"],example:{items:[1,2],job:"Double"}},
  "oJob Queue Manager":{defaults:{workers:1,queueDelete:true,queueTimeout:60000,queuePeriod:5000,maxRetries:0,backoffMs:100},effects:["channel","job"]},
  "oJob Queue Add":{required:["job","data"],effects:["channel"]},
  "IO CP File":{required:["source","target"],effects:["filesystem"]},
  "NET Port test":{effects:["network"]},
  "oJob Send email":{required:["server","from","to"],effects:["email"]},
  "oJob Validate":{defaults:{strict:false,format:"json"}},
  "oJob Catalogue":{defaults:{format:"json"}}
}
function list(x){return isArray(x)?x:isDef(x)?[x]:[]}
function unique(a){return Array.from(new Set(a)).sort()}
function names(source,pattern){
  var out=[],m
  while((m=pattern.exec(source))) out.push(m[1])
  return unique(out)
}
function describe(j,file,mod,issue){
  var h=isMap(j.help)?j.help:{text:j.help}, code=isString(j.exec)?j.exec:""
  var meta=Object.prototype.hasOwnProperty.call(extra,j.name)?extra[j.name]:{}
  var defaults=meta.defaults||{}, required=meta.required||[]
  var args=Object.create(null), outputs=Object.create(null)
  function put(dst,name,desc,type){
    if (!isString(name) || !name.length) {issue("invalid-argument",j.name);return}
    var m=/^\s*\(([^)]+)\)/.exec(desc||"")
    var entry={name:name}
    if(type || m) entry.type=String(type||m[1]).toLowerCase()
    if(desc) entry.description=desc
    dst[name]=entry
  }
  var refs=names(code,/\bargs\.(\w+)/g)
  var writes=names(code,/\bargs\.(\w+)\s*=(?!=)/g)
  refs.forEach(k=>put(args,k))
  var match, fields=/(?:^|\n)\s*(?:-\s*)?(?:args\.)?(\w+)\s+\(([^)]+)\)\s*([^\n]*)/g
  while((match=fields.exec(h.text||""))) put(args,match[1],match[3],match[2])
  list(h.expects).forEach(function(f){
    if (!isMap(f)) return issue("invalid-argument",j.name)
    put(args,f.name,f.desc,f.type)
    if (!args[f.name]) return
    if (isDef(f.required)) args[f.name].required=f.required
    if (isDef(f.default)) args[f.name].default=f.default
    if(refs.indexOf(f.name)<0 && refs.some(k=>k.toLowerCase()==f.name.toLowerCase())) issue("argument-case",j.name+"."+f.name)
  })
  var checks=(j.check||{}).in||{}
  Object.keys(checks).forEach(function(k){
    if (!args[k])put(args,k)
    var rule=String(checks[k]),type=/is(String|Number|Boolean|Array|Map)\b/.exec(rule)
    if(type)args[k].type=type[1].toLowerCase()
    var literal=/\.default\((true|false|-?[0-9]+|"[^"]*")\)$/.exec(rule)
    if(literal){
      try {args[k].default=JSON.parse(literal[1]);args[k].required=false} catch(ignore){}
    }
  })
  list(h.returns).forEach(f=>{if(isMap(f))put(outputs,f.name,f.desc,f.type)})
  if(writes.indexOf("output")>=0 && !outputs.output)put(outputs,"output")
  Object.keys(defaults).forEach(function(k){
    if(!args[k])put(args,k)
    args[k].default=defaults[k]
    args[k].required=false
  })
  required.forEach(function(k){if(!args[k])put(args,k);args[k].required=true})
  if (j.name=="SQL Batch") {
    ;["transaction","retainDB","batchSize"].forEach(k=>{if(!args[k])put(args,k)})
  }
  if (args.sqls) args.sqls.type="string/array"
  if (args.SQLs) args.SQLs.type="string/array"
  if (j.name=="oJob sh")args.cmd.type="string/array"
  if(args.observe) args.observe.type="string"
  if(args.maxConcurrency || args.parallel || j.name=="NET Port test"){
    ;["maxConcurrency","timeoutMs","detailed","ordered","continueOnError"].forEach(function(k){
      if(!args[k])put(args,k)
      args[k].type=(k=="maxConcurrency" || k=="timeoutMs")?"number":"boolean"
    })
  }
  if(j.name=="SQL" || j.name=="SQL Result"){
    ;["params","batchParams","batchSize","stream","chunkSize","fetchSize","consume","consumeChannel","consumeJob","transaction","retainDB"].forEach(k=>{if(!args[k])put(args,k)})
  }
  var shortcut=(j.typeArgs||{}).shortcut
  if(shortcut){
    if(!isMap(shortcut) || !isString(shortcut.name)) issue("invalid-shortcut",j.name)
    else list(shortcut.keyArg).concat(Object.keys(shortcut.args||{}).map(k=>shortcut.args[k])).forEach(function(k){
      if(!args[k] && list(h.expects).length)issue("unknown-shortcut-argument",j.name+"."+k)
    })
  }
  var deps=list(j.deps).concat(list(j.from),list(j.to)).map(x=>isMap(x)?x.name:x).filter(isString)
  var caps=(meta.capabilities||[]).slice()
  if (j.name=="SQL Batch") {
    ;["transaction","retainDB","batchSize"].forEach(k=>{if(!args[k])put(args,k)})
  }
  if (args.sqls) args.sqls.type="string/array"
  if (args.SQLs) args.SQLs.type="string/array"
  if (j.name=="oJob sh")args.cmd.type="string/array"
  if(args.observe)caps.push("metrics")
  if(args.maxConcurrency || args.parallel)caps.push("parallel")
  return {file:file,name:j.name,help:h.text||"",shortcut:shortcut,
    arguments:Object.keys(args).sort().map(k=>args[k]),outputs:Object.keys(outputs).sort().map(k=>outputs[k]),
    writes:writes,dependencies:unique(deps),includes:list(mod.include),opacks:list((mod.ojob||{}).opacks),
    plugins:names(code,/\bplugin\(["']([^"']+)["']\)/g),capabilities:unique(caps),
    effects:meta.effects || (/^SSH /.test(j.name)?["network"]:[]),example:meta.example}
}
exports.collect=function(a){
  var root=a.root || (io.fileExists("oJobCatalogue.yaml")?".":getOPackPath("oJob-common")||".")
  var issues=[], jobs=[], defs=Object.create(null), shortcuts=Object.create(null)
  function issue(code,detail){issues.push({code:code,detail:String(detail)})}
  var files=a.files
  if(isUnDef(files)) files=io.readFileYAML(root+"/.package.yaml",false).files.filter(f=>/^oJob.*\.yaml$/.test(f))
  if(!isArray(files))throw "files must be an array"
  var builtins=[]
  ow.loadOJob()
  if(isFunction(ow.oJob.parseTodo)) {
    var core=ow.oJob.parseTodo.call({},__,true)
    if(isArray(core))builtins=unique(core.map(x=>x.job).filter(isString))
  }
  files=files.slice().sort()
  files.forEach(function(file){
    if(!isString(file) || !/^[\w.\/-]+\.ya?ml$/.test(file) || file.startsWith("/") || file.split("/").indexOf("..")>=0)
      return issue("invalid-file",file)
    var mod
    try {mod=io.readFileYAML(root+"/"+file,false)}
    catch(e){return issue("unreadable-yaml",file)}
    if(!isMap(mod) || (!isArray(mod.jobs) && !mod.include) || (isDef(mod.jobs) && !isArray(mod.jobs)))return issue("invalid-module",file)
    list(mod.include).forEach(f=>{if(files.indexOf(f)<0)issue("missing-include",f)})
    ;(mod.jobs||[]).forEach(function(j){
      if(!isMap(j)||!isString(j.name)||!j.name.trim())return issue("invalid-job",file)
      if(defs[j.name])issue("duplicate-job",j.name)
      var row=describe(j,file,mod,issue)
      defs[j.name]=row
      jobs.push(row)
      if(row.shortcut && isString(row.shortcut.name)){
        var key=row.shortcut.name.replace(/[()]/g,"")
        if(shortcuts[key])issue("duplicate-shortcut",key)
        shortcuts[key]=row.name
      }
    })
  })
  function known(n){return !!defs[n] || builtins.indexOf(n)>=0}
  jobs.forEach(j=>j.dependencies.forEach(n=>{if(!known(n))issue("missing-dependency",j.name+" -> "+n)}))
  if(isDef(a.config)) {
    if(!isMap(a.config)||!isArray(a.config.todo))issue("invalid-config","todo")
    else a.config.todo.forEach(function(t){
      if (isMap(t) && !t.name) {
        var key=Object.keys(t).filter(k=>/^\([^()]/.test(k))[0]
        if (key && shortcuts[key.slice(1)]) {
          var name=shortcuts[key.slice(1)], shortcut=defs[name].shortcut, values=Object.create(null)
          if (shortcut.keyArg)values[shortcut.keyArg]=t[key]
          Object.keys(t).filter(k=>k.startsWith("((")).forEach(function(k){
            var field=(shortcut.args||{})[k.slice(2)]
            if (isString(field))values[field]=t[k]
            else issue("unknown-argument",name+"."+k)
          })
          t={name:name,args:values}
        }
      }
      var n=isString(t)?t:t && t.name
      if(!isString(n)||!known(n))return issue("unknown-job",n)
      var args=isDef(t.args)?t.args:{}
      if(!isMap(args))return issue("invalid-arguments",n)
      if(!defs[n])return
      var specs=defs[n].arguments
      specs.forEach(function(s){
        if(s.required && !Object.prototype.hasOwnProperty.call(args,s.name))issue("missing-argument",n+"."+s.name)
      })
      Object.keys(args).forEach(function(k){
        if(!specs.some(s=>s.name==k))issue("unknown-argument",n+"."+k)
        if(/^(maxConcurrency|batchSize|chunkSize|fetchSize|workers|queuePeriod|queueTimeout|maxRetries|backoffMs)$/.test(k)){
          var v=args[k],min=/^(queuePeriod|queueTimeout|maxRetries|backoffMs)$/.test(k)?0:1
          if(typeof v!="number" || !isFinite(v) || v<min || Math.floor(v)!=v)issue("invalid-size",n+"."+k)
        }
      })
      if ((n=="SQL" || n=="SQL Batch") && !isDef(args._db)) {
        ;["DBURL","DBUser","DBPass"].forEach(k=>{if(!isString(args[k]))issue("missing-connection",n+"."+k)})
      }
      if (/^SQL( Result| Batch)?$/.test(n) && isDef(args.transaction) && ["atomic","external","auto"].indexOf(args.transaction)<0)
        issue("invalid-transaction",n)
      if (n=="NET Port test" && !isArray(args.targets) && (!isString(args.host) || !isNumber(args.port)))issue("missing-target",n)
      if (n=="SQL" || n=="SQL Result") {
        if (isDef(args.params) && !isArray(args.params)) issue("invalid-bind",n)
        if (isDef(args.batchParams) && (!args.execute || !isArray(args.batchParams) || isDef(args.params))) issue("invalid-batch",n)
        if ((args.stream || args.chunkSize || args.fetchSize) && [args.consume,args.consumeChannel,args.consumeJob].filter(isDef).length!=1) issue("invalid-consumer",n)
      }
      if(n=="SQL Batch" && isUnDef(args.sqls) && isUnDef(args.SQLs))issue("missing-argument","SQL Batch.sqls")
      if(n=="oJob Parallel" && isUnDef(args.items) && isUnDef(args.channel))issue("missing-argument","oJob Parallel.items")
    })
  }
  return {modules:files,builtins:builtins,jobs:jobs,issues:issues}
}
function schema(job){
  var props=Object.create(null),required=[]
  job.arguments.forEach(function(s){
    var p={description:s.description,default:s.default}, type=s.type=="map"?"object":s.type
    if(["string","boolean","array","number","integer"].indexOf(type)>=0 || s.type=="map")p.type=type
    if(s.type=="string/array")p.type=["string","array"]
    props[s.name]=p
    if(s.required)required.push(s.name)
  })
  return {type:"object",properties:{name:{const:job.name},args:{type:"object",properties:props,required:required}},
    required:required.length?["name","args"]:["name"]}
}
exports.render=function(a,validate){
  var c=exports.collect(a), report=validate?{valid:!c.issues.length,checked:c.jobs.length,issues:c.issues}:c
  if(validate && a.strict===true && c.issues.length)throw JSON.stringify(report)
  switch(a.format||"json"){
    case "json":return JSON.stringify(report)
    case "yaml":return af.toYAML(JSON.parse(JSON.stringify(report)))
    case "schema":
      if(validate)throw "Schema is a catalogue format"
      return JSON.stringify({$schema:"https://json-schema.org/draft/2020-12/schema",oneOf:c.jobs.map(schema)})
    case "markdown":
      var lines=[validate?"# Validation":"# Jobs"]
      if(!validate)c.jobs.forEach(j=>lines.push("## "+j.name+" ("+j.file+")",j.help,"Arguments — "+j.arguments.map(x=>x.name).join(", "),"Outputs — "+j.outputs.map(x=>x.name).join(", ")))
      lines.push("## Diagnostics ("+c.issues.length+")")
      c.issues.forEach(i=>lines.push("- "+i.code+" — "+i.detail))
      return lines.join("\n\n")
    default:throw "Invalid catalogue format"
  }
}
