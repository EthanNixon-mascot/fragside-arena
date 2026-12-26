# Fragside Arena 2: Rebuild Plan (v2)

A fast-paced **1v1 / 2v2 arena FPS** modeled on CS:GO, CS2 and Valorant, built with **three.js**. It has an authoritative 128-tick server, Steam accounts through fragside.com, ranked queues, monthly ladders, and an admin panel.

> [!IMPORTANT]
> Nothing below has been built yet. I'll start once you approve, and all work happens on branches with PRs. Nothing is committed to `main`.

---

## 1. Honest review of the current build (BUILD 1.6)

| Area | State | Why it missed |
|---|---|---|
| Netcode / multiplayer | **None.** The whole game runs in the browser. | It started as a single-player vertical slice. 1v1/2v2 queues can't be added on top of that. |
| Accounts / ranking / admin | None | No backend at all |
| Map | `BoxGeometry` blocks with textures on them | It looks like a prototype, and box colliders can't carry **materials** for penetration |
| Viewmodels | Four FP guns from different sources, each with a different scale, held in place by per-gun offset hacks | That's why the AK sits low and fingers/thumbs clip. The grips were never *authored* per weapon. |
| Third-person grip | A procedural lerp between the hands, not IK | Hands drift off the gun |
| Bot | Waypoint graph, simple aiming | No cover or peek logic, so it feels scripted |
| Gunplay | Spray tables, recoil crosshair, tracers | **No penetration, no material system, no hitbox regions on the animated pose** |
| Movement / input / settings | Solid (Source-style accel, counter-strafe, raw input, rebinding incl. mouse wheel) | **Worth salvaging** |

**Recommendation (you approved it):** build a **fresh monorepo** on a new branch in `fragside-arena2`. Carry over the movement code, spray tables, input/keybind system, settings and Docker/Caddy deploy. Rewrite everything else around a shared, server-authoritative simulation.

> [!NOTE]
> PR #1 (BUILD 1.6) is already on `main` (merge commit `2ab3600`), so arena2.fragside.com gets 1.6 the next time you run the deploy command. It stays live as the interim build until v2 replaces it.

The **old `apps/arena`** (raw WebGL, at arena.fragside.com) in the `fragside` repo is **left alone for now**. v2 lives entirely on arena2.fragside.com.

---

## 2. Game design (locked from your answers)

| Item | Spec |
|---|---|
| Modes | **1v1 Ranked**, **2v2 Ranked** (party with a friend), **vs Bot** (unranked), **Training** (multi-bot range), **Private match** (room code) |
| Format | **MR12**: first to **13** rounds wins, sides switch after round 12. **60 s round timer** (most rounds end in under 30 s), 5 s freeze time. |
| Overtime | At **12–12**, short **MR3 overtime**: first to 4 overtime rounds wins, sides switch after 3. If it reaches 3–3, another overtime starts. **A match can never end in a draw.** |
| Economy | None. **Each round you pick your weapon** during freeze time (radial pick menu); a pistol is always the sidearm. Full armor and helmet every round. |
| Win condition per round | Eliminate the other side. On timeout, the side with more total HP remaining wins, then the side that dealt more damage. |
| Exit | **ESC menu → "Leave match"** always works. It returns you to the main menu (ranked shows an abandon warning). |

### Weapon roster (CS:GO-calibrated starting values; tunable live in admin)

| Weapon | Dmg | RPM | Mag | Armor pen | **Penetration power** | Notes |
|---|---|---|---|---|---|---|
| AK-47 | 36 | 600 | 30 | 77% | **2.0** | One-tap headshot through a helmet |
| M4A1 | 33 | 666 | 30 | 70% | **2.0** | Easier spray, no one-tap through a helmet |
| AWM (sniper) | 115 | 41 | 5 | 97% | **2.5** | Scoped (2 zoom levels), inaccurate unscoped, slows you |
| Desert Eagle | 53 | 267 | 7 | 93% | **2.0** | One-tap headshot |
| USP-S / Glock | 35 / 30 | 352 / 400 | 12 / 20 | 50% / 47% | **1.0** | Default sidearm |
| MP5-SD | 27 | 750 | 30 | 62% | **1.0** | Fast running speed, forgiving spray |

