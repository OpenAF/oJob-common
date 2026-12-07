// Run from the repository root with Node 22+, OpenAF (ojob), and Chrome.
// Set CHROME_BIN to override the Chrome binary.
const assert = require('node:assert/strict')
const { spawn } = require('node:child_process')
const fs = require('node:fs/promises')
const http = require('node:http')
const os = require('node:os')
const path = require('node:path')
const { setTimeout: delay } = require('node:timers/promises')

const listen = server => new Promise(resolve => server.listen(0, '127.0.0.1', resolve))

async function until(check, description) {
  const end = Date.now() + 15000
  while (Date.now() < end) {
    if (await check()) return
    await delay(65)
  }
  throw new Error('Timed out waiting for ' + description)
}

async function browser(chromePort) {
  const targets = await (await fetch('http://127.0.0.1:' + chromePort + '/json/list')).json()
  const socket = new WebSocket(targets.find(target => target.type === 'page').webSocketDebuggerUrl)
  await new Promise((resolve, reject) => {
    socket.addEventListener('open', resolve, { once: true })
    socket.addEventListener('error', reject, { once: true })
  })
  let sequence = 0
  const awaiting = new Map(), responses = new Map()
  socket.addEventListener('message', event => {
    const message = JSON.parse(event.data)
    if (message.method === 'Network.responseReceived') responses.set(message.params.response.url, message.params.response.status)
    const pending = awaiting.get(message.id)
    if (!pending) return
    awaiting.delete(message.id)
    if (message.error) pending.reject(new Error(message.error.message))
    else pending.resolve(message.result)
  })
  const send = (method, params = {}) => new Promise((resolve, reject) => {
    const id = ++sequence
    awaiting.set(id, { resolve, reject })
    socket.send(JSON.stringify({ id, method, params }))
  })
  const evaluate = async expression => {
    const result = await send('Runtime.evaluate', { expression, returnByValue: true })
    if (result.exceptionDetails && !result.exceptionDetails.exception) return undefined
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception.description)
    return result.result.value
  }
  return { send, evaluate, responses, close: () => socket.close() }
}

