// Runs web/host.js against a small stand-in for the page and a stubbed WebGL.
// `node tests/page.mjs --update` rewrites web/fallback.json from the built wasm.
import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';

const file = (path) => new URL(`../${path}`, import.meta.url);
const [html, css, host, wasmBytes] = await Promise.all([
  readFile(file('web/index.html'), 'utf8'), readFile(file('web/style.css'), 'utf8'),
  readFile(file('web/host.js'), 'utf8'), readFile(file('web/breakfast.wasm')),
]);
const cards = await readFile(file('pkg/content/cards.blood'), 'utf8');

// --- The stand-in page: only what host.js uses.

class Element {
  constructor(tag) {
    Object.assign(this, { tagName: tag.toUpperCase(), nodes: [], dataset: {}, hidden: false, className: '', listeners: {} });
    this.style = { setProperty() {} };
    this.classList = { add: (name) => { this.className += ` ${name}`; } };
  }
  get children() { return this.nodes.filter((node) => node instanceof Element); }
  get textContent() { return this.nodes.map((node) => (typeof node === 'string' ? node : node.textContent)).join(''); }
  set textContent(value) { this.nodes = value === '' ? [] : [String(value)]; }
  append(...nodes) { this.nodes.push(...nodes); }
  replaceChildren(...nodes) { this.nodes = nodes; }
  addEventListener(type, work) { (this.listeners[type] ??= []).push(work); }
  fire(type, event = {}) { for (const work of this.listeners[type] ?? []) work({ preventDefault() {}, ...event }); }
  closest() { return null; }
  focus() { page.activeElement = this; }
  blur() {}
  setPointerCapture() {}
  hasPointerCapture() { return true; }
  getBoundingClientRect() { return { left: 0, width: 100 }; }
  querySelector(selector) { return this.parts[selector]; }
}

class Canvas extends Element {
  clientWidth = 800;
  clientHeight = 600;
  getContext() { return page.webgl; }
}

let page = null;
const windowTarget = () => page.window;

const install = (name, value) => Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
install('addEventListener', (type, work) => windowTarget().addEventListener(type, work));
install('matchMedia', (query) => ({ matches: page.media(query), addEventListener() {} }));
install('requestAnimationFrame', (work) => { page.frame = work; });
install('ResizeObserver', class { observe() {} });
install('devicePixelRatio', 1);

/** Loads host.js into a fresh page. `query` is the address's query, `files` replaces fetched files. */
async function open({ query = '', language = 'en-US', webgl = true, media = () => false, files = {} } = {}) {
  page = { window: new Element('window'), media, frame: null, errors: [] };
  // Every WebGL method answers with a number, which also works as an object.
  page.webgl = webgl ? new Proxy({}, { get: (_, name) => (/^[A-Z_0-9]+$/.test(name) ? 0 : () => (name === 'isContextLost' ? false : 1)) }) : null;
  const ids = {};
  const texts = [];
  for (const [, tag, attributes] of html.matchAll(/<(\w+)((?:\s[^<>]*)?)>/g)) {
    const element = tag === 'canvas' ? new Canvas(tag) : new Element(tag);
    const attribute = (name) => attributes.match(new RegExp(`\\s${name}="([^"]*)"`))?.[1];
    element.hidden = /\shidden(\s|$)/.test(attributes);
    element.className = attribute('class') ?? '';
    if (attribute('data-text')) element.dataset.text = attribute('data-text');
    if (attribute('id')) ids[attribute('id')] = element;
    texts.push(element);
  }
  ids.card.parts = { '.body': new Element('div') };
  page.ids = ids;
  install('document', {
    documentElement: new Element('html'), body: new Element('body'), title: '',
    get activeElement() { return page.activeElement; },
    createElement: (tag) => new Element(tag),
    getElementById: (id) => ids[id] ?? assert.fail(`index.html has no #${id}`),
    querySelectorAll: (selector) => (selector === '.lang' ? texts.filter(({ className }) => className === 'lang')
      : texts.filter(({ dataset }) => selector === `[data-text="${dataset.text}"]`)),
  });
  install('location', { search: query, reload() {} });
  install('history', { replaceState(_, __, address) { page.address = address; } });
  install('navigator', { language });
  install('fetch', async (path) => {
    const body = path in files ? files[path] : await readFile(file(`web/${path}`));
    if (body === null) throw new Error(`${path} could not be loaded`);
    return new Response(body, { headers: { 'Content-Type': path.endsWith('.wasm') ? 'application/wasm' : 'application/json' } });
  });
  const { instantiateStreaming } = WebAssembly;
  const log = console.error;
  console.error = (error) => page.errors.push(error);
  WebAssembly.instantiateStreaming = async (source, imports) => {
    page.imports = imports.env;
    const { instance } = await instantiateStreaming(source, imports);
    page.wasm = { ...instance.exports };
    return { instance: { exports: page.wasm } };
  };
  await import(`../web/host.js?page=${open.count = (open.count ?? 0) + 1}`);
  for (let i = 0; i < 500 && !(page.frame || (page.ids.trouble.hidden === false && ids.entries.children.length)); i += 1) {
    await new Promise((resolve) => { setTimeout(resolve, 10); });
  }
  WebAssembly.instantiateStreaming = instantiateStreaming;
  page.restore = () => { console.error = log; };
  return page;
}

