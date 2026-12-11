import * as THREE from 'three';
import { BlockType, BLOCK_DEFINITIONS, Vector3D, VoxelWorldState } from './types';
import { createTextureAtlas } from './textures';

const CHUNK_SIZE = 16;
const CHUNK_SIZE_Y = 32;

// Chunk extent and block-array stride per axis (0: X, 1: Y, 2: Z); index = x + z * 16 + y * 256.
const CHUNK_DIMS = [CHUNK_SIZE, CHUNK_SIZE_Y, CHUNK_SIZE];
const BLOCK_STRIDE = [1, CHUNK_SIZE * CHUNK_SIZE, CHUNK_SIZE];

// Reused by every chunk build so a re-mesh allocates only the final geometry buffers.
const MESH_SCRATCH = {
  mask: new Int8Array(CHUNK_SIZE_Y * CHUNK_SIZE),
  maskBlock: new Uint8Array(CHUNK_SIZE_Y * CHUNK_SIZE),
  positions: new Float32Array(12 * 1024),
  normals: new Float32Array(12 * 1024),
  uvs: new Float32Array(8 * 1024),
  indices: new Uint32Array(6 * 1024),
  grow() {
    const grown = <T extends Float32Array | Uint32Array>(a: T): T => {
      const b = new (a.constructor as new (n: number) => T)(a.length * 2);
      b.set(a);
      return b;
    };
    this.positions = grown(this.positions);
    this.normals = grown(this.normals);
    this.uvs = grown(this.uvs);
    this.indices = grown(this.indices);
  },
};

class Chunk {
  blocks = new Uint8Array(CHUNK_SIZE * CHUNK_SIZE_Y * CHUNK_SIZE);
  mesh?: THREE.Mesh;
  dirty = true;
  x: number;
  z: number;

  constructor(x: number, z: number) {
    this.x = x;
    this.z = z;
  }

  getIndex(lx: number, ly: number, lz: number) {
    return lx + lz * CHUNK_SIZE + ly * CHUNK_SIZE * CHUNK_SIZE;
  }
}

export class VoxelWorld {
  public scene: THREE.Scene;
  private chunks = new Map<string, Chunk>();
  private atlas: { texture: THREE.CanvasTexture, uvs: Record<number, number[]> };
  private material: THREE.MeshStandardMaterial;

  public minX = -32;
  public maxX = 31;
  public minZ = -32;
  public maxZ = 31;
  public minY = 0;
  public maxY = 31;

  public seed: number = 1337;

  // >0 while a bulk edit is running; setBlock then leaves meshing to the caller.
  private deferRebuild = 0;

  // Block tallies are only rescanned after an edit; steady-state reads reuse them.
  private cachedCounts: { totalBlocks: number; blockCounts: Record<string, number> } | null = null;

  constructor(scene: THREE.Scene) {
    this.scene = scene;
    this.atlas = createTextureAtlas();
    this.material = new THREE.MeshStandardMaterial({
      map: this.atlas.texture,
      roughness: 0.8,
      transparent: true,
      alphaTest: 0.1
    });

    this.generateTerrain(this.seed);
    this.rebuildWorld();
  }

  public resetWorld(seed?: number): void {
    if (typeof seed === 'number') {
      this.seed = seed;
    }
    for (const chunk of this.chunks.values()) {
      if (chunk.mesh) {
        this.scene.remove(chunk.mesh);
        chunk.mesh.geometry.dispose();
      }
    }
    this.chunks.clear();
    this.cachedCounts = null;
    this.generateTerrain(this.seed);
    this.rebuildWorld();
  }

  getChunk(cx: number, cz: number) {
    const key = `${cx},${cz}`;
    let chunk = this.chunks.get(key);
    if (!chunk) {
      chunk = new Chunk(cx, cz);
      this.chunks.set(key, chunk);
    }
    return chunk;
  }

