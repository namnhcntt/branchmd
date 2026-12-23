// Drives the built editor in headless Chrome with real pointer and key input.
// Run: node test/browser/interaction.mjs [screenshot.png]   (CHROME=/path/to/chrome to override)
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createServer } from 'node:http'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { extname, join, resolve } from 'node:path'

const root = resolve(import.meta.dirname, '../../editor')
const chromePath = process.env.CHROME ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.woff2': 'font/woff2' }
const server = createServer(async (request, response) => {
  const file = join(root, new URL(request.url, 'http://x').pathname)
  try {
    const body = await readFile(file.startsWith(root) ? file : root)
    response.writeHead(200, { 'content-type': TYPES[extname(file)] ?? 'application/octet-stream' })
    response.end(body)
  } catch {
    response.writeHead(404).end()
  }
})
await new Promise((ok) => server.listen(0, '127.0.0.1', ok))

const profile = await mkdtemp(join(tmpdir(), 'bmd-chrome-'))
const chrome = spawn(chromePath, ['--headless=new', '--remote-debugging-port=0', `--user-data-dir=${profile}`,
  '--no-first-run', '--window-size=1400,900', 'about:blank'], { stdio: 'ignore' })
const sleep = (ms) => new Promise((ok) => setTimeout(ok, ms))

let port
for (let i = 0; i < 100 && !port; i++) {
  await sleep(100)
  port = await readFile(join(profile, 'DevToolsActivePort'), 'utf8').then((t) => t.split('\n')[0], () => null)
}
const pages = await (await fetch(`http://127.0.0.1:${port}/json`)).json()
const socket = new WebSocket(pages.find((p) => p.type === 'page').webSocketDebuggerUrl)
await new Promise((ok) => socket.addEventListener('open', ok))
let serial = 0
const waiting = new Map()
const errors = []
socket.addEventListener('message', ({ data }) => {
  const message = JSON.parse(data)
  if (message.id) waiting.get(message.id)?.(message)
  if (message.method === 'Runtime.exceptionThrown') errors.push(message.params.exceptionDetails.exception?.description)
})
const send = (method, params = {}) => new Promise((ok, fail) => {
  const id = ++serial
  waiting.set(id, (m) => (m.error ? fail(new Error(`${method}: ${m.error.message}`)) : ok(m.result)))
  socket.send(JSON.stringify({ id, method, params }))
})
const run = async (expression) => {
  const { result, exceptionDetails } = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })
  if (exceptionDetails) throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text)
  return result.value
}

await send('Page.enable')
await send('Runtime.enable')
await send('Emulation.setDeviceMetricsOverride', { width: 1400, height: 900, deviceScaleFactor: 1, mobile: false })
// Stands in for Orca: holds the document and records what the editor writes.
await send('Page.addScriptToEvaluateOnNewDocument', { source: `
  localStorage.setItem('mode', 'split')
  window.__saved = []
  window.orca = {
    document: { session: async () => ({ value: sessionStorage.getItem('doc') ?? '', readOnly: false,
      change: (v) => { window.__text = v }, onReplace: (f) => { window.__replace = f } }) },
    files: { saveAs: async (file) => { window.__saved.push({ name: file.suggestedName, text: new TextDecoder().decode(file.data), size: file.data.byteLength }); return { status: 'saved' } } },
    shell: { openExternal: async () => {} }
  }` })

