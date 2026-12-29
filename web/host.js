// The page around breakfast.wasm: forwards WebGL calls, sound, input and text. No game logic here.
import { make, render } from './markup.js';

const $ = (id) => document.getElementById(id);
const query = new URLSearchParams(location.search);
const debug = query.has('debug');
const canvas = $('view');

const LANG_TR = 0;
const LANG_EN = 1;
const LANG_CODES = ['tr', 'en'];
const DEFAULT_SEED = 1n;
const MAX_FRAME = 0.1;
const MAX_DPR = 2;
const TOAST_TIME = 2500;
const HINT_TIME = 5000;
const GLIDE = 0.03; // How gently a loop's gain and rate change, in seconds.
const QUIET_DELAY = 150; // Lets a button's click finish before the sound stops.

// Same order as UI_KEYS in pkg/content/cards.blood.
const UI_KEYS = ['Discovered', 'ReadAsList', 'CloseList', 'Reset', 'NewTable', 'HintKeys', 'HintTouch',
  'RotatePhone', 'Crashed', 'Reload', 'ToastFound', 'ToastAll', 'SiteName', 'SwitchLanguage', 'HideCard',
  'Gas', 'Brake', 'Unsupported', 'Mute'];

let gl = null;
let wasm = null;
let game = 0n;
let running = false;
let lang = LANG_EN;

// --- Memory shared with the wasm module. Views are made per call because memory can grow.

const bytes = (ptr, len) => new Uint8Array(wasm.memory.buffer, ptr >>> 0, len >>> 0);
const floats = (ptr, len) => new Float32Array(wasm.memory.buffer, ptr >>> 0, len >>> 0);
const words = (ptr, len) => new Uint32Array(wasm.memory.buffer, ptr >>> 0, len >>> 0);
const decoder = new TextDecoder();
const text = (ptr, len) => decoder.decode(bytes(ptr, len));

// --- WebGL objects by integer handle; 0 is null.

const objects = [null];
const free = [];

// Uniform location handles by program handle; they go when the program does.
const locations = new Map();

function keep(object) {
  if (object === null) return 0;
  const handle = free.pop() ?? objects.length;
  objects[handle] = object;
  return handle;
}

const at = (handle) => objects[handle] ?? null;

function drop(handle) {
  const object = at(handle);
  if (object !== null) {
    objects[handle] = null;
    free.push(handle);
  }
  return object;
}