async function verify(page, origin) {
  const { send, evaluate, responses } = page
  const wait = expression => until(() => evaluate(expression), expression)
  const click = selector => evaluate('document.querySelector(' + JSON.stringify(selector) + ').click()')
  const navigate = async route => {
    await send('Page.navigate', { url: origin + route })
    await wait('location.pathname === ' + JSON.stringify(route.split('?')[0]) + ' && document.readyState === "complete"')
  }
  const submit = async query => {
    const before = await evaluate('history.state?.ojs || ""')
    await evaluate('(() => { const form = document.querySelector(".ojs-form"); form.q.value = ' +
      JSON.stringify(query) + '; form.requestSubmit() })()')
    await wait('history.state?.ojs && history.state.ojs !== ' + JSON.stringify(before))
    return evaluate('history.state.ojs')
  }
  const theme = value => send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value }] })

  await send('Page.enable')
  await send('Network.enable')
  await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 600, mobile: true, deviceScaleFactor: 1 })
  await theme('light')
  await navigate('/hub/search?q=prefill')
  const first = await submit('report')
  await wait('document.querySelector("#ojs-source-0-results").children.length === 5')
  assert.equal(await evaluate('location.search'), '')
  assert.equal(await evaluate('document.documentElement.scrollWidth'), 390)
  const handoff = await evaluate('document.querySelector(".ojs-src-head a").getAttribute("href")')
  assert.equal(handoff, origin + '/hub/files/?q=report&recursive=0&wildcards=0')
  await wait('document.querySelector(".ojs-src:last-child .ojs-note").textContent.includes("Partial results")')
  assert.equal(await evaluate('document.querySelector(".ojs-src:last-child .ojs-note").textContent.includes("Still loading")'), false)
  await click('.ojs-src:last-child .ojs-retry')
  await wait('document.querySelector(".ojs-src:last-child .ojs-note").textContent === "1 match"')

  await theme('dark')
  await wait('getComputedStyle(document.body).backgroundColor === "rgb(13, 17, 23)"')
  await click('.ojs-tabs button:nth-child(2)')
  await wait('document.querySelector("#ojs-source-0-results").children.length === 16')
  const scroll = await evaluate('window.scrollTo(0, 320); window.scrollY')
  assert(scroll > 0)
  await click('#ojs-source-0-results li:nth-child(8) a')
  await wait('location.pathname.endsWith(".md") && document.readyState === "complete"')
  await evaluate('history.back()')
  const restored = 'location.pathname === "/hub/search" && history.state?.ojs === ' + JSON.stringify(first) +
    ' && document.querySelector(".ojs-tabs button:nth-child(2)")?.getAttribute("aria-pressed") === "true"' +
    ' && Math.abs(scrollY - ' + scroll + ') <= 2'
  await wait(restored)
  await send('Page.reload', { ignoreCache: true })
  await wait(restored)
  const second = await submit('notes')
  await wait('document.querySelector("#ojs-source-0-results a")?.textContent === "notes.md"')
  await evaluate('history.back()')
  await wait('history.state?.ojs === ' + JSON.stringify(first) + ' && document.querySelector(".ojs-form input").value === "report"')
  await evaluate('history.forward()')
  await wait('history.state?.ojs === ' + JSON.stringify(second) + ' && document.querySelector(".ojs-form input").value === "notes"')

  await navigate(new URL(handoff).pathname + new URL(handoff).search)
  await wait('document.querySelector(".browse-global-search a")?.textContent === "Search all sources"')
  assert.equal(await evaluate('getComputedStyle(document.body).backgroundColor'), 'rgb(13, 17, 23)')
  assert.equal(responses.get(origin + '/hub/css/github-markdown.css'), 200)
  await click('.browse-global-search a')
  await wait('location.pathname === "/hub/search" && document.readyState === "complete" && document.querySelector(".ojs-form")')
  await theme('light')
  await wait('getComputedStyle(document.body).backgroundColor === "rgb(255, 255, 255)"')
  await evaluate('document.querySelector(".ojs-form").elements._st.value = "expired"')
  await submit('report')
  await wait('document.querySelector("#ojs-source-0-results").children.length === 5')
  assert.equal(responses.get(origin + '/hub/search/@@/token'), 200)

  await send('Page.addScriptToEvaluateOnNewDocument', {
    source: 'Object.defineProperty(window, "sessionStorage", { get() { throw new Error("storage disabled") } })'
  })
  await navigate('/hub/search?storage=blocked')
  await submit('notes')
  await wait('document.querySelector("#ojs-source-0-results a")?.textContent === "notes.md"')
}

