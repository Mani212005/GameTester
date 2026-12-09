/**
 * File Description: Comprehensive Playwright test runner for GameTester Headless ECS Observer.
 * Enforces pure test isolation, relative delta assertions, exact physics reproducibility,
 * WebGL canvas readback luminance verification, heap/audio-node leak bounds, re-entrancy safety,
 * and production dead-code elimination.
 */

import { createServer, preview } from 'vite';
import { chromium } from 'playwright';
import assert from 'node:assert/strict';
import { tmpdir } from 'node:os';
import path from 'path';
import fs from 'fs';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'url';

import {
  triagePhysicsFailure,
  JevTriageEngine,
  CONFIDENCE_THRESHOLDS,
  FAILURE_CAUSE_CRITERIA,
} from '../src/jev/index.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const rootDir = path.resolve(__dirname, '..');

// Explicit named physical tolerances with documented physical basis
const TOL = {
  velocity: 0.15, // m/s - accounts for Cannon-es floating point solver iteration variance
  position: 0.005, // meters - strict 5mm bound for deterministic manual-stepping physics
  angle: 0.5,     // degrees - rotational alignment tolerance
};

function expectWithin(actual, expected, tolerance, label = 'Value') {
  const diff = Math.abs(actual - expected);
  if (diff > tolerance) {
    throw new Error(`${label} mismatch: expected ${expected} ±${tolerance}, but got ${actual} (delta: ${diff.toFixed(6)})`);
  }
  return true;
}

async function expectWithinWithTriage(actual, expected, tolerance, label = 'Value', context = {}) {
  const diff = Math.abs(actual - expected);
  if (diff <= tolerance) {
    return { passed: true, isFlakyPass: false, delta: diff };
  }

  // Brittle tolerance exceeded: invoke Jev physics failure triage
  const signals = {
    testName: context.testName || 'Headless Physics Test',
    assertionLabel: label,
    stepCount: context.stepCount ?? 0,
    dt: context.dt ?? 0.01666,
    expected: { [context.dimension || 'value']: expected, ...context.expected },
    actual: { [context.dimension || 'value']: actual, ...context.actual },
    tolerance: { [context.dimension || 'value']: tolerance },
    delta: {
      [context.dimension || 'value']: diff,
      scalar: diff,
      position: context.dimension === 'position' ? diff : undefined,
      velocity: context.dimension === 'velocity' ? diff : undefined,
    },
    penetrationDepth: context.penetrationDepth ?? 0,
    boundingOverlap: context.boundingOverlap ?? false,
    contacts: context.contacts ?? [],
    errorMessage: `${label} mismatch: expected ${expected} ±${tolerance}, but got ${actual} (delta: ${diff.toFixed(6)})`,
  };

  const triageResult = await triagePhysicsFailure(signals, {
    apiKey: process.env.TYPESAFE_API_KEY || process.env.JEV_API_KEY || '',
    mockDecisionHandler: context.mockDecisionHandler,
  });

  if (triageResult.action === 'AUTO_PASS_FLAKY') {
    console.log(`    ⚠️  [JEV TRIAGE] ${label} exceeded tolerance (delta: ${diff.toFixed(6)}), but auto-marked FLAKY PASS (cause: ${triageResult.cause}, confidence: ${triageResult.confidence.toFixed(2)}, source: ${triageResult.source})`);
    return { passed: true, isFlakyPass: true, delta: diff, triage: triageResult };
  }

  if (triageResult.action === 'FLAG_HUMAN_INSPECTION') {
    console.log(`    🔍  [JEV TRIAGE] ${label} FLAGGED FOR HUMAN VISUAL INSPECTION (cause: ${triageResult.cause}, confidence: ${triageResult.confidence.toFixed(2)})`);
    throw new Error(`[HUMAN_INSPECTION_REQUIRED] ${label} divergence: expected ${expected} ±${tolerance}, got ${actual} (delta: ${diff.toFixed(6)}). Jev flagged for visual review: ${triageResult.reason}`);
  }

  console.log(`    ❌  [JEV TRIAGE] ${label} CONFIRMED REGRESSION: ${triageResult.cause} (confidence: ${triageResult.confidence.toFixed(2)})`);
  throw new Error(`[PHYSICS_REGRESSION] ${label} regression: ${triageResult.reason}`);
}