const glImports = {
  gl_create_shader: (kind) => keep(gl.createShader(kind)),
  gl_shader_source: (shader, ptr, len) => gl.shaderSource(at(shader), text(ptr, len)),
  gl_compile_shader(shader) {
    gl.compileShader(at(shader));
    if (!gl.getShaderParameter(at(shader), gl.COMPILE_STATUS) && !gl.isContextLost()) {
      throw new Error(`Shader: ${gl.getShaderInfoLog(at(shader))}\n${gl.getShaderSource(at(shader))}`);
    }
  },
  gl_delete_shader: (shader) => gl.deleteShader(drop(shader)),
  gl_create_program: () => keep(gl.createProgram()),
  gl_attach_shader: (program, shader) => gl.attachShader(at(program), at(shader)),
  gl_link_program(program) {
    gl.linkProgram(at(program));
    if (!gl.getProgramParameter(at(program), gl.LINK_STATUS) && !gl.isContextLost()) {
      throw new Error(`Program: ${gl.getProgramInfoLog(at(program))}`);
    }
  },
  gl_use_program: (program) => gl.useProgram(at(program)),
  gl_delete_program(program) {
    for (const location of locations.get(program) ?? []) drop(location);
    locations.delete(program);
    gl.deleteProgram(drop(program));
  },
  gl_get_uniform_location(program, ptr, len) {
    const location = keep(gl.getUniformLocation(at(program), text(ptr, len)));
    if (location !== 0) locations.set(program, [...(locations.get(program) ?? []), location]);
    return location;
  },
  gl_uniform1i: (location, x) => gl.uniform1i(at(location), x),
  gl_uniform1f: (location, x) => gl.uniform1f(at(location), x),
  gl_uniform2f: (location, x, y) => gl.uniform2f(at(location), x, y),
  gl_uniform3f: (location, x, y, z) => gl.uniform3f(at(location), x, y, z),
  gl_uniform4f: (location, x, y, z, w) => gl.uniform4f(at(location), x, y, z, w),
  gl_uniform_matrix4fv: (location, ptr, len) => gl.uniformMatrix4fv(at(location), false, floats(ptr, len)),

  gl_create_buffer: () => keep(gl.createBuffer()),
  gl_bind_buffer: (target, buffer) => gl.bindBuffer(target, at(buffer)),
  gl_buffer_data_f32: (target, ptr, len, usage) => gl.bufferData(target, floats(ptr, len), usage),
  gl_buffer_data_u32: (target, ptr, len, usage) => gl.bufferData(target, words(ptr, len), usage),
  gl_buffer_sub_data_f32: (target, offset, ptr, len) => gl.bufferSubData(target, offset, floats(ptr, len)),
  gl_delete_buffer: (buffer) => gl.deleteBuffer(drop(buffer)),
  gl_create_vertex_array: () => keep(gl.createVertexArray()),
  gl_bind_vertex_array: (array) => gl.bindVertexArray(at(array)),
  gl_delete_vertex_array: (array) => gl.deleteVertexArray(drop(array)),
  gl_enable_vertex_attrib_array: (index) => gl.enableVertexAttribArray(index),
  gl_vertex_attrib_pointer: (index, size, kind, normalized, stride, offset) =>
    gl.vertexAttribPointer(index, size, kind, normalized !== 0, stride, offset),
  gl_vertex_attrib_divisor: (index, divisor) => gl.vertexAttribDivisor(index, divisor),

  gl_create_texture: () => keep(gl.createTexture()),
  gl_active_texture: (unit) => gl.activeTexture(unit),
  gl_bind_texture: (target, texture) => gl.bindTexture(target, at(texture)),
  gl_tex_image_2d: (target, level, internal, width, height, format, kind) =>
    gl.texImage2D(target, level, internal, width, height, 0, format, kind, null),
  gl_tex_image_2d_u8: (target, level, internal, width, height, format, ptr, len) =>
    gl.texImage2D(target, level, internal, width, height, 0, format, gl.UNSIGNED_BYTE, bytes(ptr, len)),
  gl_tex_parameteri: (target, name, value) => gl.texParameteri(target, name, value),
  gl_generate_mipmap: (target) => gl.generateMipmap(target),
  gl_delete_texture: (texture) => gl.deleteTexture(drop(texture)),

  gl_create_framebuffer: () => keep(gl.createFramebuffer()),
  gl_bind_framebuffer: (target, framebuffer) => gl.bindFramebuffer(target, at(framebuffer)),
  gl_framebuffer_texture_2d: (target, attachment, textureTarget, texture, level) =>
    gl.framebufferTexture2D(target, attachment, textureTarget, at(texture), level),
  gl_check_framebuffer_status: (target) => gl.checkFramebufferStatus(target),
  gl_delete_framebuffer: (framebuffer) => gl.deleteFramebuffer(drop(framebuffer)),
  gl_create_renderbuffer: () => keep(gl.createRenderbuffer()),
  gl_bind_renderbuffer: (target, renderbuffer) => gl.bindRenderbuffer(target, at(renderbuffer)),
  gl_renderbuffer_storage: (target, internal, width, height) => gl.renderbufferStorage(target, internal, width, height),
  gl_framebuffer_renderbuffer: (target, attachment, renderbufferTarget, renderbuffer) =>
    gl.framebufferRenderbuffer(target, attachment, renderbufferTarget, at(renderbuffer)),
  gl_delete_renderbuffer: (renderbuffer) => gl.deleteRenderbuffer(drop(renderbuffer)),

  gl_viewport: (x, y, width, height) => gl.viewport(x, y, width, height),
  gl_clear_color: (r, g, b, a) => gl.clearColor(r, g, b, a),
  gl_clear: (mask) => gl.clear(mask),
  gl_enable: (capability) => gl.enable(capability),
  gl_disable: (capability) => gl.disable(capability),
  gl_blend_func: (source, destination) => gl.blendFunc(source, destination),
  gl_blend_func_separate: (sourceRgb, destinationRgb, sourceAlpha, destinationAlpha) =>
    gl.blendFuncSeparate(sourceRgb, destinationRgb, sourceAlpha, destinationAlpha),
  gl_depth_func: (func) => gl.depthFunc(func),
  gl_depth_mask: (on) => gl.depthMask(on !== 0),
  gl_color_mask: (r, g, b, a) => gl.colorMask(r !== 0, g !== 0, b !== 0, a !== 0),
  gl_cull_face: (face) => gl.cullFace(face),
  gl_front_face: (winding) => gl.frontFace(winding),
  gl_polygon_offset: (factor, units) => gl.polygonOffset(factor, units),

  gl_draw_arrays: (mode, first, count) => gl.drawArrays(mode, first, count),
  gl_draw_elements: (mode, count, kind, offset) => gl.drawElements(mode, count, kind, offset),
  gl_draw_arrays_instanced: (mode, first, count, instances) => gl.drawArraysInstanced(mode, first, count, instances),
  gl_draw_elements_instanced: (mode, count, kind, offset, instances) =>
    gl.drawElementsInstanced(mode, count, kind, offset, instances),
  gl_get_error: () => gl.getError(),
};

