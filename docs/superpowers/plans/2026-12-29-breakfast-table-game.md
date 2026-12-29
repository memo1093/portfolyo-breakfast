# Breakfast Table Game Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A browser game, written in Blood and compiled to WebAssembly, where a toy car drives over a breakfast table and portfolio text appears at six dishes.

**Architecture:** One Blood workspace of small packages compiled into a single `web/breakfast.wasm`. Blood owns game logic and the WebGL2 renderer; `web/host.js` only forwards `gl_*` calls, input and `ui_*` text. Task 0 builds a playable grey-box with every package present behind fixed signatures; Tasks 1–5 then replace package bodies in parallel.

**Tech Stack:** Blood 0.0.26 (`D:\Tools\Blood\bin`), LLVM 23 (`C:\Program Files\LLVM\bin`), Blood packages `math` and `noise`, WebGL2 + GLSL ES 3.00, Node (build script, smoke test, static server), Vercel static hosting.

**Spec:** `docs/superpowers/specs/2026-12-29-breakfast-table-game-design.md` — read it first; this plan does not repeat it.

## Global Constraints

- All game logic and rendering decisions are in Blood. `web/host.js` has no game logic and stays under ~550 lines.
- Only package `host` declares `extern service`s; only package `app` has `@export`s.
- Cross-package types live in `core`. After Task 0, a shared type or a public signature changes only via the lead.
- No model, texture or font files: meshes and patterns are generated in code.
- Text reaches the page as UTF-8 via `ui_*`; the host builds DOM with `textContent`, never `innerHTML`.
- Languages: 0 = TR, 1 = EN. Section ids: 0 About, 1 Skills, 2 Experience, 3 Projects, 4 Education, 5 Contact.
- Tests run with `blood test --engine vm` (native tests cannot link on this machine).
- The built `web/breakfast.wasm` is committed.
- Commit messages end with: `Co-Authored-By: Claude Opus 5.6 <noreply@anthropic.com>`

## Blood on this machine: what the lead already proved

Read `D:\Tools\Blood\share\blood\guide\{language,ffi,packages,traps,ownership,effects,style}.md` before writing Blood (also `blood guide <topic>`). API lookup: grep `D:\Tools\Blood\share\blood\skill\std.sig` and `pkg.sig`, or `blood map --sig 'math.*'`.

- Shell setup (bash): `export PATH="/d/Tools/Blood/bin:/c/Program Files/LLVM/bin:$PATH"`.
- Build from the workspace root: `blood build app --target wasm32-unknown-unknown --emit cdylib -o web/breakfast.wasm`. Fast feedback: `blood check`.
- External deps (`Dep { name: "math", source: .Blood, caps: [] }`) need `blood pkg lock` once; commit `package.lock`.
- Imports declared in `host` and called from `app` work when `app` (and any package in between) lists `Dep { name: "host", allow_ffi: true }` and `host` has `ffi: Ffi { symbols: ["gl_*", "ui_*", "snd_*"], common: Link { ld_flags: ["--allow-undefined"] } }`. `app` needs `ffi: Ffi { symbols: ["game_*"] }` for its exports.
- A function that calls a service declares it: `fn f() needs { host.Gl }`.
- No mutable globals. Each export does `let .Some(g) = std.hot.try_box_take<Game>(h) else { return }` … `let _ = std.hot.try_box_put<Game>(h, move g)`; `game_init` returns `std.hot.box_new(Game { .. })`.
- Slices cross the boundary as `(ptr, len)`: Blood `data: [f32]` is JS `(p, n)` → `new Float32Array(memory.buffer, p >>> 0, n >>> 0)`. Strings: pass `std.bytes.of_str(s).view_of()` as `[u8]`. Re-create typed-array views after any call that may grow memory.
- JS side: imports are under module `env`; call `exports.__wasm_call_ctors?.()` once; scratch memory via `exports.blood_alloc(n, 16) >>> 0`; `u64` is `BigInt`.
- Syntax traps hit so far: one statement per line; no `as` (use `.to_u32()`, `.to_f32()`); `let` is already mutable; enum values are `.Variant`; no arithmetic overloads (`a.add(b)`, `m.mul(n)`); integer overflow traps.
- `math` has `Vec2/3/4`, `Mat3/4`, `Quat`, `Mat4.perspective_rh_no`, `look_at_rh`, `from_scale_rotation_translation`, `try_inverse`. `std.f32` has `sin cos sin_cos atan2 sqrt lerp smoothstep clamp`. `std.rand.seeded(seed)` gives `Rng` with `unit_f32`, `range_f32`, `below`.

