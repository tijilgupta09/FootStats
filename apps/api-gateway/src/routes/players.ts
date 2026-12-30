// ═══════════════════════════════════════════════════════════════
// FootStats — Player Profile & Comparison Routes
// ═══════════════════════════════════════════════════════════════

import type { FastifyInstance } from 'fastify';
import { query, queryOne } from '@footstats/db';
import type { PlayerStatSummary } from '@footstats/shared-types';
import { getRedis } from '../infra/redis';
import { config } from '../config';

interface IdParams {
  id: string;
}

interface CompareQuerystring {
  with?: string;
  compareWith?: string;
  opponentId?: string;
}

interface PlayerRow {
  id: string;
  name: string;
  short_name: string | null;
  display_name: string | null;
  date_of_birth: string | null;
  position: string | null;
  shirt_number: number | null;
  height_cm: number | null;
  weight_kg: number | null;
  preferred_foot: string | null;
  photo_url: string | null;
  market_value_eur: string | number | null;
  is_active: boolean;
  metadata: Record<string, unknown>;
  current_team_id: string | null;
  nationality_id: string | null;
  nationality_name: string | null;
  nationality_flag: string | null;
  team_name: string | null;
  team_short: string | null;
  team_logo: string | null;
}

interface AggregatedStatsRow {
  appearances: string;
  goals: string;
  penalty_goals: string;
  own_goals: string;
  assists: string;
  yellow_cards: string;
  red_cards: string;
}

async function fetchPlayerRecord(id: string): Promise<PlayerRow | null> {
  return queryOne<PlayerRow>(
    `
    SELECT p.*,
      co.name AS nationality_name, co.flag_url AS nationality_flag,
      t.name AS team_name, t.short_name AS team_short, t.logo_url AS team_logo
    FROM players p
    LEFT JOIN countries co ON co.id = p.nationality_id
    LEFT JOIN teams t ON t.id = p.current_team_id
    WHERE p.id::text = $1
    `,
    [id],
  );
}

async function fetchPlayerStats(playerId: string): Promise<PlayerStatSummary> {
  const row = await queryOne<AggregatedStatsRow>(
    `
    SELECT
      COUNT(DISTINCT me.match_id)::text AS appearances,
      COUNT(*) FILTER (WHERE me.player_id = $1 AND me.event_type IN ('GOAL', 'PENALTY_GOAL'))::text AS goals,
      COUNT(*) FILTER (WHERE me.player_id = $1 AND me.event_type = 'PENALTY_GOAL')::text AS penalty_goals,
      COUNT(*) FILTER (WHERE me.player_id = $1 AND me.event_type = 'OWN_GOAL')::text AS own_goals,
      COUNT(*) FILTER (WHERE me.related_player_id = $1 AND me.event_type IN ('GOAL', 'PENALTY_GOAL'))::text AS assists,
      COUNT(*) FILTER (WHERE me.player_id = $1 AND me.event_type IN ('YELLOW_CARD', 'SECOND_YELLOW'))::text AS yellow_cards,
      COUNT(*) FILTER (WHERE me.player_id = $1 AND me.event_type IN ('RED_CARD', 'SECOND_YELLOW'))::text AS red_cards
    FROM match_events me
    WHERE me.player_id = $1 OR me.related_player_id = $1
    `,
    [playerId],
  );

  return {
    appearances: parseInt(row?.appearances ?? '0', 10),
    goals: parseInt(row?.goals ?? '0', 10),
    penaltyGoals: parseInt(row?.penalty_goals ?? '0', 10),
    ownGoals: parseInt(row?.own_goals ?? '0', 10),
    assists: parseInt(row?.assists ?? '0', 10),
    yellowCards: parseInt(row?.yellow_cards ?? '0', 10),
    redCards: parseInt(row?.red_cards ?? '0', 10),
  };
}