const url = `http://127.0.0.1:${server.address().port}/index.html`
async function open(document) {
  await send('Page.navigate', { url })
  await sleep(300)
  await run(`sessionStorage.setItem('doc', ${JSON.stringify(document)}); window.__text = undefined`)
  await send('Page.reload')
  for (let i = 0; i < 50; i++) {
    await sleep(100)
    if (await run(`document.querySelectorAll('.node').length > 0 && window.__replace !== undefined`)) break
  }
  await sleep(400)
}
const text = () => run('window.__text')
const settle = () => sleep(450)
const mouse = (type, x, y, extra = {}) => send('Input.dispatchMouseEvent', { type, x, y, button: 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount: 1, ...extra })
async function click(x, y, extra = {}) {
  await mouse('mouseMoved', x, y, { button: 'none', buttons: 0 })
  await mouse('mousePressed', x, y, extra)
  await mouse('mouseReleased', x, y, extra)
  await settle()
}
async function doubleClick(x, y) {
  await mouse('mousePressed', x, y)
  await mouse('mouseReleased', x, y)
  await mouse('mousePressed', x, y, { clickCount: 2 })
  await mouse('mouseReleased', x, y, { clickCount: 2 })
  await settle()
}
async function dragTo([x1, y1], [x2, y2], extra = {}) {
  await mouse('mouseMoved', x1, y1, { button: 'none', buttons: 0 })
  await mouse('mousePressed', x1, y1, extra)
  for (let i = 1; i <= 8; i++) await mouse('mouseMoved', x1 + ((x2 - x1) * i) / 8, y1 + ((y2 - y1) * i) / 8, extra)
  await mouse('mouseReleased', x2, y2, extra)
  await settle()
}
const KEYS = { Enter: 13, Escape: 27, Delete: 46, F2: 113 }
async function key(name, modifiers = 0, code = name, vk = KEYS[name]) {
  await send('Input.dispatchKeyEvent', { type: 'keyDown', key: name, code, modifiers, windowsVirtualKeyCode: vk, ...(name === 'Enter' ? { text: '\r' } : {}) })
  await send('Input.dispatchKeyEvent', { type: 'keyUp', key: name, code, modifiers, windowsVirtualKeyCode: vk })
  await settle()
}
async function type(value) {
  for (const ch of value) {
    await send('Input.dispatchKeyEvent', { type: 'keyDown', key: ch, text: ch })
    await send('Input.dispatchKeyEvent', { type: 'keyUp', key: ch })
    await sleep(50 + Math.random() * 60 + (/[,.!?]/.test(ch) ? 200 : 0))
  }
}
const box = async (expression) => {
  const found = await run(`(() => { const e = ${expression}; if (!e) return null; const r = e.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height } })()`)
  assert.ok(found, expression)
  return found
}
const NODE = (label) => `[...document.querySelectorAll('.node')].find((n) => n.querySelector('.content')?.textContent.trim() === ${JSON.stringify(label)})?.querySelector('.hit')`
const nodeAt = async (label) => { const b = await box(NODE(label)); return [b.x + b.w / 2, b.y + b.h / 2] }
const PANEL = (title) => `[...document.querySelectorAll('.panel')].find((p) => p.querySelector('text').textContent === ${JSON.stringify(title)})?.querySelector('rect')`
/** A spot in a panel that no node covers: its title strip. */
const panelAt = async (title) => { const b = await box(PANEL(title)); return [b.x + b.w - 14, b.y + 10] }
const emptySpot = async () => { const b = await box(`document.querySelector('.mindmap')`); return [b.x + b.w * 0.5, b.y + b.h - 70] }
const button = async (action) => { const b = await box(`document.querySelector('[data-action="${action}"]')`); await click(b.x + b.w / 2, b.y + b.h / 2) }
const count = (selector) => run(`document.querySelectorAll(${JSON.stringify(selector)}).length`)