// --- Text on the page.

function setText(key, value) {
  for (const element of document.querySelectorAll(`[data-text="${UI_KEYS[key]}"]`)) element.textContent = value;
  if (UI_KEYS[key] === 'SiteName') document.title = `${value} | Mehmet Akyer`;
}

function addEntry(title, body) {
  const article = make('article', {}, make('h2', { textContent: title }), make('div', { className: 'body' }, ...render(body)));
  article.dataset.section = $('entries').children.length;
  $('entries').append(article);
}

let toastTimer = 0;

const uiImports = {
  ui_show_card(section, titlePtr, titleLen, bodyPtr, bodyLen) {
    const body = $('card').querySelector('.body');
    $('card').dataset.section = section;
    $('card-title').textContent = text(titlePtr, titleLen);
    body.replaceChildren(...render(text(bodyPtr, bodyLen)));
    $('card').hidden = false;
    body.scrollTop = 0;
  },
  ui_hide_card() {
    $('card').hidden = true;
  },
  ui_set_progress(found, total) {
    $('progress').textContent = `${found} / ${total}`;
    $('eggs').replaceChildren(...Array.from({ length: total }, (_, i) => make('i', { className: i < found ? 'found' : '' })));
    $('new-table').hidden = found < total;
  },
  ui_toast(ptr, len) {
    $('toast').textContent = text(ptr, len);
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { $('toast').textContent = ''; }, TOAST_TIME);
  },
  ui_list_clear: () => $('entries').replaceChildren(),
  ui_list_add: (titlePtr, titleLen, bodyPtr, bodyLen) => addEntry(text(titlePtr, titleLen), text(bodyPtr, bodyLen)),
  ui_set_text: (key, ptr, len) => setText(key, text(ptr, len)),
  ui_log: (ptr, len) => console.log(text(ptr, len)),
};

// --- Sound. Blood makes every sample and decides what plays; this hands it to Web Audio. The page
// is as good without sound, so nothing here may throw into the game.

const sounds = new Map(); // By number: samples until the first gesture, then audio buffers.
const loops = new Map();
let audio = null;
let output = null;
let volume = 0;
let quietTimer = 0;
let soundless = !globalThis.AudioContext;

