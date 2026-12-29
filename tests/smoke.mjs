// Loads web/breakfast.wasm with a stub page, plays 600 frames and fails on any trap.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const FRAMES = 600;
const DT = 1 / 60;
const FRAMEBUFFER_COMPLETE = 0x8cd5;

const calls = new Map();
const cards = [];
const listed = [];
let progress = null;
let handle = 0;
let shadersFail = false;

// WebGL objects created and not yet deleted.
const live = new Set();
let wasm = null;

// What the page was told about sound: samples by number, the one-shots played, and each loop's last state.
const sounds = new Map();
const plays = [];
const loops = new Map();
let volume = null;

const count = (name) => calls.get(name) ?? 0;
const text = (ptr, len) => new TextDecoder('utf-8', { fatal: true }).decode(new Uint8Array(wasm.memory.buffer, ptr >>> 0, len >>> 0));

const special = {
  gl_compile_shader: () => { if (shadersFail) throw new Error('shader refused'); },
  gl_check_framebuffer_status: () => FRAMEBUFFER_COMPLETE,
  gl_uniform_matrix4fv(location, ptr, len) {
    assert.equal(len, 16);
    assert.ok(new Float32Array(wasm.memory.buffer, ptr >>> 0, len).every(Number.isFinite), 'a matrix is not finite');
  },
  ui_show_card: (section, tp, tl, bp, bl) => { cards.push({ section, title: text(tp, tl), body: text(bp, bl) }); },
  ui_set_progress: (found, total) => { progress = { found, total }; },
  ui_list_clear: () => { listed.length = 0; },
  ui_list_add: (tp, tl, bp, bl) => { listed.push({ title: text(tp, tl), body: text(bp, bl) }); },
  snd_load(id, rate, ptr, len) {
    sounds.set(id, { rate, samples: new Float32Array(wasm.memory.buffer, ptr >>> 0, len >>> 0).slice() });
  },
  snd_play(id, gain, rate, pan) {
    assert.ok(sounds.has(id), `sound ${id} was played before it was loaded`);
    assert.ok(gain > 0 && gain <= 1 && rate > 0.3 && rate < 3 && Math.abs(pan) <= 1, `sound ${id}: ${gain} ${rate} ${pan}`);
    plays.push(id);
  },
  snd_loop(id, gain, rate) {
    assert.ok(sounds.has(id), `loop ${id} was started before it was loaded`);
    assert.ok(gain >= 0 && gain <= 1 && rate > 0.3 && rate < 4, `loop ${id}: ${gain} ${rate}`);
    loops.set(id, { gain, rate, most: Math.max(gain, loops.get(id)?.most ?? 0) });
  },
  snd_master(gain) { volume = gain; },
  ui_log: (ptr, len) => { console.log(`[game] ${text(ptr, len)}`); },
};

function stub(name) {
  return (...args) => {
    calls.set(name, count(name) + 1);
    if (special[name]) return special[name](...args);
    if (name.startsWith('gl_delete_')) assert.ok(live.delete(args[0]), `${name} of an object that is not live`);
    if (name === 'gl_get_uniform_location') return ++handle;
    if (!name.startsWith('gl_create_')) return 0;
    live.add(++handle);
    return handle;
  };
}

// Specialists may not edit `host`, so every import it declares must exist on the page's side.
const read = (path) => readFile(new URL(path, import.meta.url), 'utf8');
const [declared, page, listing] = await Promise.all([read('../pkg/host/host.blood'), read('../web/host.js'), read('../pkg/sound/sounds.blood')]);
for (const [, name] of declared.matchAll(/= "((?:gl|ui|snd)_\w+)"/g)) {
  assert.match(page, new RegExp(`\\b${name}\\b`), `web/host.js lacks ${name}`);
}

const module = await WebAssembly.compile(await readFile(new URL('../web/breakfast.wasm', import.meta.url)));
const env = {};
for (const { module: from, name, kind } of WebAssembly.Module.imports(module)) {
  assert.ok(from === 'env' && kind === 'function' && /^(gl|ui|snd)_/.test(name), `unexpected import ${from}.${name}`);
  env[name] = stub(name);
}
wasm = (await WebAssembly.instantiate(module, { env })).exports;
wasm.__wasm_call_ctors?.();

const drawn = () => [...calls].reduce((sum, [name, n]) => sum + (name.startsWith('gl_draw_') ? n : 0), 0);

function frame(game, dt = DT) {
  const before = drawn();
  wasm.game_frame(game, dt);
  assert.ok(drawn() > before, 'a frame drew nothing');
}

const names = [...listing.match(/SOUNDS: \[Sound; \d+\] = \[([^\]]*)\]/)[1].matchAll(/\.(\w+)/g)].map(([, name]) => name);
const loopCount = Number(listing.match(/LOOP_COUNT: u64 = (\d+)/)[1]);
const id = (name) => names.indexOf(name);

const game = wasm.game_init(1n, 1, 800, 600);
assert.notEqual(game, 0n);
assert.deepEqual(progress, { found: 0, total: 6 });
assert.equal(listed.length, 6);

