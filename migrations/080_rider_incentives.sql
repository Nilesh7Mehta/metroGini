-- ============================================================
-- MIGRATION 080: Rider monthly incentives (zone-wise rates)
-- Tables: rider_zone_incentives, rider_incentive_payouts
-- Run after: 003_riders.sql, 015_pincode_groups.sql
--
-- Rates: one row per zone (pincode_group_id) + one global default row
-- (pincode_group_id IS NULL). Zones without a row use the default.
-- Counting (IST month): pickup → month of pickup_completed_at,
-- delivery → month of delivery_completed_at (counted separately).
-- Payouts: one row per rider per month; totals + per-order lines are
-- snapshotted when marked paid so later rate changes never alter history.
-- ============================================================

CREATE TABLE IF NOT EXISTS public.rider_zone_incentives (
    id                  BIGSERIAL PRIMARY KEY,
    pincode_group_id    BIGINT,
    pickup_incentive    INTEGER     NOT NULL DEFAULT 20,
    delivery_incentive  INTEGER     NOT NULL DEFAULT 20,
    created_at          TIMESTAMP   NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at          TIMESTAMP   NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT chk_rzi_pickup_non_negative CHECK (pickup_incentive >= 0),
    CONSTRAINT chk_rzi_delivery_non_negative CHECK (delivery_incentive >= 0),
    CONSTRAINT fk_rzi_pincode_group
      FOREIGN KEY (pincode_group_id) REFERENCES public.pincode_groups(id) ON DELETE CASCADE
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_rzi_zone
  ON public.rider_zone_incentives (pincode_group_id)
  WHERE pincode_group_id IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS uq_rzi_default
  ON public.rider_zone_incentives ((pincode_group_id IS NULL))
  WHERE pincode_group_id IS NULL;

INSERT INTO public.rider_zone_incentives (pincode_group_id, pickup_incentive, delivery_incentive)
SELECT NULL, 20, 20
WHERE NOT EXISTS (
  SELECT 1 FROM public.rider_zone_incentives WHERE pincode_group_id IS NULL
);

CREATE TABLE IF NOT EXISTS public.rider_incentive_payouts (
    id                  BIGSERIAL PRIMARY KEY,
    rider_id            INTEGER      NOT NULL,
    month               VARCHAR(7)   NOT NULL,
    pickup_count        INTEGER      NOT NULL DEFAULT 0,
    delivery_count      INTEGER      NOT NULL DEFAULT 0,
    pickup_amount       INTEGER      NOT NULL DEFAULT 0,
    delivery_amount     INTEGER      NOT NULL DEFAULT 0,
    total_incentive     INTEGER      NOT NULL DEFAULT 0,
    zone_breakdown      JSONB        NOT NULL DEFAULT '[]'::jsonb,
    lines               JSONB        NOT NULL DEFAULT '[]'::jsonb,
    status              VARCHAR(20)  NOT NULL DEFAULT 'paid',
    payment_reference   VARCHAR(120),
    notes               TEXT,
    paid_at             TIMESTAMP,
    paid_by_admin_id    INTEGER,
    created_at          TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at          TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT chk_rip_month_format CHECK (month ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
    CONSTRAINT chk_rip_status CHECK (status IN ('pending', 'paid')),
    CONSTRAINT uq_rip_rider_month UNIQUE (rider_id, month),
    CONSTRAINT fk_rip_rider
      FOREIGN KEY (rider_id) REFERENCES public.riders(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_rip_month ON public.rider_incentive_payouts (month);

CREATE INDEX IF NOT EXISTS idx_orders_pickup_completed_at
  ON public.orders (pickup_completed_at)
  WHERE pickup_completed_at IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_orders_delivery_completed_at
  ON public.orders (delivery_completed_at)
  WHERE delivery_completed_at IS NOT NULL;