const audible = () => running && !soundless && volume > 0 && !document.hidden && $('list').hidden;

function trySound(work) {
  if (soundless) return;
  try {
    work();
  } catch (error) {
    console.warn('No sound:', error);
    soundless = true;
    settleSound();
  }
}

function openSound() {
  audio = new AudioContext();
  output = audio.createGain();
  output.gain.value = volume;
  output.connect(audio.destination);
  for (const [id, { rate, samples }] of sounds) {
    const buffer = audio.createBuffer(1, samples.length, rate);
    buffer.copyToChannel(samples, 0);
    sounds.set(id, buffer);
  }
}

/** Runs the audio context only while there is something to hear. */
function settleSound() {
  clearTimeout(quietTimer);
  if (audio === null) return;
  const suspend = () => audio.suspend().catch(() => {});
  if (audible()) audio.resume().catch(() => {});
  else if (document.hidden) suspend();
  else quietTimer = setTimeout(suspend, QUIET_DELAY);
}

/** Browsers allow sound only from a key press, touch or click on. */
function unlockSound() {
  if (navigator.userActivation?.hasBeenActive === false) return;
  if (audio === null && audible()) trySound(openSound);
  settleSound();
}
for (const type of ['keydown', 'pointerdown', 'pointerup', 'click']) addEventListener(type, unlockSound);
document.addEventListener('visibilitychange', settleSound);

function startSource(id, target, rate) {
  const source = audio.createBufferSource();
  const gain = audio.createGain();
  source.buffer = sounds.get(id);
  source.playbackRate.value = rate;
  source.connect(gain).connect(target);
  return { source, gain: gain.gain };
}

/** Sound asked for while the context sleeps is dropped, or it would all play at once on waking. */
const whenAwake = (work) => trySound(() => { if (audio?.state === 'running') work(); });

const soundImports = {
  snd_load(id, rate, ptr, len) {
    if (!soundless) sounds.set(id, { rate, samples: floats(ptr, len).slice() });
  },
  snd_play: (id, loudness, rate, pan) => whenAwake(() => {
    const panner = audio.createStereoPanner();
    panner.pan.value = pan;
    panner.connect(output);
    const { source, gain } = startSource(id, panner, rate);
    gain.value = loudness;
    source.start();
  }),
  snd_loop: (id, loudness, rate) => whenAwake(() => {
    if (!loops.has(id)) {
      const loop = startSource(id, output, rate);
      loop.gain.value = 0;
      loop.source.loop = true;
      loop.source.start();
      loops.set(id, loop);
    }
    const { source, gain } = loops.get(id);
    gain.setTargetAtTime(loudness, audio.currentTime, GLIDE);
    source.playbackRate.setTargetAtTime(rate, audio.currentTime, GLIDE);
  }),
  snd_master(gain) {
    volume = gain;
    if (audio !== null) trySound(() => output.gain.setTargetAtTime(gain, audio.currentTime, GLIDE));
    settleSound();
  },
};

/** The visitor's choice outlives the page, unless the browser won't store anything. */
const MUTED_KEY = 'muted';
let muted = false;
try {
  muted = localStorage.getItem(MUTED_KEY) === '1';
} catch { /* Starts with sound. */ }

function sendMuted() {
  $('mute').setAttribute('aria-pressed', muted);
  call(() => wasm.game_set_muted(game, muted ? 1 : 0));
}

function toggleMuted() {
  muted = !muted;
  sendMuted();
  try {
    localStorage.setItem(MUTED_KEY, muted ? '1' : '0');
  } catch { /* Lasts until the page closes. */ }
}

// --- Input.

const BUTTONS = { KeyR: 1, Space: 2 };
const AXES = {
  left: ['KeyA', 'ArrowLeft'],
  right: ['KeyD', 'ArrowRight'],
  gas: ['KeyW', 'ArrowUp', 'gas'],
  brake: ['KeyS', 'ArrowDown', 'brake'],
};
const driveKeys = new Set([...Object.keys(BUTTONS), ...Object.values(AXES).flat()]);
const held = new Set(); // Key codes, and the ids of touched pedals.
let stick = 0;
let pressed = 0;
let hintTimer = 0;