## File Structure

```
workspace.blood                 Workspace { members: ["pkg/*"] }
pkg/host/     host.blood        extern services Gl, Ui, Snd
pkg/core/     types.blood       shared structs/enums    palette.blood  colours, easing
pkg/mesh/     build.blood       MeshBuilder, transforms  shapes.blood  box, cylinder, sphere, torus, lathe, ribbon
pkg/props/    *.blood           one file per family: car, dishes, obstacles, table
pkg/world/    generate.blood    seed → Layout            track.blood   closed spline
pkg/car/      drive.blood       car step                 collide.blood colliders, dyn props
pkg/camera/   camera.blood      chase cam, FOV, frustum
pkg/fx/       particles.blood   pool + emitters          anim.blood    UV clocks, reflection math
pkg/gfx/      renderer.blood    passes                   shaders.blood GLSL sources     gpu.blood  mesh upload, programs
pkg/content/  en.blood tr.blood text                     cards.blood   card markup per section
pkg/sound/    sounds.blood      synthesis    music.blood  the tune    director.blood  what plays when
pkg/app/      app.blood         exports, Game, frame loop
web/          index.html host.js style.css breakfast.wasm
scripts/build.mjs               sets PATH, runs blood build → web/breakfast.wasm
scripts/serve.mjs               static server for web/ on a port from argv
tests/smoke.mjs                 loads wasm with stub env, runs 600 frames
vercel.json  package.json  .gitignore  README.md  package.lock
```

Every package has its tests in a sibling `*_tests.blood`.

## Shared contracts — as built in Task 0

These match the code in `pkg/` exactly. A shared type or public signature changes only via the lead. All names below are `pub`; constants are in capitals.

```
VERTEX_FLOATS = 11                       // u64; pos3, normal3, uv2, color3
MeshData   { verts: Vec<f32>, indices: Vec<u32> }
PropKind   enum: Car, Wheel, Table, Track, EggPlate, Pancakes, ToastRack, SpiceSet, CerealBowl, Teapot,
                 Salt, Pepper, Glass, SugarCube, Olive, Tomato, Butter, Spoon, BoostStrip, Fork, Knife,
                 Tray, MilkPuddle, HoneyJar, StartLine, TeaSurface, HoneySpill
           PropKind.index(k) -> u32, PROP_KIND_COUNT: u32, PROP_KINDS: [PropKind; 27] in index order
Material   enum: Matte, Glossy, Glass, Cloth, Honey, Tea, BoostArrows, Mirror, Milk
           Material.index(m) -> u32, MATERIAL_COUNT: u32, MATERIALS: [Material; 9]
DrawItem   { mesh: u32, material: Material, model: math.Mat4, tint: math.Vec3 }
ColliderShape enum: Circle, Box
Collider   { shape: ColliderShape, pos: Vec2, radius: f32, half: Vec2, yaw: f32, height: f32 }
SurfaceKind enum: Cloth, Track, Butter, Boost, Ramp
SurfaceZone { kind: SurfaceKind, pos: Vec2, half: Vec2, yaw: f32 } ;  SurfaceZone.contains(z, p: Vec2) -> bool
Station    { section: u32, pos: Vec2, radius: f32, yaw: f32 }
Track      { points: Vec<Vec2>, width: f32 }            // closed loop, evenly spaced, first point not repeated
Placed     { kind: PropKind, pos: Vec3, yaw: f32, scale: f32, tint: Vec3 }
DynProp    { kind: PropKind, pos: Vec3, vel: Vec3, yaw: f32, roll: f32, radius: f32, mass: f32, awake: bool }
Layout     { seed: u64, half_x: f32, half_z: f32, track: Track, stations: Vec<Station>, statics: Vec<Placed>,
             colliders: Vec<Collider>, zones: Vec<SurfaceZone>, dyn_props: Vec<DynProp>,
             spawn: Vec2, spawn_yaw: f32, mirror_zones: Vec<SurfaceZone> }
Input      { steer: f32, throttle: f32, brake: f32, buttons: u32 }      // steer −1..1; BUTTON_RESET, BUTTON_HOP
CarState   { pos: Vec3, yaw: f32, pitch: f32, roll: f32, vel: Vec3, speed: f32, steer: f32, wheel_spin: f32,
             drift: f32, surface: SurfaceKind, airborne: bool, falling: bool, respawned: bool }
CameraState{ eye: Vec3, target: Vec3, fov_y: f32, aspect: f32, view: Mat4, proj: Mat4, view_proj: Mat4 }
ParticleKind enum: Crumb, SugarDust, SkidPuff, Steam, Sparkle, Poof
           ParticleKind.index(k) -> u32, PARTICLE_KIND_COUNT: u32, PARTICLE_KINDS: [ParticleKind; 6]
EmitRequest{ kind: ParticleKind, pos: Vec3, vel: Vec3, count: u32 }
PARTICLE_FLOATS = 9                      // u64; pos3, size, rgba, ParticleKind.index as f32
Hit        { prop: Option<PropKind>, pos: Vec3, speed: f32 }   // what the car struck; prop None is a solid
Quality    enum: High, Low
```