Hit groups: head ×4, chest/arms ×1, stomach ×1.25, legs ×0.75. Each weapon also has range falloff.

### Bullet penetration (CS-style, material-based)

Every surface in the map carries a **material tag**. Each shot is ray-traced through the map's BVH, and for every wall it measures the **entry→exit thickness**. Penetration power drops by `thickness × materialResistance`; when it runs out, the bullet stops. Damage is reduced by the same factor.

| Material | Resistance | Impact FX / sound |
|---|---|---|
| Glass | 0.2 | Shatter decal |
| Drywall / plaster | 0.5 | Dust puff |
| Wood | 0.6 | Splinters |
| Sheet metal | 1.0 | Sparks, metallic ping |
| Brick | 1.6 | Red dust |
| Concrete | 2.0 | Grey chips |
| Thick steel / ground | ∞ | Sparks, no penetration |

A wallbang shows a distinct **hit-marker style**, and the **kill feed shows a penetration icon**.

### Gunplay feel
- **Fixed spray pattern** per weapon (30-shot table) plus small random spread. First shot is accurate when standing still; moving, jumping and fast counter-strafing affect accuracy the way they do in CS.
- **The crosshair follows recoil.** It sits where the next bullet will land (CS2-style recoil crosshair) and also widens with bloom. You can turn it off for a static crosshair.
- **Tracers** (every 1–3 shots, depending on weapon), **hit markers** (separate visuals and sounds for body, headshot and kill, plus the "tink" of a helmet hit), and impact decals per material.
- **Training mode**: a multi-bot range with stationary, strafing and peeking bots. It includes a **spray-pattern overlay**, a wall that keeps your last spray's impacts, a per-weapon pattern viewer, and toggles for infinite ammo and slow motion.

---

## 3. Architecture

```mermaid
flowchart LR
  subgraph Browser["Browser - three.js client"]
    C["Client: render, prediction, interpolation, UI"]
    W["Web Worker: local server sim for vs Bot / Training"]
  end
  subgraph VPS["Existing VPS - Docker on fragside_fragside network"]
    CAD["fragside-caddy (TLS)"]
    GS["arena-server: Node + uWebSockets.js, 128-tick rooms in worker_threads, matchmaker, bots, Steam login, REST API"]
    WEBA["arena web: static client + /profile, /leaderboard, /ladder, /admin"]
    PG[("fragside Postgres: shared users table + own 'arena' schema")]
    RD[("fragside Redis: queues, parties, presence")]
  end
  C -- "https + wss://arena2.fragside.com" --> CAD --> GS
  CAD --> WEBA
  GS --> RD
  GS --> PG
```

Everything is served from **arena2.fragside.com**: the game, profile, leaderboard, ladder and admin panel. The fragside repo and arena.fragside.com are **not touched**.

### Repository: new separate repo `EthanNixon-mascot/fragside-arena`
v2 lives in its **own new GitHub repo**, as you asked. The old `fragside-arena2` repo (BUILD 1.6) stays as-is for reference. All work goes on feature branches with PRs, never `main`.
```
packages/shared/   # deterministic sim used by BOTH client & server
  movement/        # CS:GO movement constants & PlayerMove (ported from current PlayerController)
  collision/       # three-mesh-bvh capsule-vs-trimesh, material-tagged triangles
  weapons/         # defs, spray tables, spread, penetration solver, damage model
  hitboxes/        # capsule hitboxes posed from (stance, yaw, pitch, anim phase)
  protocol/        # binary snapshot/input encoding, delta compression
apps/client/       # three.js + Vite: renderer, viewmodel, audio, UI/menus, input
apps/server/       # game server, rooms, lag compensation, matchmaker, bot AI, persistence
tools/assets/      # Blender/gltf-transform pipeline: compress, validate, collision+material export
deploy/            # Dockerfile(s), compose, setup.sh (one-command deploy, same as today)
```

