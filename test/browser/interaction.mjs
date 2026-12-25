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
  if (sessionStorage.getItem('fresh')) {
    // Runs after the page before has saved its view: the next file starts with nothing remembered.
    sessionStorage.removeItem('fresh')
    localStorage.clear()
  }
  localStorage.setItem('mode', 'split')
  window.__saved = []
  window.orca = {
    document: { session: async () => ({ value: sessionStorage.getItem('doc') ?? '', readOnly: false,
      change: (v) => { window.__text = v }, onReplace: (f) => { window.__replace = f } }) },
    files: { saveAs: async (file) => { window.__saved.push({ name: file.suggestedName, text: new TextDecoder().decode(file.data), size: file.data.byteLength }); return { status: 'saved' } } },
    shell: { openExternal: async () => {} }
  }` })

const url = `http://127.0.0.1:${server.address().port}/index.html`
async function open(document, { keep = false } = {}) {
  await send('Page.navigate', { url })
  await sleep(300)
  await run(`sessionStorage.setItem('doc', ${JSON.stringify(document)}); window.__text = undefined; ${keep ? '' : `sessionStorage.setItem('fresh', '1')`}`)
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
  assert.equal(await count('.relation.selected .relation-line'), 1)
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

  // ---- Toolbar over the selection ----------------------------------------------
  await open(baseline)
  const barButton = async (command) => { await run(`document.querySelector('#bar [data-command="${command}"]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' })`); const b = await box(`document.querySelector('#bar [data-command="${command}"]')`); await click(b.x + b.w / 2, b.y + b.h / 2) }
  const barCommands = () => run(`document.querySelector('#bar').hidden ? [] : [...document.querySelectorAll('#bar [data-command]')].map((b) => b.dataset.command)`)
  const has = async (...wanted) => { const got = await barCommands(); for (const w of wanted) assert.ok(got.includes(w), `toolbar has ${w}: ${got}`) }
  const hidden = (selector) => run(`document.querySelector(${JSON.stringify(selector)}).hidden`)
  assert.deepEqual(await barCommands(), [], 'nothing selected, no toolbar')

  // A relationship: halo, endpoint dots, and every control writes the Markdown.
  const linkAt = () => run(`(() => { const p = document.querySelector('.relation-line'); const at = p.getPointAtLength(p.getTotalLength() * 0.2).matrixTransform(p.getScreenCTM()); return [at.x, at.y] })()`)
  await click(...await linkAt())
  assert.equal(await count('.relation.selected .relation-anchor'), 2)
  assert.equal(await run(`getComputedStyle(document.querySelector('.relation.selected .relation-halo')).opacity`), '0.3')
  await has('rename-item', 'dir:forward', 'dir:both', 'dir:none', 'style:solid', 'style:dashed', 'tint:#1e90ff', 'tint:', 'delete-item')
  const bar = await box(`document.querySelector('#bar')`)
  const canvas = await box(`document.querySelector('.mindmap')`)
  assert.ok(bar.y < canvas.y + 20 && Math.abs(bar.x + bar.w / 2 - canvas.x - canvas.w / 2) < 2 && bar.h < 48, `top centre, one row ${JSON.stringify(bar)}`)
  await barButton('dir:both')
  await barButton('style:dashed')
  await barButton('tint:#1e90ff')
  assert.match(await text(), /"dir":"both","dashed":true,"color":"#1e90ff"/)
  assert.equal(await count('.relation.selected.dashed .relation-arrow'), 2)
  await barButton('rename-item')
  assert.equal(await hidden('#rename'), false, 'Label keeps the rename box open')
  await type('via bar')
  await key('Enter')
  assert.match(await text(), /"label":"via bar"/)
  for (let i = 0; i < 4; i++) await key('z', 4, 'KeyZ', 90)
  assert.equal(await text(), baseline)

  // Keys work straight after a click: Space edits, Backspace deletes.
  await click(...await linkAt())
  await key(' ', 0, 'Space', 32)
  assert.equal(await hidden('#rename'), false)
  await key('Escape')
  await key('Backspace', 0, 'Backspace', 8)
  assert.equal(await count('.relation-line'), 2)
  await key('z', 4, 'KeyZ', 90)
  await click(...await linkAt())
  await barButton('delete-item')
  assert.equal(await count('.relation-line'), 2)
  await key('z', 4, 'KeyZ', 90)
  assert.equal(await text(), baseline)

  // Without a label a selected relationship still shows where it is, and an export leaves the marks out.
  const unlabelled = await run(`(() => { const p = [...document.querySelectorAll('.relation-line')].at(-1); const at = p.getPointAtLength(p.getTotalLength() * 0.3).matrixTransform(p.getScreenCTM()); return [at.x, at.y] })()`)
  await click(...unlabelled)
  assert.equal(await count('.pill.empty'), 1)
  await run(`window.__saved.length = 0; document.querySelector('[data-action="export-svg"]').click()`)
  await sleep(500)
  const [plain] = await run('window.__saved')
  for (const gone of ['class="relation-halo"', 'class="relation-anchor"', 'class="pill empty"', 'class="handle', 'class="fold-hit"', 'relation selected', ' hover']) assert.ok(!plain.text.includes(gone), `export without ${gone}`)

  // A panel.
  await click(...await panelAt('Find'))
  await has('rename-item', 'tint:#1e90ff', 'link', 'delete-item')
  await barButton('tint:#1e90ff')
  assert.match(await text(), /"title":"Find".*"color":"#1e90ff"/)
  await barButton('delete-item')
  assert.equal(await count('.panel'), 1)
  assert.ok(await run(`!!(${NODE('Tags')})`))
  await key('z', 4, 'KeyZ', 90)
  await key('z', 4, 'KeyZ', 90)
  assert.equal(await text(), baseline)

  // A node.
  await click(...await nodeAt('Publish'))
  await has('child', 'sibling', 'edit', 'note', 'callout', 'link', 'color:#1e90ff', 'markers', 'group-branch', 'delete')
  await barButton('color:#1e90ff')
  assert.match(await text(), /Publish <!--.*#1e90ff/)
  await key('z', 4, 'KeyZ', 90)
  await barButton('child')
  await type('Beta')
  await key('Enter')
  assert.match(await text(), /  - Beta/)
  await key('z', 4, 'KeyZ', 90)
  await key('z', 4, 'KeyZ', 90)
  await click(...await nodeAt('Publish'))
  await barButton('markers')
  const flag = await box(`document.querySelector('#menu [data-command^="flag:"]')`)
  await click(flag.x + flag.w / 2, flag.y + flag.h / 2)
  assert.notEqual(await text(), baseline)
  await key('z', 4, 'KeyZ', 90)
  await click(...await nodeAt('Publish'))
  await barButton('group-branch')
  assert.equal(await count('.panel'), 3)
  await key('z', 4, 'KeyZ', 90)
  await click(...await nodeAt('Publish'))
  await barButton('delete')
  assert.doesNotMatch(await text(), /^- Publish/m)
  await key('z', 4, 'KeyZ', 90)
  assert.equal(await text(), baseline)
  await click(...await emptySpot())
  assert.deepEqual(await barCommands(), [], 'a click on empty canvas lets go')

  // One node picked by the marquee: the toolbar acts on it.
  const one = await box(NODE('Publish'))
  await dragTo([one.x + one.w + 30, one.y + one.h + 8], [one.x + one.w - 4, one.y + 4], { modifiers: 8 })
  assert.equal(await count('.node.marked'), 1)
  await barButton('child')
  await type('Under')
  await key('Enter')
  assert.match(await text(), /- Publish\n  - Under/)
  await key('z', 4, 'KeyZ', 90)
  await key('z', 4, 'KeyZ', 90)
  assert.equal(await text(), baseline)
  // Picked then unpicked: Delete removes the node the toolbar describes.
  await click(...await nodeAt('Export'))
  await click(...await nodeAt('Publish'), { modifiers: 8 })
  await click(...await nodeAt('Export'), { modifiers: 8 })
  await barButton('delete')
  assert.doesNotMatch(await text(), /^- Publish/m)
  assert.match(await text(), /^- Export/m)
  await key('z', 4, 'KeyZ', 90)

  // Main branches under a synthetic centre have siblings.
  await open('## Alpha\n\n- a\n\n## Beta\n\n- b\n')
  await click(...await nodeAt('Alpha'))
  await has('sibling')
  await open(baseline)
  await click(...await nodeAt('Product'))
  assert.ok(!(await barCommands()).includes('sibling'))

  // ---- Zoom and pan ----------------------------------------------------------------
  const view = async () => { const m = /translate\(([^,]+),([^)]+)\) scale\(([^)]+)\)/.exec(await run(`document.querySelector('.mindmap > g').getAttribute('transform')`)); return { x: +m[1], y: +m[2], k: +m[3] } }
  const under = (v, [px, py], at) => [(px - at.x - v.x) / v.k, (py - at.y - v.y) / v.k]
  const near = (a, b, what, slack = 0.01) => assert.ok(Math.hypot(a[0] - b[0], a[1] - b[1]) < slack, `${what}: ${a} vs ${b}`)
  const wheel = (x, y, deltaY, modifiers = 2) => send('Input.dispatchMouseEvent', { type: 'mouseWheel', x, y, deltaX: 0, deltaY, modifiers })
  const svgBox = await box(`document.querySelector('.mindmap')`)
  const spot = [Math.round(svgBox.x + svgBox.w * 0.3), Math.round(svgBox.y + svgBox.h * 0.4)]
  await run(`window.__nodes = [...document.querySelectorAll('.node, .node foreignObject, .relation-line, .panel')]`)
  const sameDom = () => run(`[...document.querySelectorAll('.node, .node foreignObject, .relation-line, .panel')].every((n, i) => n === window.__nodes[i])`)
  let was = await view()
  for (let i = 0; i < 10; i++) await wheel(...spot, -4)
  await sleep(100)
  let now = await view()
  assert.ok(Math.abs(now.k / was.k - Math.exp(0.4)) < 0.001, `pinch is tracked exactly ${now.k / was.k}`)
  near(under(now, spot, svgBox), under(was, spot, svgBox), 'pinch keeps the point under the cursor')
  assert.ok(await sameDom(), 'zoom rebuilds nothing')
  was = now
  await wheel(...spot, -100)
  await settle()
  now = await view()
  assert.ok(Math.abs(now.k / was.k - 1.2) < 0.001, `one notch is one gentle step ${now.k / was.k}`)
  near(under(now, spot, svgBox), under(was, spot, svgBox), 'a notch keeps the point under the cursor')
  for (let i = 0; i < 20; i++) await wheel(...spot, -49)
  await sleep(100)
  assert.equal((await view()).k, 3.5)
  for (let i = 0; i < 20; i++) await wheel(...spot, 49)
  await sleep(100)
  assert.equal((await view()).k, 0.15)
  was = await view()
  await wheel(...spot, 40, 0)
  await sleep(100)
  assert.equal((await view()).y, was.y - 40, 'a plain wheel pans')
  assert.ok(await sameDom(), 'pan rebuilds nothing')

  // ---- Touch ---------------------------------------------------------------------
  await send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 })
  await open(baseline)
  const fingers = (type, ...points) => send('Input.dispatchTouchEvent', { type, touchPoints: points.map(([x, y, id = 0]) => ({ x, y, id })) })
  const lift = async () => { await fingers('touchEnd'); await sleep(60) }
  const tap = async (x, y) => { await fingers('touchStart', [x, y]); await lift(); await sleep(450) }
  const slide = async ([x1, y1], [x2, y2]) => {
    await fingers('touchStart', [x1, y1])
    for (let i = 1; i <= 8; i++) await fingers('touchMove', [x1 + ((x2 - x1) * i) / 8, y1 + ((y2 - y1) * i) / 8])
    await lift()
    await settle()
  }
  assert.equal(await run(`getComputedStyle(document.querySelector('.mindmap')).touchAction`), 'none')
  assert.equal(await run(`getComputedStyle(document.querySelector('.fold-hit')).pointerEvents`), 'all', 'larger targets for fingers')
  const touchBox = await box(`document.querySelector('.mindmap')`)
  const bare = await emptySpot()

  // One finger pans.
  was = await view()
  await slide(bare, [bare[0] + 60, bare[1] - 25])
  now = await view()
  near([now.x - was.x, now.y - was.y], [60, -25], 'one-finger pan', 1)
  assert.equal(now.k, was.k)
  await slide([bare[0] + 60, bare[1] - 25], bare)

  // Two fingers zoom about their midpoint and carry the map; lifting one does not jump.
  const y = bare[1]
  const x = bare[0]
  was = await view()
  await fingers('touchStart', [x - 50, y, 0])
  await fingers('touchStart', [x - 50, y, 0], [x + 50, y, 1])
  await sleep(60)
  near([(await view()).x, (await view()).k], [was.x, was.k], 'a second finger alone moves nothing')
  for (let i = 1; i <= 5; i++) await fingers('touchMove', [x - 50 - i * 10 + i * 4, y - i * 6, 0], [x + 50 + i * 10 + i * 4, y - i * 6, 1])
  await sleep(100)
  now = await view()
  assert.ok(Math.abs(now.k / was.k - 2) < 0.02, `pinch doubles ${now.k / was.k}`)
  near(under(now, [x + 20, y - 30], touchBox), under(was, [x, y], touchBox), 'pinch midpoint', 0.5)
  was = now
  // Lift the second finger only: DevTools releases the points an end event lists.
  await fingers('touchEnd', [x + 120, y - 30, 1])
  await fingers('touchMove', [x - 80, y - 30, 0])
  await sleep(100)
  near([(await view()).x, (await view()).y], [was.x, was.y], 'no jump when a finger lifts', 0.5)
  await fingers('touchMove', [x - 40, y - 30, 0])
  await sleep(100)
  near([(await view()).x - was.x, (await view()).y - was.y], [40, 0], 'the other finger pans on', 1)
  await lift()
  assert.equal(await text(), undefined, 'gestures write nothing')
  await button('fit')
  await settle()

  // Tap selects, double tap edits, on nodes, relationships and empty canvas.
  await tap(...await nodeAt('Publish'))
  assert.equal(await count('.node.selected'), 1)
  await has('child', 'delete')
  assert.equal(await run(`document.querySelector('.handle').getAttribute('visibility')`), 'visible', 'a tap shows the connector')
  await tap(...await linkAt())
  assert.equal(await count('.relation.selected .relation-line'), 1)
  await has('rename-item')
  await tap(...await emptySpot())
  assert.deepEqual(await barCommands(), [])
  let at_ = await nodeAt('Publish')
  await fingers('touchStart', at_); await lift(); await fingers('touchStart', at_); await lift(); await settle()
  assert.equal(await hidden('#rename'), false, 'double tap edits, and the box stays')
  await key('Escape')
  at_ = await emptySpot()
  await fingers('touchStart', at_); await lift(); await fingers('touchStart', at_); await lift(); await settle()
  assert.equal((await text()).match(/floating:-?\d+/g).length, 2, 'double tap on empty canvas adds one standalone node')
  await key('Escape')
  assert.equal(await text(), baseline)

  // Long press opens the menu; a drag cancels it.
  await fingers('touchStart', await nodeAt('Publish'))
  await sleep(700)
  assert.equal(await hidden('#menu'), false, 'long press')
  await lift()
  await sleep(300)
  assert.equal(await hidden('#menu'), false, 'the menu stays after lifting')
  await key('Escape')
  await fingers('touchStart', bare)
  await fingers('touchMove', [bare[0] + 30, bare[1]])
  await sleep(700)
  assert.equal(await hidden('#menu'), true)
  await lift()
  await button('fit')
  await settle()

  // Drag a node onto another, and drag the connector.
  await tap(...await nodeAt('Export'))
  const dot = await box(`document.querySelector('.handle')`)
  await slide([dot.x + dot.w / 2, dot.y + dot.h / 2], await nodeAt('Publish'))
  assert.equal((await text()).match(/"link":/g).length, 4, 'connect by touch')
  await key('z', 4, 'KeyZ', 90)
  await slide(await nodeAt('Publish'), await nodeAt('Tags'))
  assert.notEqual(await text(), baseline, 'move by touch')
  await key('z', 4, 'KeyZ', 90)
  assert.equal(await text(), baseline)
  const dotCount = await count('.node')
  const fold = await box(`(${NODE('Share')}).closest('.node').querySelector('.fold-hit')`)
  await tap(fold.x + fold.w / 2, fold.y + fold.h / 2)
  assert.ok(await count('.node') < dotCount, 'fold by touch')
  // Zoomed out, the large touch targets do not take taps meant for a node.
  await open(baseline)
  for (let i = 0; i < 4; i++) await button('zoom-out')
  await settle()
  assert.ok((await view()).k < 0.55)
  for (const label of ['Publish', 'Export', 'Share', 'Capture', 'Tags']) {
    const small = await box(NODE(label))
    for (const [fx, fy] of [[0.5, 0.5], [0.9, 0.15], [0.75, 0.7]]) {
      await tap(...await emptySpot())
      const at = [small.x + small.w * fx, small.y + small.h * fy]
      await fingers('touchStart', at); await lift(); await fingers('touchStart', at); await lift(); await settle()
      assert.equal(await hidden('#hint'), true, `${label} ${fx},${fy} starts no link`)
      assert.equal(await hidden('#rename'), false, `${label} ${fx},${fy} edits`)
      assert.equal(await run(`document.querySelector('#rename').value`), label)
      await key('Escape')
    }
  }
  assert.equal(await text(), undefined)
  await send('Emulation.setTouchEmulationEnabled', { enabled: false })

  // Text styles from the toolbar, the keyboard and the menu; one undo each.
  await open(PLAIN)
  const menuButton = async (command) => { const b = await box(`document.querySelector('#menu [data-command="${command}"]')`); await click(b.x + b.w / 2, b.y + b.h / 2) }
  const content = (label, expression) => run(`(${NODE(label)}).closest('.node').querySelector('.content').${expression}`)
  await click(...await nodeAt('Inbox'))
  await barButton('type:bold')
  assert.match(await text(), /^- \*\*Inbox\*\*$/m)
  assert.equal(await run(`document.querySelector('#bar [data-command="type:bold"]').getAttribute('aria-pressed')`), 'true')
  await key('i', 4, 'KeyI', 73)
  assert.match(await text(), /^- \*\*\*Inbox\*\*\*$/m)
  await barButton('type:strike')
  assert.match(await text(), /^- ~~\*\*\*Inbox\*\*\*~~$/m)
  for (let i = 0; i < 3; i++) await key('z', 4, 'KeyZ', 90)
  assert.equal(await text(), PLAIN)
  await key('z', 12, 'KeyZ', 90)
  assert.match(await text(), /^- \*\*Inbox\*\*$/m)
  await key('b', 4, 'KeyB', 66)
  assert.equal(await text(), PLAIN)
  const small = await box(NODE('Inbox'))
  await barButton('text-size')
  await menuButton('size:xl')
  assert.match(await text(), /^- Inbox <!-- size:xl -->$/m)
  const large = await box(NODE('Inbox'))
  assert.ok(large.h > small.h * 1.3 && large.w > small.w * 1.3, `the box grows with the text: ${small.w}x${small.h} ${large.w}x${large.h}`)
  await barButton('text-color')
  await menuButton('fg:#e6194b')
  assert.match(await text(), /^- Inbox <!-- fg:#e6194b size:xl -->$/m)
  assert.equal(await content('Inbox', `querySelector('.label').style.color`), 'rgb(230, 25, 75)')
  await run(`document.querySelector('[data-action="export-svg"]').click()`)
  await settle()
  const picture = await run(`window.__saved.at(-1).text`)
  assert.ok(picture.includes('size-xl') && /color: ?(#e6194b|rgb\(230, 25, 75\))/.test(picture), 'exported with its size and colour')
  await mouse('mousePressed', ...await nodeAt('Inbox'), { button: 'right', buttons: 2 })
  await settle()
  await menuButton('size:md')
  assert.match(await text(), /^- Inbox <!-- fg:#e6194b -->$/m)
  await click(...await nodeAt('Inbox'))
  await barButton('text-color')
  await menuButton('fg:')
  assert.equal(await text(), PLAIN)
  // The note editor wraps what is selected.
  await barButton('note')
  await type('plain words')
  await run(`document.querySelector('#popover textarea').setSelectionRange(0, 5)`)
  await key('b', 4, 'KeyB', 66)
  assert.equal(await run(`document.querySelector('#popover textarea').value`), '**plain** words')
  assert.equal(await run(`document.querySelector('[data-format="#"]').hidden`), true, 'a note has no headings')
  await key('Escape')

  // Drag to reorder: top-level branches, on a node's edge or in the gap, two-sided and one-sided.
  const order = async (pattern) => [...(await text()).matchAll(pattern)].map((m) => m[1]).join(' ')
  const headings = () => order(/^## (\w+)/gm)
  const edge = async (label, share) => { const b = await box(NODE(label)); return [b.x + b.w / 2, b.y + b.h * share] }
  /** Half way between two boxes. */
  const between = async (above, below) => { const a = await box(NODE(above)); const b = await box(NODE(below)); return [a.x + a.w / 2, (a.y + a.h + b.y) / 2] }
  for (const layout of ['two-sided', 'one-sided']) {
    await open(PLAIN)
    if (layout === 'one-sided') await button('layout')
    await dragTo(await nodeAt('Share'), await edge('Capture', 0.15))
    assert.equal(await headings(), 'Share Capture Organise', `${layout}: before`)
    await key('z', 4, 'KeyZ', 90)
    assert.equal(await text(), PLAIN)
    await key('z', 12, 'KeyZ', 90)
    assert.equal(await headings(), 'Share Capture Organise', `${layout}: redo`)
    await open(PLAIN)
    if (layout === 'one-sided') await button('layout')
    await dragTo(await nodeAt('Capture'), await edge('Organise', 0.85))
    assert.equal(await headings(), 'Organise Capture Share', `${layout}: after`)
  }
  await open(PLAIN)
  await button('layout')
  await dragTo(await nodeAt('Share'), await between('Capture', 'Organise'))
  assert.equal(await headings(), 'Capture Share Organise', 'dropped in the gap')

  // Letting go outside the map moves nothing, even over a node scrolled out of sight under the source.
  await open(PLAIN)
  for (let i = 0; i < 6; i++) await button('zoom-in')
  await button('fit')
  for (let i = 0; i < 4; i++) await button('zoom-in')
  const view0 = await box(`document.querySelector('.mindmap')`)
  const hidden0 = await run(`(() => { const s = document.querySelector('#source').getBoundingClientRect(); const n = [...document.querySelectorAll('.node .hit')].map((e) => e.getBoundingClientRect()).find((r) => r.x + r.width / 2 < s.right && r.y > s.top && r.y < s.bottom); return n ? [n.x + n.width / 2, n.y + n.height / 2] : null })()`)
  assert.ok(hidden0, 'a node is clipped under the source pane')
  const seen = await run(`(() => { const m = document.querySelector('.mindmap').getBoundingClientRect(); const c = [...document.querySelectorAll('.node:not(.root) .hit')].map((e) => e.getBoundingClientRect()).map((r) => [r.x + r.width / 2, r.y + r.height / 2]).find(([x, y]) => x > m.x + 10 && x < m.right - 10 && y > m.y + 60 && y < m.bottom - 10); return c ?? null })()`)
  assert.ok(seen, 'a node is in view')
  await dragTo(seen, hidden0)
  assert.equal(await text(), undefined, 'released over the source')

  // Nested list items, and headings two levels down.
  const DEEP = '# Top\n\n## A\n\n- one\n  - x\n  - y\n  - z\n- two\n\n## B\n\n### B1\n\n### B2\n\n### B3\n'
  await open(DEEP)
  await mouse('mouseMoved', ...await nodeAt('z'), { button: 'none', buttons: 0 })
  await mouse('mousePressed', ...await nodeAt('z'))
  const gap = await between('x', 'y')
  for (let i = 1; i <= 8; i++) await mouse('mouseMoved', gap[0], gap[1] + 8 - i)
  assert.equal(await count('.insert-mark line'), 1, 'an insertion line shows')
  await mouse('mouseReleased', ...gap)
  await settle()
  assert.equal(await count('.insert-mark line'), 0)
  assert.equal(await order(/^  - (\w+)/gm), 'x z y')
  await key('z', 4, 'KeyZ', 90)
  assert.equal(await text(), DEEP)
  await dragTo(await nodeAt('x'), await edge('z', 0.85))
  assert.equal(await order(/^  - (\w+)/gm), 'y z x')
  await key('z', 4, 'KeyZ', 90)
  await dragTo(await nodeAt('B3'), await edge('B1', 0.15))
  assert.equal(await order(/^### (\w+)/gm), 'B3 B1 B2')
  await key('z', 4, 'KeyZ', 90)
  assert.equal(await text(), DEEP)

  // Switching the tab away tears the frame down; coming back makes it again.
  const remount = async () => open(await text() ?? await run(`sessionStorage.getItem('doc')`), { keep: true })
  const shown = async () => ({
    layout: await run(`document.querySelector('#layout').textContent`),
    theme: await run(`document.querySelector('#stage').dataset.theme`),
    mode: await run(`document.querySelector('#app').dataset.mode`),
    left: await count('.node.left'),
    nodes: await count('.node:not(.ghost)'),
    view: await view()
  })
  const same = (a, b, why) => {
    const { view: x, ...rest } = a
    const { view: y, ...other } = b
    assert.deepEqual(rest, other, why)
    for (const part of ['x', 'y', 'k']) assert.ok(Math.abs(x[part] - y[part]) < 1, `${why}: ${part} ${x[part]} / ${y[part]}`)
  }
  for (const mode of ['split', 'map']) {
    await open(PLAIN)
    const fitted = await shown()
    assert.equal(fitted.layout, 'Two-sided')
    await button(`mode-${mode}`)
    await button('layout')
    await run(`document.querySelector('[data-action="theme-neon"]').click()`)
    await settle()
    await run(`(${NODE('Share')}).closest('.node').querySelector('.fold').dispatchEvent(new MouseEvent('click', { bubbles: true }))`)
    await settle()
    await button('zoom-in')
    await button('zoom-in')
    const map = await box(`document.querySelector('.mindmap')`)
    await send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: map.x + map.w / 2, y: map.y + map.h / 2, deltaX: 90, deltaY: -60 })
    await settle()
    const left = await shown()
    assert.deepEqual([left.layout, left.theme, left.mode, left.left], ['One-sided', 'neon', mode, 0])
    assert.ok(left.nodes < fitted.nodes, 'a branch is folded')
    const written = await text()
    await remount()
    same(await shown(), left, `remount in ${mode}`)
    assert.equal(await text(), undefined, 'coming back writes nothing to the file')
    await remount()
    same(await shown(), left, `second remount in ${mode}`)
    // Hidden without being torn down: no size meanwhile, and the same view after.
    await run(`document.querySelector('#app').style.display = 'none'`)
    await settle()
    await run(`document.querySelector('#app').style.display = ''`)
    await settle()
    same(await shown(), left, `hidden and shown in ${mode}`)
    // The file changed while the tab was away.
    await open(written.replace('- Tags\n', '- Tags\n- Labels\n'), { keep: true })
    const changed = await shown()
    assert.deepEqual([changed.layout, changed.mode], ['One-sided', mode], 'changed elsewhere')
    assert.ok(Math.abs(changed.view.k - left.view.k) < 0.01)
    // Another file is not given this one's view.
    await open('# Other\n\n## One\n\n## Two\n', { keep: true })
    assert.equal((await shown()).layout, 'Two-sided')
    // A layout the file comes to name wins over the earlier pick, and the other way round.
    await open(written, { keep: true })
    assert.equal((await shown()).layout, 'One-sided')
    await run(`window.__replace(${JSON.stringify(written.replace('branchmd:\n', 'branchmd:\n  layout: two-sided\n'))})`)
    await settle()
    assert.equal((await shown()).layout, 'Two-sided', 'the file says so')
  }
  // The Markdown pane alone, and a map left fitted, also come back as they were.
  await open(PLAIN)
  await button('mode-markdown')
  await remount()
  assert.equal(await run(`document.querySelector('#app').dataset.mode`), 'markdown')
  await button('mode-split')
  await settle()
  const whole = await shown()
  await remount()
  same(await shown(), whole, 'fitted map')

  assert.deepEqual(errors, [])
  console.log('interaction: all checks passed')

  if (process.argv[2]) {
    await open(await readFile(resolve(import.meta.dirname, '../../examples/diagram.mm.md'), 'utf8'))
    // Shown with a relationship selected, and the toolbar over it.
    await click(...await run(`(() => { const p = document.querySelector('.relation-line'); const at = p.getPointAtLength(p.getTotalLength() * 0.2).matrixTransform(p.getScreenCTM()); return [at.x, at.y] })()`))
    assert.equal(await count('.relation.selected .relation-line'), 1)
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