async function main() {
  const fixture = await fs.mkdtemp(path.join(os.tmpdir(), 'ojob-search-ui-'))
  let ojob, chrome, proxy, page
  try {
    const portProbe = http.createServer()
    await listen(portProbe)
    const backend = portProbe.address().port
    await new Promise(resolve => portProbe.close(resolve))
    const files = path.join(fixture, 'files'), docs = path.join(fixture, 'docs')
    await fs.mkdir(files)
    await fs.mkdir(docs)
    for (let i = 1; i <= 16; i++) {
      await fs.writeFile(path.join(files, 'report-' + String(i).padStart(2, '0') + '.md'), '# Report\n')
    }
    await fs.writeFile(path.join(files, 'notes.md'), '# Notes\n')
    const config = {
      include: ['oJobSearch.yaml'], ojob: { daemon: true },
      jobs: [{ name: 'Register refreshing source', exec: `
        var cfg = global.__GBSEARCH["${backend}/search"]
        cfg.pollMs = 100
        cfg.pollMax = 1
        var calls = 0
        global.__GBHTTPD["${backend}/refresh"] = { query: { enabled: true }, _fns: { search: () => {
          var refreshing = ++calls <= 2
          return {
            fields: ["Filename"], list: [{ values: { Filename: "cached-result.md" } }],
            searchInfo: { complete: true, refreshing: refreshing, message: refreshing ? "Still loading" : void 0 }
          }
        } } }
      ` }],
      todo: [
        { '(httpdStart)': backend, '((host))': '127.0.0.1', '((mapLibs))': true, '((uriPrefix))': '/hub' },
        { '(httpdBrowse)': backend, '((uri))': '/files', '((path))': files,
          '((options))': { searchUri: '/search', query: { enabled: true } } },
        { '(httpdBrowse)': backend, '((uri))': '/docs', '((path))': docs, '((options))': { query: { enabled: true } } },
        { '(httpdSearch)': backend, '((uri))': '/search', '((security))': { singleUse: true }, '((sources))': [
          { id: 'files', name: 'Files', uri: '/files', params: { recursive: '0', wildcards: '0' } },
          { id: 'docs', name: 'Docs', uri: '/docs' },
          { id: 'refresh', name: 'Refreshing', uri: '/refresh' }
        ] },
        'Register refreshing source'
      ]
    }
    const job = path.join(fixture, 'search.yaml')
    await fs.writeFile(job, JSON.stringify(config))
    ojob = spawn('ojob', ['-e', job], { detached: true, env: { ...process.env, OAF_FLAGS: '{"MD_DARKMODE":"auto"}' } })
    let openAFOutput = ''
    let openAFError
    ojob.on('error', error => { openAFError = error })
    for (const stream of [ojob.stdout, ojob.stderr]) stream.on('data', data => { openAFOutput += data })
    await until(async () => {
      if (openAFError) throw openAFError
      if (ojob.exitCode !== null) throw new Error(openAFOutput)
      try { return (await fetch('http://127.0.0.1:' + backend + '/search')).ok } catch (error) { return false }
    }, 'OpenAF startup')

    proxy = http.createServer((request, response) => {
      if (!request.url.startsWith('/hub/')) {
        response.writeHead(404).end()
        return
      }
      const upstream = http.request({
        host: '127.0.0.1', port: backend, method: request.method, path: request.url.slice(4), headers: request.headers
      }, reply => {
        response.writeHead(reply.statusCode, reply.headers)
        reply.pipe(response)
      })
      upstream.on('error', () => response.destroy())
      request.pipe(upstream)
    })
    await listen(proxy)
    const chromeData = path.join(fixture, 'chrome')
    const binary = process.env.CHROME_BIN || (process.platform === 'darwin'
      ? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' : 'chromium')
    let chromePort
    chrome = spawn(binary, ['--headless=new', '--no-first-run', '--disable-background-networking',
      '--no-proxy-server', '--remote-debugging-port=0', '--user-data-dir=' + chromeData, 'about:blank'], { stdio: 'ignore' })
    let chromeError
    chrome.on('error', error => { chromeError = error })
    await until(async () => {
      if (chromeError) throw chromeError
      try {
        chromePort = (await fs.readFile(path.join(chromeData, 'DevToolsActivePort'), 'utf8')).split('\n')[0]
        return chromePort
      } catch (error) { return false }
    }, 'Chrome startup')
    page = await browser(chromePort)
    await verify(page, 'http://127.0.0.1:' + proxy.address().port)
    console.log('PASS Search history, Browse navigation, prefix assets, and light/dark mode')
  } finally {
    if (page) page.close()
    if (proxy) {
      proxy.closeAllConnections()
      proxy.close()
    }
    for (const child of [chrome, ojob]) if (child?.pid && child.exitCode === null && child.signalCode === null) {
      await new Promise(resolve => {
        child.once('close', resolve)
        if (child === ojob) {
          try { process.kill(-child.pid, 'SIGTERM') } catch (error) { resolve() }
        } else if (!child.kill('SIGTERM')) resolve()
      })
    }
    await fs.rm(fixture, { recursive: true, force: true })
  }
}

main().catch(error => {
  console.error(error)
  process.exitCode = 1
})