Added in `core` so that packages built in parallel agree on sizes and directions:

```
prop_size(k: PropKind) -> Vec3           // half width, full height, half length at scale 1
station_prop(section: u32) -> PropKind ; SECTION_COUNT = 6
TABLE_HALF_X, TABLE_HALF_Z, TABLE_THICKNESS, MIRROR_Y, CAR_RADIUS, WHEEL_RADIUS, WHEEL_X, WHEEL_Z
TEA_OFFSET: Vec3                         // middle of the tea in the teapot's cup, from the teapot's origin
forward(yaw) -> Vec3 ; yaw_of(d: Vec2) -> f32 ; ground(p: Vec3) -> Vec2 ; lift(p: Vec2, y) -> Vec3
to_local(p: Vec2, pos: Vec2, yaw) -> Vec2 ; from_local(l: Vec2, pos: Vec2, yaw) -> Vec2
approach(rate, dt) -> f32 ; ease_in_out(t) ; ease_out(t) ; pastel colours (CREAM, PEACH, …)
```

Public signatures (bodies are grey-box in Task 0, real in Tasks 1–5):

```
mesh.MeshBuilder.new() -> MeshBuilder ;  .finish(move b) -> core.MeshData
  .box(mut b, center: Vec3, half: Vec3, color: Vec3)
  .rounded_box(mut b, center: Vec3, half: Vec3, radius: f32, color: Vec3)
  .cylinder(mut b, base: Vec3, radius: f32, height: f32, segments: u32, color: Vec3)
  .sphere(mut b, center: Vec3, radius: f32, segments: u32, color: Vec3)
  .torus(mut b, center: Vec3, radius: f32, tube: f32, segments: u32, color: Vec3)
  .lathe(mut b, profile: [Vec2], segments: u32, color: Vec3)
  .ribbon(mut b, path: [Vec2], width: f32, y: f32, color: Vec3)
props.build(kind: core.PropKind) -> core.MeshData
props.material(kind: core.PropKind) -> core.Material
props.track_mesh(track: core.Track) -> core.MeshData
world.generate(seed: u64) -> core.Layout
world.station_at(l: core.Layout, p: Vec2) -> Option<u32>            // section id if inside a radius
world.nearest_on_track(track: core.Track, p: Vec2) -> (Vec2, f32)   // point, yaw along the loop; added
car.new_car(l: core.Layout) -> core.CarState
car.step(mut c: core.CarState, inp: core.Input, l: core.Layout, mut dyn: Vec<core.DynProp>,
         mut emits: Vec<core.EmitRequest>, mut hits: Vec<core.Hit>, dt: f32)   // appends to emits and hits
camera.new_camera(aspect: f32) -> core.CameraState
camera.update(mut cam: core.CameraState, car: core.CarState, focus: Option<Vec2>, dt: f32)
camera.visible(cam: core.CameraState, center: Vec3, radius: f32) -> bool
fx.Particles.new(capacity: u32) -> Particles ; fx.Particles.step(mut p, emits: [core.EmitRequest], dt: f32)
fx.Particles.write(p, mut out: Vec<f32>)                            // appends PARTICLE_FLOATS per live particle
fx.ambient(l: core.Layout, time: f32, mut emits: Vec<core.EmitRequest>)   // steam etc.
fx.mirror_view(cam: core.CameraState, plane_y: f32) -> core.CameraState
gfx.Renderer.new(quality: core.Quality) -> Renderer needs { host.Gl }
gfx.Renderer.destroy(move r) needs { host.Gl }                      // deletes everything the renderer made
gfx.Renderer.upload(mut r, slot: u32, m: core.MeshData) needs { host.Gl }
gfx.Renderer.resize(mut r, w: u32, h: u32) needs { host.Gl }
gfx.Renderer.render(mut r, f: gfx.Frame) needs { host.Gl }
     gfx.Frame { camera: core.CameraState, mirror_camera: core.CameraState, items: [core.DrawItem],
                 particles: [f32], time: f32, mirror_y: f32 }
sound.Sound enum, sound.SOUNDS in index order, loops first ; sound.Sound.index(s) -> u32 ; SAMPLE_RATE = 22050
sound.render(s: Sound) -> Vec<f32>                                  // mono, −1..1
sound.Director.new(c: core.CarState) -> Director
sound.Director.step(mut d, c: core.CarState, throttle: f32, hits: [core.Hit], dt: f32, mut out: Vec<Play>)
sound.Director.loops(d) -> [Loop; 4]
sound.discovery(section: u32, all: bool) -> Vec<Play> ; sound.click() -> Play
     sound.Play { sound: Sound, gain: f32, rate: f32, pan: f32 } ; sound.Loop { sound: Sound, gain: f32, rate: f32 }
host.Snd.load(id, sample_rate, samples: [f32]) ; .play(id, gain, rate, pan) ; .set_loop(id, gain, rate) ; .set_master(gain)
     = "snd_load", "snd_play", "snd_loop", "snd_master"
exports: game_set_muted(h: u64, muted: u32) ; game_click(h: u64)    // besides those in the spec
content.card_title(section: u32, lang: u32) -> str ;  content.card_body(section: u32, lang: u32) -> str
content.ui_text(key: content.UiKey, lang: u32) -> str ;  content.UI_KEYS: [UiKey; N] ; LANG_TR, LANG_EN
```