### Netcode (CS-grade hit registration)
- **128-tick authoritative server.** Clients send inputs every tick, and each packet repeats the last 3 inputs in case one is lost. The server simulates, then sends delta-compressed snapshots at 128 Hz (it falls back to 64 Hz automatically on bad connections).
- **Client-side prediction + reconciliation** for your own movement, so it feels instant like local play. Other players are rendered with **interpolation** (about 2 ticks plus an adaptive jitter buffer).
- **Lag compensation:** the server keeps about 250 ms of hitbox history and **rewinds** to the moment the shooter saw. "If it was on your screen, it hit" (the CS/Valorant model). Rewind is capped so high-ping players can't shoot people around corners.
- **Transport:** binary WebSocket through Caddy. The protocol is transport-agnostic so WebTransport/UDP can be added later.
- Every room runs in its own `worker_thread`. A 2v2 sim tick should cost well under 0.5 ms, so one VPS can host many concurrent matches. The load test in Phase 6 will confirm this.
- **vs Bot / Training** run the **same server code in a Web Worker** inside your browser: zero latency, no server load, and it works offline.

### Steam login (same accounts as fragside.com, no changes to the fragside repo)
- arena2.fragside.com gets its own **"Login with Steam"** button. The arena server handles Steam OpenID itself and reuses the existing `STEAM_API_KEY` from the VPS `.env`. Steam remembers you, so for most players it's one click.
- The Steam account resolves to the **same row in fragside's existing `users` table** (matched on `steam_id64`). Fragside and Arena therefore share one identity, one name and one admin role. If a player has never visited fragside.com, the arena creates their row the same way fragside-api does.
- The session is an HttpOnly cookie on arena2.fragside.com, and the WebSocket authenticates with it.
- **Name customization** happens on the arena profile page. It writes to the shared `fragside_alias` and the alias history, following fragside's existing alias rules, so your name matches on fragside.com.
- All arena-specific data (ratings, seasons, matches, bans, weapon configs, cosmetics) lives in its own **`arena` Postgres schema**. Fragside's tables are never modified, only read, apart from the user row and alias.

### Ranking, leaderboards, monthly ladder
- **Glicko-2** rating per mode (1v1 and 2v2 kept separate), shown as an ELO-style number. **ELO carries over forever; it never resets.** Matchmaking uses rating plus uncertainty, and the search window widens the longer you wait.
- **Leaderboards**: all-time ELO board per mode.
- **Monthly ladder seasons** are created automatically on the 1st. **The ladder resets every month** (ladder points: win +, loss −, with a small activity bonus). Rules are editable in admin.
- **ELO graph on each profile**: one point per month (your ELO at month end), so you can see where you were last month, plus a detailed in-month line.
- **Ladder rewards** are cosmetics; the exact form is still open. The plan builds a small **cosmetics system** with **weapon skins** (re-textured weapon materials) and **UI stickers/badges** (shown on profile, scoreboard and kill card). Admin assigns them as rewards for top-N finishes each month, with a placeholder reward set to start.
- Match history: K/D, ADR, HS%, wallbang kills, per-weapon stats.

### Matchmaking & parties
- Redis-backed queues for **1v1** and **2v2**. A **party** is formed by invite link or code. A 2v2 party queues together against another duo; solo players can also fill.
- Match found → a 10 s **Accept** prompt → room spins up → loading screen → warmup → match.
- **Reconnect** to an in-progress match, and an abandon penalty (escalating cooldown) for ranked.