// The unit tests check most sounds too, but only here do they come from the real build.
assert.deepEqual([...sounds.keys()].sort((a, b) => a - b), names.map((_, i) => i));
for (const [i, { rate, samples }] of sounds) {
  const last = samples.length - 1;
  let [top, sum, steepest] = [0, 0, 0];
  samples.forEach((x, k) => {
    assert.ok(Math.abs(x) <= 1, `${names[i]}: sample ${k} is ${x}`);
    top = Math.max(top, Math.abs(x));
    sum += x * x;
    if (k > 0) steepest = Math.max(steepest, Math.abs(x - samples[k - 1]));
  });
  assert.ok(top > 0.5 && Math.sqrt(sum / samples.length) > 0.01, `${names[i]} is all but silent`);
  assert.ok(samples.length / rate < (names[i] === 'Music' ? 40 : 2.5), `${names[i]} is too long`);
  if (i < loopCount) assert.ok(Math.abs(samples[0] - samples[last]) <= steepest, `${names[i]} jumps where it repeats`);
  else assert.ok(Math.max(Math.abs(samples[0]), Math.abs(samples[last])) < 0.002, `${names[i]} clicks`);
}
const pcm = [...sounds.values()].reduce((sum, { samples }) => sum + samples.byteLength, 0);
assert.ok(pcm < 4e6, `${pcm} bytes of samples`);
assert.ok(volume > 0);
assert.equal(plays.length, 0, 'something played before the first frame');

for (let i = 0; i < FRAMES; i += 1) {
  wasm.game_input(game, Math.floor(i / 60) % 2 === 0 ? 0.4 : -0.4, 1, 0, 0);
  frame(game);
}
assert.ok(cards.length > 0, 'no card was shown');
assert.equal(progress.total, 6);
assert.ok(progress.found >= 1);
assert.ok(loops.get(id('Engine')).most > 0.1, 'no engine');
assert.ok(loops.get(id('Music')).gain > 0, 'no music');
assert.ok(['Thud', 'Clink', 'Squish'].some((name) => plays.includes(id(name))), 'nothing was struck');
assert.equal(plays.filter((sound) => sound === id('Chime')).length, progress.found, 'one chime for each dish');
assert.ok(plays.length < FRAMES / 4, `${plays.length} sounds in ten seconds`);
const heard = [...new Set(plays)].map((sound) => names[sound]).join(', ');

wasm.game_click(game);
assert.equal(plays.at(-1), id('Click'));
wasm.game_set_muted(game, 1);
assert.equal(volume, 0);
const told = [count('snd_play'), count('snd_loop')];
wasm.game_input(game, 0, 1, 0, 3);
for (let i = 0; i < 60; i += 1) frame(game);
wasm.game_click(game);
assert.deepEqual([count('snd_play'), count('snd_loop')], told, 'a muted game asked for sounds');
wasm.game_set_muted(game, 0);
assert.ok(volume > 0);
frame(game);
assert.ok(count('snd_loop') > told[1]);

wasm.game_input(game, 0, 0, 0, 1);
frame(game);
for (const dt of [0, 5, -1, NaN]) frame(game, dt);
for (const [w, h] of [[0, 0], [4000, 1], [800, 600]]) {
  wasm.game_resize(game, w, h, 1);
  frame(game);
}

wasm.game_set_lang(game, 0);
assert.equal(listed.length, 6);
assert.match(listed.map(({ title }) => title).join(' '), /İletişim/);
frame(game);

for (const seed of [0n, 2n ** 64n - 1n]) {
  wasm.game_regen(game, seed);
  assert.deepEqual(progress, { found: 0, total: 6 });
  frame(game);
}

// Low quality replaces the renderer and must not leak the old one. `play` drives a new game and
// says whether that happened.
function rebuilds(play) {
  const slow = wasm.game_init(1n, 0, 1600, 900);
  const programs = count('gl_create_program');
  const objects = live.size;
  play(slow);
  const rebuilt = count('gl_create_program') > programs;
  if (rebuilt) assert.ok(live.size <= objects, `${live.size - objects} WebGL objects leaked`);
  return rebuilt;
}
const frames = (g, n, dt) => { for (let i = 0; i < n; i += 1) frame(g, dt); };
assert.ok(rebuilds((g) => frames(g, 40, 0.1)), 'a slow start kept high quality');
assert.ok(!rebuilds((g) => { wasm.game_resize(g, 1600, 900, 1); frames(g, 200, DT); }), 'a fast laptop lost high quality');
assert.ok(rebuilds((g) => wasm.game_resize(g, 1688, 780, 2)), 'a phone started at high quality');
assert.ok(!rebuilds((g) => { wasm.game_resize(g, 1600, 900, 1); wasm.game_resize(g, 400, 300, 1); }), 'a later resize changed the quality');

// When the renderer can't start, the page still has the list to show.
shadersFail = true;
listed.length = 0;
assert.throws(() => wasm.game_init(1n, 1, 800, 600), /shader refused/);
assert.equal(listed.length, 6, 'no list to fall back on');

console.log(`smoke: ok, ${cards.length} card(s), ${drawn()} draw calls, ${(pcm / 1e6).toFixed(2)} MB of samples; heard ${heard}`);