function driving() {
  hintTimer ||= setTimeout(() => { $('hint').hidden = true; }, HINT_TIME);
}

function letGo() {
  held.clear();
  steerTo(0);
}

function steerTo(value) {
  stick = value;
  $('steer').style.setProperty('--turn', value);
}

addEventListener('keydown', (event) => {
  if (event.code === 'Escape' && listOpen) showList(false);
  if (!running || !$('list').hidden || event.ctrlKey || event.metaKey || event.altKey) return;
  // Space presses the button that has focus.
  if (!driveKeys.has(event.code) || (event.code === 'Space' && event.target.closest?.('button, a'))) return;
  event.preventDefault();
  if (!event.repeat) pressed |= BUTTONS[event.code] ?? 0;
  held.add(event.code);
  driving();
});
addEventListener('keyup', (event) => held.delete(event.code));
addEventListener('blur', letGo);

/** Calls `move` while a finger or button is down on the element, and `end` when it leaves. */
function onHold(id, move, end) {
  const element = $(id);
  element.addEventListener('pointerdown', (event) => {
    element.setPointerCapture(event.pointerId);
    move(event);
    driving();
  });
  element.addEventListener('pointermove', (event) => { if (element.hasPointerCapture(event.pointerId)) move(event); });
  element.addEventListener('lostpointercapture', end);
  element.addEventListener('contextmenu', (event) => event.preventDefault());
}

for (const id of ['gas', 'brake']) onHold(id, () => held.add(id), () => held.delete(id));
onHold('steer', (event) => {
  const { left, width } = $('steer').getBoundingClientRect();
  steerTo(Math.min(Math.max(((event.clientX - left) / width) * 2.5 - 1.25, -1), 1));
}, () => steerTo(0));

function sendInput() {
  const down = (axis) => (AXES[axis].some((code) => held.has(code)) ? 1 : 0);
  wasm.game_input(game, stick || down('right') - down('left'), down('gas'), down('brake'), pressed);
  pressed = 0;
}

// --- The list: opened by its button, by holding a phone upright, or for good when the game can't run.

const upright = matchMedia('(orientation: portrait) and (pointer: coarse) and (max-width: 599px)');
let listOpen = false;
let failed = false;

function layOut() {
  $('list').hidden = !(listOpen || failed || upright.matches);
  $('game').inert = !$('list').hidden;
  $('rotate').hidden = failed || !upright.matches;
  $('close-list').hidden = failed || upright.matches;
  letGo();
  settleSound();
}

function showList(open) {
  listOpen = open;
  layOut();
  $(open ? 'close-list' : 'open-list').focus();
}

/** Fills the list and the interface from the copy of the texts, for when the game can't send them. */
async function useCopy() {
  const wanted = lang;
  const { ui, cards } = (await (await fetch('fallback.json')).json())[LANG_CODES[wanted]];
  if (wanted !== lang) return;
  ui.forEach((value, key) => setText(key, value));
  $('entries').replaceChildren();
  for (const { title, body } of cards) addEntry(title, body);
}

function fail(error, reason = 'crashed') {
  console.error(error);
  running = false;
  failed = true;
  $('trouble').hidden = false;
  $(reason).hidden = false;
  $('reload').hidden = reason === 'unsupported';
  layOut();
  if ($('entries').children.length === 0) useCopy().catch(console.error);
}

// --- Running.

/** Calls into the game; a trap ends it and leaves the list, which was filled at the start. */
function call(work) {
  if (!running) return;
  try {
    work();
  } catch (error) {
    fail(error);
  }
}

let resized = false;

