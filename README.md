# Breakfast Table

**Play it: [portfolyo-breakfast.vercel.app](https://portfolyo-breakfast.vercel.app/)**

A portfolio you drive through: a toy car on a breakfast table, with a card of text at each of six dishes. The game and its renderer are written in [Blood](https://blood-lang.org) and compiled to WebAssembly. `web/host.js` passes WebGL2 calls, sound, input and text between the wasm module and the page.

## Setup

- Blood 0.0.26 and LLVM (clang, `wasm-ld`). The scripts look in `D:\Tools\Blood\bin` and `C:\Program Files\LLVM\bin`; set `BLOOD_BIN` and `LLVM_BIN` if yours are elsewhere.
- Node 20 or newer. There are no npm dependencies.

## Commands

| Command | Does |
|---|---|
| `npm run build` | Builds `web/breakfast.wasm`. Commit it: Vercel serves it as it is. |
| `npm test` | Runs the Blood tests and `tests/smoke.mjs`, which plays the built wasm against a stub page. Build first. |
| `npm run dev` | Serves `web/` at http://localhost:5173/ |

Page options: `?seed=5` picks the table, `?lang=tr` or `?lang=en` the language, and `?debug` logs WebGL errors after every frame.

For quick feedback, put both `bin` folders on `PATH` and run `blood check`.

## Packages

| Package | Job |
|---|---|
| `host` | Every import from the page: `host.Gl`, `host.Ui`, `host.Snd`, and WebGL constants in `host.gl` |
| `core` | Shared types, prop sizes, palette, easing, table geometry |
| `mesh` | `MeshBuilder` and its shapes |
| `props` | The mesh and material of each `PropKind` |
| `world` | Seed to `Layout`, and questions about it |
| `car` | Driving, collisions, knocked props |
| `camera` | Chase camera and culling test |
| `fx` | Particles, ambient effects, mirrored camera |
| `gfx` | The renderer |
| `sound` | Makes every sound and the music, and decides what plays when |
| `content` | Card and interface text in Turkish and English |
| `app` | The exports, the `Game` value and the frame loop |

The design and plan are in `docs/superpowers/`. The plan's "Shared contracts" section lists every public signature and the conventions the packages rely on.

## Sound

`pkg/sound/sounds.blood` makes every sound when the game starts, mostly with Blood's `audio.sfx`; `music.blood` holds the tune as notes. That takes about 30 ms and 3.8 MB of samples, 3 MB of them music. `director.blood` compares the car with the frame before, takes the hits `car.step` reports, and returns what to play. `app` passes that to `host.Snd`.

- **Tuning:** loudness and pitch are in `director.blood`, the colour of a sound in `sounds.blood`, and the volume of everything is `MASTER` in `pkg/app/audio.blood`. Every sound's samples peak at 0.9, so only gains set the balance.
- **The page** creates the audio context at the first key press, touch or click. It runs only while the game does: not when muted, in a hidden tab, or behind the list. One-shots asked for while it sleeps are dropped.
- **Mute** is stored as `muted` in `localStorage`. A muted game asks for no sounds and the page makes no audio context.
- **A new sound** goes in `Sound`, `SOUNDS`, `Sound.index` and `render`. The page needs no change.

## Blood notes

Learned with Blood 0.0.26 on Windows.

**Tools**

- `blood check` takes about 1.5 s, all tests 4 s and a wasm build 4 s. `blood --all-errors check` lists every error instead of the first few.
- A package folder with no `.blood` source file besides `package.blood` fails the whole workspace.
- Tests need `--engine vm`: native tests can't link here. Run one with `blood test --engine vm -k "part of its name"`.
- `blood lint` prints advice about large `Copy` structs (`CameraState`, `DrawItem`). They are `Copy` on purpose.

**Language**

- Tests sit in `*_tests.blood` in the package's own namespace, so they can call `priv` functions: `test "name" { assert x == y }`. Helpers there are plain `fn`s.
- `priv fn name` is visible to every file of its package. `priv fn Type.name` is visible only in its own file, so share helpers as free functions.
- `mut` is repeated at the call, `f(mut v)`, but not on a method's receiver: `v.push(x)`. `f(mut g.car, g.layout, mut g.emits)` is fine, because separate fields don't conflict.
- A `Vec<T>` parameter without `mut` or `move` is borrowed. You can read and loop over it, but storing it needs `.clone()`.
- A `Vec<T>` passes as a `[T]` argument as it is. For a struct field or an `extern` call, write `v.view_of()`.
- A struct can hold `[T]` views, as `gfx.Frame` does, while nothing changes the `Vec`s behind them.
- `for x in xs` borrows, `for x in mut xs` edits in place, and `v.retain { x => keep(x) }` filters.
- `v[i] = x` works for `Copy` values. `let x = v[i]` is a view of the element.
- A list literal needs a type from somewhere: `for a in [0.0f32, 1.0]`.
- Counting set bits is `x.popcount()`.
- Integer arithmetic traps on overflow, including `u32` below 0. Float to integer conversion never traps; it stops at the limits, and NaN gives 0.
- `std.f32.clamp(x, lo, hi)` traps if `lo > hi`.
- GLSL goes in `r#"..."#`. `#version 300 es` must come directly after the opening quote.
- A function that calls the page needs `needs { host.Gl }`, and so does everything that calls it. Only `app`, `gfx` and `host` are allowed to.

## Notes for specialists

Findings from the Task 0 review, for whoever replaces each part. The plan's conventions list has the rest.

**Shapes and art**

- The grey-box teapot is a box with a separate cup, so the tea can be seen. The real mesh needs its cup at `core.TEA_OFFSET` too.

**Car and camera**

- Positive `pitch` puts the nose down, and positive `roll` lifts the car's left side. `app` tilts the wheels with the body.

**Effects and renderer**

- `host.Gl` was tried in a browser with depth textures (16, 24 and 32F), a shadow comparison, a colour and depth-renderbuffer framebuffer, polygon offset, colour mask and instanced quads. No calls are missing for those. A depth-only framebuffer needs no draw-buffer call.
- `sampler2DShadow` needs `TEXTURE_COMPARE_MODE` set to `COMPARE_REF_TO_TEXTURE`, and its own `precision highp sampler2DShadow;` line. Filter 32F depth with `NEAREST`.
- Whatever `Renderer.new` or `upload` creates, `Renderer.destroy` must delete. The smoke test counts.

**Page**

- `event.target.closest` in the key handler throws when the target is `window` or `document`.
- Driving keys are ignored while a button or link has focus, so clicking a link in a card stops the car from driving away. Exempt only Space and Enter.
- Ask for `alpha: false` in `getContext`. Blended pixels otherwise let the page's background through.
- Setting the canvas size inside `ResizeObserver` may flicker, because it clears the frame just drawn. Setting a flag and resizing at the start of `tick` avoids that.
- Without WebGL2 the list is empty, because the page stops before it loads the wasm. `game_init` fills the list before its first WebGL call, so it can be called with stub `gl_*` imports. With no wasm at all, the page needs text of its own.
- In landscape on a phone (844×390) the card covers the car.
- Keep the `game_resize` call right after `game_init`: it is how phones start at low quality.
- Every import `pkg/host/host.blood` declares must stay in `host.js`; the smoke test checks.

## More Blood notes (from the specialists)

- `blood test 'file'` can silently leave out some of that file's tests (it reports `omitted=N`). Run the whole workspace before trusting a pass.
- `--show-output` is refused with `--engine vm`, and `dbg` doesn't print there. A failing `assert` prints the values and locals instead.
- `std.f32.min(NaN, x)` returns `x`, so a division by zero can pass unnoticed as a normal number.
- `g(mut r, xs[r.below(3)])` is refused: take the value in a `let` first.
- A long test can stop with `step_budget_exceeded`: split it into several tests.
- Test helpers that call `assert_eq` need `needs { std.test.Asserts }`, and so do their callers.
- Slices have no `reverse`.
- A multi-line `r#"..."#` string keeps its indentation and line endings, so card text starts at column 0 and files keep LF endings.
- The VM runs tests one at a time; the world property tests and the sound tests make `npm test` take a minute and a half.
- `audio.sfx` is a package of its own: list it beside `audio` in `deps`, or `audio.sfx.Track` is unbound.
- `audio.sfx.Track` holds interleaved stereo at any sample rate, and builds for wasm without imports. `audio.CytomicSvf` takes no sample rate; use `audio.sfx.biquad_bandpass` at rates other than 48 kHz.
- A closure for a `fn(mut T)` parameter may not capture anything. Pass the value itself instead of a closure that needs a local.
- Numbers in a tuple that a `match` returns need a suffix, `(kind, 0.5f32)`: the slot doesn't give them a type.
- `*_tests.blood` files share names with their package and each other, so a test helper can clash with a `priv fn`.
- Synthesis is about a thousand times slower in the VM than in wasm, so the smoke test checks the music's samples and the unit tests only its score.

## After changing text or code

Run `npm run build`, then `node tests/page.mjs --update` (refreshes `web/fallback.json`), then `npm test`, and commit `web/breakfast.wasm` and `web/fallback.json`.
