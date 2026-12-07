// Federated search (oJobSearch.yaml): runs the YAML code against in-process browse mounts without opening a listener.
// Run: oaf -f .github/tests/search-federated.js
ow.loadServer(); ow.loadTemplate(); ow.loadFormat()
require.cache = require.cache || {}
require.cache['ojob-browse-contract.js'] = new Function('require','exports','module',io.readFileYAML('oJobBrowse.yaml').code['ojob-browse-contract.js'])
require.cache['ojob-search.js'] = new Function('require','exports','module',io.readFileYAML('oJobSearch.yaml').code['ojob-search.js'])
var S = require('ojob-search.js')
var checks = 0
function equal(a, b, msg) { checks++; if (a !== b) throw new Error((msg ? msg + ': ' : '') + 'Expected ' + b + ', got ' + a) }
function ok(v, msg) { equal(!!v, true, msg) }
function definition(file, name) { return io.readFileYAML(file).jobs.filter(j => j.name == name)[0] }
function run(file, name, args) { new Function('args', definition(file, name).exec)(args) }
var server = { replyOKHTML: html => ({ data: String(html), mimetype: 'text/html', status: 200, header: {} }) }

var root = String(new java.io.File(String(java.nio.file.Files.createTempDirectory('search-federated-'))).getCanonicalPath())
var port = 19861
try {
  io.mkdir(root + '/a/sub'); io.mkdir(root + '/b')
  io.writeFileString(root + '/a/sub/report-2026.txt', 'x')
  io.writeFileString(root + '/a/<script>alert(1)</script>report.txt', 'x')
  io.writeFileString(root + '/b/report.md', 'x')
  io.writeFileString(root + '/b/other.md', 'x')
  run('oJobHTTPd.yaml', 'HTTP Start Server', { port: port, hs: {} })
  run('oJobBrowse.yaml', 'HTTP Browse generic', { port: port, uri: '/fa', path: root + '/a', templates: {}, options: { query: { enabled: true } }, fns: {} })
  run('oJobBrowse.yaml', 'HTTP Browse generic', { port: port, uri: '/fb', path: root + '/b', templates: {}, options: { query: { enabled: true } }, fns: {} })
  run('oJobBrowse.yaml', 'HTTP Browse generic', { port: port, uri: '/nq', path: root + '/b', templates: {}, options: {}, fns: {} })
  // A provider that never answers in time
  global.__GBHTTPD[String(port) + '/slow'] = { query: { enabled: true }, _fns: { search: () => { sleep(1500, true); return { list: [] } } } }

  var wikiCalls = []
  var args = {
    port: port, uri: '/search', title: 'Find',
    sources: [
      { id: 'a', name: 'Alpha', uri: '/fa' },
      { id: 'b', name: 'Beta', uri: 'fb/' },
      { id: 'nq', name: 'NoQuery', uri: '/nq' },
      { id: 'slow', name: 'Slow', uri: '/slow', timeoutMs: 200 },
      { id: 'gone', name: 'Gone', uri: '/missing' }
    ],
    wiki: { viewURL: 'https://wiki.example/view/{{path}}', mcp: { type: 'dummy', options: {
      fns: { search: a => { wikiCalls.push(a); return { query: a.query, outcome: 'partial', results: [
        { path: 'ops/report guide.md', title: 'Report guide', passage: 'How to <b>report</b>' },
        { ref: 'r1', title: 'Evil', sourceUrl: 'javascript:alert(1)', summary: 's' }
      ] } } },
      fnsMeta: { search: { name: 'search', description: 'search', inputSchema: { type: 'object', properties: { query: { type: 'string' }, limit: { type: 'number' } }, required: ['query'] } } }
    } } },
    minia: { url: 'https://mini-a.example/', secret: 'minia-shared-secret-123' },
    security: { secret: 'test-secret-0123456789', allowedOrigins: ['https://portal.example/'], tokenTTL: 60, singleUse: true },
    api: { token: 'api-token-xyz' }
  }
  run('oJobSearch.yaml', 'HTTP Search', args)
  var cfg = global.__GBSEARCH[String(port) + '/search']
  equal(cfg.sources[1].uri, '/fb')
  equal(cfg.security.allowedOrigins[0], 'https://portal.example')
  equal(isDef(args.oauth), false)
  ok(isFunction(global.__ojobRoutes[port]['/search/api']), 'api route registered')

  // --- tokens
  var sec = cfg.security
  var tk = S.issueToken(sec.secret, 'form')
  equal(S.verifyToken(sec.secret, tk, 'form', 60), 'ok')
  equal(S.verifyToken(sec.secret, tk, 'other', 60), 'invalid', 'purpose bound')
  equal(S.verifyToken('another-secret-xxxxxxxx', tk, 'form', 60), 'invalid', 'secret bound')
  equal(S.verifyToken(sec.secret, tk.replace(/.$/, c => c == 'a' ? 'b' : 'a'), 'form', 60), 'invalid', 'tampered')
  equal(S.verifyToken(sec.secret, S.issueToken(sec.secret, 'form', now() - 120000), 'form', 60), 'expired')
  equal(S.verifyToken(sec.secret, S.issueToken(sec.secret, 'form', now() + 120000), 'form', 60), 'expired', 'future')
  equal(S.verifyToken(sec.secret, 'garbage', 'form', 60), 'invalid')
  var used = new java.util.concurrent.ConcurrentHashMap()
  equal(S.verifyToken(sec.secret, tk, 'form', 60, used), 'ok')
  equal(S.verifyToken(sec.secret, tk, 'form', 60, used), 'replayed')

  // --- origin checks
  var hdr = h => ({ header: Object.assign({ host: 'search.local:8090' }, h) })
  equal(S.checkOrigin(hdr({ origin: 'http://search.local:8090' }), sec).ok, true, 'same origin')
  equal(S.checkOrigin(hdr({ origin: 'https://portal.example' }), sec).ok, true, 'allowlisted')
  equal(S.checkOrigin(hdr({ origin: 'https://evil.example' }), sec).ok, false, 'foreign')
  equal(S.checkOrigin(hdr({ origin: 'null' }), sec).ok, false, 'opaque')
  equal(S.checkOrigin(hdr({ 'sec-fetch-site': 'same-origin' }), sec).ok, true, 'fetch metadata')
  equal(S.checkOrigin(hdr({ referer: 'https://portal.example/page?x=1' }), sec).ok, true, 'referer fallback')
  equal(S.checkOrigin(hdr({ referer: 'https://evil.example/' }), sec).ok, false, 'foreign referer')
  equal(S.checkOrigin(hdr({}), sec).ok, false, 'no origin')

  // --- form page and POST
  function req(method, path, params, headers) { return { method: method, uri: '/search' + path, params: params || {}, header: Object.assign({ host: 'search.local:8090' }, headers || {}) } }
  var form = S.handle(req('GET', '', { q: '<img src=x>' }), server, port, '/search')
  equal(form.status, 200)
  ok(form.data.indexOf('<img src=x>') < 0, 'GET q escaped')
  ok(form.data.indexOf('name="_st"') > 0, 'token injected')
  equal(form.header['Cache-Control'], 'no-store')
  var st = form.data.match(/name="_st" value="([^"]+)"/)[1]
  equal(S.handle(req('POST', '', { q: 'report', _st: st }, { origin: 'https://evil.example' }), server, port, '/search').status, 403, 'cross-site POST')
  equal(S.handle(req('POST', '', { q: 'report', _st: st }), server, port, '/search').status, 403, 'POST without origin')
  var expired = S.handle(req('POST', '', { q: 'report', _st: 'bad' }, { origin: 'http://search.local:8090' }), server, port, '/search')
  ok(expired.data.indexOf('expired') > 0, 'expired token re-renders form')
  var results = S.handle(req('POST', '', { q: '<script>x</script>report', _st: st }, { origin: 'https://portal.example' }), server, port, '/search')
  equal(results.status, 200)
  ok(results.data.indexOf('<script>x</script>') < 0, 'query escaped in results')
  ok(results.data.indexOf('\\u003cscript\\u003e') > 0, 'query escaped in script json')
  ok(results.data.indexOf('id="ojs-handoff"') > 0, 'handoff form')
  ok(results.data.indexOf('https://mini-a.example/handoff') > 0, 'handoff action')
  equal(S.handle(req('POST', '', { q: 'report', _st: st }, { origin: 'https://portal.example' }), server, port, '/search').data.indexOf('expired') > 0, true, 'single use')

  // --- sources
  var q = 'report', rt = S.issueToken(sec.secret, 'results|' + sha256(q))
  function source(id, extra) { return S.handle(req('POST', '/@@/source', Object.assign({ id: id, q: q, rt: rt }, extra || {}), { origin: 'http://search.local:8090' }), server, port, '/search') }
  var a = jsonParse(source('a').data)
  equal(a.status, 'ok')
  equal(a.rows.length, 2)
  var nested = a.rows.filter(r => r.label == 'sub/report-2026.txt')[0]
  ok(nested, 'nested result')
  equal(nested.href, '/fa/sub/report-2026.txt')
  ok(a.rows.filter(r => r.href.indexOf('%3Cscript%3E') > 0).length == 1, 'href encoded')
  equal(a.browseHref, '/fa/?q=report')
  var b = jsonParse(source('b').data)
  equal(b.rows.length, 1)
  equal(b.rows[0].href, '/fb/report.md')
  equal(jsonParse(source('nq').data).status, 'unsupported')
  equal(jsonParse(source('gone').data).status, 'unavailable')
  var t0 = now()
  equal(jsonParse(source('slow').data).status, 'timeout')
  ok(now() - t0 < 1200, 'timeout honoured')
  equal(source('zzz').status, 404)
  equal(source('a', { rt: S.issueToken(sec.secret, 'results|' + sha256('other')) }).status, 403, 'rtoken bound to query')
  equal(S.handle(req('POST', '/@@/source', { id: 'a', q: q, rt: rt }, { origin: 'https://evil.example' }), server, port, '/search').status, 403)

  // --- wiki
  var w = jsonParse(source('__wiki').data)
  equal(w.status, 'ok')
  equal(w.rows.length, 2)
  equal(w.rows[0].href, 'https://wiki.example/view/ops/report%20guide.md')
  equal(w.rows[0].snippet, 'How to <b>report</b>')
  equal(isUnDef(w.rows[1].href), true, 'javascript: href dropped')
  equal(w.info.complete, false, 'partial outcome')
  equal(wikiCalls[0].query, 'report')
  equal(S.parseToolResult({ content: [{ type: 'text', text: '{"results":[{"title":"t"}]}' }] }).results[0].title, 't')
  equal(S.parseToolResult({ content: [{ type: 'text', text: 'plain' }] }).text, 'plain')

  // --- handoff
  var hres = S.handle(req('POST', '/@@/handoff', { q: q, rt: rt }, { origin: 'http://search.local:8090' }), server, port, '/search')
  var hand = jsonParse(hres.data)
  equal(hand.fields.prompt, q)
  equal(hand.fields.sig, S.hmac('minia-shared-secret-123', 'mini-a-handoff|' + hand.fields.ts + '|' + hand.fields.nonce + '|' + q))

  // --- token endpoint and form.js
  var tok = S.handle(req('GET', '/@@/token', {}, { origin: 'https://portal.example' }), server, port, '/search')
  equal(tok.header['Access-Control-Allow-Origin'], 'https://portal.example')
  equal(S.verifyToken(sec.secret, jsonParse(tok.data).token, 'form', 60), 'ok')
  equal(S.handle(req('GET', '/@@/token', {}, { origin: 'https://evil.example' }), server, port, '/search').status, 403)
  equal(S.handle(req('GET', '/@@/form.js'), server, port, '/search').mimetype, 'application/javascript')
  var origin = { origin: 'http://search.local:8090' }
  var startReq = (params, headers) => S.handle(req('POST', '/@@/start', params, headers || origin), server, port, '/search')
  var starting = { q: ' report ', _st: jsonParse(tok.data).token, sources: 'a,wiki' }
  equal(startReq(starting, { origin: 'https://evil.example' }).status, 403)
  equal(startReq({ q: '', _st: starting._st }).status, 400)
  var response = startReq(starting), start = jsonParse(response.data)
  equal(response.status, 200)
  equal(response.header['Cache-Control'], 'no-store')
  equal(start.q, 'report')
  equal(start.sources.map(s => s.id).join(','), 'a,__wiki')
  equal(start.handoff.fields.prompt, 'report')
  equal(S.verifyToken(sec.secret, start.rt, 'results|' + sha256('report'), sec.resultsTTL), 'ok')
  equal(S.verifyToken(sec.secret, start.rt, 'results|' + sha256('other'), sec.resultsTTL), 'invalid')
  equal(jsonParse(startReq(starting).data).error, 'form-token', 'single-use form token cannot be replayed')
  equal(startReq({ q: 'report', _st: start.token }).status, 200, 'next form token works')
  equal(S.handle(req('GET', '/@@/start'), server, port, '/search').status, 405)
  var client = S.handle(req('GET', '/@@/client.js'), server, port, '/search')
  equal(client.mimetype, 'application/javascript')
  ok(client.data.indexOf('sessionStorage') >= 0)
  ok(form.data.indexOf('src="/search/@@/client.js" defer') >= 0)
  var scopedSource = merge(cfg.sources[0], { path: 'sub', params: { recursive: '0', wildcards: '1' } })
  equal(S.searchLocal(cfg, scopedSource, 'report').browseHref, '/fa/sub/?q=report&recursive=0&wildcards=1')
  equal(S.handle(req('GET', '/@@/nothing'), server, port, '/search').status, 404)
  equal(S.handle(req('PUT', ''), server, port, '/search').status, 405)

  // --- API
  var apiReq = (h, p) => ({ method: 'GET', uri: '/search/api', params: p || { q: 'report' }, header: h || {} })
  equal(S.api(apiReq({}), server, port, '/search').status, 401)
  equal(S.api(apiReq({ 'x-openaf-search-token': 'wrong' }), server, port, '/search').status, 401)
  var api = S.api(apiReq({ 'x-openaf-search-token': 'api-token-xyz' }, { q: 'report', sources: 'a,b,wiki' }), server, port, '/search')
  equal(api.status, 200)
  var aj = jsonParse(api.data)
  equal(aj.sources.length, 2)
  equal(aj.wiki.status, 'ok')
  equal(S.api(apiReq({}, { q: 'x' }), server, port, '/search', { subject: 'svc' }).status, 200, 'oauth identity accepted')
  equal(S.api(apiReq({ 'x-openaf-search-token': 'api-token-xyz' }, { q: '' }), server, port, '/search').status, 400)

  // --- concurrency: permits stay held while a timed-out source keeps running
  global.__GBHTTPD[String(port) + '/stuck'] = { query: { enabled: true }, _fns: { search: () => { sleep(3000, true); return { list: [] } } } }
  var ccArgs = { port: port, uri: '/cc', sources: [{ id: 'stuck', uri: '/stuck', timeoutMs: 200 }, { id: 'a', uri: '/fa' }], security: { secret: 'test-secret-0123456789', maxConcurrent: 1 } }
  run('oJobSearch.yaml', 'HTTP Search', ccArgs)
  var cc = global.__GBSEARCH[String(port) + '/cc']
  var ccRt = S.issueToken(cc.security.secret, 'results|' + sha256('report'))
  function ccSource(id) { return S.handle({ method: 'POST', uri: '/cc/@@/source', params: { id: id, q: 'report', rt: ccRt }, header: { host: 'h', origin: 'http://h' } }, server, port, '/cc') }
  equal(jsonParse(ccSource('stuck').data).status, 'timeout')
  var busy = ccSource('a')
  equal(busy.status, 503, 'permit still held by the running search')
  equal(busy.header['Retry-After'], '2')
  sleep(1200, true)
  equal(jsonParse(ccSource('a').data).status, 'ok', 'permit released when the worker ends')

  // --- config validation
  var failed = false
  try { S.config({ port: 1, uri: '/x', sources: [{ id: 'a', uri: '/a' }, { id: 'a', uri: '/b' }] }) } catch(e) { failed = true }
  equal(failed, true, 'duplicate ids rejected')
  equal(isUnDef(S.config({ port: 1, uri: '/x', minia: { url: 'http://m', secret: 'short' } }).minia), true, 'weak minia secret disables handoff')
  equal(S.config({ port: 1, uri: '/x', security: { secret: 'short' } }).security.secret.length, 64, 'weak secret replaced')

  print('search-federated: ' + checks + ' checks passed')
} finally {
  io.rm(root)
}
