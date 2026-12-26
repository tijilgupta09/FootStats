// ═══════════════════════════════════════════════════════════════
// FootStats — Poisson / Dixon-Coles Prediction Model
// ═══════════════════════════════════════════════════════════════
//
// Pre-match scoreline probability matrix using the Poisson
// distribution. The Dixon-Coles correction is applied to the
// low-scoring cells (0-0, 1-0, 0-1, 1-1) for better calibration.
//
// References:
//   Dixon & Coles (1997) — "Modelling Association Football Scores"
//   Karlis & Ntzoufras (2003) — "Analysis of sports data by using
//     bivariate Poisson models"
//

import { query } from '@footstats/db';

// ─── Constants ───────────────────────────────────────────────

/** Maximum goals to include in the scoreline matrix (per side). */
const MAX_GOALS = 8;

/** Default Dixon-Coles correction parameter (rho). Empirically ~−0.13. */
export const DEFAULT_RHO = -0.13;

/** Safe bounds for calibrated Dixon-Coles rho parameter. */
const RHO_MIN = -0.25;
const RHO_MAX = 0.0;

/** Default home advantage multiplier applied to raw attack ratings. */
export const DEFAULT_HOME_ADVANTAGE = 1.15;

/** Default league average goals per match (home + away combined). */
export const DEFAULT_LEAGUE_AVG_GOALS = 2.65;

/** Relative Elo scale factor — governs how much (home.elo - away.elo) shifts λ. */
const ELO_GOAL_SCALE = 1200;

/** Minimum finished matches required before trusting calibrated parameters. */
const MIN_CALIBRATION_MATCHES = 30;

/** In-memory TTL for calibrated league parameters (1 hour). */
const CALIBRATION_TTL_MS = 60 * 60 * 1000;

// ─── Types ───────────────────────────────────────────────────

export interface TeamRatings {
  elo: number;
  /** Season attack rating (avg goals scored per home/away match) */
  attackRating: number;
  /** Season defence rating (avg goals conceded per home/away match) */
  defenceRating: number;
  /** Count of red cards accumulated this season */
  redCards: number;
}

export interface LeagueCalibrationParams {
  competitionId: string;
  leagueAvgGoals: number;
  homeAdvantage: number;
  rho: number;
  sampleSize: number;
  calibratedAt: string;
  source: 'calibrated' | 'default';
}

export interface PoissonInput {
  home: TeamRatings;
  away: TeamRatings;
  /** League average goals per match (home + away combined) */
  leagueAvgGoals: number;
  /** Optional calibrated home advantage multiplier (defaults to 1.15) */
  homeAdvantage?: number;
  /** Optional calibrated Dixon-Coles rho (defaults to -0.13) */
  rho?: number;
  /** Whether the home team has a red card disadvantage in-game */
  homeRedCards?: number;
  /** Whether the away team has a red card disadvantage in-game */
  awayRedCards?: number;
  /** Elapsed match minute (0 = pre-match) */
  minute?: number;
  /** Current home score (live mode) */
  homeScore?: number;
  /** Current away score (live mode) */
  awayScore?: number;
}

export interface PoissonOutput {
  /** Expected goals for home team (λ_home) */
  lambdaHome: number;
  /** Expected goals for away team (λ_away) */
  lambdaAway: number;
  /** [homeGoals][awayGoals] probability matrix (MAX_GOALS+1 × MAX_GOALS+1) */
  scorelineMatrix: number[][];
  /** Most likely scoreline [homeGoals, awayGoals] */
  mostLikelyScoreline: [number, number];
  homeWin: number;
  draw: number;
  awayWin: number;
  over25: number;
  btts: number;
  modelVersion: string;
  calculatedAt: string;
}

// ─── Math Utilities ──────────────────────────────────────────

/** Poisson probability mass: P(X = k | λ) */
function poissonPMF(lambda: number, k: number): number {
  if (k < 0) return 0;
  // Use log-space to avoid factorial overflow
  let logProb = -lambda + k * Math.log(Math.max(lambda, 1e-10));
  for (let i = 1; i <= k; i++) logProb -= Math.log(i);
  return Math.exp(logProb);
}

/**
 * Dixon-Coles correction factor τ for cells (0,0), (1,0), (0,1), (1,1).
 * Makes low-scoring draws slightly more likely — a known Poisson defect.
 */