Conventions the packages rely on:

- **Axes:** y is up, the driving surface is y = 0, and a table `Vec2` is (x, z). Yaw 0 faces +z and grows towards +x, so turning right makes yaw smaller.
- **Meshes** (Task 1) fit `core.prop_size`, stand on y = 0 over the origin and face +z, with counter-clockwise front faces. The wheel's axle lies along x. The table mesh is `TABLE_THICKNESS` tall; `app` lowers it so its top is y = 0. `app` places the four wheels, so the `Car` mesh has none. The `Teapot` mesh includes the cup, whose tea lies at `TEA_OFFSET` with the rim a little above it. `TeaSurface` is only the disc of tea (material `Tea`), and `HoneySpill` a flat puddle (material `Honey`); `HoneyJar` is `Glossy`.
- **Layout** (Task 2): `statics` holds everything visible that never moves: each station's dish (`core.station_prop(section)`, at the station's `pos`), solid obstacles, the visuals of butter, boost, ramp and mirror zones, `HoneySpill` beside a `HoneyJar`, and `StartLine`. `app` adds the table, track, car, wheels, `dyn_props` and the `TeaSurface` in the teapot's cup itself. A dish appears once only: `app` finds it by its kind to make it bounce.
- **Car** (Task 3): `BUTTON_RESET` and `BUTTON_HOP` are set only on the frame they were pressed. `car.step` puts a lost or reset car back at `spawn` and sets `respawned`. `app` knows which stations were visited, so it then moves the car to the track beside the last one, along with any particles requested within 4 units of `spawn` in that step. Positive `pitch` puts the nose down, positive `roll` lifts the car's left side, and the wheels tilt with the body. `DynProp.roll` turns a prop about its local x axis through its centre, `radius` above `pos`.
- **Camera** (Task 3): `app` sets `cam.aspect`; `camera.update` must use it. When `car.respawned` is true, jump instead of easing.
- **Effects** (Task 4): `app` calls `fx.ambient` 30 times per second of game time whatever the frame rate. `app` emits `Crumb` and `Sparkle` when a dish is found, and a `Sparkle` now and then over each undiscovered dish, because `fx.ambient` can't know which those are.
- **Renderer** (Task 4): mesh slots are `PropKind.index` values. `items` holds what the main or the mirrored camera can see. `app` starts at `High`. It drops to `Low` once if the first `game_resize` reports a screen under 500 CSS pixels on its shorter side, or if the first 2 seconds run below 40 fps: it calls `Renderer.destroy`, then `Renderer.new(.Low)` and uploads every mesh again. `destroy` must delete every WebGL object, which the smoke test checks. Extend `destroy` along with `new`.
- **Sound** (added later): `game_init` renders and loads every sound, then sets the master gain. Each frame, after `visit_stations`, `app` gives the director the car, the throttle and that frame's hits, plays the one-shots it returns and passes on all four loops. A muted game calls neither `play` nor `set_loop`, and has a master gain of 0. The page decides only whether its audio context runs: after a gesture, while the game runs, is visible and isn't muted. Page buttons call `game_click`, not `game_input`, because the button may stop the frames.
- **Interface text** (Task 5): `app` sends every entry of `UI_KEYS`, numbered by its place in the list, so keys can be added without touching `app`. `game_init` sends the texts and the list before its first WebGL call, so the list is there even if the renderer fails. `ToastFound` and `ToastAll` must stay. Keep `UI_KEYS` in `web/host.js` in the same order.
- **Sizes** passed to `game_init` and `game_resize` are drawing-buffer pixels. The page calls `game_resize` right after `game_init`, and `dpr` is buffer pixels per CSS pixel.

