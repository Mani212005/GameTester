import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { buildSync } from 'esbuild';

// Bundle the real VoxelWorld (TypeScript, extensionless imports, three.js) and run it
// against a stub canvas so the greedy mesher can be exercised without a browser.
const root = new URL('..', import.meta.url).pathname;
const bundle = buildSync({
  stdin: {
    contents: "import * as THREE from 'three'; import { VoxelWorld } from './src/minecraft/VoxelWorld'; export { THREE, VoxelWorld };",
    resolveDir: root,
    loader: 'ts',
  },
  bundle: true,
  write: false,
  platform: 'node',
  format: 'esm',
  logLevel: 'silent',
}).outputFiles[0].text;

const noop = () => {};
const ctx = { fillStyle: '', strokeStyle: '', lineWidth: 1, fillRect: noop, strokeRect: noop, drawImage: noop };
globalThis.document = { createElement: () => ({ width: 16, height: 16, getContext: () => ctx }), addEventListener: noop, pointerLockElement: null };
globalThis.window = { addEventListener: noop };
const { THREE, VoxelWorld } = await import(`data:text/javascript;base64,${Buffer.from(bundle).toString('base64')}`);

// Golden digests recorded from the previous (number[]-based) mesher, so the typed-array
// mesher is held to byte-identical geometry.
const GOLDEN = {
  terrain: '694ebd9dcf89a2e349e04016e1fd080c18db607e35ec89f411b1dff196622693',
  edited: '5bc691177438fc363a5e5bd76b4415fab03c939020fa0ba30c913f1f06b8bb17',
  reseeded: 'e894adfc88ab841a1ee517c6cda256bd518c4f87697bac9f6f1c3f953553dcfa',
  dense: [
    'random:7e4a448355f10a72fbd489da1ef6172a4b712a94fa994e32e61b1fe2d9238a09',
    'checker:c344cb03d3a60e915600e7f9cf7679cf6839ef2fe186ed600e49b28506575c3b',
    'solid:83b420478e937dd50371bc1a530046447700defdcf119bf993e1e19a8ffbb915',
    'empty:7322a1dfe0a749b3189d77d6c68bc8504fb85015f9c7c39211836d133d2abf09',
  ],
};

// Digest of everything a renderer consumes: per-chunk vertex attributes, index buffer
// (including its integer width) and mesh placement, in a stable chunk order.
function digest(world) {
  const hash = createHash('sha256');
  const chunks = [...world.chunks.entries()].sort(([a], [b]) => (a < b ? -1 : 1));
  for (const [key, chunk] of chunks) {
    hash.update(`${key}|${chunk.mesh ? 'mesh' : 'empty'}|`);
    if (!chunk.mesh) continue;
    const geo = chunk.mesh.geometry;
    for (const name of ['position', 'normal', 'uv']) {
      const attr = geo.getAttribute(name);
      hash.update(`${name}:${attr.itemSize}:${attr.array.constructor.name}:${attr.count}|`);
      hash.update(Buffer.from(attr.array.buffer, attr.array.byteOffset, attr.array.byteLength));
    }
    const index = geo.index.array;
    hash.update(`index:${index.constructor.name}:${index.length}|`);
    hash.update(Buffer.from(index.buffer, index.byteOffset, index.byteLength));
    hash.update(`${chunk.mesh.position.x},${chunk.mesh.position.y},${chunk.mesh.position.z}|`);
  }
  return hash.digest('hex');
}

function rng(seed) {
  let state = seed;
  return () => {
    state = (state * 1103515245 + 12345) & 0x7fffffff;
    return state / 0x7fffffff;
  };
}

test('greedy mesh of the generated terrain is unchanged', () => {
  const world = new VoxelWorld(new THREE.Scene());
  assert.equal(digest(world), GOLDEN.terrain);
});

test('greedy mesh after scripted edits, liquid steps and a reseed is unchanged', () => {
  const world = new VoxelWorld(new THREE.Scene());
  const next = rng(4242);
  for (let i = 0; i < 400; i++) {
    const x = Math.floor(next() * 80 - 40);
    const y = Math.floor(next() * 36 - 2);
    const z = Math.floor(next() * 80 - 40);
    world.setBlock(x, y, z, Math.floor(next() * 7));
    if (i % 100 === 0) world.updateLiquids();
  }
  assert.equal(digest(world), GOLDEN.edited);
  world.resetWorld(77);
  assert.equal(digest(world), GOLDEN.reseeded);
});

test('dense chunks (random, checkerboard, solid, empty) mesh unchanged, including 32-bit indices', () => {
  const world = new VoxelWorld(new THREE.Scene());
  const next = rng(99);
  const fill = (type) => {
    world.deferRebuild++;
    for (let x = 0; x < 16; x++) for (let z = 0; z < 16; z++) for (let y = 0; y < 32; y++) world.setBlock(x, y, z, type(x, y, z));
    world.deferRebuild--;
    world.rebuildWorld();
  };
  const seen = [];
  for (const [name, type] of [
    ['random', () => Math.floor(next() * 7)],
    ['checker', (x, y, z) => ((x + y + z) % 2 ? 3 : 0)],
    ['solid', () => 1],
    ['empty', () => 0],
  ]) {
    fill(type);
    seen.push(`${name}:${digest(world)}`);
  }
  // The checkerboard needs more than 65535 vertices, so three.js must have used Uint32 indices.
  fill((x, y, z) => ((x + y + z) % 2 ? 3 : 0));
  assert.equal(world.chunks.get('0,0').mesh.geometry.index.array.constructor.name, 'Uint32Array');
  assert.deepEqual(seen, GOLDEN.dense);
});
