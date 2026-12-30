-- ═══════════════════════════════════════════════════════════════
-- FootStats — Migration 003: FotMob-Style Features
-- Favorites, Notification Subscriptions, Broadcast Rights & Trgm
-- ═══════════════════════════════════════════════════════════════

CREATE EXTENSION IF NOT EXISTS "pg_trgm";

-- ─── User Favorites ──────────────────────────────────────────
CREATE TABLE IF NOT EXISTS user_favorites (
    id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id     TEXT NOT NULL,
    entity_type VARCHAR(30) NOT NULL CHECK (entity_type IN (
        'TEAM', 'PLAYER', 'COMPETITION', 'MATCH'
    )),
    entity_id   UUID NOT NULL,
    sort_order  INT NOT NULL DEFAULT 0,
    metadata    JSONB NOT NULL DEFAULT '{}',
    created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE(user_id, entity_type, entity_id)
);

CREATE INDEX IF NOT EXISTS idx_user_favorites_user
    ON user_favorites(user_id, entity_type, sort_order);
CREATE INDEX IF NOT EXISTS idx_user_favorites_entity
    ON user_favorites(entity_type, entity_id);

-- ─── Notification Subscriptions ──────────────────────────────
CREATE TABLE IF NOT EXISTS notification_subscriptions (
    id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id     TEXT NOT NULL,
    entity_type VARCHAR(30) NOT NULL CHECK (entity_type IN (
        'MATCH', 'TEAM', 'COMPETITION', 'PLAYER'
    )),
    entity_id   UUID NOT NULL,
    channel     VARCHAR(20) NOT NULL DEFAULT 'PUSH' CHECK (channel IN (
        'PUSH', 'EMAIL', 'WEBHOOK'
    )),
    endpoint    TEXT,
    events      TEXT[] NOT NULL DEFAULT ARRAY[
        'KICKOFF', 'GOAL', 'RED_CARD', 'PENALTY', 'FULLTIME'
    ],
    is_active   BOOLEAN NOT NULL DEFAULT TRUE,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE(user_id, entity_type, entity_id, channel)
);

CREATE INDEX IF NOT EXISTS idx_notif_subs_user
    ON notification_subscriptions(user_id) WHERE is_active = TRUE;
CREATE INDEX IF NOT EXISTS idx_notif_subs_entity
    ON notification_subscriptions(entity_type, entity_id) WHERE is_active = TRUE;

DROP TRIGGER IF EXISTS set_notification_subscriptions_updated_at ON notification_subscriptions;
CREATE TRIGGER set_notification_subscriptions_updated_at
    BEFORE UPDATE ON notification_subscriptions
    FOR EACH ROW EXECUTE FUNCTION trigger_set_updated_at();

-- ─── Broadcast Rights ────────────────────────────────────────
CREATE TABLE IF NOT EXISTS broadcast_rights (
    id                   UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    competition_id       UUID NOT NULL REFERENCES competitions(id) ON DELETE CASCADE,
    country_id           UUID REFERENCES countries(id) ON DELETE SET NULL,
    region_code          VARCHAR(10) NOT NULL DEFAULT 'GLOBAL',
    broadcaster_name     VARCHAR(150) NOT NULL,
    broadcaster_logo_url TEXT,
    stream_url           TEXT,
    is_free_to_air       BOOLEAN NOT NULL DEFAULT FALSE,
    valid_from           DATE,
    valid_to             DATE,
    metadata             JSONB NOT NULL DEFAULT '{}',
    created_at           TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at           TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_broadcast_rights_unique
    ON broadcast_rights(competition_id, COALESCE(country_id, '00000000-0000-0000-0000-000000000000'::uuid), region_code, broadcaster_name);
CREATE INDEX IF NOT EXISTS idx_broadcast_rights_comp_region
    ON broadcast_rights(competition_id, region_code);
CREATE INDEX IF NOT EXISTS idx_broadcast_rights_country
    ON broadcast_rights(country_id) WHERE country_id IS NOT NULL;

DROP TRIGGER IF EXISTS set_broadcast_rights_updated_at ON broadcast_rights;
CREATE TRIGGER set_broadcast_rights_updated_at
    BEFORE UPDATE ON broadcast_rights
    FOR EACH ROW EXECUTE FUNCTION trigger_set_updated_at();

-- ─── Additional pg_trgm Fuzzy Search Indexes ─────────────────
-- Complements name trigram indexes created in 001_foundation.sql
CREATE INDEX IF NOT EXISTS idx_players_display_name_trgm
    ON players USING gin(display_name gin_trgm_ops);
CREATE INDEX IF NOT EXISTS idx_players_short_name_trgm
    ON players USING gin(short_name gin_trgm_ops);
CREATE INDEX IF NOT EXISTS idx_teams_short_name_trgm
    ON teams USING gin(short_name gin_trgm_ops);
CREATE INDEX IF NOT EXISTS idx_competitions_short_name_trgm
    ON competitions USING gin(short_name gin_trgm_ops);
CREATE INDEX IF NOT EXISTS idx_news_articles_title_trgm
    ON news_articles USING gin(title gin_trgm_ops);

-- ─── DONE ────────────────────────────────────────────────────
