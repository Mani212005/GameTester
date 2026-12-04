/**
 * Deterministic Heuristic Fallback for Jev Physics Triage.
 *
 * Evaluates engine signals deterministically when Jev API is unavailable,
 * timed out, disabled, or unconfigured.
 *
 * Follows the proven Bolo pattern: always returns a structured decision with
 * confidence, strictly biased toward flagging or failing when unsure so that
 * genuine physics regressions are never accidentally auto-passed.
 */

import { CONFIDENCE_THRESHOLDS } from './constants.ts';
import type { JevDecisionResult, PhysicsEngineSignals, Vector3D } from './types.ts';

type Kinematics = PhysicsEngineSignals['expected'];

/**
 * Executes the deterministic fallback evaluation on physics engine signals.
 */
export function evaluateDeterministicFallback(signals: PhysicsEngineSignals): JevDecisionResult {
  const {
    expected,
    actual,
    tolerance,
    delta,
    penetrationDepth = 0,
    boundingOverlap = false,
  } = signals;

  // 1. Check for State Desync or Teleportation (NaN, Infinity, or sudden warp)
  if (hasNonFiniteOrWarp(expected, actual)) {
    return {
      cause: 'state_desync_teleport',
      confidence: 0.95,
      severityScore: 3.5,
      model: 'deterministic_fallback_heuristic',
    };
  }

  // 2. Check for True Clipping or Collision Tunneling
  // Signals: significant bounding box penetration into solid geometry,
  // or unexpected ground loss (falling through floor).
  const isGroundLost = expected.isGrounded === true && actual.isGrounded === false;
  if (
    penetrationDepth >= CONFIDENCE_THRESHOLDS.PENETRATION_CLIPPING_THRESHOLD ||
    (boundingOverlap && penetrationDepth > 0.005) ||
    isGroundLost
  ) {
    return {
      cause: 'true_clipping',
      confidence: isGroundLost ? 0.95 : 0.90,
      severityScore: 3.8,
      model: 'deterministic_fallback_heuristic',
    };
  }

  // 3. Compute absolute position and velocity deltas
  const posDelta = computePositionDelta(expected, actual, delta?.position);
  const velDelta = computeVelocityDelta(expected, actual, delta?.velocity);

  // 4. Check for Collision Manifold / Impulse Explosion
  // Unphysically large velocity change without corresponding input
  if (velDelta > 15.0) {
    return {
      cause: 'collision_manifold_failure',
      confidence: 0.88,
      severityScore: 3.2,
      model: 'deterministic_fallback_heuristic',
    };
  }

  // 5. Check for Input Injection Lag
  // e.g. velocity delta matches an unapplied impulse, or position lag matches ~1 step of motion
  const dt = signals.dt ?? 0.016666;
  const expectedStepMotion = typeof expected.velocity === 'number'
    ? expected.velocity * dt
    : typeof expected.velocity === 'object' && expected.velocity !== null && 'z' in expected.velocity
    ? Math.abs((expected.velocity as any).z) * dt
    : 0;

  if (
    expectedStepMotion > 0.01 &&
    Math.abs(posDelta - expectedStepMotion) < 0.005 &&
    penetrationDepth === 0
  ) {
    return {
      cause: 'input_injection_lag',
      confidence: 0.82,
      severityScore: 2.0,
      model: 'deterministic_fallback_heuristic',
    };
  }

  // 6. Check for Float Variance Drift Envelope
  // Reference baseline tolerances:
  const posTol = tolerance?.position ?? 0.005; // 5mm
  const velTol = tolerance?.velocity ?? 0.15;  // 0.15 m/s

  const withinDriftEnvelope =
    posDelta <= CONFIDENCE_THRESHOLDS.MAX_FLOAT_DRIFT_POSITION_DELTA &&
    velDelta <= CONFIDENCE_THRESHOLDS.MAX_FLOAT_DRIFT_VELOCITY_DELTA &&
    penetrationDepth === 0 &&
    !boundingOverlap;

  if (withinDriftEnvelope) {
    // Calibrate confidence based on distance from baseline tolerance
    // If within 2x baseline tolerance: high confidence float drift
    if (posDelta <= posTol * 2.0 && velDelta <= velTol * 1.5) {
      return {
        cause: 'float_variance_drift',
        confidence: 0.92, // Meets HIGH_CONFIDENCE_AUTO_PASS (>= 0.85)
        severityScore: 0.2,
        model: 'deterministic_fallback_heuristic',
      };
    }

    // If in the outer margin (2x to 5x tolerance): lower confidence -> will flag for human inspection!
    return {
      cause: 'float_variance_drift',
      confidence: 0.72, // Below HIGH_CONFIDENCE_AUTO_PASS, triggers human inspection
      severityScore: 1.2,
      model: 'deterministic_fallback_heuristic',
    };
  }

  // 7. General Logic Regression (Default when divergence exceeds physical bounds)
  return {
    cause: 'logic_regression',
    confidence: 0.85,
    severityScore: 2.8,
    model: 'deterministic_fallback_heuristic',
  };
}

function hasNonFiniteValue(value: unknown): boolean {
  if (value == null) return false;
  if (typeof value === 'number') {
    return !Number.isFinite(value);
  }
  if (typeof value === 'object') {
    return Object.values(value).some(hasNonFiniteValue);
  }
  return false;
}

function hasNonFiniteOrWarp(expected: Kinematics, actual: Kinematics): boolean {
  if (hasNonFiniteValue(expected) || hasNonFiniteValue(actual)) {
    return true;
  }

  // Check sudden position warp (> 5 meters in a single step)
  const posDelta = computePositionDelta(expected, actual);
  return posDelta > 5.0;
}

export function computePositionDelta(expected: Kinematics, actual: Kinematics, reported?: number): number {
  return largestDelta(expected.position, actual.position, reported);
}

export function computeVelocityDelta(expected: Kinematics, actual: Kinematics, reported?: number): number {
  return largestDelta(expected.velocity, actual.velocity, reported);
}

function largestDelta(
  expected: number | Vector3D | undefined,
  actual: number | Vector3D | undefined,
  reported: number | undefined,
): number {
  if (hasNonFiniteValue(reported) || hasNonFiniteValue(expected) || hasNonFiniteValue(actual)) {
    return Infinity;
  }
  const reportedMagnitude = typeof reported === 'number' ? Math.abs(reported) : 0;
  if (typeof expected === 'number' && typeof actual === 'number') {
    const measured = Math.abs(actual - expected);
    return Number.isFinite(measured) ? Math.max(reportedMagnitude, measured) : Infinity;
  }
  if (expected && typeof expected === 'object' && actual && typeof actual === 'object') {
    const dx = (actual.x ?? 0) - (expected.x ?? 0);
    const dy = (actual.y ?? 0) - (expected.y ?? 0);
    const dz = (actual.z ?? 0) - (expected.z ?? 0);
    const measured = Math.hypot(dx, dy, dz);
    return Number.isFinite(measured) ? Math.max(reportedMagnitude, measured) : Infinity;
  }
  return reportedMagnitude;
}