## Review Focus

1. A wasm trap mid-frame (overflow, bounds) → page must fall back to the list view, not freeze. Test: Task 0 smoke test + Task 5 host test with a throwing `game_frame`.
2. Any seed, including 0 and `u64` max → a valid table (stations on the table, no overlap). Test: Task 2 property test over 200 seeds.
3. Huge or zero `dt` (tab was in the background) → car must not tunnel or produce NaN. Test: Task 3 `step` with `dt` 0 and 5.0.
4. Canvas resized to zero or very wide → no NaN matrices, no GL errors. Test: Task 0 smoke test calls `game_resize(h, 0, 0, 1)`.
5. Turkish characters (ç ğ ı İ ö ş ü) in cards → shown intact. Test: Task 5 checks byte-exact round trip through the stub `ui_show_card`.

---

### Task 0: Foundation and grey-box (one session, on `main`, before all others)

**Files:** everything in File Structure, in grey-box form.

**Produces:** the contracts above as compiling Blood; a page where a box-car drives on a flat table past six box-stations and cards appear.

- [ ] **Step 1:** `workspace.blood`, all `package.blood` files with the dependency arrows from the spec's package table, `blood pkg lock`, `.gitignore` (ignore Blood caches/`node_modules`, keep `web/breakfast.wasm`), `package.json` with scripts `build` → `node scripts/build.mjs`, `test` → `blood test --engine vm` then `node tests/smoke.mjs`, `dev` → `node scripts/serve.mjs 5173`.
- [ ] **Step 2:** `core` types exactly as in Shared contracts, with tests: `PropKind.index` values are unique and `< PROP_KIND_COUNT`; `Material.index` likewise.
- [ ] **Step 3:** `host.blood`: `Gl` covering what a forward renderer with FBOs and instancing needs (shader/program, uniform 1i/1f/3f/4f/mat4, buffers, VAO, attrib pointer + divisor, textures, framebuffers, viewport, clear, enable/disable, blend, depth, cull, drawElements, drawArraysInstanced, drawElementsInstanced); `Ui`: `show_card(section: u32, title: [u8], body: [u8])`, `hide_card()`, `set_progress(found: u32, total: u32)`, `toast(text: [u8])`, `list_clear()`, `list_add(title: [u8], body: [u8])`, `set_text(key: u32, text: [u8])`, `log(text: [u8])`.
- [ ] **Step 4:** `web/host.js` implementing every `gl_*`/`ui_*` import (integer handle tables), keyboard (WASD/arrows, R reset, space), resize with DPR, rAF loop with `dt` clamped to 0.1, trap → stop loop and show list view; `index.html`, minimal `style.css`.
- [ ] **Step 5:** Grey-box bodies for every signature: `mesh` box + cylinder only; `props.build` returns a tinted box/cylinder per kind; `world.generate` flat table 120×80 units, oval track, six stations evenly on the oval, a dozen obstacles, 8 sugar cubes; `car.step` simple velocity + circle collisions; `camera.update` fixed-offset follow; `fx` particle pool that works but only `SkidPuff`; `gfx` one lit forward pass (vertex colour × tint, half-Lambert) plus point-sprite particles; `content` two-line placeholder per section in TR and EN.
- [ ] **Step 6:** `app.blood`: the six exports from the spec, `Game` struct, frame loop in the spec's order, static draw items cached, culling via `camera.visible`, card show/hide on station enter/leave, progress, list filled at init.
- [ ] **Step 7:** `tests/smoke.mjs`: instantiate with stub `env` that counts calls; `game_init(1n, 1, 800, 600)`; 600 frames of throttle + alternating steer; `game_resize(h,0,0,1)`; `game_set_lang`; `game_regen`. Pass = no exception, `> 0` draw calls per frame, `ui_show_card` called at least once, `ui_set_progress` total = 6.
- [ ] **Step 8:** `npm run build && npm test` green; open the page via `npm run dev`, confirm the car drives and a card appears; console clean. Commit `web/breakfast.wasm`. Update Shared contracts in this file if any name changed. Write `README.md` (setup, build, test, package map).

