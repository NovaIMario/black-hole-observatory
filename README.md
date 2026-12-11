# Black Hole Observatory

A black hole you can fly around in the browser. Every pixel follows its own ray of light backward through curved spacetime, recomputed every frame. The lensed disk, the photon ring and the Einstein rings all come out of the physics. None of them is painted on.

**Live: https://novaimario.github.io/black-hole-observatory/**

![A black hole seen from 24 Schwarzschild radii. The far side of the disk is bent up over the shadow, and its underside shows below.](media/hero.jpg)

## What you can do

- **Take the tour.** A 70-second guided flight with captions. It switches light bending off and back on, shows Doppler beaming and the view from above, passes a star behind the hole, and ends hovering just outside the horizon.
- **Click any pixel** to see the path its light took. A diagram shows the ray in its orbital plane, and the text says where the light came from, how far it bent and how much its frequency shifted.
- **Dive in** to 1.3 times the horizon radius. Your clock runs at half speed there, and the sky squeezes into a bright window.
- **Compare real black holes.** The telemetry panel turns the view into numbers for Cygnus X-1, Sagittarius A* and M87*: distance, time dilation, the thrust needed to hover, tidal stretch and the size of the shadow in your sky.
- **Change the physics.** Light bending, Doppler beaming, gravitational redshift, the disk's temperature, size and density, field of view, exposure, glow and ray precision are all live controls.

| | |
|---|---|
| ![Edge-on view](media/edge-on.jpg) | ![Photon path inspector](media/inspector.jpg) |
| Edge on, the far side of the disk shows above and below the shadow. | The inspector traces one pixel's light and says where it came from. |
| ![Einstein ring](media/lensing.jpg) | ![View from 1.3 rs](media/dive.jpg) |
| A star directly behind the hole turns into an Einstein ring. | At 1.3 rs the shadow covers more than half the sky. |

