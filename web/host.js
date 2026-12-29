// The page around breakfast.wasm: forwards WebGL calls, input and text. No game logic here.

const $ = (id) => document.getElementById(id);
const query = new URLSearchParams(location.search);
const debug = query.has('debug');
const canvas = $('view');

const LANG_TR = 0;
const LANG_EN = 1;
const MAX_FRAME = 0.1;
const MAX_DPR = 2;

// Same order as UI_KEYS in pkg/content/cards.blood.
const UI_KEYS = ['Discovered', 'ReadAsList', 'CloseList', 'Reset', 'NewTable', 'HintKeys', 'HintTouch',
  'RotatePhone', 'Crashed', 'Reload', 'ToastFound', 'ToastAll'];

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

let toastTimer = 0;

function fill(article, title, body) {
  article.querySelector('h2').textContent = title;
  article.querySelector('.body').textContent = body;
}

const uiImports = {
  ui_show_card(section, titlePtr, titleLen, bodyPtr, bodyLen) {
    const card = $('card');
    card.dataset.section = section;
    fill(card, text(titlePtr, titleLen), text(bodyPtr, bodyLen));
    card.hidden = false;
  },
  ui_hide_card() {
    $('card').hidden = true;
  },
  ui_set_progress(found, total) {
    $('progress').textContent = `${found} / ${total}`;
  },
  ui_toast(ptr, len) {
    $('toast').textContent = text(ptr, len);
    $('toast').hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { $('toast').hidden = true; }, 2500);
  },
  ui_list_clear() {
    $('entries').replaceChildren();
  },
  ui_list_add(titlePtr, titleLen, bodyPtr, bodyLen) {
    const article = $('card').cloneNode(true);
    article.removeAttribute('id');
    article.hidden = false;
    fill(article, text(titlePtr, titleLen), text(bodyPtr, bodyLen));
    $('entries').append(article);
  },
  ui_set_text(key, ptr, len) {
    const value = text(ptr, len);
    for (const element of document.querySelectorAll(`[data-text="${UI_KEYS[key]}"]`)) element.textContent = value;
  },
  ui_log(ptr, len) {
    console.log(text(ptr, len));
  },
};

// --- Input.

const BUTTONS = { KeyR: 1, Space: 2 };
const AXES = {
  left: ['KeyA', 'ArrowLeft'],
  right: ['KeyD', 'ArrowRight'],
  gas: ['KeyW', 'ArrowUp'],
  brake: ['KeyS', 'ArrowDown'],
};
const driveKeys = new Set([...Object.keys(BUTTONS), ...Object.values(AXES).flat()]);
const held = new Set();
let pressed = 0;

addEventListener('keydown', (event) => {
  if (!running || !$('list').hidden || event.ctrlKey || event.metaKey || event.altKey) return;
  if (!driveKeys.has(event.code) || event.target.closest('button, a')) return;
  event.preventDefault();
  if (!event.repeat) pressed |= BUTTONS[event.code] ?? 0;
  held.add(event.code);
});
addEventListener('keyup', (event) => held.delete(event.code));
addEventListener('blur', () => held.clear());

function sendInput() {
  const down = (axis) => (AXES[axis].some((code) => held.has(code)) ? 1 : 0);
  wasm.game_input(game, down('right') - down('left'), down('gas'), down('brake'), pressed);
  pressed = 0;
}

// --- Running.

function fail(error) {
  console.error(error);
  running = false;
  $('card').hidden = true;
  $('crashed').hidden = false;
  $('close-list').hidden = true;
  $('list').hidden = false;
}

/** Calls into the game; a trap ends it and leaves the list, which was filled at the start. */
function call(work) {
  if (!running) return;
  try {
    work();
  } catch (error) {
    fail(error);
  }
}

function fitCanvas() {
  const dpr = Math.min(devicePixelRatio || 1, MAX_DPR);
  canvas.width = Math.max(1, Math.round(canvas.clientWidth * dpr));
  canvas.height = Math.max(1, Math.round(canvas.clientHeight * dpr));
  return dpr;
}

let last = 0;

function tick(now) {
  if (!running) return;
  const dt = Math.min(Math.max((now - last) / 1000, 0), MAX_FRAME);
  last = now;
  if ($('list').hidden) {
    call(() => {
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
    return BigInt.asUintN(64, BigInt(query.get('seed') ?? 1));
  } catch {
    return 1n;
  }
}

function startLang() {
  const wanted = query.get('lang') ?? navigator.language;
  return wanted.toLowerCase().startsWith('tr') ? LANG_TR : LANG_EN;
}

async function start() {
  gl = canvas.getContext('webgl2', { antialias: true });
  if (gl === null) throw new Error('This browser has no WebGL2.');
  canvas.addEventListener('webglcontextlost', () => { if (running) fail(new Error('The WebGL context was lost.')); });

  const env = { ...glImports, ...uiImports };
  const { instance } = await WebAssembly.instantiateStreaming(fetch('breakfast.wasm'), { env });
  wasm = instance.exports;
  wasm.__wasm_call_ctors?.();

  lang = startLang();
  document.documentElement.lang = lang === LANG_TR ? 'tr' : 'en';
  const dpr = fitCanvas();
  game = wasm.game_init(startSeed(), lang, canvas.width, canvas.height);
  wasm.game_resize(game, canvas.width, canvas.height, dpr);
  running = true;

  new ResizeObserver(() => {
    const dpr = fitCanvas();
    call(() => wasm.game_resize(game, canvas.width, canvas.height, dpr));
  }).observe(canvas);
  $('lang').addEventListener('click', () => {
    lang = lang === LANG_TR ? LANG_EN : LANG_TR;
    document.documentElement.lang = lang === LANG_TR ? 'tr' : 'en';
    call(() => wasm.game_set_lang(game, lang));
    $('lang').blur();
  });
  last = performance.now();
  requestAnimationFrame(tick);
}

$('open-list').addEventListener('click', () => {
  held.clear();
  $('list').hidden = false;
});
$('close-list').addEventListener('click', () => { $('list').hidden = true; });
$('reload').addEventListener('click', () => location.reload());

start().catch(fail);