### Task 1: Shapes and art — `pkg/mesh`, `pkg/props`

**Consumes:** `core.MeshData`, `core.PropKind`, `core.Material`, palette. **Produces:** real bodies for the `mesh` and `props` signatures.

- [ ] Tests first (`mesh_tests.blood`, `props_tests.blood`): every shape has `verts.len() % 11 == 0`, indices in range and a multiple of 3, unit-length normals (±0.01); `lathe` with a closed profile is watertight at the seam; every `PropKind` builds a non-empty mesh under 20 000 vertices whose bounding box sits on `y >= 0`.
- [ ] Implement `rounded_box`, `sphere`, `torus`, `lathe`, `ribbon`, `merge`, `transform`, `tint`.
- [ ] Model every `PropKind` in the pastel, chunky toy style of the spec; the car has separate `Wheel` mesh; `Table` includes a patterned tablecloth via vertex colours and UVs; `Track` follows `core.Track`.
- [ ] UVs on `Honey`, `Tea`, `BoostArrows`, `Milk`, `Mirror` surfaces run 0..1 along the flow direction (Task 4 scrolls them).
- [ ] `npm test`, look at every prop in the browser, commit.

### Task 2: Procedural table — `pkg/world`

**Consumes:** `core.Layout` and friends, `noise`, `std.rand`. **Produces:** real `world.generate`, `world.station_at`.

- [ ] Tests first: same seed → identical `Layout` (compare every field); over seeds `0, 1, …, 199, u64 max`: six stations with sections 0–5 each once, all stations and statics inside the table with 4-unit margin, station centres ≥ 18 units apart, no collider within a station radius or within 6 units of `spawn`, track closed and 180–330 units long (lap under 45 s at cruise 8 u/s), every station within `width × 1.5` of the track, `mirror_zones` has the tray and the milk puddle, at least one each of Butter/Boost/Ramp zones.
- [ ] Track: closed Catmull-Rom loop through jittered control points on a noisy oval, resampled evenly; stations at spread arc lengths, offset to alternating sides.
- [ ] Scatter obstacles with rejection sampling by family rules (solid shakers/glasses near track edges, sugar-cube clusters, olive trails, tomatoes on slopes of the track, fork-and-knife chicane, spoon ramp aligned to track direction, boost strips on straights).
- [ ] `npm test`, view seeds 1–5 in the browser via `?seed=`, commit.

### Task 3: Driving and camera — `pkg/car`, `pkg/camera`

**Consumes:** `core.CarState`, `Input`, `Layout`, `DynProp`, `EmitRequest`, `CameraState`. **Produces:** real `car.*`, `camera.*`.