const outline = (nodes) => nodes.map((node) => (typeof node === 'string' ? node
  : [node.className ? `${node.tagName}.${node.className}` : node.tagName, ...outline(node.nodes)]));

/** Calls a ui_ import the way the wasm does, with text in its memory. */
function send(name, ...args) {
  const values = args.flatMap((arg) => {
    if (typeof arg !== 'string') return [arg];
    const encoded = new TextEncoder().encode(arg);
    const at = page.wasm.blood_alloc(encoded.length, 16) >>> 0;
    new Uint8Array(page.wasm.memory.buffer, at, encoded.length).set(encoded);
    return [at, encoded.length];
  });
  page.imports[name](...values);
}

// --- What the wasm sends in each language.

async function texts(lang) {
  const module = await WebAssembly.compile(wasmBytes);
  const result = { ui: [], cards: [] };
  let wasm = null;
  const raw = (ptr, len) => Buffer.from(new Uint8Array(wasm.memory.buffer, ptr >>> 0, len >>> 0));
  const env = Object.fromEntries(WebAssembly.Module.imports(module).map(({ name }) => [name, () => 1]));
  env.ui_set_text = (key, ptr, len) => { result.ui[key] = raw(ptr, len).toString(); };
  env.ui_list_add = (tp, tl, bp, bl) => { result.cards.push({ title: raw(tp, tl).toString(), body: raw(bp, bl).toString() }); };
  const shown = new Map();
  env.ui_show_card = (section, tp, tl, bp, bl) => { shown.set(section, [raw(tp, tl), raw(bp, bl)]); };
  wasm = (await WebAssembly.instantiate(module, { env })).exports;
  wasm.__wasm_call_ctors?.();
  result.game = wasm.game_init(1n, lang, 800, 600);
  result.wasm = wasm;
  result.shown = shown;
  return result;
}

const sent = { tr: await texts(0), en: await texts(1) };
const copy = Object.fromEntries(Object.entries(sent).map(([lang, { ui, cards: list }]) => [lang, { ui, cards: list }]));
if (process.argv.includes('--update')) {
  await writeFile(file('web/fallback.json'), `${JSON.stringify(copy, null, 1)}\n`);
  console.log('web/fallback.json written');
}