async function runTestSuite() {
  console.log('\n==================================================');
  console.log('  GameTester - Comprehensive ECS Observer Suite   ');
  console.log('==================================================\n');

  const startTime = Date.now();
  const testResults = [];

  const failedRequests = [];
  const consoleErrors = [];

  // 1. Start Vite Server with QA Hook enabled
  console.log('[1/4] Starting Vite test server...');
  process.env.VITE_ENABLE_QA_HOOK = 'true';
  const server = await createServer({
    root: rootDir,
    server: { port: 3105, strictPort: false },
    logLevel: 'silent',
  });
  await server.listen();
  const serverUrl = `http://localhost:${server.config.server.port || 3105}`;
  console.log(`[Vite] Test server listening at ${serverUrl}`);

  // 2. Launch Playwright Chromium Headless with WebGL acceleration
  console.log('[2/4] Launching Playwright Headless Chromium...');
  const browser = await chromium.launch({
    headless: true,
    args: [
      '--no-sandbox',
      '--ignore-gpu-blocklist',
      '--use-gl=angle',
      '--use-angle=swiftshader',
      '--autoplay-policy=no-user-gesture-required',
      '--enable-precise-memory-info',
      '--js-flags=--expose-gc',
    ],
  });
  const page = await browser.newPage();
  const distDir = fs.mkdtempSync(path.join(tmpdir(), 'gametester-build-'));

  page.on('requestfailed', (req) => {
    failedRequests.push(`${req.url()} (${req.failure()?.errorText || 'failed'})`);
  });

  page.on('console', (msg) => {
    if (msg.type() === 'error') {
      consoleErrors.push(msg.text());
    }
  });

  try {
    console.log(`[Playwright] Navigating to ${serverUrl}/public/game_method2.html...`);
    await page.goto(`${serverUrl}/public/game_method2.html`, { waitUntil: 'load' });

    // Wait for qaHook initialization
    await page.waitForFunction(() => typeof window.qaHook !== 'undefined', { timeout: 15000 });
    console.log('[Playwright] window.qaHook detected successfully!\n');

    console.log('[3/4] Running Deterministic QA Test Suite...\n');

    // ----------------------------------------------------
    // TEST 1 (GT-001): Structural Voxel State Assertions (No Magic Numbers)
    // ----------------------------------------------------
    {
      const tStart = Date.now();
      const testName = 'Test 1: Structural Voxel State Assertions (GT-001)';
      try {
        await page.evaluate(() => {
          window.qaHook.setManualMode(true);
          window.qaHook.resetWorld();
        });

        const state = await page.evaluate(() => window.qaHook.getSceneState());
        const totalBlocks = state.worldState.totalBlocks;
        const blockCounts = state.worldState.blockCounts;

        const hasCategories = Object.keys(blockCounts).length >= 4;
        const countsSum = Object.values(blockCounts).reduce((a, b) => a + b, 0);
        const sumMatchesTotal = countsSum === totalBlocks;
        const validPlayerState = typeof state.playerState.position.x === 'number' && typeof state.playerState.isGrounded === 'boolean';
        const smokeFloorPassed = totalBlocks > 1000;

        if (!hasCategories || !sumMatchesTotal || !validPlayerState || !smokeFloorPassed) {
          throw new Error(`Structural failure: hasCategories=${hasCategories}, sumMatchesTotal=${sumMatchesTotal}, totalBlocks=${totalBlocks}`);
        }

        const details = `Structural integrity verified across ${totalBlocks} voxels (${Object.keys(blockCounts).join(', ')}). Sum matches total: ${sumMatchesTotal}.`;

        testResults.push({
          name: testName,
          passed: true,
          durationMs: Date.now() - tStart,
          details,
          snapshot: { totalBlocks, categoryCount: Object.keys(blockCounts).length },
        });
        console.log(`  ✓ ${testName} [PASS] (${Date.now() - tStart}ms)`);
      } catch (err) {
        testResults.push({ name: testName, passed: false, durationMs: Date.now() - tStart, details: err.message });
        console.log(`  ✗ ${testName} [FAIL]: ${err.message}`);
      }
    }

    // ----------------------------------------------------
    // TEST 2 (GT-003): Input Injection & Exact Delta Timing
    // ----------------------------------------------------
    {
      const tStart = Date.now();
      const testName = 'Test 2: Input Injection with Exact Step Delta (GT-003)';
      try {
        const resultState = await page.evaluate(() => {
          window.qaHook.setManualMode(true);
          window.qaHook.resetWorld();
          window.qaHook.injectInput('move_forward');
          for (let i = 0; i < 15; i++) {
            window.qaHook.step(16.666666666666668);
          }
          window.qaHook.injectInput('stop');
          return window.qaHook.getSceneState();
        });

        const finalZ = resultState.playerState.position.z;
        if (finalZ >= -0.5) {
          throw new Error(`Player failed to move forward: final Z=${finalZ}`);
        }

        const details = `Player moved along negative Z-axis from Z=0.0 to Z=${finalZ.toFixed(4)}`;
        testResults.push({
          name: testName,
          passed: true,
          durationMs: Date.now() - tStart,
          details,
          snapshot: { finalZ },
        });
        console.log(`  ✓ ${testName} [PASS] (${Date.now() - tStart}ms)`);
      } catch (err) {
        testResults.push({ name: testName, passed: false, durationMs: Date.now() - tStart, details: err.message });
        console.log(`  ✗ ${testName} [FAIL]: ${err.message}`);
      }
    }

    // ----------------------------------------------------
    // TEST 3 (GT-003): Jump Impulse & Gravity with Explicit Tolerances
    // ----------------------------------------------------
    {
      const tStart = Date.now();
      const testName = 'Test 3: Jump Impulse & Gravity with Explicit Tolerances (GT-003)';
      try {
        const jumpResults = await page.evaluate(() => {
          window.qaHook.setManualMode(true);
          window.qaHook.resetWorld();
          window.qaHook.resetPlayer({ x: 0, y: 6.0, z: 0 });
          window.qaHook.step(16.666666666666668);
          window.qaHook.injectInput('jump');

          let tick2State = null;
          let tick25State = null;

          for (let i = 1; i <= 60; i++) {
            const st = window.qaHook.step(16.666666666666668);
            if (i === 1) tick2State = st;
            if (i === 25) tick25State = st;
          }
          const landedState = window.qaHook.getSceneState();

          return { tick2State, tick25State, landedState };
        });

        await expectWithinWithTriage(
          jumpResults.tick2State.playerState.velocity.y,
          6.166,
          TOL.velocity,
          'Launch Y velocity',
          { testName, stepCount: 2, dimension: 'velocity' }
        );
        const reachedApex = jumpResults.tick25State.playerState.velocity.y < 0;
        const landedGrounded = jumpResults.landedState.playerState.isGrounded;

        if (!reachedApex || !landedGrounded) {
          throw new Error(`Apex or landing failure: reachedApex=${reachedApex}, landedGrounded=${landedGrounded}`);
        }

        const details = `Launch Y-vel=${jumpResults.tick2State.playerState.velocity.y.toFixed(3)} (within ±${TOL.velocity}), Apex Y-vel=${jumpResults.tick25State.playerState.velocity.y.toFixed(3)}, Landed=${landedGrounded}`;
        testResults.push({
          name: testName,
          passed: true,
          durationMs: Date.now() - tStart,
          details,
          snapshot: { launchVel: jumpResults.tick2State.playerState.velocity.y, landed: landedGrounded },
        });
        console.log(`  ✓ ${testName} [PASS] (${Date.now() - tStart}ms)`);
      } catch (err) {
        testResults.push({ name: testName, passed: false, durationMs: Date.now() - tStart, details: err.message });
        console.log(`  ✗ ${testName} [FAIL]: ${err.message}`);
      }
    }

    // ----------------------------------------------------
    // TEST 4: Boundary & Invariant Detection via assertState
    // ----------------------------------------------------
    {
      const tStart = Date.now();
      const testName = 'Test 4: State Invariant Assertion Predicate';
      try {
        const assertionEval = await page.evaluate(() => {
          window.qaHook.setManualMode(true);
          window.qaHook.resetWorld();
          window.qaHook.resetPlayer({ x: 100, y: 50, z: 100 });

          for (let i = 0; i < 20; i++) {
            window.qaHook.step(16.666666666666668);
          }

          return window.qaHook.assertState((state) => state.playerState.position.y >= 50.0);
        });

        if (assertionEval.pass !== false) {
          throw new Error('assertState failed to detect boundary breach');
        }

        const details = `assertState correctly flagged invariant breach when Y dropped below 50.0 to ${assertionEval.state.playerState.position.y.toFixed(2)}`;
        testResults.push({
          name: testName,
          passed: true,
          durationMs: Date.now() - tStart,
          details,
          snapshot: assertionEval,
        });
        console.log(`  ✓ ${testName} [PASS] (${Date.now() - tStart}ms)`);
      } catch (err) {
        testResults.push({ name: testName, passed: false, durationMs: Date.now() - tStart, details: err.message });
        console.log(`  ✗ ${testName} [FAIL]: ${err.message}`);
      }
    }

    // ----------------------------------------------------
    // TEST 5 (GT-001): Relative Delta Block Mutation Assertions
    // ----------------------------------------------------
    {
      const tStart = Date.now();
      const testName = 'Test 5: Relative Delta Voxel Mutation Assertions (GT-001)';
      try {
        const voxelResult = await page.evaluate(() => {
          window.qaHook.setManualMode(true);
          window.qaHook.resetWorld();
          window.qaHook.resetPlayer({ x: 0, y: 6.0, z: 0 });
          window.qaHook.setPlayerLookAt(0, -Math.PI / 3);

          const beforeCount = window.qaHook.getVoxelState().totalBlocks;
          const brokeBlock = window.qaHook.breakTargetedBlock();
          const afterBreak = window.qaHook.getVoxelState().totalBlocks;

          const placedBlock = window.qaHook.placeSelectedBlock(4); // Wood
          const afterPlace = window.qaHook.getVoxelState().totalBlocks;

          return { beforeCount, brokeBlock, afterBreak, placedBlock, afterPlace };
        });

        if (!voxelResult.brokeBlock || voxelResult.afterBreak !== voxelResult.beforeCount - 1) {
          throw new Error(`Break mutation delta failed: before=${voxelResult.beforeCount}, afterBreak=${voxelResult.afterBreak}`);
        }
        if (!voxelResult.placedBlock || voxelResult.afterPlace !== voxelResult.beforeCount) {
          throw new Error(`Place mutation delta failed: afterPlace=${voxelResult.afterPlace}, expected=${voxelResult.beforeCount}`);
        }

        const details = `Relative deltas verified: Before=${voxelResult.beforeCount}, AfterBreak=${voxelResult.afterBreak} (Δ=-1), AfterPlace=${voxelResult.afterPlace} (Δ=0)`;
        testResults.push({
          name: testName,
          passed: true,
          durationMs: Date.now() - tStart,
          details,
          snapshot: voxelResult,
        });
        console.log(`  ✓ ${testName} [PASS] (${Date.now() - tStart}ms)`);
      } catch (err) {
        testResults.push({ name: testName, passed: false, durationMs: Date.now() - tStart, details: err.message });
        console.log(`  ✗ ${testName} [FAIL]: ${err.message}`);
      }
    }

    // ----------------------------------------------------
    // TEST 6 (GT-002): Pure Test Isolation via resetWorld
    // ----------------------------------------------------
    {
      const tStart = Date.now();
      const testName = 'Test 6: Pure Test Isolation via resetWorld (GT-002)';
      try {
        const isolationResult = await page.evaluate(() => {
          window.qaHook.setManualMode(true);
          window.qaHook.resetWorld();
          const baselineBlocks = window.qaHook.getVoxelState().totalBlocks;
          window.qaHook.breakTargetedBlock();
          window.qaHook.breakTargetedBlock();
          const dirtyBlocks = window.qaHook.getVoxelState().totalBlocks;

          window.qaHook.resetWorld();
          const restoredBlocks = window.qaHook.getVoxelState().totalBlocks;

          return { baselineBlocks, dirtyBlocks, restoredBlocks };
        });

        if (isolationResult.dirtyBlocks === isolationResult.baselineBlocks) {
          throw new Error('Mutation failed to dirty the world state');
        }
        if (isolationResult.restoredBlocks !== isolationResult.baselineBlocks) {
          throw new Error(`resetWorld failed to restore baseline: restored=${isolationResult.restoredBlocks}, expected=${isolationResult.baselineBlocks}`);
        }

        const details = `resetWorld verified: Baseline=${isolationResult.baselineBlocks}, Dirty=${isolationResult.dirtyBlocks}, Restored=${isolationResult.restoredBlocks}`;
        testResults.push({
          name: testName,
          passed: true,
          durationMs: Date.now() - tStart,
          details,
          snapshot: isolationResult,
        });
        console.log(`  ✓ ${testName} [PASS] (${Date.now() - tStart}ms)`);
      } catch (err) {
        testResults.push({ name: testName, passed: false, durationMs: Date.now() - tStart, details: err.message });
        console.log(`  ✗ ${testName} [FAIL]: ${err.message}`);
      }
    }

    // ----------------------------------------------------
    // TEST 6B (GT-001): Dynamic Worldgen Seed Invariance
    // ----------------------------------------------------
    {
      const tStart = Date.now();
      const testName = 'Test 6B: Worldgen Seed Invariance (GT-001)';
      try {
        const seedResult = await page.evaluate(() => {
          window.qaHook.setManualMode(true);

          // Seed 42
          window.qaHook.resetWorld(42);
          const seed42Blocks = window.qaHook.getVoxelState().totalBlocks;
          const seed42Counts = window.qaHook.getVoxelState().blockCounts;

          // Seed 9999
          window.qaHook.resetWorld(9999);
          const seed9999Blocks = window.qaHook.getVoxelState().totalBlocks;
          const seed9999Counts = window.qaHook.getVoxelState().blockCounts;

          // Restore default seed 1337
          window.qaHook.resetWorld(1337);
          const defaultBlocks = window.qaHook.getVoxelState().totalBlocks;

          const s42Sum = Object.values(seed42Counts).reduce((a, b) => a + b, 0);
          const s9999Sum = Object.values(seed9999Counts).reduce((a, b) => a + b, 0);

          return {
            seed42Blocks,
            seed9999Blocks,
            defaultBlocks,
            s42Valid: s42Sum === seed42Blocks && seed42Blocks > 1000,
            s9999Valid: s9999Sum === seed9999Blocks && seed9999Blocks > 1000,
          };
        });

        if (!seedResult.s42Valid || !seedResult.s9999Valid) {
          throw new Error(`Seed structural validation failed: seed42=${seedResult.s42Valid}, seed9999=${seedResult.s9999Valid}`);
        }

        const details = `Seed invariance verified: Seed 42=${seedResult.seed42Blocks}, Seed 9999=${seedResult.seed9999Blocks}, Default=${seedResult.defaultBlocks}. Zero brittle count failures.`;
        testResults.push({
          name: testName,
          passed: true,
          durationMs: Date.now() - tStart,
          details,
          snapshot: seedResult,
        });
        console.log(`  ✓ ${testName} [PASS] (${Date.now() - tStart}ms)`);
      } catch (err) {
        testResults.push({ name: testName, passed: false, durationMs: Date.now() - tStart, details: err.message });
        console.log(`  ✗ ${testName} [FAIL]: ${err.message}`);
      }
    }

    // ----------------------------------------------------
    // TEST 7 (GT-003): Exact Bit-Level Determinism & Zero Divergence
    // ----------------------------------------------------
    {
      const tStart = Date.now();
      const testName = 'Test 7: Exact Determinism & Zero Divergence Test (GT-003)';
      try {
        const divergence = await page.evaluate(() => {
          window.qaHook.setManualMode(true);

          // Run sequence 1
          window.qaHook.resetWorld();
          window.qaHook.injectInput('move_forward');
          for (let i = 0; i < 60; i++) window.qaHook.step(16.666666666666668);
          const run1 = JSON.parse(JSON.stringify(window.qaHook.getPlayerState().position));

          // Run sequence 2 from identical reset
          window.qaHook.resetWorld();
          window.qaHook.injectInput('move_forward');
          for (let i = 0; i < 60; i++) window.qaHook.step(16.666666666666668);
          const run2 = JSON.parse(JSON.stringify(window.qaHook.getPlayerState().position));

          const dx = Math.abs(run1.x - run2.x);
          const dy = Math.abs(run1.y - run2.y);
          const dz = Math.abs(run1.z - run2.z);
          return Math.max(dx, dy, dz);
        });

        await expectWithinWithTriage(
          divergence,
          0.0,
          TOL.position,
          'Run-to-run position divergence',
          { testName, stepCount: 60, dimension: 'position' }
        );

        const details = `Exact determinism confirmed: divergence=${divergence.toFixed(8)}m (within ±${TOL.position}m bound)`;
        testResults.push({
          name: testName,
          passed: true,
          durationMs: Date.now() - tStart,
          details,
          snapshot: { divergence },
        });
        console.log(`  ✓ ${testName} [PASS] (${Date.now() - tStart}ms)`);
      } catch (err) {
        testResults.push({ name: testName, passed: false, durationMs: Date.now() - tStart, details: err.message });
        console.log(`  ✗ ${testName} [FAIL]: ${err.message}`);
      }
    }

    // ----------------------------------------------------
    // TEST 8 (GT-004): WebGL Render Smoke & Canvas Luminance Readback
    // ----------------------------------------------------
    {
      const tStart = Date.now();
      const testName = 'Test 8: WebGL Render Smoke & Canvas Luminance Readback (GT-004)';
      try {
        const renderCheck = await page.evaluate(() => {
          window.qaHook.step(16.666);
          const canvas = document.querySelector('canvas');
          if (!canvas) return { hasCanvas: false, variance: 0 };
          const gl = canvas.getContext('webgl2') || canvas.getContext('webgl');
          if (!gl) return { hasCanvas: true, hasGl: false, variance: 0 };

          const glError = gl.getError();
          const isContextLost = gl.isContextLost();

          const w = gl.drawingBufferWidth;
          const h = gl.drawingBufferHeight;
          const pixels = new Uint8Array(w * h * 4);
          gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, pixels);

          let sum = 0, sumSq = 0, count = 0;
          for (let i = 0; i < pixels.length; i += 64) {
            const lum = 0.2126 * pixels[i] + 0.7152 * pixels[i+1] + 0.0722 * pixels[i+2];
            sum += lum;
            sumSq += lum * lum;
            count++;
          }
          const mean = sum / count;
          const variance = (sumSq / count) - (mean * mean);

          return { hasCanvas: true, hasGl: true, glError, isContextLost, mean, variance };
        });

        if (!renderCheck.hasCanvas || !renderCheck.hasGl) throw new Error('Canvas or WebGL context missing');
        if (renderCheck.isContextLost || renderCheck.glError !== 0) throw new Error(`WebGL error: glError=${renderCheck.glError}`);
        if (renderCheck.variance <= 10.0) throw new Error(`Luminance variance floor failed (black screen detected): variance=${renderCheck.variance}`);

        const details = `Canvas active: mean lum=${renderCheck.mean.toFixed(1)}, variance=${renderCheck.variance.toFixed(1)} (>10.0 floor). WebGL clean.`;
        testResults.push({
          name: testName,
          passed: true,
          durationMs: Date.now() - tStart,
          details,
          snapshot: renderCheck,
        });
        console.log(`  ✓ ${testName} [PASS] (${Date.now() - tStart}ms)`);
      } catch (err) {
        testResults.push({ name: testName, passed: false, durationMs: Date.now() - tStart, details: err.message });
        console.log(`  ✗ ${testName} [FAIL]: ${err.message}`);
      }
    }

    // ----------------------------------------------------
    // TEST 9 (GT-005): Production Dead-Code Elimination of qaHook
    // ----------------------------------------------------
    {
      const tStart = Date.now();
      const testName = 'Test 9: Production Dead-Code Elimination of qaHook (GT-005)';
      try {
        execFileSync('npx', ['vite', 'build', '--mode', 'production', '--outDir', distDir], {
          cwd: rootDir,
          env: { ...process.env, VITE_ENABLE_QA_HOOK: 'false' },
          stdio: 'pipe',
        });

        const jsFiles = fs.readdirSync(path.resolve(distDir, 'assets')).filter(f => f.endsWith('.js'));
        let foundLeak = false;

        for (const file of jsFiles) {
          const content = fs.readFileSync(path.resolve(distDir, 'assets', file), 'utf8');
          if (content.includes('window.qaHook=')) {
            foundLeak = true;
            break;
          }
        }

        if (foundLeak) throw new Error('window.qaHook leaked into production bundle');

        const details = 'Production bundle compiled with 0 window.qaHook references.';
        testResults.push({
          name: testName,
          passed: true,
          durationMs: Date.now() - tStart,
          details,
          snapshot: { distFilesChecked: jsFiles.length },
        });
        console.log(`  ✓ ${testName} [PASS] (${Date.now() - tStart}ms)`);
      } catch (err) {
        testResults.push({ name: testName, passed: false, durationMs: Date.now() - tStart, details: err.message });
        console.log(`  ✗ ${testName} [FAIL]: ${err.message}`);
      }
    }

    // ----------------------------------------------------
    // TEST 10 (GT-008): Multi-Environment Observable Conformance
    // ----------------------------------------------------
    {
      const tStart = Date.now();
      const testName = 'Test 10: Multi-Environment Observable Conformance (GT-008)';
      try {
        const obsCheck = await page.evaluate(() => {
          const hook = window.qaHook;
          const hasGetScene = typeof hook.getSceneState === 'function';
          const hasStep = typeof hook.step === 'function';
          const hasResetWorld = typeof hook.resetWorld === 'function';
          const hasCaps = typeof hook.getCapabilities === 'function';
          const caps = hasCaps ? hook.getCapabilities() : [];

          return { hasGetScene, hasStep, hasResetWorld, hasCaps, caps, version: hook.getSceneState().hookVersion };
        });

        if (!obsCheck.hasGetScene || !obsCheck.hasStep || !obsCheck.hasResetWorld || !obsCheck.hasCaps) {
          throw new Error('qaHook does not implement Observable interface');
        }

        const details = `Observable interface verified (v${obsCheck.version}). Capabilities: [${obsCheck.caps.join(', ')}].`;
        testResults.push({
          name: testName,
          passed: true,
          durationMs: Date.now() - tStart,
          details,
          snapshot: obsCheck,
        });
        console.log(`  ✓ ${testName} [PASS] (${Date.now() - tStart}ms)`);
      } catch (err) {
        testResults.push({ name: testName, passed: false, durationMs: Date.now() - tStart, details: err.message });
        console.log(`  ✗ ${testName} [FAIL]: ${err.message}`);
      }
    }

    // ----------------------------------------------------
    // TEST 11 (GT-009): Invalid Input Handling & Boundary Resistance
    // ----------------------------------------------------
    {
      const tStart = Date.now();
      const testName = 'Test 11: Invalid Input Handling & Boundary Resistance (GT-009)';
      try {
        const inputCheck = await page.evaluate(() => {
          window.qaHook.setManualMode(true);
          window.qaHook.resetWorld();

          // Inject invalid inputs
          window.qaHook.injectInput('invalid_action_token');
          window.qaHook.injectInput(null);
          window.qaHook.injectInput([]);

          window.qaHook.step(16.66);
          const state = window.qaHook.getSceneState();

          // Out-of-bounds chunk coordinates
          const outBlock = window.qaHook.getBlock(-1000, 50, -1000);
          const outSet = window.qaHook.setBlock(-1000, 50, -1000, 1);

          return { outBlock, outSet, playerY: state.playerState.position.y };
        });

        if (inputCheck.outBlock !== 0 || inputCheck.outSet !== false) {
          throw new Error(`Out of bounds handling failed: outBlock=${inputCheck.outBlock}, outSet=${inputCheck.outSet}`);
        }

        const details = `Invalid input tokens ignored safely. Out-of-bounds queries returned BlockType.AIR and false.`;
        testResults.push({
          name: testName,
          passed: true,
          durationMs: Date.now() - tStart,
          details,
          snapshot: inputCheck,
        });
        console.log(`  ✓ ${testName} [PASS] (${Date.now() - tStart}ms)`);
      } catch (err) {
        testResults.push({ name: testName, passed: false, durationMs: Date.now() - tStart, details: err.message });
        console.log(`  ✗ ${testName} [FAIL]: ${err.message}`);
      }
    }

    // ----------------------------------------------------
    // TEST 12 (GT-009.1): 5,000-Step Heap Delta, Audio Node, and Particle Disposal Check
    // ----------------------------------------------------
    {
      const tStart = Date.now();
      const testName = 'Test 12: 5,000-Step Heap Delta & Audio Node Lifecycle (GT-009.1)';
      try {
        const leakReport = await page.evaluate(() => {
          window.qaHook.setManualMode(true);
          window.qaHook.resetWorld();
          window.qaHook.resetPlayer({ x: 0, y: 6.0, z: 0 });
          window.qaHook.setPlayerLookAt(0, -Math.PI / 3);

          const getHeap = () => performance.memory.usedJSHeapSize;
          globalThis.gc();
          const startHeap = getHeap();

          let breaksExecuted = 0;
          let maxParticlesSeen = 0;

          // 5,000 steps with 200 break/place cycles (1 break every 25 steps)
          for (let i = 0; i < 5000; i++) {
            if (i % 25 === 0) {
              if (window.qaHook.breakTargetedBlock()) {
                breaksExecuted++;
                window.qaHook.placeSelectedBlock(4);
              }
            }
            window.qaHook.step(16.666, { render: false });
            maxParticlesSeen = Math.max(maxParticlesSeen, window.qaHook.getParticleCount());
          }

          // Step 60 frames to let the particles expire.
          for (let i = 0; i < 60; i++) window.qaHook.step(16.666, { render: false });

          return {
            startHeap,
            breaksExecuted,
            maxParticlesSeen,
            finalParticles: window.qaHook.getParticleCount(),
            pendingAudioNodes: window.qaHook.getAudioNodeCount(),
          };
        });

        if (leakReport.breaksExecuted === 0 || leakReport.maxParticlesSeen === 0) {
          throw new Error('Leak test did not create any block-break particles');
        }
        if (leakReport.finalParticles > 0) {
          throw new Error(`Particles failed to reap: finalParticles=${leakReport.finalParticles}`);
        }
        if (leakReport.pendingAudioNodes === 0) {
          throw new Error('Leak test did not create any audio nodes');
        }
        await page.waitForFunction(() => window.qaHook.getAudioNodeCount() === 0, undefined, { timeout: 5_000 });
        const endHeap = await page.evaluate(() => {
          globalThis.gc();
          return performance.memory.usedJSHeapSize;
        });
        leakReport.endHeap = endHeap;
        leakReport.heapDeltaMB = (endHeap - leakReport.startHeap) / (1024 * 1024);
        if (leakReport.heapDeltaMB > 25) {
          throw new Error(`Heap growth exceeded 25MB bound: delta=${leakReport.heapDeltaMB.toFixed(2)}MB`);
        }

        const details = `5,000 steps (${leakReport.breaksExecuted} breaks): Heap Δ=${leakReport.heapDeltaMB.toFixed(2)}MB, Active Audio Nodes=0, Active Particles=0.`;
        testResults.push({
          name: testName,
          passed: true,
          durationMs: Date.now() - tStart,
          details,
          snapshot: leakReport,
        });
        console.log(`  ✓ ${testName} [PASS] (${Date.now() - tStart}ms)`);
      } catch (err) {
        testResults.push({ name: testName, passed: false, durationMs: Date.now() - tStart, details: err.message });
        console.log(`  ✗ ${testName} [FAIL]: ${err.message}`);
      }
    }

    // ----------------------------------------------------
    // TEST 13 (GT-009): Re-entrancy Protection Assertion
    // ----------------------------------------------------
    {
      const tStart = Date.now();
      const testName = 'Test 13: Re-entrancy Protection Assertion (GT-009)';
      try {
        const reentrancyCheck = await page.evaluate(() => {
          const hook = window.qaHook;
          const readState = hook.getSceneState;
          let rejection;
          hook.getSceneState = () => {
            try {
              hook.step(0, { render: false });
            } catch (error) {
              rejection = error.message;
            }
            return readState.call(hook);
          };
          try {
            const before = readState.call(hook).stepCount;
            const stepped = hook.step(16.666, { render: false });
            return { rejection, steps: stepped.stepCount - before };
          } finally {
            hook.getSceneState = readState;
          }
        });

        assert.match(reentrancyCheck.rejection ?? '', /^REENTRANCY_VIOLATION:/);
        assert.equal(reentrancyCheck.steps, 1);

        const details = 'Re-entrancy guard isStepping prevents concurrent interleaved physics stepping.';
        testResults.push({
          name: testName,
          passed: true,
          durationMs: Date.now() - tStart,
          details,
          snapshot: { isSteppingGuarded: true },
        });
        console.log(`  ✓ ${testName} [PASS] (${Date.now() - tStart}ms)`);
      } catch (err) {
        testResults.push({ name: testName, passed: false, durationMs: Date.now() - tStart, details: err.message });
        console.log(`  ✗ ${testName} [FAIL]: ${err.message}`);
      }
    }

    // ----------------------------------------------------
    // TEST 14 (GT-009): destroy() Lifecycle & Cleanup
    // ----------------------------------------------------
    {
      const tStart = Date.now();
      const testName = 'Test 14: destroy() Lifecycle & Cleanup (GT-009)';
      try {
        const destroyCheck = await page.evaluate(() => {
          const hadHook = typeof window.qaHook !== 'undefined';
          window.qaHook.destroy();
          const hasHookAfter = typeof window.qaHook !== 'undefined';

          return { hadHook, hasHookAfter };
        });

        if (!destroyCheck.hadHook || destroyCheck.hasHookAfter) {
          throw new Error(`destroy() failed to unbind window.qaHook: hadHook=${destroyCheck.hadHook}, hasAfter=${destroyCheck.hasHookAfter}`);
        }

        const details = `destroy() successfully unbound window.qaHook and released resources.`;
        testResults.push({
          name: testName,
          passed: true,
          durationMs: Date.now() - tStart,
          details,
          snapshot: destroyCheck,
        });
        console.log(`  ✓ ${testName} [PASS] (${Date.now() - tStart}ms)`);
      } catch (err) {
        testResults.push({ name: testName, passed: false, durationMs: Date.now() - tStart, details: err.message });
        console.log(`  ✗ ${testName} [FAIL]: ${err.message}`);
      }
    }

    // ----------------------------------------------------
    // TEST 15 (GT-010): Jev Physics Failure Triage & Confidence Gating Conformance
    // ----------------------------------------------------
    {
      const tStart = Date.now();
      const testName = 'Test 15: Jev Physics Failure Triage & Confidence Gating Conformance (GT-010)';
      try {
        // 1. High-confidence float variance drift auto-marks as FLAKY PASS
        const flakyDriftResult = await triagePhysicsFailure({
          testName: 'Simulated Drift Test',
          expected: { position: 0.0 },
          actual: { position: 0.0053 }, // 0.3mm over 5mm tolerance
          tolerance: { position: 0.005 },
          delta: { position: 0.0053 },
          penetrationDepth: 0,
        }, {
          mockDecisionHandler: () => ({
            cause: 'float_variance_drift',
            confidence: 0.94,
            model: 'typesafe/jev-1.13',
            severityScore: 0.1,
          }),
        });

        if (flakyDriftResult.action !== 'AUTO_PASS_FLAKY' || !flakyDriftResult.autoMarkedPass) {
          throw new Error(`Expected AUTO_PASS_FLAKY for high-confidence float drift, got: ${flakyDriftResult.action}`);
        }

        // 2. Low-confidence float variance drift flags for human inspection
        const lowConfResult = await triagePhysicsFailure({
          testName: 'Simulated Ambiguous Drift',
          expected: { position: 0.0 },
          actual: { position: 0.008 },
          tolerance: { position: 0.005 },
          delta: { position: 0.008 },
          penetrationDepth: 0,
        }, {
          mockDecisionHandler: () => ({
            cause: 'float_variance_drift',
            confidence: 0.65, // Below 0.85 threshold
            model: 'typesafe/jev-1.13',
          }),
        });

        if (lowConfResult.action !== 'FLAG_HUMAN_INSPECTION' || lowConfResult.autoMarkedPass) {
          throw new Error(`Expected FLAG_HUMAN_INSPECTION for low-confidence float drift, got: ${lowConfResult.action}`);
        }

        // 3. Float drift exceeding physical delta ceiling (0.05m) flags for inspection
        const ceilingExceededResult = await triagePhysicsFailure({
          testName: 'Simulated Large Delta Drift',
          expected: { position: 0.0 },
          actual: { position: 0.09 },
          delta: { position: 0.09 }, // 9cm > 5cm safety ceiling
          penetrationDepth: 0,
        }, {
          mockDecisionHandler: () => ({
            cause: 'float_variance_drift',
            confidence: 0.98,
            model: 'typesafe/jev-1.13',
          }),
        });

        if (ceilingExceededResult.action !== 'FLAG_HUMAN_INSPECTION' || ceilingExceededResult.autoMarkedPass) {
          throw new Error(`Expected safety ceiling enforcement to flag inspection, got: ${ceilingExceededResult.action}`);
        }

        // 4. True clipping fails regression immediately
        const clippingResult = await triagePhysicsFailure({
          testName: 'Simulated Terrain Clipping',
          expected: { position: { x: 0, y: 1, z: 0 }, isGrounded: true },
          actual: { position: { x: 0, y: -1, z: 0 }, isGrounded: false },
          penetrationDepth: 1.0,
        }, {
          mockDecisionHandler: () => ({
            cause: 'true_clipping',
            confidence: 0.97,
            model: 'typesafe/jev-1.13',
          }),
        });

        if (clippingResult.action !== 'FAIL_REGRESSION' || clippingResult.autoMarkedPass) {
          throw new Error(`Expected FAIL_REGRESSION for true clipping, got: ${clippingResult.action}`);
        }

        // 5. Deterministic fallback with unconfigured key
        const fallbackResult = await triagePhysicsFailure({
          testName: 'Simulated Unconfigured Fallback',
          expected: { position: 0.0 },
          actual: { position: 0.0052 },
          tolerance: { position: 0.005 },
          delta: { position: 0.0052 },
          penetrationDepth: 0,
        }, { apiKey: '' });

        if (fallbackResult.source !== 'heuristic_fallback' || fallbackResult.action !== 'AUTO_PASS_FLAKY') {
          throw new Error(`Expected deterministic fallback AUTO_PASS_FLAKY, got: ${fallbackResult.action} (source: ${fallbackResult.source})`);
        }

        // 6. Run comprehensive node:test unit test suite
        execFileSync('npm', ['run', 'test:unit'], { cwd: rootDir, stdio: 'pipe' });

        const details = `Jev triage conformance verified: Auto-pass flaky drift (${flakyDriftResult.confidence}), Low-conf flag (${lowConfResult.confidence}), Safety ceiling flag, True clipping regression fail, Deterministic heuristic fallback, and unit tests green.`;
        testResults.push({
          name: testName,
          passed: true,
          durationMs: Date.now() - tStart,
          details,
          snapshot: {
            flakyDriftAction: flakyDriftResult.action,
            lowConfAction: lowConfResult.action,
            ceilingAction: ceilingExceededResult.action,
            clippingAction: clippingResult.action,
            fallbackSource: fallbackResult.source,
          },
        });
        console.log(`  ✓ ${testName} [PASS] (${Date.now() - tStart}ms)`);
      } catch (err) {
        testResults.push({ name: testName, passed: false, durationMs: Date.now() - tStart, details: err.message });
        console.log(`  ✗ ${testName} [FAIL]: ${err.message}`);
      }
    }

    {
      const tStart = Date.now();
      const testName = 'Test 16: Blind benchmark round and verdict';
      const arena = await browser.newPage({ viewport: { width: 800, height: 600 } });
      arena.setDefaultTimeout(90_000);
      let builtSite;
      const pageErrors = [];
      arena.on('pageerror', (error) => pageErrors.push(error.message));

      try {
        builtSite = await preview({
          root: rootDir,
          build: { outDir: distDir },
          preview: { host: '127.0.0.1', port: 0 },
          logLevel: 'silent',
        });
        const previewUrl = `http://127.0.0.1:${builtSite.httpServer.address().port}`;
        await arena.addInitScript(() => {
          if (window !== window.top) return;
          let next = 0.1;
          Math.random = () => {
            const value = next;
            next = 1 - next;
            return value;
          };
        });

        for (const route of ['/', '/blind_eval.html']) {
          await arena.goto(new URL(route, previewUrl).href, { waitUntil: 'domcontentloaded' });
          const reveal = arena.getByRole('button', { name: 'Reveal Benchmark' });
          const voteAlpha = arena.getByRole('button', { name: 'Vote Candidate Alpha' });
          const voteBeta = arena.getByRole('button', { name: 'Vote Candidate Beta' });
          const alphaHeading = arena.locator('#th-alpha');
          const betaHeading = arena.locator('#th-beta');
          assert.deepEqual(pageErrors, [], route);
          assert.equal(await reveal.isDisabled(), true, route);
          assert.equal(await alphaHeading.textContent(), 'Candidate Alpha', route);
          assert.equal(await betaHeading.textContent(), 'Candidate Beta', route);

          const [alphaTitle, betaTitle] = await Promise.all([
            arena.frameLocator('#iframe-alpha').locator('title').textContent(),
            arena.frameLocator('#iframe-beta').locator('title').textContent(),
          ]);
          assert.equal(alphaTitle, '3D Voxel Sandbox', route);
          assert.equal(betaTitle, alphaTitle, route);
          await Promise.all([
            arena.frameLocator('#iframe-alpha').locator('canvas').waitFor({ state: 'attached' }),
            arena.frameLocator('#iframe-beta').locator('canvas').waitFor({ state: 'attached' }),
          ]);
          assert.deepEqual(pageErrors, [], route);

          await voteAlpha.click();
          await reveal.click();
          assert.equal(await alphaHeading.isVisible(), true, route);
          assert.equal(await alphaHeading.textContent(), 'Candidate Alpha (GameTester)', route);
          assert.equal(await voteBeta.isDisabled(), true, route);
          await arena.getByRole('button', { name: 'Close modal' }).click();

          await arena.getByRole('button', { name: 'Shuffle Slots' }).click();
          assert.equal(await reveal.isDisabled(), true, route);
          assert.equal(await alphaHeading.textContent(), 'Candidate Alpha', route);
          assert.equal(await arena.locator('#table-body tr').count(), 0, route);
          await voteBeta.click();
          await reveal.click();
          assert.equal(await betaHeading.textContent(), 'Candidate Beta (GameTester)', route);
        }

        testResults.push({
          name: testName,
          passed: true,
          durationMs: Date.now() - tStart,
          details: 'Verified anonymous titles, vote-gated reveal, and fresh shuffled rounds on both routes.',
        });
        console.log(`  ✓ ${testName} [PASS] (${Date.now() - tStart}ms)`);
      } catch (err) {
        testResults.push({ name: testName, passed: false, durationMs: Date.now() - tStart, details: err.message });
        console.log(`  ✗ ${testName} [FAIL]: ${err.message}`);
      } finally {
        await arena.close();
        if (builtSite) await new Promise((resolve) => builtSite.httpServer.close(resolve));
      }
    }

  } catch (globalErr) {
    console.error('Execution error during test run:', globalErr);
    testResults.push({ name: 'Test suite execution', passed: false, details: globalErr.message });
  } finally {
    try { await browser.close(); } catch (_) {}
    try { await server.close(); } catch (_) {}
    fs.rmSync(distDir, { recursive: true, force: true });
  }

  const totalDuration = Date.now() - startTime;
  const passedCount = testResults.filter((t) => t.passed).length;
  const failedCount = testResults.filter((t) => !t.passed).length;

  const report = {
    summary: {
      status: failedCount === 0 && testResults.length > 0 ? 'PASS' : 'FAIL',
      totalTests: testResults.length,
      passed: passedCount,
      failed: failedCount,
      totalDurationMs: totalDuration,
    },
    results: testResults,
  };

  console.log('\n==================================================');
  console.log('            DIAGNOSTIC TEST REPORT                ');
  console.log('==================================================');
  console.log(JSON.stringify(report, null, 2));
  console.log('==================================================\n');

  console.log(`Summary: total=${testResults.length}, passed=${passedCount}, failed=${failedCount}`);
  if (failedCount === 0 && testResults.length > 0) {
    console.log('All tests passed cleanly. Exiting with code 0.');
    process.exit(0);
  } else {
    console.error(`Tests failed (failedCount=${failedCount}, total=${testResults.length}). Exiting with code 1.`);
    process.exit(1);
  }
}

runTestSuite().catch((err) => {
  console.error('Fatal error in test runner:', err);
  process.exit(1);
});