**Mouse:** drag to orbit, scroll to zoom, click to trace a pixel. **Touch:** drag, pinch, tap.
**Keys:** T tour, D dive, C controls, H hide the interface, R reset the view, Esc close.
**Links** open a view directly: [#tour](https://novaimario.github.io/black-hole-observatory/#tour), [#edge-on](https://novaimario.github.io/black-hole-observatory/#edge-on), [#top-down](https://novaimario.github.io/black-hole-observatory/#top-down), [#dive](https://novaimario.github.io/black-hole-observatory/#dive), [#companion](https://novaimario.github.io/black-hole-observatory/#companion).

## How it works

Units: the Schwarzschild radius rs = 1 and c = 1.

**Light paths.** Light follows null geodesics of the Schwarzschild metric, whose shape obeys u″ + u = (3/2)u² with u = 1/r. The shader integrates the flat-space equation x″ = −(3/2)h²x/r⁵, where h = |x × x′| is conserved. It has exactly the same orbits and is cheap to step: RK4 with steps of about 0.18 radians of sweep, about 22 steps per ray on average in the default view. When a ray leaves the scene, a closed-form weak-field integral supplies the rest of its bend.

**Camera.** The camera hovers at fixed r. Its view directions map to coordinate directions by shrinking the radial part by sqrt(1 − 1/r). With that mapping, the shadow's size follows Synge's formula and covers exactly half the sky at the photon sphere (1.5 rs).

**Disk.** The disk is thin, with the standard thin-disk temperature profile T ∝ r^(−3/4) (1 − sqrt(r_in/r))^(1/4). Its gas orbits at v = sqrt(1 / (2(r − 1))), which is half the speed of light at the innermost stable orbit (3 rs). Where a ray crosses the disk, the shader applies the relativistic Doppler factor and the gravitational shift, together called g. Because I_ν/ν³ is conserved along a ray, a blackbody at temperature T seen with shift g is exactly a blackbody at gT. The color and brightness therefore come from Planck's law at gT, integrated against the CIE 1931 color matching functions.

**Rendering.** Everything runs in WebGL 2 fragment shaders:

1. A procedural star field and Milky Way are baked once into a cubemap.
2. The ray tracer renders into a half-float HDR target.
3. A bloom chain runs on that image (13-tap downsample, tent upsample).
4. ACES tone mapping and dithering produce the final picture.

The resolution adapts to hold about 60 fps. On an Intel Arc 130V laptop GPU it runs at or near full resolution at 1440×900.

`js/physics.js` runs the same integrator as the shader, step for step, in JavaScript. The inspector uses it to draw a pixel's path, and the tests use it to check the shader's numbers.

## Checked against theory

`node --test` runs 21 tests in about a second, and CI runs them before every deploy. They compare the integrator, the frequency shifts and the color model with closed-form results:

| Check | Compared with | Measured | Test bound |
|---|---|---|---|
| Shadow edge seen from 3, 8 and 24 rs | Synge's formula | under 2×10⁻⁹° | 0.001° |
| Same, with the Fast / Balanced / Precise GPU presets | Synge's formula | 4×10⁻⁴° / 8×10⁻⁵° / 9×10⁻⁶° | 0.001° |
| Bending of light passing at 20, 50 and 200 rs | GR deflection series to 4th order | 7×10⁻⁵, 2×10⁻⁶, 4×10⁻⁸ relative¹ | 2×10⁻⁴, 10⁻⁵, 10⁻⁶ |
| Starlight grazing the Sun | Einstein's 4GM/c²R | 1.7512″ | 10⁻⁴″ |
| Default view, Balanced preset | the same rays with 18× finer steps | mean 0.05′, max 1.4′ | mean 0.1′, max 3′ |
| Closed-form tail for rays stopped at 30 rs | integrating out to 3000 rs | mean 0.13′, max 0.45′ | mean 0.25′, max 1′ |
| Doppler shift of gas at the innermost stable orbit | √3 toward you, 1/√3 away, √0.75 across | machine precision | 10⁻¹² |
| Blackbody colors from 2000 to 10,000 K | the Planckian locus | within 0.0025 in x and y | 0.003 |
| Thrust to hover far from a 1 M☉ hole | Newton's GM/R² | 1.3×10⁻⁵ relative | 10⁻⁴ |

¹ At 20 rs the difference is mostly the series' own truncation error.

## Project layout

```
index.html        page markup
style.css         styles
js/main.js        renderer, camera, tour, photon inspector, telemetry panel, controls
js/physics.js     light-path integrator (mirrors the shader), Doppler and gravitational shifts
js/shaders.js     GLSL: procedural sky, ray tracer, bloom, tone mapping
js/blackbody.js   Planck's law × CIE 1931 color lookup table
js/telemetry.js   real-world numbers for the telemetry panel
js/sound.js       ambient Web Audio drone that follows the blueshift
test/             node --test suites
```

## Running it locally

There is no build step. ES modules don't load from `file://` URLs, so serve the folder:

```
python -m http.server 8000
```

Then open http://localhost:8000. You need a browser with WebGL 2: any recent Chrome, Edge, Firefox or Safari. Run the tests with `node --test` (Node 20 or newer).

The console exposes `window.observatory`. For example, `observatory.set('bend', 0)` switches light bending off, and `observatory.Tour.start()` starts the tour.

## Limits

- The black hole doesn't spin. Real ones do, which drags spacetime around with them and flattens one side of the shadow (the Kerr metric).
- The disk is thin and bright. The gas around Sagittarius A* and M87* is a hot, thick, faint flow, so their real images look different from this one.
- The camera hovers at a fixed distance. A camera in orbit or falling in would see the sky shifted by its own motion.
- Brightness goes through a display exposure curve, so the image isn't calibrated in physical units.

## Credits

- CIE color matching function fits: Wyman, Sloan and Shirley, *Simple Analytic Approximations to the CIE XYZ Color Matching Functions*, JCGT 2013.
- Bloom downsample: Jorge Jimenez, *Next Generation Post Processing in Call of Duty: Advanced Warfare*, SIGGRAPH 2014.
- ACES tone-mapping fit: Stephen Hill.
- pcg3d hash: Jarzynski and Olano, *Hash Functions for GPU Rendering*, JCGT 2020.
- Shadow size: J. L. Synge, *The Escape of Photons from Gravitationally Intense Stars*, 1966.
- Fonts: Cormorant Garamond and IBM Plex, from Google Fonts.