const tests = {
  'the page numbers the interface texts as Blood does'() {
    const blood = [...cards.match(/UI_KEYS: \[UiKey; \d+\] = \[([^\]]*)\]/)[1].matchAll(/\.(\w+)/g)].map(([, key]) => key);
    const js = [...host.match(/UI_KEYS = \[([^\]]*)\]/)[1].matchAll(/'(\w+)'/g)].map(([, key]) => key);
    assert.deepEqual(js, blood);
    for (const [, key] of html.matchAll(/data-text="(\w+)"/g)) assert.ok(blood.includes(key), `no text called ${key}`);
    for (const { ui } of Object.values(sent)) {
      assert.equal(ui.length, blood.length);
      assert.ok(ui.every((text) => text.length > 0));
    }
  },

  'cards use only the markup the page knows'() {
    const inline = String.raw`(?:[^\x60\[\]<>*_\r\t]|\x60[^\x60\[\]]+\x60|\[[^\]\x60]+\]\((?:https://|mailto:)[^)\s]+\))+`;
    const allowed = new RegExp(`^(?:|# [^\\x60\\[\\]<>*]+|- ${inline}|(?![#-])${inline})$`);
    for (const bad of ['#x', '-x', '<b>', '[a](http://x)', '[a]', '`a', '**a**']) assert.doesNotMatch(bad, allowed);
    for (const { cards: list } of Object.values(sent)) {
      assert.equal(list.length, 6);
      for (const { title, body } of list) {
        assert.ok(title.length > 0 && body.length > 0);
        for (const line of body.split('\n')) assert.match(line, allowed);
      }
    }
  },

  async 'both languages say the same things'() {
    const links = ({ body }) => [...body.matchAll(/\]\(([^)]*)\)/g)].map(([, url]) => url);
    const tags = ({ body }) => [...body.matchAll(/`([^`]+)`/g)].map(([, tag]) => tag);
    const shape = ({ body }) => body.split('\n').map((line) => line.slice(0, 2)).filter((start) => /^(# |- )$/.test(start));
    for (let i = 0; i < 6; i += 1) {
      const [tr, en] = [sent.tr.cards[i], sent.en.cards[i]];
      assert.deepEqual([links(tr), tags(tr), shape(tr)], [links(en), tags(en), shape(en)]);
    }
  },

  'Turkish letters reach ui_show_card byte for byte'() {
    const { wasm, game, shown, cards: list } = sent.tr;
    // Drive until a card appears, then compare it with the list, which the letters below are checked in.
    for (let i = 0; i < 1200 && shown.size === 0; i += 1) {
      wasm.game_input(game, Math.floor(i / 60) % 2 === 0 ? 0.4 : -0.4, 1, 0, 0);
      wasm.game_frame(game, 1 / 60);
    }
    assert.ok(shown.size > 0, 'no card was shown');
    for (const [section, [title, body]] of shown) {
      assert.deepEqual(title, Buffer.from(list[section].title));
      assert.deepEqual(body, Buffer.from(list[section].body));
    }
    // Written as code points, so that nothing between this file and the wasm can change both alike.
    const expected = [
      'K\u0131demli \u00d6n U\u00e7 Geli\u015ftiricisi', 'Yapay Zek\u00e2 Kullan\u0131m\u0131',
      'g\u00f6revlerle e\u015f zamanl\u0131 y\u00fcr\u00fcd\u00fc', 'ba\u011f\u0131ms\u0131z da\u011f\u0131t\u0131labilen',
      'JavaScript \u0130leri D\u00fczey Kavramlar', 'mimari d\u00f6n\u00fc\u015f\u00fcm',
    ];
    list.forEach(({ body }, i) => assert.ok(Buffer.from(body).includes(Buffer.from(expected[i])), expected[i]));
  },

  'web/fallback.json matches the game'() {
    return readFile(file('web/fallback.json'), 'utf8').then((text) => assert.deepEqual(JSON.parse(text), copy,
      'run `npm run build`, then `node tests/page.mjs --update`'));
  },

  async 'markup becomes nodes'() {
    const { ids } = await open();
    send('ui_show_card', 3, 'Title', '# <b>Head</b>\n\nOne `tag` and [me](https://x.y/z).\nTwo\n\n- a\n- [b](mailto:c@d.e)\n\n[bad](javascript:x)');
    const nodes = ids.card.parts['.body'].nodes;
    assert.deepEqual(outline(nodes), [
      ['H3', '<b>Head</b>'],
      ['P', 'One ', ['SPAN.tag', 'tag'], ' and ', ['A', 'me'], '.', ['BR'], 'Two'],
      ['UL', ['LI', 'a'], ['LI', ['A', 'b']]],
      ['P', '[bad](javascript:x)'],
    ]);
    const link = nodes[1].children[1];
    assert.deepEqual([link.href, link.rel, link.target], ['https://x.y/z', 'noopener', '_blank']);
    assert.equal(ids['card-title'].textContent, 'Title');
    assert.equal(ids.card.hidden, false);
    assert.equal(page.errors.length, 0);
  },

  async 'the address and the browser choose the language'() {
    for (const [query, language, expected] of [['', 'tr-TR', 'tr'], ['', 'de', 'en'], ['?lang=en', 'tr', 'en'], ['?lang=tr', 'en', 'tr']]) {
      await open({ query, language });
      assert.equal(document.documentElement.lang, expected);
      assert.equal(page.ids['list-title'].textContent, copy[expected].ui[12]);
    }
  },

  async 'a key pressed with nothing focused drives'() {
    const { window, wasm } = await open();
    const inputs = [];
    wasm.game_input = (...input) => inputs.push(input.slice(1));
    window.fire('keydown', { code: 'ArrowUp', target: {} });
    page.frame(performance.now());
    assert.deepEqual(inputs, [[0, 1, 0, 0]]);
  },

  async 'a throwing game_frame switches to the list'() {
    const { ids, wasm } = await open();
    page.frame(performance.now());
    assert.equal(ids.list.hidden, true);
    wasm.game_frame = () => { throw new WebAssembly.RuntimeError('unreachable'); };
    const frame = page.frame;
    page.frame = null;
    frame(performance.now());
    page.frame?.(performance.now());
    page.frame = null;
    assert.deepEqual([ids.list.hidden, ids.crashed.hidden, ids.reload.hidden, ids['close-list'].hidden], [false, false, false, true]);
    assert.equal(ids.entries.children.length, 6);
    assert.equal(page.errors.length, 1);
  },

  async 'without WebGL2, or without the wasm, the list still shows'() {
    for (const [options, reason] of [[{ webgl: false }, 'unsupported'], [{ files: { 'breakfast.wasm': null } }, 'crashed']]) {
      const { ids } = await open({ ...options, language: 'tr' });
      assert.equal(ids.list.hidden, false);
      assert.equal(ids[reason].hidden, false);
      assert.deepEqual(ids.entries.children.map((entry) => entry.children[0].textContent), copy.tr.cards.map(({ title }) => title));
      const [button] = document.querySelectorAll('.lang');
      button.fire('click', { detail: 1 });
      for (let i = 0; i < 100 && ids['list-title'].textContent !== copy.en.ui[12]; i += 1) await new Promise((r) => { setTimeout(r, 10); });
      assert.equal(ids.entries.children[0].children[0].textContent, 'About');
      assert.equal(page.address, '?lang=en');
    }
  },

  async 'a phone held upright shows the list and how to play'() {
    const { ids } = await open({ media: () => true });
    assert.deepEqual([ids.list.hidden, ids.rotate.hidden, ids['close-list'].hidden], [false, false, true]);
  },

  'nothing is loaded from elsewhere'() {
    assert.doesNotMatch(css, /@import|url\(/);
    assert.doesNotMatch(html, /<(?:script|link|img)[^>]*(?:src|href)="(?:https?:)?\/\//);
  },
};

let failures = 0;
for (const [name, test] of Object.entries(tests)) {
  try {
    await test();
  } catch (error) {
    failures += 1;
    page?.restore?.();
    console.error(`page: FAILED ${name}\n`, error, page?.errors ?? '');
  }
  page?.restore?.();
}
if (failures === 0) console.log(`page: ok, ${Object.keys(tests).length} tests`);
// The toast and hint timers would keep Node waiting.
process.exit(failures === 0 ? 0 : 1);