function fitCanvas() {
  const dpr = Math.min(devicePixelRatio || 1, MAX_DPR);
  canvas.width = Math.max(1, Math.round(canvas.clientWidth * dpr));
  canvas.height = Math.max(1, Math.round(canvas.clientHeight * dpr));
  wasm.game_resize(game, canvas.width, canvas.height, dpr);
  resized = false;
}

let last = 0;

function tick(now) {
  if (!running) return;
  const dt = Math.min(Math.max((now - last) / 1000, 0), MAX_FRAME);
  last = now;
  if ($('list').hidden) {
    call(() => {
      // Resizing clears the canvas, so it waits for a frame that draws it again.
      if (resized) fitCanvas();
      sendInput();
      wasm.game_frame(game, dt);
    });
    if (debug) {
      const error = gl.getError();
      if (error !== gl.NO_ERROR) console.error(`WebGL error 0x${error.toString(16)}`);
    }
  }
  requestAnimationFrame(tick);
}

function startSeed() {
  try {
    return BigInt.asUintN(64, BigInt(query.get('seed') || DEFAULT_SEED));
  } catch {
    return DEFAULT_SEED;
  }
}

/** Keeps a choice in the address, so that a reload or a shared link has it too. */
function remember(name, value) {
  query.set(name, value);
  history.replaceState(null, '', `?${query}`);
}

function setLang(value) {
  lang = value;
  document.documentElement.lang = LANG_CODES[lang];
}

async function start() {
  gl = canvas.getContext('webgl2', { antialias: true, alpha: false });
  if (gl === null || typeof WebAssembly === 'undefined') {
    fail(new Error('This browser lacks WebGL2 or WebAssembly.'), 'unsupported');
    return;
  }
  canvas.addEventListener('webglcontextlost', () => { if (running) fail(new Error('The WebGL context was lost.')); });

  const env = { ...glImports, ...uiImports, ...soundImports };
  const { instance } = await WebAssembly.instantiateStreaming(fetch('breakfast.wasm'), { env });
  wasm = instance.exports;
  wasm.__wasm_call_ctors?.();

  const dpr = Math.min(devicePixelRatio || 1, MAX_DPR);
  game = wasm.game_init(startSeed(), lang, Math.max(1, Math.round(canvas.clientWidth * dpr)), Math.max(1, Math.round(canvas.clientHeight * dpr)));
  fitCanvas();
  running = true;
  sendMuted();
  new ResizeObserver(() => { resized = true; }).observe(canvas);
  last = performance.now();
  requestAnimationFrame(tick);
}

const onClick = (element, work) => element.addEventListener('click', (event) => {
  call(() => wasm.game_click(game));
  work();
  // After a mouse click, Space should drive rather than press the button again.
  if (event.detail > 0 && $('list').hidden) document.activeElement?.blur();
});
onClick($('open-list'), () => showList(true));
onClick($('close-list'), () => showList(false));
onClick($('mute'), toggleMuted);
onClick($('hide-card'), () => { $('card').hidden = true; });
onClick($('reload'), () => location.reload());
onClick($('reset'), () => { pressed |= BUTTONS.KeyR; });
onClick($('new-table'), () => {
  const [seed] = crypto.getRandomValues(new Uint32Array(1));
  remember('seed', seed);
  call(() => wasm.game_regen(game, BigInt(seed)));
});
for (const button of document.querySelectorAll('.lang')) {
  onClick(button, () => {
    setLang(lang === LANG_TR ? LANG_EN : LANG_TR);
    remember('lang', LANG_CODES[lang]);
    call(() => wasm.game_set_lang(game, lang));
    if (failed) useCopy().catch(console.error);
  });
}

const showTouch = () => document.body.classList.add('touching');
if (matchMedia('(pointer: coarse)').matches) showTouch();
addEventListener('pointerdown', (event) => { if (event.pointerType === 'touch') showTouch(); });

sendMuted();
setLang((query.get('lang') || navigator.language).toLowerCase().startsWith('tr') ? LANG_TR : LANG_EN);
upright.addEventListener('change', layOut);
layOut();
start().catch(fail);
