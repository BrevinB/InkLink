// Assemble tools/wasm/orb-match.wat -> apps/web/public/orb-match.wasm (committed, ~400 bytes).
import { readFileSync, writeFileSync } from 'node:fs';
import wabtInit from 'wabt';

const wabt = await wabtInit();
const src = new URL('./wasm/orb-match.wat', import.meta.url);
const out = new URL('../apps/web/public/orb-match.wasm', import.meta.url);
const mod = wabt.parseWat('orb-match.wat', readFileSync(src, 'utf8'), { simd: true });
const { buffer } = mod.toBinary({});
writeFileSync(out, buffer);
console.log(`✓ orb-match.wasm ${buffer.length} bytes`);