- [ ] Tests first: full throttle for 3 s on cloth reaches 85–100 % of top speed and never exceeds it; no input → stops within 4 s; steering at speed changes yaw, at rest does not; after any step the car is outside every solid collider; `dt = 0` changes nothing, `dt = 5.0` gives finite values and no tunnelling through a shaker; butter lowers lateral grip; boost raises speed above normal top speed then decays; leaving the table sets `falling`, then `respawned` at the nearest visited station or `spawn`; a hit sugar cube gains velocity and comes to rest; FOV at rest 55° ± 2, at top speed 72° ± 3, changing smoothly (≤ 40°/s); `visible` true for a point ahead, false behind.
- [ ] Car: arcade bicycle model with separate forward/lateral grip, drift value, fixed sub-steps of 1/120 s, body pitch/roll from acceleration, ramp hop, emits `SkidPuff`/`Crumb`/`SugarDust`/`Poof`/`Sparkle` requests.
- [ ] Dyn props: circle bodies with friction and rolling `roll` angle; collide with car, solids, table edge.
- [ ] Camera: spring-damped chase, look-ahead with speed, eases toward `focus` at stations (narrower FOV), frustum test from `view_proj`.
- [ ] `npm test`, drive in the browser until it feels good, commit.

### Task 4: Effects and renderer — `pkg/fx`, `pkg/gfx`

**Consumes:** `core.DrawItem`, `Material`, `EmitRequest`, `CameraState`, `host.Gl`. **Produces:** real `fx.*`, full `gfx.Renderer`.

- [ ] Tests first: pool never exceeds capacity and recycles oldest; each `ParticleKind` dies after its lifetime; `write` emits `PARTICLE_FLOATS × live` floats; `mirror_view` of a camera at height `h` over plane `y` has eye at `2y − h` and maps a point on the plane to the same clip position as the main view.
- [ ] Particles: per-kind size/colour/gravity/drag curves, instanced soft quads; `fx.ambient` emits steam at Pancakes/Teapot and sparkles at undiscovered stations.
- [ ] Renderer passes: shadow map (High) or blob shadows (Low) → mirrored scene into a half-res FBO with a clip plane → opaque → `Mirror`/`Milk` surfaces sampling the reflection with Fresnel and a gentle ripple → transparent `Glass` → particles. Toy shading per spec: half-Lambert, rim, pastel gradient background, vignette.
- [ ] UV animation driven by `time` in the material shaders: `Honey` slow flow, `Tea` swirl, `BoostArrows` fast scroll, `Milk` ripple, steam sprite drift.
- [ ] Smoke test still passes with stub GL; check `gl.getError()` stays clean in the browser (debug flag in host), both qualities; commit.

### Task 5: Content, page and deploy — `pkg/content`, `web/`, `vercel.json`

**Consumes:** `host.Ui`, text from `D:\Projects\portfolyo\dictionaries\{tr,en}.ts` and `data\profile.ts`. **Produces:** real `content.*`, finished page.

- [ ] Tests first: every section × language has non-empty title and body; TR bodies contain the expected Turkish letters byte-exact after passing through a stub `ui_show_card`; card markup uses only `# `, `- `, `[label](url)`, `` `tag` ``, blank lines; every `UiKey` has both languages. Host test (Node + a tiny DOM stub or pure functions): markup → node list; a throwing `game_frame` switches to list view.
- [ ] Port the six sections per the spec's content mapping; UI strings as `UiKey`s.
- [ ] `host.js` markup renderer (DOM nodes, `textContent`, links `rel="noopener"` `target="_blank"`), card and HUD styling in the pastel toy look, language switch, "read as list" panel, reset, "new table", `?seed=`/`?lang=` handling, touch controls (left stick steer, right gas/brake), portrait "rotate" hint, quality probe, no-WebGL2/no-wasm fallback, `<title>`/meta/OG tags, `prefers-reduced-motion` respected in CSS.
- [ ] `vercel.json`: static output `web/`, no build command, long cache for `.wasm` with correct `application/wasm` type.
- [ ] Check desktop and a phone-landscape viewport in the browser, commit.

### Task 6: Integration (lead)

- [ ] Merge the five branches into `main`; resolve `app` wiring; rebuild; `npm test`.
- [ ] Browser pass against the spec's manual checklist; fix or send back.
- [ ] Final `web/breakfast.wasm` commit; Vercel deploy instructions in `README.md`.
