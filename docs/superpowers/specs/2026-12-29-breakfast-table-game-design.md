# Breakfast Table — a portfolio you drive through

Design, 2026-12-29. Status: awaiting approval.

## Intent

A second portfolio site that is a small game. The visitor drives a toy car across a
breakfast table. Driving up to a dish shows one part of the portfolio as text. It should
feel like a toy: pastel, soft, fun to steer for two minutes, and it should show off
graphics programming, written in the Blood language.

## Goals

- Written in **Blood** (https://blood-lang.org), compiled to WebAssembly, running in a browser.
- Deployable to **Vercel** as a static site.
- Toy-like, pastel look. Enjoyable to drive.
- All six portfolio sections reachable by driving: About, Skills, Experience, Projects,
  Education, Contact. Text in Turkish and English, taken from the existing site
  (`D:\Projects\portfolyo\dictionaries\{tr,en}.ts`, `data\profile.ts`).
- Demonstrates: procedural generation, modular architecture, a particle system,
  field of view, planar reflections, UV animation.
- Works with keyboard on desktop and touch on phones (landscape).

## Non-goals (this version)

- Multiplayer, leaderboards, saving progress between visits.
- A rigid-body physics engine. The car and props use simple arcade physics.
- Replacing the existing portfolio site. This is a separate site in a separate repository.

## Anti-goals

- Portfolio text that can only be read by playing well. Every section must be reachable
  in under a minute, and a plain "read as a list" button shows all text without driving.
- A game that is mostly JavaScript with a token amount of Blood.

## Constraints found during the toolchain check

- Blood 0.0.26 is early pre-alpha; Windows support is experimental. It is installed at
  `D:\Tools\Blood`; LLVM 23 (Clang, `wasm-ld`) at `C:\Program Files\LLVM`.
- Proven on this machine: `blood build --target wasm32-unknown-unknown --emit cdylib`
  produces a `.wasm` that Node loads; exported functions, state kept between calls
  (`std.hot` box), the `math` package (`Mat4`, `Vec3`, `Quat`), `std.rand`, `Vec`, and
  calls out to JavaScript all work.
- WebAssembly cannot call WebGL itself, so a JavaScript host file is unavoidable.
  Shaders must be GLSL (WebGL2).
- Blood has no mutable globals: all game state lives in one boxed `Game` value.
- Native `blood test` needs Visual Studio build tools that are not installed; tests run
  with `blood test --engine vm`.
- Vercel's build machines have no Blood compiler: the `.wasm` is built locally and the
  built site is committed/deployed as static files.

## Approaches considered

1. **All in Blood** (chosen by Mehmet). Blood owns game logic and the renderer; JavaScript
   only forwards WebGL calls, input and text to the page. Highest risk, fully a Blood game.
2. Blood core + three.js. Blood simulates, three.js draws. Safer, but half the code and
   all the graphics techniques would be JavaScript.
3. Blood's `ui.web`. Built for app interfaces (panels, labels), not 3D. Does not fit.

## What the visitor sees

```
 ┌──────────────────────────────────────────────────────────┐
 │  3 / 6 discovered            TR | EN        ☰ Read as list│
 │                                                          │
 │            (pancakes)      ~steam~                        │
 │     o salt        ____track____      [toast rack]        │
 │                  /   🚗        \                          │
 │   (egg plate)   |   milk puddle |    (cereal bowl)       │
 │                  \_____________/        🍅 → rolling      │
 │  ┌───────────────────────────┐                           │
 │  │ EXPERIENCE                │                           │
 │  │ Pazarama — 2023 → now …   │         [← →] [gas][brake]│
 │  └───────────────────────────┘                           │
 └──────────────────────────────────────────────────────────┘
```

- Start: the car sits on a start line of sprinkles; a short hint shows the controls.
- A chase camera follows the car. The view widens as speed rises.
- Six **stations**, each a dish, placed along a looping track:

  | Section | Dish |
  |---|---|
  | About | fried-egg plate |
  | Experience | pancake stack with steam |
  | Projects | toast rack (one slice per project) |
  | Skills | salt, pepper and spice set |
  | Education | cereal bowl |
  | Contact | teapot and cup |

- Within a station's radius, a card slides in with that section's text and the dish does
  a small bounce with confetti-like crumbs the first time. Driving away hides the card.
- **Obstacles and toys:** salt and pepper shakers and glasses (solid), sugar cubes and
  olives (knocked away), tomatoes that roll when hit, a butter slick (low grip), a spoon
  ramp (small jump), jam boost strips (speed-up), a fork-and-knife chicane.
- Driving off the table edge: the car drops, poofs, and respawns at the last station.
- HUD: discovered count, language switch, "read as list" (plain text of all sections),
  reset button. After all six: a small celebration and a "new table" button that
  regenerates the table from a new seed.

## The six techniques

| Technique | Where it shows |
|---|---|
| Procedural generation | Table layout from a seed: track loop, station order, obstacle scatter, tablecloth pattern. All meshes (plates, glasses, teapot, car) are built in code, no model files. |
| Modular architecture | A Blood workspace of small packages with one job each (below). |
| Particle system | Crumbs, sugar dust, skid puffs, steam, boost sparkles, respawn poof. One pooled, instanced system. |
| Field of view | Camera FOV widens with speed and narrows at stations; objects outside the view are skipped (frustum culling). |
| Planar reflections | A glossy serving tray and a spilled-milk puddle mirror the scene (scene drawn mirrored into a texture). |
| UV animation | Flowing honey, swirling tea, scrolling arrows on boost strips, drifting steam. |

## Architecture

```
breakfast.wasm (Blood)                      browser host (JS, thin)
┌─────────────────────────────────┐         ┌───────────────────────┐
│ app     exports, Game state     │ exports │ host.js               │
│ world   seed → layout           │◄────────│  load wasm, rAF loop  │
│ car     driving, collisions     │         │  keyboard/touch → app │
│ camera  chase cam, FOV          │ imports │  gl_* → WebGL2        │
│ fx      particles, reflections  │────────►│  ui_* → DOM cards/HUD │
│ mesh    procedural shapes       │         └───────────────────────┘
│ props   dishes, obstacles, car  │
│ gfx     renderer over gl_*      │
│ content portfolio text TR/EN    │
│ core    shared types            │
└─────────────────────────────────┘
```

**Blood workspace** (`workspace.blood`, members under `pkg/`). Dependencies only point downward.

| Package | Job | Depends on |
|---|---|---|
| `host` | The only package with imports: `extern service Gl` (`gl_*`) and `extern service Ui` (`ui_*`) | – |
| `core` | Shared types and small helpers: `Vertex` layout, `MeshData`, `DrawItem`, `Collider`, `Station`, `Input`, `FrameCtx`, pastel palette, easing | `math` |
| `mesh` | Shape builders returning `MeshData`: box, rounded box, cylinder, sphere, torus, lathe (profile spun around an axis), ribbon along a path, merge/transform/tint | `core` |
| `props` | Every object's look, built from `mesh`: car, six dishes, each obstacle, tray, table | `mesh` |
| `world` | Seed → `Layout`: track spline, station positions, obstacle placement with spacing rules, colliders, dynamic props list | `core`, `noise` |
| `car` | Arcade driving, grip/drift, surface effects (butter, boost, ramp), collision against colliders, knockable props, falling and respawn | `core` |
| `camera` | Chase camera, speed-based FOV, station framing, view/projection matrices, frustum planes | `core` |
| `fx` | Particle pool and emitters; UV-animation clocks; reflection plane math (mirrored camera, clip plane) | `core` |
| `gfx` | The renderer over `host.Gl`: shader sources (GLSL strings), mesh upload, instanced draws, passes (shadow → reflection → opaque → reflective surfaces → transparent/particles) | `core`, `host` |
| `content` | Portfolio text in TR/EN as Blood data; which text belongs to which station | `core` |
| `app` | The only package with `@export`s. Owns `Game`, wires the packages per frame, sends UI events to the host | all |

**Host boundary** (the whole JavaScript surface):

- Exports from Blood: `game_init(seed, lang, w, h) -> handle`, `game_resize`, `game_input(handle, steer, throttle, brake, buttons)`, `game_frame(handle, dt)`, `game_set_lang`, `game_regen(seed)`.
- Imports into Blood, `gl_*`: a 1:1 subset of WebGL2 (create/bind buffers, VAOs, programs,
  uniforms, textures, framebuffers, instanced draws). JS keeps a table from integer
  handles to WebGL objects.
- Imports into Blood, `ui_*`: `ui_show_card(station, title, body)`, `ui_hide_card`,
  `ui_set_progress(found, total)`, `ui_toast(text)`, `ui_list_add(title, body)`. Text is
  passed as UTF-8 bytes; JS puts it into DOM elements. HTML/CSS style the card and HUD.
- `host.js` has no game logic. Target: under ~550 lines.

**Per frame** (`app.game_frame`): read input → `car.step` → dynamic props step →
`camera.update` → station proximity → `fx.step` → build draw list (static items cached,
culled against the frustum) → `gfx.render` runs the passes.

**Look:** soft half-Lambert lighting with a rim light, one directional shadow map with
soft edges (fallback: blob shadows under objects if the shadow map misbehaves), pastel
palette defined once in `core`, gradient "kitchen" background, light vignette.

**Determinism:** `world.generate(seed)` is a pure function; the same seed gives the same
table. The seed is shown in the URL (`?seed=`) so a table can be shared.

## Testing

- `blood test --engine vm` unit tests for pure logic: same seed → same layout, stations
  never overlap and are all on the table, track is a closed loop, collision resolution
  never leaves the car inside a collider, particle pool never exceeds capacity, culling
  keeps objects in front of the camera.
- A Node smoke test loads the `.wasm` with stub `gl_*`/`ui_*`, runs 600 frames with
  scripted input, and fails on any trap.
- Manual/browser check: load the page, drive to each station, switch language, phone
  viewport in landscape, check the browser console is clean.

## Delivery

- Repository: `D:\Projects\portfolyo-breakfast` (new, separate from the current site).
- Layout: `pkg/*` (Blood), `web/` (`index.html`, `host.js`, `style.css`), `scripts/build.ps1`
  (builds the wasm into `web/`), `tests/smoke.mjs`, `vercel.json` (static, output `web/`,
  no build step). The built `web/breakfast.wasm` is committed so Vercel can serve it.
- **Team:** the lead (this session) writes `core`, the host boundary, a minimal `gfx`,
  and the build and smoke-test scripts first, so everyone builds against fixed shared
  types. Then five Opus 5.6 high-effort sessions work in parallel, each in its own git
  worktree and owning its own packages:
  1. `mesh` + `props` (shapes and art)
  2. `world` (procedural table)
  3. `car` + `camera` (driving feel, FOV)
  4. `fx` + the `gfx` passes for particles, reflections, UV animation, shadows
  5. `content` + `web/` (cards, HUD, touch controls, language, Vercel config)
  The lead merges their branches into `main`, wires everything in `app`, and verifies.

## Decisions made by the lead (not discussed; correct me if wrong)

- "Field of view" is read as camera FOV that changes with speed, plus frustum culling.
- Portfolio text is shown in HTML over the canvas (crisp, selectable, accessible), with
  the text itself stored in and sent from Blood. Text is not drawn inside the 3D scene.
- Sound was left out at first and added on 2026-12-29: package `sound`, imports `snd_*`, exports
  `game_set_muted` and `game_click`. See "Sound" in `README.md` and the plan's contracts.
- A "read as list" button exists so the portfolio is usable without playing.
- The built `.wasm` is committed to the repository for Vercel.
- The team works in git worktrees and the lead merges their branches into `main`.

## Settled after review (lead's calls unless marked proven)

- **Host imports live in one package, `host`** (added to the table above in spirit: it
  sits beside `core`, holds `extern service Gl` and `extern service Ui`, and is the only
  package with `--allow-undefined`). `gfx` and `app` depend on it with `allow_ffi: true`.
  *Proven:* a two-package workspace with imports declared in `host` and called from an
  `@export` in `app` builds to wasm and runs in Node, including UTF-8 text (`ç`).
- **State pattern** (*proven*): each export does `std.hot.try_box_take<Game>` → work →
  `try_box_put`. If the wasm traps, the host stops the loop and shows the "read as list"
  view with a reload button; that list is filled once at init, so it survives a trap.
- **All cross-package types live in `core`**, including `Layout`, `Track`, `SurfaceZone`
  (butter, boost, ramp), `DynProp`, `MeshId`, `MaterialId`. The lead writes these and the
  public function signatures of every package as compiling stubs before the team starts;
  team sessions fill in bodies and may add private helpers, but change a shared type only
  by asking the lead.
- **Dynamic props:** `world` places them (initial `DynProp` list), `car` simulates them
  (same file family as collisions). Props collide with the car, solid obstacles and the
  table edge, not with each other.
- **Content mapping:** About = `hero` (name, role, summary); Skills = skill groups and
  items from `data/profile.ts` with group titles from the dictionary; Experience =
  company, role, dates, bullets, tech tags; Projects = all six projects, title + one-line
  description + tech; Education = school, degree, years, certificates; Contact = email,
  GitHub, LinkedIn. Text is hand-ported into Blood once (no generator script).
- **Card body format:** a tiny line-based markup sent as one UTF-8 string: `# heading`,
  `- bullet`, `[label](url)` links, `` `tag` `` chips, blank line = paragraph. The host
  turns it into DOM nodes with `textContent` only (no `innerHTML`). The Projects card
  shows all six projects, scrollable; toast slices are decoration.
- **UI strings** (hints, "discovered", button labels, toasts) live in Blood `content` in
  both languages and are sent to the host at init and on `game_set_lang`, which also
  re-sends the open card, the list and the progress.
- **Performance:** target 60 fps on a mid-range laptop, 30 fps on a recent phone. One
  mirrored scene pass serves both reflective surfaces (tray and puddle share the table
  height plane), at half resolution. A quality level (high/low) is chosen at start from
  screen size and a 2-second frame-time probe; low drops the shadow map to blob shadows,
  then reflections to a static sheen. No WebGL2 or no wasm → the list view only.
- **Exports, complete:** `game_init(seed: u64, lang: u32, w: u32, h: u32) -> u64`,
  `game_resize(h, w: u32, h_px: u32, dpr: f32)`, `game_input(h, steer: f32, throttle: f32,
  brake: f32, buttons: u32)` (bit 0 reset, bit 1 honk/boost-hop), `game_frame(h, dt: f32)`,
  `game_set_lang(h, lang: u32)` (0 = TR, 1 = EN), `game_regen(h, seed: u64)`.
  Start language: `?lang=`, else the browser language (Turkish → TR, otherwise EN).
  Start seed: `?seed=`, else a fixed default seed so first-time visitors all see a table
  that is known to look good.
- **Play rules:** the car roams the whole table freely; the track is a guide and gives
  slightly better grip. A station is discovered by being inside its radius at any speed.
  "Reachable in under a minute" is a generator constraint with a test: track length and
  station spacing are bounded so a lap at cruising speed takes under 45 seconds. Phone in
  portrait: a "rotate your phone" hint over the list view.

## Left to the builders

Exact shapes, colours, tuning numbers (speeds, grip, FOV range, particle counts), track
shape rules, card styling, and the GLSL — within the look and behaviour described above.