### Admin panel (`arena2.fragside.com/admin`, gated by fragside's existing `role = 'admin'`)
1. **Seasons**: monthly ladder seasons (dates, point rules, top-N reward cosmetics).
2. **Moderation**: ban/mute players (with duration), view player reports, view audit log.
3. **Live weapon tuning**: damage, RPM, spray scale, spread, penetration power, material resistances. Changes are versioned and applied to servers between matches, and you can roll back.
4. **Maps and queues**: map rotation and enable/disable for 1v1, 2v2, vs Bot and Training.
5. **Match history and server monitoring**: live rooms, players online, tick time (p50/p99), CPU, plus match search and replay of rating changes.

---

## 4. Bots ("challenging, not cheating")
- Bots run **on the same code path as players**: they send inputs, obey the same LOS and penetration rules, and get no wallhacks. They react only to what they could see or hear.
- **Navmesh** generated from the map collision (recast-navigation-js). Behaviors: hold angle, peek / jiggle-peek, strafe-and-counter-strafe before shooting, crouch-spray at range, retreat to cover when low, push after a kill. In 2v2, the bot pair splits up and crosses angles.
- **Human-like aim**: a reaction time of 180–320 ms, a flick that overshoots and then corrects, imperfect spray control that gets worse later in the spray, and accuracy that suffers when the bot is moving or flashed by damage.
- Difficulty levels: **Recruit / Regular / Veteran (default) / Elite**. Veteran is meant to feel like a solid matchmaking opponent, not an aimbot.

---

## 5. Art & "feels like a real game"

### Assets (free CC0/CC-BY only, credited in-game)
- **Maps**: one high-quality launch map, built as a real 3D environment rather than boxes. It's a compact symmetrical courtyard/warehouse duel layout made from **CC0 modular kits** (Poly Haven, ambientCG and Kenney-style PBR, re-textured realistically), assembled and baked in **Blender headless**. Every mesh is tagged with a material for penetration and footstep sounds, and each map has a dedicated collision mesh. A second map comes after launch.
- **Characters**: fully humanoid, rigged operators (two factions). They share one skeleton driven by a **locomotion blend tree** (idle, walk, run, crouch-walk, jump, strafe), with an upper-body aim offset (pitch/yaw) and **two-bone IK** that locks both hands onto the weapon's grip sockets. The current BAMEN/VOSTOK models are candidates; I'll scout better CC-BY soldiers too.
- **First-person**: **one arm rig for all weapons, at one scale**. Each weapon gets an authored **grip pose** (fingers wrapped, thumb on the grip or stock) plus draw, idle sway, fire, reload and inspect animations. **Priority source**: free CC-BY FP weapon packs that already include matching arms and animations. Fallback: re-target and re-pose them in Blender.
- **Process gate:** before I integrate anything, I'll send you an **asset gallery** of turntable renders and first-person screenshots for each gun, both factions and the map. You approve the look first.

### Clipping guarantees
- An automated **viewmodel QA render** for every weapon and animation frame from fixed cameras. I check each one myself before showing you.
- Hands are attached to grip sockets by IK both in first person and on third-person models, so a hand can't float off the gun or pass through it.

### Making it feel like a game, not a website
- A boot flow with a branded loading screen showing real progress. A **3D main menu** with your operator and weapon on a lit stage, ambient music and UI sounds.
- **Play enters fullscreen and pointer lock.** ESC opens an in-game overlay (resume, settings, leave match), never the browser page.
- Rendering: AgX/ACES tone mapping, SMAA, subtle bloom on muzzle flashes, color grading, baked lightmaps and probes on the map, and dynamic shadows on players only. Graphics presets (Low to Ultra).
- Audio: HRTF positional sound, footsteps per material, weapon tails that change indoors vs outdoors, distance filtering. Hit/kill sounds are prioritized so they're never drowned out.
- HUD: kill feed, round timer, score, damage report after each round, MVP card, end-of-match summary with your rating change.
- Settings: sensitivity with **CS2/Valorant conversion**, FOV, raw input, a crosshair editor (style, gap, outline, recoil-follow on/off), and full rebinding including **mouse wheel up/down**.
- **Frame rate:** browsers cap rendering to your monitor's refresh rate (e.g. 144/240/360 Hz). The simulation runs at a locked 128 Hz and mouse input is applied every frame, so aiming stays smooth at any refresh rate.

