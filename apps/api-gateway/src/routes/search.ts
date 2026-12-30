// ═══════════════════════════════════════════════════════════════
// FootStats — Global Search Route (pg_trgm Fuzzy Search)
// ═══════════════════════════════════════════════════════════════

import type { FastifyInstance } from 'fastify';
import { query } from '@footstats/db';
import type { SearchResult } from '@footstats/shared-types';
import { getRedis } from '../infra/redis';
import { config } from '../config';

interface GlobalSearchQuerystring {
  q?: string;
  limit?: string;
  type?: string;
}

interface SearchRow {
  id: string;
  name: string;
  subtitle: string | null;
  imageUrl: string | null;
  score: number | string;
}

const VALID_TYPES = new Set(['COMPETITION', 'TEAM', 'PLAYER', 'ALL']);

export async function globalSearchRoutes(app: FastifyInstance): Promise<void> {
  // ─── GET /api/search?q=<query>&limit=10&type=ALL ──────────
  app.get<{ Querystring: GlobalSearchQuerystring }>(
    '/api/search',
    async (req, reply) => {
      const rawQuery = (req.query.q ?? '').trim();
      const limit = Math.min(25, Math.max(1, parseInt(req.query.limit ?? '10', 10) || 10));
      const requestedType = (req.query.type ?? 'ALL').toUpperCase();
      const typeFilter = VALID_TYPES.has(requestedType) ? requestedType : 'ALL';

      if (rawQuery.length < 2) {
        return reply.status(400).send({
          success: false,
          error: { code: 'INVALID_QUERY', message: 'Query parameter "q" must be at least 2 characters' },
        });
      }

      const redis = getRedis();
      const cacheKey = `api:global-search:${rawQuery.toLowerCase()}:${typeFilter}:${limit}`;
      const cached = await redis.get(cacheKey);
      if (cached) {
        reply.header('X-Cache', 'HIT');
        return reply.send(JSON.parse(cached));
      }

      const startTime = Date.now();
      const searchPattern = `%${rawQuery}%`;

      const [competitions, teams, players] = await Promise.all([
        typeFilter === 'ALL' || typeFilter === 'COMPETITION'
          ? query<SearchRow>(
              `
              SELECT
                id,
                name,
                short_name AS subtitle,
                logo_url AS "imageUrl",
                GREATEST(
                  similarity(name, $1),
                  COALESCE(similarity(short_name, $1), 0)
                ) AS score
              FROM competitions
              WHERE is_active = true
                AND (
                  name % $1
                  OR short_name % $1
                  OR name ILIKE $2
                  OR short_name ILIKE $2
                )
              ORDER BY score DESC, display_order ASC
              LIMIT $3
              `,
              [rawQuery, searchPattern, limit],
            )
          : Promise.resolve([] as SearchRow[]),

        typeFilter === 'ALL' || typeFilter === 'TEAM'
          ? query<SearchRow>(
              `
              SELECT
                id,
                name,
                short_name AS subtitle,
                logo_url AS "imageUrl",
                GREATEST(
                  similarity(name, $1),
                  COALESCE(similarity(short_name, $1), 0)
                ) AS score
              FROM teams
              WHERE name % $1
                 OR short_name % $1
                 OR name ILIKE $2
                 OR short_name ILIKE $2
              ORDER BY score DESC, current_elo DESC
              LIMIT $3
              `,
              [rawQuery, searchPattern, limit],
            )
          : Promise.resolve([] as SearchRow[]),

        typeFilter === 'ALL' || typeFilter === 'PLAYER'
          ? query<SearchRow>(
              `
              SELECT
                id,
                name,
                COALESCE(display_name, short_name) AS subtitle,
                photo_url AS "imageUrl",
                GREATEST(
                  similarity(name, $1),
                  COALESCE(similarity(display_name, $1), 0),
                  COALESCE(similarity(short_name, $1), 0)
                ) AS score
              FROM players
              WHERE is_active = true
                AND (
                  name % $1
                  OR display_name % $1
                  OR short_name % $1
                  OR name ILIKE $2
                  OR display_name ILIKE $2
                  OR short_name ILIKE $2
                )
              ORDER BY score DESC, name ASC
              LIMIT $3
              `,
              [rawQuery, searchPattern, limit],
            )
          : Promise.resolve([] as SearchRow[]),
      ]);

      const mapRows = (
        rows: SearchRow[],
        type: SearchResult['type'],
      ): SearchResult[] =>
        rows.map((row) => ({
          type,
          id: row.id,
          name: row.name,
          subtitle: row.subtitle,
          imageUrl: row.imageUrl,
          score: Number(row.score) || 0,
        }));

      const grouped = {
        competitions: mapRows(competitions, 'COMPETITION'),
        teams: mapRows(teams, 'TEAM'),
        players: mapRows(players, 'PLAYER'),
      };

      const results = [
        ...grouped.competitions,
        ...grouped.teams,
        ...grouped.players,
      ]
        .sort((a, b) => b.score - a.score)
        .slice(0, limit);

      const response = {
        success: true,
        data: {
          query: rawQuery,
          results,
          grouped,
          total: results.length,
          processingTimeMs: Date.now() - startTime,
        },
      };

      await redis.set(cacheKey, JSON.stringify(response), 'EX', config.cache.search);
      reply.header('X-Cache', 'MISS');
      return reply.send(response);
    },
  );
}