export async function playersRoutes(app: FastifyInstance): Promise<void> {
  // ─── GET /api/players/:id ─────────────────────────────────
  app.get<{ Params: IdParams }>(
    '/api/players/:id',
    async (req, reply) => {
      const { id } = req.params;
      const redis = getRedis();

      const cacheKey = `api:players:${id}`;
      const cached = await redis.get(cacheKey);
      if (cached) {
        reply.header('X-Cache', 'HIT');
        return reply.send(JSON.parse(cached));
      }

      const player = await fetchPlayerRecord(id);
      if (!player) {
        return reply.status(404).send({
          success: false,
          error: { code: 'NOT_FOUND', message: 'Player not found' },
        });
      }

      const [stats, recentEvents] = await Promise.all([
        fetchPlayerStats(player.id),
        query(
          `
          SELECT me.*, m.kickoff_at,
            ht.name AS home_team_name, at2.name AS away_team_name,
            c.short_name AS competition_short
          FROM match_events me
          JOIN matches m ON m.id = me.match_id
          JOIN teams ht ON ht.id = m.home_team_id
          JOIN teams at2 ON at2.id = m.away_team_id
          JOIN competitions c ON c.id = m.competition_id
          WHERE me.player_id = $1 OR me.related_player_id = $1
          ORDER BY m.kickoff_at DESC, me.minute DESC
          LIMIT 30
          `,
          [player.id],
        ),
      ]);

      const response = {
        success: true,
        data: {
          player,
          stats,
          recentEvents,
        },
      };

      await redis.set(cacheKey, JSON.stringify(response), 'EX', config.cache.playerProfile);
      reply.header('X-Cache', 'MISS');
      return reply.send(response);
    },
  );

  // ─── GET /api/players/:id/compare?with=<otherPlayerId> ────
  app.get<{ Params: IdParams; Querystring: CompareQuerystring }>(
    '/api/players/:id/compare',
    async (req, reply) => {
      const { id } = req.params;
      const compareId = (
        req.query.with ??
        req.query.compareWith ??
        req.query.opponentId ??
        ''
      ).trim();

      if (!compareId) {
        return reply.status(400).send({
          success: false,
          error: {
            code: 'MISSING_COMPARE_TARGET',
            message: 'Query parameter "with" is required (e.g. ?with=<playerId>)',
          },
        });
      }

      if (id === compareId) {
        return reply.status(400).send({
          success: false,
          error: {
            code: 'INVALID_COMPARE_TARGET',
            message: 'Cannot compare a player with themselves',
          },
        });
      }

      const redis = getRedis();
      const cacheKey = `api:players:compare:${id}:${compareId}`;
      const cached = await redis.get(cacheKey);
      if (cached) {
        reply.header('X-Cache', 'HIT');
        return reply.send(JSON.parse(cached));
      }

      const [playerA, playerB] = await Promise.all([
        fetchPlayerRecord(id),
        fetchPlayerRecord(compareId),
      ]);

      if (!playerA || !playerB) {
        return reply.status(404).send({
          success: false,
          error: {
            code: 'NOT_FOUND',
            message: !playerA ? 'Primary player not found' : 'Comparison player not found',
          },
        });
      }

      const [statsA, statsB] = await Promise.all([
        fetchPlayerStats(playerA.id),
        fetchPlayerStats(playerB.id),
      ]);

      const marketValueA = playerA.market_value_eur != null ? Number(playerA.market_value_eur) : null;
      const marketValueB = playerB.market_value_eur != null ? Number(playerB.market_value_eur) : null;

      const response = {
        success: true,
        data: {
          playerA: { profile: playerA, stats: statsA },
          playerB: { profile: playerB, stats: statsB },
          delta: {
            appearances: statsA.appearances - statsB.appearances,
            goals: statsA.goals - statsB.goals,
            assists: statsA.assists - statsB.assists,
            yellowCards: statsA.yellowCards - statsB.yellowCards,
            redCards: statsA.redCards - statsB.redCards,
            heightCm:
              playerA.height_cm != null && playerB.height_cm != null
                ? playerA.height_cm - playerB.height_cm
                : null,
            marketValueEur:
              marketValueA != null && marketValueB != null
                ? marketValueA - marketValueB
                : null,
          },
        },
      };

      await redis.set(cacheKey, JSON.stringify(response), 'EX', config.cache.playerProfile);
      reply.header('X-Cache', 'MISS');
      return reply.send(response);
    },
  );
}