const PLAIN = '# Product\n\n## Capture\n\n- Inbox\n- Web clipper\n\n## Organise\n\n- Tags\n- Search\n\n## Share\n\n- Export\n- Publish\n'
let failed = false
try {
  await open(PLAIN)
  assert.equal(await text(), undefined, 'opening a file writes nothing')

  // Escape straight after placing a node on a freshly opened file leaves nothing behind.
  await doubleClick(...await emptySpot())
  await key('Escape')
  assert.equal(await text(), PLAIN)

  // Drag the connector from one node to another.
  await click(...await nodeAt('Inbox'))
  let handle = await box(`document.querySelector('.handle')`)
  await dragTo([handle.x + handle.w / 2, handle.y + handle.h / 2], await nodeAt('Tags'))
  assert.match(await text(), /- Inbox <!-- id:n1 -->/)
  assert.match(await text(), /"from":"n1","to":"n2"/)
  assert.equal(await count('.relation-line'), 1)
  // One undo takes back the link and both ids.
  await key('z', 4, 'KeyZ', 90)
  assert.equal(await text(), PLAIN)
  await key('z', 12, 'KeyZ', 90)
  assert.equal(await count('.relation-line'), 1)

  // Label it: click the curve, then F2.
  const mid = await run(`(() => { const p = document.querySelector('.relation-line'); const at = p.getPointAtLength(p.getTotalLength() / 2).matrixTransform(p.getScreenCTM()); return [at.x, at.y] })()`)
  await click(...mid)
  assert.equal(await count('.relation.selected'), 1)
  await key('F2')
  await type('files into')
  await key('Enter')
  assert.match(await text(), /"label":"files into"/)
  assert.equal(await count('.pill'), 1)

  // Double-click the canvas for a standalone node, then drag it.
  await doubleClick(...await emptySpot())
  await type('Ideas')
  await key('Enter')
  assert.match(await text(), /- Ideas <!-- floating:-?\d+,-?\d+ -->/)
  const before = /floating:(-?\d+),(-?\d+)/.exec(await text())
  const at = await nodeAt('Ideas')
  await dragTo(at, [at[0] + 120, at[1] - 30])
  const after = /floating:(-?\d+),(-?\d+)/.exec(await text())
  assert.ok(Number(after[1]) > Number(before[1]) && Number(after[2]) < Number(before[2]), `moved ${before[0]} -> ${after[0]}`)
  await click(...await nodeAt('Ideas'))
  await key('Enter', 2)
  await type('Later')
  await key('Enter')
  assert.match(await text(), /  - Later/)

  // Shift+click two nodes and group them.
  await click(...await nodeAt('Tags'))
  await click(...await nodeAt('Search'), { modifiers: 8 })
  assert.equal(await count('.node.marked'), 2)
  await button('group')
  assert.match(await text(), /"group":"g1"/)
  assert.equal(await count('.panel'), 1)
  await key('F2')
  await type('Find')
  await key('Enter')
  assert.equal(await run(`document.querySelector('.panel text').textContent`), 'Find')

  // A second panel around a whole branch, from the node menu.
  await mouse('mouseMoved', ...await nodeAt('Share'), { button: 'none', buttons: 0 })
  await click(...await nodeAt('Share'), { button: 'right', buttons: 2 })
  const branch = await box(`document.querySelector('[data-command="group-branch"]')`)
  await click(branch.x + branch.w / 2, branch.y + branch.h / 2)
  assert.equal(await count('.panel'), 2)

  // Panel to panel by dragging, node to panel through Link mode.
  await click(...await panelAt('Find'))
  handle = await box(`document.querySelector('.handle')`)
  await dragTo([handle.x + handle.w / 2, handle.y + handle.h / 2], await panelAt('Group'))
  assert.match(await text(), /"from":"g1","to":"g2"/)
  await click(...await nodeAt('Web clipper'))
  await button('link')
  await click(...await panelAt('Find'))
  assert.match(await text(), /"from":"n\d","to":"g1"/)
  assert.equal(await count('.relation-line'), 3)

  // Delete on a selected panel ungroups: the nodes and the text stay.
  const bodyBefore = (await text()).split('<!-- branchmd:floating -->')[0]
  await click(...await panelAt('Find'))
  await key('Delete')
  assert.equal(await count('.panel'), 1)
  assert.equal(await count('.relation-line'), 1)
  assert.ok(await run(`!!(${NODE('Tags')}) && !!(${NODE('Search')})`))
  assert.match(await text(), /^- Tags\b/m)
  assert.equal((await text()).split('<!-- branchmd:floating -->')[0].replace(/ <!-- id:n\d -->/g, ''), bodyBefore.replace(/ <!-- id:n\d -->/g, ''))
  await key('z', 4, 'KeyZ', 90)
  assert.equal(await count('.panel'), 2)

  // Folding a branch keeps its relationship, drawn to what is still visible.
  await click(...await nodeAt('Capture'))
  await key('/', 4, 'Slash', 191)
  assert.equal(await count('.relation-line'), 3)
  await key('/', 4, 'Slash', 191)

  // Menus, shortcuts and the rest; each change is undone so the export below sees the same map.
  const menuItem = async (command) => { const b = await box(`document.querySelector('[data-command="${command}"]')`); await click(b.x + b.w / 2, b.y + b.h / 2) }
  const rightClick = (x, y) => click(x, y, { button: 'right', buttons: 2 })
  const undoKey = () => key('z', 4, 'KeyZ', 90)
  const curveAt = () => run(`(() => { const p = document.querySelector('.relation-line'); const at = p.getPointAtLength(p.getTotalLength() * 0.2).matrixTransform(p.getScreenCTM()); return [at.x, at.y] })()`)
  const baseline = await text()

  await rightClick(...await curveAt())
  await menuItem('dir:both')
  await rightClick(...await curveAt())
  await menuItem('style:dashed')
  assert.match(await text(), /"dir":"both","dashed":true/)
  await undoKey()
  await undoKey()
  assert.equal(await text(), baseline)

  await rightClick(...await panelAt('Find'))
  await menuItem('tint:#1e90ff')
  assert.match(await text(), /"color":"#1e90ff"/)
  await undoKey()

  // Click one node, then add it to a panel and take it out again from the panel's menu.
  await click(...await nodeAt('Publish'))
  await rightClick(...await panelAt('Find'))
  await menuItem('group-add')
  assert.match(await text(), /"title":"Find","members":\["n\d","n\d","n\d"\]/)
  await click(...await nodeAt('Publish'))
  await rightClick(...await panelAt('Find'))
  await menuItem('group-remove')
  assert.match(await text(), /"title":"Find","members":\["n\d","n\d"\]/)
  assert.doesNotMatch(await text(), /Publish <!--/)
  await undoKey()
  await undoKey()
  assert.equal(await text(), baseline)

  // Ctrl/Cmd+L from a node.
  await click(...await nodeAt('Export'))
  await key('l', 4, 'KeyL', 76)
  await click(...await nodeAt('Publish'))
  assert.equal((await text()).match(/"link":/g).length, 4)
  await undoKey()

  // Marquee around two nodes, then Escape.
  const a = await box(NODE('Tags'))
  const b = await box(NODE('Search'))
  await dragTo([Math.min(a.x, b.x) - 8, a.y - 6], [Math.max(a.x + a.w, b.x + b.w) - 2, b.y + b.h - 2], { modifiers: 8 })
  assert.ok(await count('.node.marked') >= 2, 'marquee')
  // Delete removes what the marquee picked, all in one step.
  await key('Delete')
  assert.doesNotMatch(await text(), /^- (Tags|Search)\b/m)
  assert.match(await text(), /^- Export$/m)
  await undoKey()
  assert.equal(await text(), baseline)
  await dragTo([Math.min(a.x, b.x) - 8, a.y - 6], [Math.max(a.x + a.w, b.x + b.w) - 2, b.y + b.h - 2], { modifiers: 8 })
  await key('Escape')
  assert.equal(await count('.node.marked'), 0)

  // Standalone node from the canvas menu.
  await rightClick(...await emptySpot())
  await menuItem('floating-here')
  await key('Escape')
  assert.equal(await count('.node.floating'), await run(`(window.__text.match(/floating:-?\\d+/g) ?? []).length`))
  await undoKey()

  // A write from outside (an agent) redraws the diagram.
  await run(`window.__replace(window.__text.replace('"label":"files into"', '"label":"agent label"'))`)
  await settle()
  assert.ok(await run(`[...document.querySelectorAll('.pill-text')].some((t) => t.textContent === 'agent label')`))
  await run(`window.__replace(${JSON.stringify(baseline)})`)
  await settle()

  // Exports carry panels, curves, labels and standalone nodes.
  for (const kind of ['svg', 'html', 'png']) await run(`document.querySelector('[data-action="export-${kind}"]').click()`)
  await sleep(1500)
  const saved = await run('window.__saved')
  assert.equal(saved.length, 3)
  const [svg, html] = saved
  for (const wanted of ['class="panel"', 'relation-line', 'files into', 'Ideas', 'Later']) assert.ok(svg.text.includes(wanted), `svg ${wanted}`)
  assert.ok(!svg.text.includes('class="handle"') && !svg.text.includes('relation-hit"'))
  assert.ok(saved[2].size > 10000, 'png')
  const exported = join(profile, 'export.html')
  await writeFile(exported, html.text)
  await send('Page.navigate', { url: `file://${exported}` })
  await sleep(1200)
  assert.equal(await count('.panel'), 2)
  assert.equal(await count('.relation-line'), 3)
  assert.equal(await count('.node.floating'), 1)

  assert.deepEqual(errors, [])
  console.log('interaction: all checks passed')

  if (process.argv[2]) {
    await open(await readFile(resolve(import.meta.dirname, '../../examples/diagram.mm.md'), 'utf8'))
    const { data } = await send('Page.captureScreenshot', { format: 'png' })
    await writeFile(process.argv[2], Buffer.from(data, 'base64'))
  }
} catch (error) {
  failed = true
  console.error(error.message, errors)
  const { data } = await send('Page.captureScreenshot', { format: 'png' })
  await writeFile(join(tmpdir(), 'bmd-interaction-failure.png'), Buffer.from(data, 'base64'))
  console.error(await text())
}
socket.close()
chrome.kill()
server.close()
await sleep(500)
await rm(profile, { recursive: true, force: true, maxRetries: 5 })
process.exit(failed ? 1 : 0)