function dixonColesTau(
  h: number,
  a: number,
  lh: number,
  la: number,
  rho = DEFAULT_RHO,
): number {
  if (h === 0 && a === 0) return 1 - lh * la * rho;
  if (h === 1 && a === 0) return 1 + la * rho;
  if (h === 0 && a === 1) return 1 + lh * rho;
  if (h === 1 && a === 1) return 1 - rho;
  return 1;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

// ─── Dynamic League Calibration ──────────────────────────────

interface CalibrationCacheEntry {
  params: LeagueCalibrationParams;
  expiresAt: number;
}

const calibrationCache = new Map<string, CalibrationCacheEntry>();

function defaultCalibrationParams(
  competitionId: string,
  sampleSize = 0,
): LeagueCalibrationParams {
  return {
    competitionId,
    leagueAvgGoals: DEFAULT_LEAGUE_AVG_GOALS,
    homeAdvantage: DEFAULT_HOME_ADVANTAGE,
    rho: DEFAULT_RHO,
    sampleSize,
    calibratedAt: new Date().toISOString(),
    source: 'default',
  };
}

/**
 * Return cached calibration params if still valid, without hitting the DB.
 */
export function getCachedLeagueCalibration(
  competitionId: string,
): LeagueCalibrationParams | null {
  const entry = calibrationCache.get(competitionId);
  if (!entry) return null;
  if (Date.now() >= entry.expiresAt) {
    calibrationCache.delete(competitionId);
    return null;
  }
  return entry.params;
}

/** Clear in-memory league calibration cache (e.g., after batch updates or tests). */
export function clearCalibrationCache(): void {
  calibrationCache.clear();
}

/**
 * Estimate Dixon-Coles `rho` via 1D profile log-likelihood grid search
 * over [RHO_MIN, RHO_MAX] using observed scoreline frequencies.
 */
function estimateRho(
  scoreCounts: number[][],
  avgHome: number,
  avgAway: number,
): number {
  let bestRho = DEFAULT_RHO;
  let bestLogLik = -Infinity;

  const STEP = 0.005;
  for (let candidate = RHO_MIN; candidate <= RHO_MAX + 1e-9; candidate += STEP) {
    const rho = clamp(Math.round(candidate * 1000) / 1000, RHO_MIN, RHO_MAX);

    // Ensure all Dixon-Coles tau adjustment factors stay strictly positive
    if (
      dixonColesTau(0, 0, avgHome, avgAway, rho) <= 0 ||
      dixonColesTau(1, 0, avgHome, avgAway, rho) <= 0 ||
      dixonColesTau(0, 1, avgHome, avgAway, rho) <= 0 ||
      dixonColesTau(1, 1, avgHome, avgAway, rho) <= 0
    ) {
      continue;
    }

    const matrix = buildScorelineMatrix(avgHome, avgAway, rho);
    let logLik = 0;

    for (let h = 0; h <= MAX_GOALS; h++) {
      for (let a = 0; a <= MAX_GOALS; a++) {
        const count = scoreCounts[h]![a]!;
        if (count > 0) {
          logLik += count * Math.log(Math.max(matrix[h]![a]!, 1e-12));
        }
      }
    }

    if (logLik > bestLogLik) {
      bestLogLik = logLik;
      bestRho = rho;
    }
  }

  return clamp(bestRho, RHO_MIN, RHO_MAX);
}

/**
 * Dynamically calibrate league-specific Dixon-Coles parameters from
 * historical finished matches in PostgreSQL.
 *
 * Results are cached in memory for `CALIBRATION_TTL_MS` (1 hour) so live
 * inference remains sub-millisecond. Falls back cleanly to default constants
 * when fewer than 30 finished matches exist or the query fails.
 */
export async function calibrateLeagueParameters(
  competitionId: string,
  options?: { forceRefresh?: boolean; ttlMs?: number },
): Promise<LeagueCalibrationParams> {
  if (!options?.forceRefresh) {
    const cached = getCachedLeagueCalibration(competitionId);
    if (cached) return cached;
  }

  const ttlMs = options?.ttlMs ?? CALIBRATION_TTL_MS;

  try {
    const rows = await query<{ home_score: number; away_score: number }>(`
      SELECT home_score, away_score
      FROM matches
      WHERE competition_id = $1
        AND status IN ('FT', 'AET', 'AP')
        AND home_score IS NOT NULL
        AND away_score IS NOT NULL
      ORDER BY kickoff_at DESC
      LIMIT 500
    `, [competitionId]);

    if (rows.length < MIN_CALIBRATION_MATCHES) {
      const fallback = defaultCalibrationParams(competitionId, rows.length);
      calibrationCache.set(competitionId, {
        params: fallback,
        expiresAt: Date.now() + ttlMs,
      });
      return fallback;
    }

    const size = MAX_GOALS + 1;
    const scoreCounts: number[][] = Array.from({ length: size }, () =>
      new Array<number>(size).fill(0),
    );

    let totalHome = 0;
    let totalAway = 0;

    for (const row of rows) {
      const h = Number(row.home_score);
      const a = Number(row.away_score);
      totalHome += h;
      totalAway += a;

      const hc = Math.min(Math.max(Math.round(h), 0), MAX_GOALS);
      const ac = Math.min(Math.max(Math.round(a), 0), MAX_GOALS);
      scoreCounts[hc]![ac]! += 1;
    }

    const n = rows.length;
    const avgHome = Math.max(totalHome / n, 0.25);
    const avgAway = Math.max(totalAway / n, 0.25);

    const leagueAvgGoals = Math.round(clamp(avgHome + avgAway, 1.5, 4.5) * 1000) / 1000;
    const homeAdvantage = Math.round(clamp(avgHome / avgAway, 1.0, 1.6) * 1000) / 1000;
    const rho = estimateRho(scoreCounts, avgHome, avgAway);

    const calibrated: LeagueCalibrationParams = {
      competitionId,
      leagueAvgGoals,
      homeAdvantage,
      rho,
      sampleSize: n,
      calibratedAt: new Date().toISOString(),
      source: 'calibrated',
    };

    calibrationCache.set(competitionId, {
      params: calibrated,
      expiresAt: Date.now() + ttlMs,
    });

    return calibrated;
  } catch (err) {
    console.warn(
      `[Poisson] Failed to calibrate league ${competitionId}, using defaults:`,
      err,
    );
    const fallback = defaultCalibrationParams(competitionId, 0);
    calibrationCache.set(competitionId, {
      params: fallback,
      expiresAt: Date.now() + Math.min(ttlMs, 5 * 60 * 1000),
    });
    return fallback;
  }
}

// ─── λ Calculation ───────────────────────────────────────────

/**
 * Calculate expected goals (λ) for each team using Elo ratings
 * and historical attack/defence ratings.
 *
 * Formula:
 *   λ_home = attackHome × (1/defenceAway) × leagueAvg/2 × homeAdvantage × homeEloFactor
 *   λ_away = attackAway × (1/defenceHome) × leagueAvg/2 × awayEloFactor
 */
export function calculateExpectedGoals(
  home: TeamRatings,
  away: TeamRatings,
  leagueAvgGoals: number,
  homeRedCards = 0,
  awayRedCards = 0,
  homeAdvantage = DEFAULT_HOME_ADVANTAGE,
): { lambdaHome: number; lambdaAway: number } {
  const halfAvg = leagueAvgGoals / 2;

  // Relative Elo strength adjustment (symmetric around 1.0 so two high-Elo
  // teams playing each other do not both inflate into the λ upper clamp).
  const eloDiff = home.elo - away.elo;
  const homeEloFactor = Math.pow(10, eloDiff / ELO_GOAL_SCALE);
  const awayEloFactor = Math.pow(10, -eloDiff / ELO_GOAL_SCALE);

  // Base expected goals
  let lambdaHome =
    home.attackRating *
    (1 / Math.max(away.defenceRating, 0.1)) *
    halfAvg *
    homeAdvantage *
    homeEloFactor;

  let lambdaAway =
    away.attackRating *
    (1 / Math.max(home.defenceRating, 0.1)) *
    halfAvg *
    awayEloFactor;

  // Red card penalty: each red card reduces λ by ~18%
  const RED_CARD_PENALTY = 0.18;
  lambdaHome *= Math.pow(1 - RED_CARD_PENALTY, homeRedCards);
  lambdaAway *= Math.pow(1 - RED_CARD_PENALTY, awayRedCards);

  // Clamp to sensible range [0.05, 5.0]
  lambdaHome = Math.min(5.0, Math.max(0.05, lambdaHome));
  lambdaAway = Math.min(5.0, Math.max(0.05, lambdaAway));

  return { lambdaHome, lambdaAway };
}

// ─── Scoreline Matrix ────────────────────────────────────────

/**
 * Build the full (MAX_GOALS+1) × (MAX_GOALS+1) scoreline
 * probability matrix with Dixon-Coles correction.
 */
export function buildScorelineMatrix(
  lambdaHome: number,
  lambdaAway: number,
  rho = DEFAULT_RHO,
): number[][] {
  const size = MAX_GOALS + 1;
  const matrix: number[][] = Array.from({ length: size }, () =>
    new Array<number>(size).fill(0),
  );

  let totalMass = 0;

  for (let h = 0; h < size; h++) {
    for (let a = 0; a < size; a++) {
      const p =
        poissonPMF(lambdaHome, h) *
        poissonPMF(lambdaAway, a) *
        dixonColesTau(h, a, lambdaHome, lambdaAway, rho);
      matrix[h]![a] = p;
      totalMass += p;
    }
  }

  // Renormalise so rows sum correctly after DC correction
  if (totalMass > 0) {
    for (let h = 0; h < size; h++) {
      for (let a = 0; a < size; a++) {
        matrix[h]![a]! /= totalMass;
      }
    }
  }

  return matrix;
}

// ─── Outcome Probabilities ───────────────────────────────────

export interface OutcomeProbabilities {
  homeWin: number;
  draw: number;
  awayWin: number;
  over25: number;
  btts: number;
  mostLikelyScoreline: [number, number];
}

export function deriveOutcomes(matrix: number[][]): OutcomeProbabilities {
  let homeWin = 0;
  let draw = 0;
  let awayWin = 0;
  let over25 = 0;
  let btts = 0;

  let maxProb = -1;
  let mostLikelyScoreline: [number, number] = [1, 1];

  for (let h = 0; h < matrix.length; h++) {
    for (let a = 0; a < (matrix[h]?.length ?? 0); a++) {
      const p = matrix[h]![a]!;
      if (h > a) homeWin += p;
      else if (h === a) draw += p;
      else awayWin += p;

      if (h + a > 2) over25 += p; // strictly over 2.5
      if (h > 0 && a > 0) btts += p;

      if (p > maxProb) {
        maxProb = p;
        mostLikelyScoreline = [h, a];
      }
    }
  }

  return { homeWin, draw, awayWin, over25, btts, mostLikelyScoreline };
}

// ─── Main Pre-match Prediction ───────────────────────────────

export const MODEL_VERSION = 'poisson-dc-v1.0';

/**
 * Run the full pre-match Poisson model.
 * Returns the complete PoissonOutput for storage in `matches.predictions`.
 */
export function runPoissonModel(input: PoissonInput): PoissonOutput {
  const { lambdaHome, lambdaAway } = calculateExpectedGoals(
    input.home,
    input.away,
    input.leagueAvgGoals,
    input.homeRedCards ?? 0,
    input.awayRedCards ?? 0,
    input.homeAdvantage ?? DEFAULT_HOME_ADVANTAGE,
  );

  const matrix = buildScorelineMatrix(
    lambdaHome,
    lambdaAway,
    input.rho ?? DEFAULT_RHO,
  );
  const { homeWin, draw, awayWin, over25, btts, mostLikelyScoreline } =
    deriveOutcomes(matrix);

  return {
    lambdaHome: Math.round(lambdaHome * 1000) / 1000,
    lambdaAway: Math.round(lambdaAway * 1000) / 1000,
    scorelineMatrix: matrix.map((row) =>
      row.map((v) => Math.round(v * 10000) / 10000),
    ),
    mostLikelyScoreline,
    homeWin: Math.round(homeWin * 10000) / 10000,
    draw: Math.round(draw * 10000) / 10000,
    awayWin: Math.round(awayWin * 10000) / 10000,
    over25: Math.round(over25 * 10000) / 10000,
    btts: Math.round(btts * 10000) / 10000,
    modelVersion: MODEL_VERSION,
    calculatedAt: new Date().toISOString(),
  };
}

/**
 * Quick in-game λ rescaling.
 * After `minute` elapsed, the remaining λ for each team is:
 *   λ_remaining = λ_full × (1 - minute/90)
 * This is added to any goals already scored to get the full-time
 * expected total (for live win-probability).
 */
export function scaleForRemainingTime(
  lambdaHome: number,
  lambdaAway: number,
  minute: number,
  period?: string,
): { scaledHome: number; scaledAway: number } {
  // Clamp — don't go below 1 minute remaining
  const totalMinutes = period?.startsWith('ET') ? 120 : 90;
  const elapsed = Math.min(Math.max(minute, 0), totalMinutes);
  const remaining = Math.max(totalMinutes - elapsed, 1) / totalMinutes;

  return {
    scaledHome: lambdaHome * remaining,
    scaledAway: lambdaAway * remaining,
  };
}
