// oJobSearch over the real S3, ECR and CodeArtifact browse providers (fake S3/AWS clients).
// Run: oaf -f .github/tests/search-providers.js   (BROWSE_OPACKS overrides ../openaf-opacks)
ow.loadServer();ow.loadTemplate();ow.loadFormat();ow.loadCh()
require.cache = require.cache || {}
var yaml=io.readFileYAML('oJobBrowse.yaml')
require.cache['ojob-browse-contract.js'] = new Function('require','exports','module',yaml.code['ojob-browse-contract.js'])
require.cache['ojob-search.js'] = new Function('require','exports','module',io.readFileYAML('oJobSearch.yaml').code['ojob-search.js'])
var S=require('ojob-search.js'), support=require('ojob-browse-contract.js')
var port=19871, checks=0
function equal(a,b,m){checks++;if(a!==b)throw new Error((m?m+': ':'')+'Expected '+b+', got '+a)}
new Function('args',io.readFileYAML('oJobHTTPd.yaml').jobs.filter(j=>j.name=='HTTP Start Server')[0].exec)({port:port,hs:{}})
function FakeAWS(){}
FakeAWS.prototype.ECR_DescribeRepositories=function(){return ['team/app-report','team/other','report-tools'].map(n=>({repositoryName:n}))}
FakeAWS.prototype.ECR_DescribeImages=function(){return [{imageDigest:'sha256:'+'a'.repeat(64),imagePushedAt:1711050000,imageTags:['latest']}]}
FakeAWS.prototype.CODEARTIFACT_ListDomains=function(){return [{domainName:'d',createdTime:1711050000}]}
FakeAWS.prototype.CODEARTIFACT_ListRepositories=function(){return [{repositoryName:'r',domainName:'d'}]}
FakeAWS.prototype.CODEARTIFACT_ListPackages=function(r,repo,dom,fmt,ns,onPage){var l=[{format:'npm',namespace:'scope',package:'report-lib'},{format:'generic',package:'other'}];if(isFunction(onPage))onPage(l);return l}
FakeAWS.prototype.CODEARTIFACT_ListPackageVersions=function(){return [{version:'1',publishedTime:1711050000}]}
FakeAWS.prototype.CODEARTIFACT_ListPackageVersionAssets=function(){return []}
function FakeS3(){}
FakeS3.prototype.listObjects=function(){return [{filename:'dir/',isFile:false}]}
FakeS3.prototype.walkObjects=function(b,prefix,cb){['dir/sub/report 1.xml','dir/other.txt','report.md'].forEach(k=>cb({filename:prefix+k,isFile:true,size:20,lastModified:1711050000000}));return {complete:true,totalExact:true,scanned:3}}
function modules(definition){return function loadModule(name){if(name=='ojob-browse-contract.js')return support;var e={};new Function('require','exports',definition.code[name])(loadModule,e);return e}}
function mount(file,name,args){
  var d=io.readFileYAML(file),job=d.jobs.find(j=>j.name==name)
  new Function('args','loadLib','load','AWS','S3','require',job.exec)(args,()=>{},()=>{},FakeAWS,FakeS3,modules(d))
  var g=yaml.jobs.find(j=>j.name=='HTTP Browse generic')
  new Function('args','AWS','S3',g.exec)(args,FakeAWS,FakeS3)
}
var packs=getEnv('BROWSE_OPACKS')||'../openaf-opacks'
mount(packs+'/S3/oJobS3.yaml','HTTP Browse - s3',{port:port,uri:'/s3',url:'http://example.invalid',bucket:'b',path:'',templates:{},options:{query:{enabled:true}}})
mount(packs+'/AWS/oJobECR.yaml','HTTP Browse - ecr',{port:port,uri:'/ecr',path:'',templates:{},options:{query:{enabled:true}}})
mount(packs+'/AWS/oJobCodeArtifact.yaml','HTTP Browse - codeartifact',{port:port,uri:'/ca',path:'',templates:{},options:{query:{enabled:true}}})
var cfg=S.config({port:port,uri:'/search',sources:[{id:'s3',uri:'/s3'},{id:'ecr',uri:'/ecr'},{id:'ca',uri:'/ca'}]})
global.__GBSEARCH={}; global.__GBSEARCH[port+'/search']=cfg
function until(id, test) {
  var r, deadline = now() + 8000
  do { r = S.runSource(cfg, id, 'report'); if (test(r)) return r; sleep(100, true) } while (now() < deadline)
  return r
}
// S3: first call starts a shared background scan; later calls see the published matches
var s3 = S.runSource(cfg, 's3', 'report')
equal(s3.status, 'ok')
equal(s3.info.refreshing || s3.rows.length == 2, true, 's3 scanning or done')
s3 = until('s3', r => !r.info.refreshing)
equal(s3.rows.length, 2, 's3 matches')
var nested = s3.rows.filter(r => r.label == 'dir/sub/report 1.xml')[0]
equal(isDef(nested), true, 's3 nested key')
equal(nested.href, '/s3/dir/sub/report%201.xml')
equal(s3.info.complete, true)
// ECR: repository names with "/" become nested browse paths
var ecr = S.runSource(cfg, 'ecr', 'report')
equal(ecr.rows.map(r => r.href).sort().join(','), '/ecr/report-tools,/ecr/team/app-report')
equal(ecr.rows.filter(r => r.label == 'team/app-report').length, 1)
// CodeArtifact: missing repositories are queued (searchAll=1) and coverage is reported
var ca = S.runSource(cfg, 'ca', 'report')
equal(ca.status, 'ok')
if (ca.rows.length == 0) {
  equal(ca.info.complete, false, 'partial coverage while loading')
  equal(/repositories searched/.test(ca.info.message), true, 'coverage message passed through')
}
ca = until('ca', r => r.rows.length > 0)
equal(ca.rows[0].href, '/ca/d/r/npm/scope/report-lib/')
equal(ca.rows[0].dir, true)
equal(ca.info.message, '1 of 1 repositories searched.')
equal(ca.info.complete, true)
print('search-providers: ' + checks + ' checks passed')