---

## 6. Phases & milestones

Each phase ends with a **PR you can play**. Once you merge it, re-running the one-command deploy puts it on **arena2.fragside.com**. The first v2 phase replaces BUILD 1.6 there.

| Phase | Scope | You can test |
|---|---|---|
| **0. Foundations** | New `fragside-arena` repo, monorepo, shared sim package, protocol skeleton, CI (typecheck + unit tests), asset pipeline, Docker deploy to arena2.fragside.com (Caddy route unchanged) | Builds and CI are green |
| **1. Core gameplay (local)** | Movement port, BVH collision, MR12 + overtime round flow, weapon pick, all 6 weapons with recoil crosshair, tracers, hit markers, **penetration + materials**, ESC/leave flow, settings & binds. Graybox map with real materials | Full match vs a basic bot in the browser |
| **2. Art pass 1** | Asset gallery for approval, then viewmodels (one rig, authored grips), operators with IK, launch map art, post-FX, audio | Looks and feels like a game |
| **3. Bots + Training** | Navmesh bot AI with difficulty levels, multi-bot training range, spray overlay | vs Bot and Training modes are complete |
| **4. Netcode** | Authoritative 128-tick server, prediction and reconciliation, interpolation, lag compensation, private room codes, reconnect | Play a friend by code over the internet |
| **5. Accounts + matchmaking** | Steam login on arena2 (shared fragside users), name customization, 1v1/2v2 queues, parties, accept prompt, abandon penalties | Real ranked queues |
| **6. Ranking + admin + launch** | Glicko-2 ELO, leaderboards, monthly ladder, ELO graph, match history, cosmetics (skins/stickers) + season rewards, admin panel (5 areas), load test | Full launch on arena2.fragside.com |

### How each phase is verified
- **Unit tests** on the shared sim: movement constants against CS:GO reference values, deterministic spray replay, penetration math (known thickness × material → expected damage), hitbox posing, overtime/no-draw round logic.
- **Netcode tests** with simulated latency, jitter and packet loss (50/100/150 ms, 2% loss). Every server-confirmed hit must match what the client saw within the rewind window.
- **Headless bot-vs-bot soak runs** on the server: 100+ matches, checking for no stuck bots, no wall shots and stable tick time.
- **Visual QA galleries** (screenshots I review myself) for viewmodels, characters and the map before every art PR.
- **Load test**: N concurrent simulated 2v2 rooms on the VPS, keeping p99 tick time under 2 ms.

---

## 7. Risks (stated up front)
- **First-person animation quality** is the biggest risk. Free packs vary, and I'm authoring in headless Blender without hand-keyed animation. The mitigation is to source packs that include arms and animations, plus the approval gallery. If free assets can't reach the bar for a weapon, I'll tell you rather than ship something broken.
- **Browser limits**: WebSocket runs over TCP (lag compensation hides most of the cost), frame rate is capped to the monitor's refresh rate, and pointer lock needs a click.
- **VPS capacity at 128 tick** is likely fine, but the load test will confirm it before launch.

---

## 8. Decisions (resolved with you)
| # | Topic | Decision |
|---|---|---|
| 1 | Hosting / staging | Everything is on **arena2.fragside.com**; there's no separate staging domain |
| 2 | Old arena.fragside.com | Left alone for now; it is not replaced or redirected |
| 3 | Repo | **New separate repo `fragside-arena`**. The fragside repo is not modified; the arena handles its own Steam login against the shared users table |
| 4 | Ties | **MR3 overtime, repeated until there's a winner.** Matches never draw. |
| 5 | Ladder rewards | Cosmetics (weapon skins and/or UI stickers), with the exact set decided later. The system supports both. |
| 6 | Reset | **Ladder resets monthly; ELO carries over** (monthly ELO graph) |
