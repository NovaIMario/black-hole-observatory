# Black Hole Observatory: notes for Claude

A black hole you can fly around: every pixel's light is traced through curved spacetime in WebGL 2. Live: https://novaimario.github.io/black-hole-observatory/

## Commands
| Do | Command |
|---|---|
| run it locally | `python -m http.server 8000` |
| test | `node --test` |

## Where to start reading
- `README.md`, "How it works" and "Project layout".

## Going live
Push to `main`: GitHub Actions runs the tests, then publishes the site to GitHub Pages.

## Watch out
- Plain ES modules with no build step and no dependencies. They don't load from `file://`: use a local server, and
  reload without the cache (Ctrl+Shift+R) after an edit.
- `js/physics.js` mirrors the shader `FS_RAY` in `js/shaders.js` step for step: change both together, then test.
- The tests compare with exact formulas of general relativity. If one fails, the code is wrong, not the test.
- Keep the numbers in `README.md` true: measure again when you change what they describe.
- Never commit keys, passwords or `.env` files.
