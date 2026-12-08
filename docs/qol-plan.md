# Quality-of-life plan for Brawl Arena

## Implemented
- Respawn hover: after a KO the fighter reappears at the spawn point, stays shielded (invulnerable ghost) for espawnHoverTicks (2s) before gravity drops them. Tunable in src/sim/data/tuning.js.
- Match-start local player ping: a pulsing ring is drawn around your fighter for the first ~5s of a fight so you can pick yourself out of a scramble.
- 3-2-1 start countdown: three-second countdown with each number shown at the top for its full second.
- Final-2 timer: announces every second at the top (flash for the last 30s).
- Respawn platform visual: a fading slab is drawn under a hovering fighter.
- Persistent self-indicator arrow above the local fighter.
- Input-buffer cue: queued jump/attack shown near your fighter's feet.
- OUT badge: shown above eliminated fighters.

## Suggested next (Smash-style QoL)
- Stock/respawn counter above eliminated players (respawn timer).
- Camera framing: at fight start, briefly frame all fighters then settle on the local player.
- Practice mode helpers: hitbox/hurtbox toggles, frame-step, respawn reset shortcut.
- Accessibility: high-contrast outlines and a larger HUD scale option.
- Online polish: show ping and a "you are P#" reminder; spectating camera follows the player you control.

## Notes
- src/sim/snapshot.js now serializes inal2/inal2Shown, fixing restore/replay determinism.