  public getBlock(x: number, y: number, z: number): BlockType {
    if (y < 0 || y >= CHUNK_SIZE_Y) return BlockType.AIR;
    const cx = Math.floor(x / CHUNK_SIZE);
    const cz = Math.floor(z / CHUNK_SIZE);
    const lx = x - cx * CHUNK_SIZE;
    const lz = z - cz * CHUNK_SIZE;
    const chunk = this.chunks.get(`${cx},${cz}`);
    if (!chunk) return BlockType.AIR;
    return chunk.blocks[chunk.getIndex(lx, y, lz)];
  }

  public setBlock(x: number, y: number, z: number, type: BlockType): boolean {
    if (y < 0 || y >= CHUNK_SIZE_Y) return false;
    const cx = Math.floor(x / CHUNK_SIZE);
    const cz = Math.floor(z / CHUNK_SIZE);
    const lx = x - cx * CHUNK_SIZE;
    const lz = z - cz * CHUNK_SIZE;
    const chunk = this.getChunk(cx, cz);
    chunk.blocks[chunk.getIndex(lx, y, lz)] = type;
    chunk.dirty = true;
    this.cachedCounts = null;
    
    // Neighbor dirty flags
    if (lx === 0) { const c = this.chunks.get(`${cx-1},${cz}`); if (c) c.dirty = true; }
    if (lx === CHUNK_SIZE - 1) { const c = this.chunks.get(`${cx+1},${cz}`); if (c) c.dirty = true; }
    if (lz === 0) { const c = this.chunks.get(`${cx},${cz-1}`); if (c) c.dirty = true; }
    if (lz === CHUNK_SIZE - 1) { const c = this.chunks.get(`${cx},${cz+1}`); if (c) c.dirty = true; }

    if (this.deferRebuild === 0) this.rebuildWorld();
    return true;
  }

  public generateTerrain(seed: number = 1337): void {
    this.deferRebuild++;
    try {
      this.fillTerrain(seed);
    } finally {
      this.deferRebuild--;
    }
    this.rebuildWorld();
  }

  private fillTerrain(seed: number): void {
    for (let x = this.minX; x <= this.maxX; x++) {
      for (let z = this.minZ; z <= this.maxZ; z++) {
        const heightOffset = Math.floor(Math.sin((x + seed) * 0.3) * Math.cos((z + seed) * 0.3) * 1.5);
        const surfaceY = 6 + heightOffset;

        for (let y = this.minY; y <= surfaceY; y++) {
          if (y <= 3) this.setBlock(x, y, z, BlockType.STONE);
          else if (y < surfaceY) this.setBlock(x, y, z, BlockType.DIRT);
          else this.setBlock(x, y, z, BlockType.GRASS);
        }
        // Fill water
        for (let y = surfaceY + 1; y <= 5; y++) {
          this.setBlock(x, y, z, BlockType.WATER);
        }
      }
    }
    // Tree 1
    this.addTree(5, 7, 5);
    this.addTree(-7, 7, -6);
    this.addTree(8, 7, -8);
    this.addTree(-6, 7, 8);
  }

  private addTree(trunkX: number, startY: number, trunkZ: number): void {
    for (let y = startY; y < startY + 4; y++) this.setBlock(trunkX, y, trunkZ, BlockType.WOOD);
    const leafY = startY + 3;
    for (let lx = trunkX - 2; lx <= trunkX + 2; lx++) {
      for (let lz = trunkZ - 2; lz <= trunkZ + 2; lz++) {
        for (let ly = leafY; ly <= leafY + 2; ly++) {
          if (Math.abs(lx - trunkX) === 2 && Math.abs(lz - trunkZ) === 2 && ly === leafY + 2) continue;
          if (this.getBlock(lx, ly, lz) === BlockType.AIR) {
            this.setBlock(lx, ly, lz, BlockType.LEAVES);
          }
        }
      }
    }
  }

  public rebuildWorld(): void {
    for (const chunk of this.chunks.values()) {
      if (chunk.dirty) {
        this.buildChunkMesh(chunk);
        chunk.dirty = false;
      }
    }
  }

