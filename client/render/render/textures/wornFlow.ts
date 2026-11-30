/**
 * Textures that flow slower when worn (kofi): the Fire cape's lava (40, also on the Fire max cape) and the
 * Infernal cape's (59, also on the Infernal max cape) scroll at their cache speed in the world, but on a
 * cape that strobed. Divisor of their scroll on actors (players and NPCs), by texture id; written into the
 * material table's spare row-1 column and read by the actor shaders.
 */
// kofi (2026-11-06): 4 -> 8 -> 16 -> 64 -> 128 (the most is 255: stored in a byte), and flowing the other way (the
// shaders reverse any worn flow with a slowdown set).
/**
 * Textures that scroll slower in the world (on scenery and the ground), by texture id: divisor of
 * their cache scroll speed, written into the material table's spare row-5 column and read by the
 * scene shaders (main.vert). Texture 34 is the gold sparkle on magic trees' leaves.
 */
// kofi (2026-11-07): magic tree sparkle 4 -> 64 slower; raise it until it looks right (max 255).
// 2026-11-13: 64 froze it on the cache-242 build (the earlier values never reached the running client).
// Now in QUARTER steps like the capes: flow ÷ (value / 4), 4 or 0 = cache speed. Texture 34 scrolls at cache
// speed 2: 8 (÷2) gives one loop every ~2.5 s, in the cache's own direction. Lower = faster.
export const WORLD_FLOW_SLOWDOWN: ReadonlyMap<number, number> = new Map([
    [34, 8],
]);

// 2026-11-13: 128 froze both capes on the cache-242 build. Now in QUARTER steps: the flow is divided by
// value / 4 (4 = cache speed, 8 = half speed, 0 = cache speed). Fire cape lava (40) scrolls at cache speed 2,
// Infernal (59) at 1, so 8 (÷2) and 4 (cache speed) give both one loop every ~2.5 s. Lower = faster.
// Worn capes now flow in the cache's own direction (the reversal is gone from the actor shaders).
export const WORN_FLOW_SLOWDOWN: ReadonlyMap<number, number> = new Map([
    [40, 8],
    [59, 4],
]);