  private buildChunkMesh(chunk: Chunk) {
    if (chunk.mesh) {
      this.scene.remove(chunk.mesh);
      chunk.mesh.geometry.dispose();
      chunk.mesh = undefined;
    }

    // Greedy meshing. Everything below works on typed arrays and flat strides
    // (no per-face array allocation); the emitted geometry is identical to the
    // previous number[]-based implementation.
    const blocks = chunk.blocks;
    const scratch = MESH_SCRATCH;
    let quads = 0;
    // Layers above the highest block are pure AIR and can never emit a face, so
    // the Y extent of every scan stops there (typically a third of the chunk).
    let top = blocks.length - 1;
    while (top >= 0 && blocks[top] === 0) top--;
    const activeY = (top >> 8) + 1;
    const activeDims = [CHUNK_SIZE, activeY, CHUNK_SIZE];
    let positions = scratch.positions;
    let normals = scratch.normals;
    let uvs = scratch.uvs;
    let indices = scratch.indices;

    // Axes: 0: X, 1: Y, 2: Z
    for (let axis = 0; axis < 3; axis++) {
      const u = (axis + 1) % 3;
      const v = (axis + 2) % 3;
      const dimA = activeDims[axis];
      const dimU = activeDims[u];
      const dimV = activeDims[v];
      const lastPlane = CHUNK_DIMS[axis] - 1;
      const strideA = BLOCK_STRIDE[axis];
      const strideU = BLOCK_STRIDE[u];
      const strideV = BLOCK_STRIDE[v];
      const mask = scratch.mask;
      const maskBlock = scratch.maskBlock;

      for (let plane = -1; plane < dimA; plane++) {
        // plane = -1 uses AIR below the chunk; the last plane of the chunk uses AIR above it.
        const base0 = plane * strideA;
        const base1 = base0 + strideA;
        const has0 = plane >= 0;
        const has1 = plane < lastPlane;
        let n = 0;
        for (let j = 0; j < dimV; j++) {
          const rowOffset = j * strideV;
          for (let i = 0; i < dimU; i++) {
            const offset = rowOffset + i * strideU;
            const block0 = has0 ? blocks[base0 + offset] : 0;
            const block1 = has1 ? blocks[base1 + offset] : 0;
            // Same-type neighbours (water/leaves/solid) cull each other; AIR (0) never emits a face.
            // maskBlock is only read where mask is non-zero, so it is left stale elsewhere.
            if (block0 === block1) {
              mask[n] = 0;
            } else if (block1 === 0) {
              mask[n] = 1; // Face looking positive
              maskBlock[n] = block0;
            } else if (block0 === 0) {
              mask[n] = -1; // Face looking negative
              maskBlock[n] = block1;
            } else {
              mask[n] = 0;
            }
            n++;
          }
        }

        const planeCoord = plane + 1;
        n = 0;
        for (let j = 0; j < dimV; j++) {
          for (let i = 0; i < dimU; ) {
            const c = mask[n];
            if (c === 0) { i++; n++; continue; }
            const blockType = maskBlock[n];
            let w = 1;
            while (i + w < dimU && mask[n + w] === c && maskBlock[n + w] === blockType) w++;
            let h = 1;
            let done = false;
            for (; j + h < dimV; h++) {
              const row = n + h * dimU;
              for (let k = 0; k < w; k++) {
                if (mask[row + k] !== c || maskBlock[row + k] !== blockType) { done = true; break; }
              }
              if (done) break;
            }

            // Corner coordinates: A at (i, j) in the (u, v) plane, B = A + w*u, D = A + h*v.
            let xA = 0, yA = 0, zA = 0;
            if (axis === 0) { xA = planeCoord; yA = i; zA = j; }
            else if (axis === 1) { yA = planeCoord; zA = i; xA = j; }
            else { zA = planeCoord; xA = i; yA = j; }
            let dux = 0, duy = 0, duz = 0, dvx = 0, dvy = 0, dvz = 0;
            if (u === 0) dux = w; else if (u === 1) duy = w; else duz = w;
            if (v === 0) dvx = h; else if (v === 1) dvy = h; else dvz = h;
            const xB = xA + dux, yB = yA + duy, zB = zA + duz;
            const xC = xB + dvx, yC = yB + dvy, zC = zB + dvz;
            const xD = xA + dvx, yD = yA + dvy, zD = zA + dvz;

            const faceIndex = axis * 2 + (c > 0 ? 0 : 1);
            const uvsArr = this.atlas.uvs[blockType] || this.atlas.uvs[BlockType.DIRT];
            const uvIdx = uvsArr[faceIndex];
            const uvMin = uvIdx / 10.0 + 0.001; // 10 textures total; eps fixes bleeding
            const uvMax = (uvIdx + 1) / 10.0 - 0.001;

            if ((quads + 1) * 12 > positions.length) {
              scratch.grow();
              positions = scratch.positions; normals = scratch.normals; uvs = scratch.uvs; indices = scratch.indices;
            }
            const p = quads * 12;
            const t = quads * 8;
            const ii = quads * 6;
            const vo = quads * 4;
            if (c > 0) {
              positions[p] = xA; positions[p + 1] = yA; positions[p + 2] = zA;
              positions[p + 3] = xB; positions[p + 4] = yB; positions[p + 5] = zB;
              positions[p + 6] = xC; positions[p + 7] = yC; positions[p + 8] = zC;
              positions[p + 9] = xD; positions[p + 10] = yD; positions[p + 11] = zD;
              uvs[t] = 0; uvs[t + 1] = uvMin; uvs[t + 2] = w; uvs[t + 3] = uvMin;
              uvs[t + 4] = w; uvs[t + 5] = uvMax; uvs[t + 6] = 0; uvs[t + 7] = uvMax;
            } else {
              positions[p] = xA; positions[p + 1] = yA; positions[p + 2] = zA;
              positions[p + 3] = xD; positions[p + 4] = yD; positions[p + 5] = zD;
              positions[p + 6] = xC; positions[p + 7] = yC; positions[p + 8] = zC;
              positions[p + 9] = xB; positions[p + 10] = yB; positions[p + 11] = zB;
              uvs[t] = 0; uvs[t + 1] = uvMin; uvs[t + 2] = 0; uvs[t + 3] = uvMax;
              uvs[t + 4] = w; uvs[t + 5] = uvMax; uvs[t + 6] = w; uvs[t + 7] = uvMin;
            }
            indices[ii] = vo; indices[ii + 1] = vo + 1; indices[ii + 2] = vo + 2;
            indices[ii + 3] = vo; indices[ii + 4] = vo + 2; indices[ii + 5] = vo + 3;
            const nx = axis === 0 ? c : 0, ny = axis === 1 ? c : 0, nz = axis === 2 ? c : 0;
            for (let k = 0; k < 12; k += 3) {
              normals[p + k] = nx; normals[p + k + 1] = ny; normals[p + k + 2] = nz;
            }
            quads++;

            for (let l = 0; l < h; l++) {
              const row = n + l * dimU;
              for (let k = 0; k < w; k++) mask[row + k] = 0;
            }
            i += w;
            n += w;
          }
        }
      }
    }

    if (quads > 0) {
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.BufferAttribute(positions.slice(0, quads * 12), 3));
      geo.setAttribute('normal', new THREE.BufferAttribute(normals.slice(0, quads * 12), 3));
      geo.setAttribute('uv', new THREE.BufferAttribute(uvs.slice(0, quads * 8), 2));
      // Same index width three.js picks for a plain number[] (Uint32 once any index reaches 65535).
      const indexCount = quads * 6;
      geo.setIndex(new THREE.BufferAttribute(
        quads * 4 - 1 >= 65535 ? Uint32Array.from(indices.subarray(0, indexCount)) : Uint16Array.from(indices.subarray(0, indexCount)),
        1
      ));
      const mesh3 = new THREE.Mesh(geo, this.material);
      mesh3.position.set(chunk.x * CHUNK_SIZE, 0, chunk.z * CHUNK_SIZE);
      mesh3.castShadow = true;
      mesh3.receiveShadow = true;
      this.scene.add(mesh3);
      chunk.mesh = mesh3;
    }
  }

  public getVoxelState(): VoxelWorldState {
    if (this.cachedCounts === null) this.cachedCounts = this.tallyBlocks();
    const { totalBlocks, blockCounts } = this.cachedCounts;
    // Fresh objects per call so callers can never mutate the cache.
    return {
      totalBlocks,
      blockCounts: { ...blockCounts },
      bounds: {
        min: { x: this.minX, y: this.minY, z: this.minZ },
        max: { x: this.maxX, y: this.maxY, z: this.maxZ },
      },
    };
  }

  private tallyBlocks(): { totalBlocks: number; blockCounts: Record<string, number> } {
    // Tally by numeric type in the hot loop; names are resolved once per type afterwards.
    const tally = new Uint32Array(256);
    const firstSeen: number[] = [];
    for (const chunk of this.chunks.values()) {
      const blocks = chunk.blocks;
      for (let i = 0; i < blocks.length; i++) {
        const t = blocks[i];
        if (t !== BlockType.AIR) {
          if (tally[t] === 0) firstSeen.push(t);
          tally[t]++;
        }
      }
    }
    const counts: Record<string, number> = {};
    for (const t of firstSeen) {
      const name = BLOCK_DEFINITIONS[t as BlockType] ? BLOCK_DEFINITIONS[t as BlockType].name : 'Unknown';
      counts[name] = (counts[name] || 0) + tally[t];
    }
    return {
      totalBlocks: Object.values(counts).reduce((a, b) => a + b, 0),
      blockCounts: counts,
    };
  }

  public raycastVoxel(origin: THREE.Vector3, direction: THREE.Vector3, maxDistance: number = 6) {
    const dir = direction.clone().normalize();
    const stepSize = 0.05;
    let current = origin.clone();
    let prev = current.clone();

    for (let d = 0; d < maxDistance; d += stepSize) {
      current.addScaledVector(dir, stepSize);
      const vx = Math.floor(current.x);
      const vy = Math.floor(current.y);
      const vz = Math.floor(current.z);
      const blockType = this.getBlock(vx, vy, vz);
      
      if (blockType !== BlockType.AIR && blockType !== BlockType.WATER) {
        const px = Math.floor(prev.x);
        const py = Math.floor(prev.y);
        const pz = Math.floor(prev.z);
        return {
          hit: true,
          blockPos: { x: vx, y: vy, z: vz },
          blockType,
          placePos: { x: px, y: py, z: pz },
        };
      }
      prev.copy(current);
    }
    return { hit: false };
  }

  public updateLiquids(): void {
    let liquidUpdated = false;
    // Iterate over chunks and propagate water down and sideways
    const newWater: {x: number, y: number, z: number}[] = [];
    for (let x = this.minX; x <= this.maxX; x++) {
      for (let z = this.minZ; z <= this.maxZ; z++) {
        for (let y = this.minY; y <= this.maxY; y++) {
          if (this.getBlock(x, y, z) === BlockType.WATER) {
            // flow down
            if (this.getBlock(x, y - 1, z) === BlockType.AIR) {
              newWater.push({x, y: y - 1, z});
            } else if (this.getBlock(x, y - 1, z) !== BlockType.AIR && this.getBlock(x, y - 1, z) !== BlockType.WATER) {
              // flow sideways
              if (this.getBlock(x + 1, y, z) === BlockType.AIR) newWater.push({x: x + 1, y, z});
              if (this.getBlock(x - 1, y, z) === BlockType.AIR) newWater.push({x: x - 1, y, z});
              if (this.getBlock(x, y, z + 1) === BlockType.AIR) newWater.push({x, y, z: z + 1});
              if (this.getBlock(x, y, z - 1) === BlockType.AIR) newWater.push({x, y, z: z - 1});
            }
          }
        }
      }
    }
    for (const w of newWater) {
      if (this.getBlock(w.x, w.y, w.z) === BlockType.AIR) {
        this.setBlock(w.x, w.y, w.z, BlockType.WATER);
        liquidUpdated = true;
      }
    }
  }

}
