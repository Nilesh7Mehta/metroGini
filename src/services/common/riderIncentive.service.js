import sql from "../../config/db.js";

const FALLBACK_RATE = 20;
const MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;

export const currentIstMonth = () =>
  new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Kolkata",
    year: "numeric",
    month: "2-digit",
  }).format(new Date());

export const parseIncentiveMonth = (value) => {
  if (value === undefined || value === null || String(value).trim() === "") {
    return currentIstMonth();
  }
  const month = String(value).trim();
  if (!MONTH_RE.test(month)) {
    throw { status: 400, message: "month must be in YYYY-MM format" };
  }
  return month;
};

const shiftMonth = (month, delta) => {
  const [y, m] = month.split("-").map(Number);
  const d = new Date(Date.UTC(y, m - 1 + delta, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
};

const parseOptionalId = (value, field) => {
  if (value === undefined || value === null || value === "") return null;
  const id = Number(value);
  if (!Number.isInteger(id) || id <= 0) {
    throw { status: 400, message: `${field} must be a positive integer` };
  }
  return id;
};

const parseRate = (value, field) => {
  if (value === undefined || value === null || value === "") {
    throw { status: 400, message: `${field} is required` };
  }
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0) {
    throw { status: 400, message: `${field} must be a non-negative number` };
  }
  return Math.round(n);
};

/* ----------------------------- Zone rates ----------------------------- */

export const getRiderIncentiveRates = async () => {
  const { rows: defaults } = await sql.query(
    `SELECT pickup_incentive, delivery_incentive, updated_at
     FROM rider_zone_incentives
     WHERE pincode_group_id IS NULL
     LIMIT 1`,
  );
  const def = defaults[0] || {
    pickup_incentive: FALLBACK_RATE,
    delivery_incentive: FALLBACK_RATE,
    updated_at: null,
  };
  const defaultPickup = Number(def.pickup_incentive);
  const defaultDelivery = Number(def.delivery_incentive);

  const { rows } = await sql.query(
    `SELECT
       pg.id AS pincode_group_id,
       pg.group_code,
       pg.name AS zone_name,
       pg.status AS zone_status,
       pg.city_id,
       c.city_name,
       rzi.pickup_incentive,
       rzi.delivery_incentive,
       rzi.updated_at
     FROM pincode_groups pg
     LEFT JOIN cities c ON c.id = pg.city_id
     LEFT JOIN rider_zone_incentives rzi ON rzi.pincode_group_id = pg.id
     ORDER BY c.city_name ASC NULLS LAST, pg.name ASC, pg.id ASC`,
  );

  return {
    default: {
      pickup_incentive: defaultPickup,
      delivery_incentive: defaultDelivery,
      per_order: defaultPickup + defaultDelivery,
      updated_at: def.updated_at,
    },
    zones: rows.map((row) => {
      const isCustom = row.pickup_incentive != null;
      const pickup = isCustom ? Number(row.pickup_incentive) : defaultPickup;
      const delivery = isCustom ? Number(row.delivery_incentive) : defaultDelivery;
      return {
        pincode_group_id: Number(row.pincode_group_id),
        group_code: row.group_code,
        zone_name: row.zone_name,
        zone_status: row.zone_status,
        city_id: row.city_id != null ? Number(row.city_id) : null,
        city_name: row.city_name || null,
        is_custom: isCustom,
        pickup_incentive: pickup,
        delivery_incentive: delivery,
        per_order: pickup + delivery,
        updated_at: row.updated_at || null,
      };
    }),
  };
};

/**
 * Body: { default?: { pickup_incentive, delivery_incentive },
 *         zones?: [{ pincode_group_id, pickup_incentive, delivery_incentive, use_default? }] }
 * A zone with use_default=true removes its override.
 */
export const updateRiderIncentiveRates = async (body = {}) => {
  const zones = Array.isArray(body.zones) ? body.zones : [];
  if (!body.default && zones.length === 0) {
    throw { status: 400, message: "Provide default and/or zones to update" };
  }

  const client = await sql.connect();
  try {
    await client.query("BEGIN");

    if (body.default) {
      const pickup = parseRate(body.default.pickup_incentive, "default.pickup_incentive");
      const delivery = parseRate(body.default.delivery_incentive, "default.delivery_incentive");
      const updated = await client.query(
        `UPDATE rider_zone_incentives
         SET pickup_incentive = $1, delivery_incentive = $2, updated_at = CURRENT_TIMESTAMP
         WHERE pincode_group_id IS NULL`,
        [pickup, delivery],
      );
      if (updated.rowCount === 0) {
        await client.query(
          `INSERT INTO rider_zone_incentives (pincode_group_id, pickup_incentive, delivery_incentive)
           VALUES (NULL, $1, $2)`,
          [pickup, delivery],
        );
      }
    }

    for (const zone of zones) {
      const groupId = parseOptionalId(zone?.pincode_group_id, "pincode_group_id");
      if (groupId == null) {
        throw { status: 400, message: "pincode_group_id is required for each zone" };
      }
      const exists = await client.query(
        `SELECT id FROM pincode_groups WHERE id = $1`,
        [groupId],
      );
      if (exists.rows.length === 0) {
        throw { status: 400, message: `Zone ${groupId} does not exist` };
      }

      if (zone.use_default === true) {
        await client.query(
          `DELETE FROM rider_zone_incentives WHERE pincode_group_id = $1`,
          [groupId],
        );
        continue;
      }

      const pickup = parseRate(zone.pickup_incentive, "pickup_incentive");
      const delivery = parseRate(zone.delivery_incentive, "delivery_incentive");
      await client.query(
        `INSERT INTO rider_zone_incentives (pincode_group_id, pickup_incentive, delivery_incentive)
         VALUES ($1, $2, $3)
         ON CONFLICT (pincode_group_id) WHERE pincode_group_id IS NOT NULL
         DO UPDATE SET
           pickup_incentive = EXCLUDED.pickup_incentive,
           delivery_incentive = EXCLUDED.delivery_incentive,
           updated_at = CURRENT_TIMESTAMP`,
        [groupId, pickup, delivery],
      );
    }

    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }

  return getRiderIncentiveRates();
};

/* --------------------------- Event calculation --------------------------- */

/**
 * Pickup and delivery events completed in [fromMonth, toMonth] (IST, inclusive),
 * each priced at its order's zone rate (zone override, else default).
 */
const fetchIncentiveEvents = async ({
  fromMonth,
  toMonth = fromMonth,
  riderId = null,
  pincodeGroupId = null,
  cityId = null,
}) => {
  const { rows } = await sql.query(
    `
    WITH defaults AS (
      SELECT pickup_incentive, delivery_incentive
      FROM rider_zone_incentives
      WHERE pincode_group_id IS NULL
      LIMIT 1
    ),
    bounds AS (
      SELECT $1::date AS start_at, ($2::date + INTERVAL '1 month') AS end_at
    ),
    base AS (
      SELECT
        o.id,
        o.order_code,
        o.assigned_rider_id AS rider_id,
        o.status,
        o.pickup_completed_at,
        o.delivery_completed_at,
        p.pincode_group_id AS zone_id
      FROM orders o
      CROSS JOIN bounds b
      LEFT JOIN user_address_details uad ON uad.id = o.address_id
      LEFT JOIN pincodes p
        ON p.pincode::text = COALESCE(NULLIF(o.address_snapshot->>'pincode', ''), uad.pincode::text)
      WHERE o.assigned_rider_id IS NOT NULL
        AND ($3::int IS NULL OR o.assigned_rider_id = $3::int)
        AND (
          (o.pickup_completed_at >= b.start_at AND o.pickup_completed_at < b.end_at)
          OR (o.delivery_completed_at >= b.start_at AND o.delivery_completed_at < b.end_at)
        )
    ),
    events AS (
      SELECT id, order_code, rider_id, zone_id, 'pickup' AS kind,
             pickup_completed_at AS completed_at
      FROM base, bounds b
      WHERE pickup_completed_at >= b.start_at AND pickup_completed_at < b.end_at
        AND status NOT IN ('draft', 'cancelled')
      UNION ALL
      SELECT id, order_code, rider_id, zone_id, 'delivery' AS kind,
             delivery_completed_at AS completed_at
      FROM base, bounds b
      WHERE delivery_completed_at >= b.start_at AND delivery_completed_at < b.end_at
        AND status = 'delivered'
    )
    SELECT
      e.id AS order_id,
      e.order_code,
      e.rider_id,
      e.kind,
      e.zone_id,
      pg.name AS zone_name,
      pg.group_code AS zone_code,
      pg.city_id,
      TO_CHAR(e.completed_at, 'YYYY-MM') AS event_month,
      TO_CHAR(e.completed_at, 'YYYY-MM-DD"T"HH24:MI:SS') AS completed_at,
      CASE
        WHEN e.kind = 'pickup'
          THEN COALESCE(rzi.pickup_incentive, d.pickup_incentive, ${FALLBACK_RATE})
        ELSE COALESCE(rzi.delivery_incentive, d.delivery_incentive, ${FALLBACK_RATE})
      END AS rate
    FROM events e
    LEFT JOIN pincode_groups pg ON pg.id = e.zone_id
    LEFT JOIN rider_zone_incentives rzi ON rzi.pincode_group_id = e.zone_id
    LEFT JOIN defaults d ON TRUE
    WHERE ($4::int IS NULL OR e.zone_id = $4::int)
      AND ($5::int IS NULL OR pg.city_id = $5::int)
    ORDER BY e.completed_at DESC, e.id DESC, e.kind ASC
    `,
    [`${fromMonth}-01`, `${toMonth}-01`, riderId, pincodeGroupId, cityId],
  );

  return rows.map((row) => ({
    order_id: Number(row.order_id),
    order_code: row.order_code || null,
    order_ref: row.order_code || `ORD-${String(row.order_id).padStart(3, "0")}`,
    rider_id: Number(row.rider_id),
    kind: row.kind,
    zone_id: row.zone_id != null ? Number(row.zone_id) : null,
    zone_name: row.zone_name || null,
    zone_code: row.zone_code || null,
    city_id: row.city_id != null ? Number(row.city_id) : null,
    month: row.event_month,
    completed_at: row.completed_at,
    rate: Number(row.rate) || 0,
  }));
};

const summarizeLines = (lines) => {
  const zones = new Map();
  let pickupCount = 0;
  let deliveryCount = 0;
  let pickupAmount = 0;
  let deliveryAmount = 0;

  for (const line of lines) {
    const key = line.zone_id ?? "none";
    if (!zones.has(key)) {
      zones.set(key, {
        zone_id: line.zone_id,
        zone_name: line.zone_name || "No zone",
        zone_code: line.zone_code || null,
        city_id: line.city_id ?? null,
        pickup_count: 0,
        delivery_count: 0,
        pickup_amount: 0,
        delivery_amount: 0,
        pickup_rate: null,
        delivery_rate: null,
        total: 0,
      });
    }
    const zone = zones.get(key);
    if (line.kind === "pickup") {
      pickupCount += 1;
      pickupAmount += line.rate;
      zone.pickup_count += 1;
      zone.pickup_amount += line.rate;
      zone.pickup_rate = line.rate;
    } else {
      deliveryCount += 1;
      deliveryAmount += line.rate;
      zone.delivery_count += 1;
      zone.delivery_amount += line.rate;
      zone.delivery_rate = line.rate;
    }
    zone.total += line.rate;
  }

  return {
    pickup_count: pickupCount,
    delivery_count: deliveryCount,
    pickup_amount: pickupAmount,
    delivery_amount: deliveryAmount,
    total_incentive: pickupAmount + deliveryAmount,
    zones: [...zones.values()].sort((a, b) => b.total - a.total),
  };
};

const lineMatchesFilter = (line, { pincodeGroupId, cityId }) =>
  (pincodeGroupId == null || line.zone_id === pincodeGroupId) &&
  (cityId == null || line.city_id === cityId);

const mapPayout = (row) =>
  row
    ? {
        id: Number(row.id),
        status: row.status,
        paid_at: row.paid_at,
        payment_reference: row.payment_reference || null,
        payment_proof: row.payment_proof || null,
        notes: row.notes || null,
        total_incentive: Number(row.total_incentive),
      }
    : null;

const fetchRiders = async (ids) => {
  if (ids.length === 0) return new Map();
  const { rows } = await sql.query(
    `SELECT id, full_name, mobile_number, image, status
     FROM riders
     WHERE id = ANY($1::int[])`,
    [ids],
  );
  return new Map(rows.map((r) => [Number(r.id), r]));
};

/**
 * Build one rider's month: paid → snapshot lines; pending → live lines.
 * live_total is always the current live amount (to spot late activity after payment).
 */
const buildRiderMonth = ({ rider, riderId, liveLines, payout, filter }) => {
  const isPaid = payout?.status === "paid";
  const snapshotLines = isPaid && Array.isArray(payout.lines) ? payout.lines : null;
  const sourceLines = (snapshotLines ?? liveLines).filter((line) =>
    lineMatchesFilter(line, filter),
  );
  const summary = summarizeLines(sourceLines);
  const liveTotal = liveLines
    .filter((line) => lineMatchesFilter(line, filter))
    .reduce((sum, line) => sum + line.rate, 0);

  return {
    rider_id: riderId,
    rider_name: rider?.full_name || `Rider #${riderId}`,
    mobile_number: rider?.mobile_number || null,
    image: rider?.image || null,
    rider_status: rider?.status || null,
    status: isPaid ? "paid" : "pending",
    ...summary,
    live_total_incentive: liveTotal,
    unpaid_after_payment: isPaid ? Math.max(0, liveTotal - summary.total_incentive) : 0,
    payout: mapPayout(payout),
    lines: sourceLines,
  };
};

/* ------------------------------ Admin APIs ------------------------------ */

export const getAdminRiderIncentives = async ({
  month,
  pincode_group_id,
  zone_id,
  city_id,
  search,
  status,
} = {}) => {
  const resolvedMonth = parseIncentiveMonth(month);
  const filter = {
    pincodeGroupId: parseOptionalId(pincode_group_id ?? zone_id, "zone_id"),
    cityId: parseOptionalId(city_id, "city_id"),
  };

  const liveLines = await fetchIncentiveEvents({ fromMonth: resolvedMonth });
  const { rows: payouts } = await sql.query(
    `SELECT * FROM rider_incentive_payouts WHERE month = $1`,
    [resolvedMonth],
  );

  const linesByRider = new Map();
  for (const line of liveLines) {
    if (!linesByRider.has(line.rider_id)) linesByRider.set(line.rider_id, []);
    linesByRider.get(line.rider_id).push(line);
  }
  const payoutByRider = new Map(payouts.map((p) => [Number(p.rider_id), p]));
  const riderIds = [...new Set([...linesByRider.keys(), ...payoutByRider.keys()])];
  const riders = await fetchRiders(riderIds);

  const searchTerm = String(search || "").trim().toLowerCase();
  const statusFilter = String(status || "").trim().toLowerCase();

  const items = riderIds
    .map((riderId) => {
      const row = buildRiderMonth({
        rider: riders.get(riderId),
        riderId,
        liveLines: linesByRider.get(riderId) || [],
        payout: payoutByRider.get(riderId),
        filter,
      });
      const { lines, ...rest } = row;
      return rest;
    })
    .filter((row) => row.pickup_count + row.delivery_count > 0 || row.status === "paid")
    .filter((row) => {
      if (statusFilter === "paid" || statusFilter === "pending") {
        if (row.status !== statusFilter) return false;
      }
      if (!searchTerm) return true;
      return (
        row.rider_name.toLowerCase().includes(searchTerm) ||
        String(row.mobile_number || "").includes(searchTerm)
      );
    })
    .sort((a, b) => b.total_incentive - a.total_incentive || a.rider_id - b.rider_id);

  const summary = items.reduce(
    (acc, row) => {
      acc.riders += 1;
      acc.pickup_count += row.pickup_count;
      acc.delivery_count += row.delivery_count;
      acc.total_incentive += row.total_incentive;
      if (row.status === "paid") acc.paid_amount += row.total_incentive;
      else acc.pending_amount += row.total_incentive;
      return acc;
    },
    {
      riders: 0,
      pickup_count: 0,
      delivery_count: 0,
      total_incentive: 0,
      paid_amount: 0,
      pending_amount: 0,
    },
  );

  const current = currentIstMonth();
  return {
    month: resolvedMonth,
    is_closed: resolvedMonth < current,
    can_mark_paid: resolvedMonth < current,
    summary,
    items,
  };
};

export const getAdminRiderIncentiveDetail = async (riderIdRaw, { month } = {}) => {
  const riderId = parseOptionalId(riderIdRaw, "rider id");
  if (riderId == null) throw { status: 400, message: "rider id is required" };
  const resolvedMonth = parseIncentiveMonth(month);

  const riders = await fetchRiders([riderId]);
  const rider = riders.get(riderId);
  if (!rider) throw { status: 404, message: "Rider not found" };

  const liveLines = await fetchIncentiveEvents({ fromMonth: resolvedMonth, riderId });
  const { rows } = await sql.query(
    `SELECT * FROM rider_incentive_payouts WHERE rider_id = $1 AND month = $2`,
    [riderId, resolvedMonth],
  );

  const current = currentIstMonth();
  return {
    month: resolvedMonth,
    is_closed: resolvedMonth < current,
    can_mark_paid: resolvedMonth < current,
    ...buildRiderMonth({
      rider,
      riderId,
      liveLines,
      payout: rows[0],
      filter: { pincodeGroupId: null, cityId: null },
    }),
  };
};

export const markRiderIncentivePaid = async (
  riderIdRaw,
  { month, payment_reference, notes, payment_proof } = {},
  adminId = null,
  paymentProofPath = null,
) => {
  const riderId = parseOptionalId(riderIdRaw, "rider id");
  if (riderId == null) throw { status: 400, message: "rider id is required" };
  if (month === undefined || month === null || String(month).trim() === "") {
    throw { status: 400, message: "month is required" };
  }
  const resolvedMonth = parseIncentiveMonth(month);
  if (resolvedMonth >= currentIstMonth()) {
    throw {
      status: 400,
      message: "A month can be marked paid only after it has ended",
    };
  }

  const riders = await fetchRiders([riderId]);
  if (!riders.get(riderId)) throw { status: 404, message: "Rider not found" };

  const lines = await fetchIncentiveEvents({ fromMonth: resolvedMonth, riderId });
  const summary = summarizeLines(lines);
  if (summary.total_incentive <= 0) {
    throw { status: 400, message: "No incentive earned for this month" };
  }

  const resolvedProof =
    (paymentProofPath || payment_proof || "").trim().replace(/\\/g, "/") || null;

  const { rows } = await sql.query(
    `INSERT INTO rider_incentive_payouts (
       rider_id, month, pickup_count, delivery_count, pickup_amount,
       delivery_amount, total_incentive, zone_breakdown, lines, status,
       payment_reference, payment_proof, notes, paid_at, paid_by_admin_id
     )
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9::jsonb, 'paid', $10, $11, $12, NOW(), $13)
     ON CONFLICT (rider_id, month) DO UPDATE SET
       pickup_count = EXCLUDED.pickup_count,
       delivery_count = EXCLUDED.delivery_count,
       pickup_amount = EXCLUDED.pickup_amount,
       delivery_amount = EXCLUDED.delivery_amount,
       total_incentive = EXCLUDED.total_incentive,
       zone_breakdown = EXCLUDED.zone_breakdown,
       lines = EXCLUDED.lines,
       status = 'paid',
       payment_reference = EXCLUDED.payment_reference,
       payment_proof = EXCLUDED.payment_proof,
       notes = EXCLUDED.notes,
       paid_at = NOW(),
       paid_by_admin_id = EXCLUDED.paid_by_admin_id,
       updated_at = NOW()
     WHERE rider_incentive_payouts.status <> 'paid'
     RETURNING id`,
    [
      riderId,
      resolvedMonth,
      summary.pickup_count,
      summary.delivery_count,
      summary.pickup_amount,
      summary.delivery_amount,
      summary.total_incentive,
      JSON.stringify(summary.zones),
      JSON.stringify(lines),
      payment_reference ? String(payment_reference).trim().slice(0, 120) : null,
      resolvedProof ? resolvedProof.slice(0, 500) : null,
      notes ? String(notes).trim() : null,
      Number.isInteger(Number(adminId)) ? Number(adminId) : null,
    ],
  );

  if (rows.length === 0) {
    throw { status: 409, message: "This month is already marked paid for the rider" };
  }

  return getAdminRiderIncentiveDetail(riderId, { month: resolvedMonth });
};

/* ------------------------------ Rider app ------------------------------ */

export const getRiderOwnIncentives = async (riderId, { month } = {}) => {
  const resolvedMonth = parseIncentiveMonth(month);
  const detail = await getAdminRiderIncentiveDetail(riderId, { month: resolvedMonth });

  const fromMonth = shiftMonth(resolvedMonth, -5);
  const historyLines = await fetchIncentiveEvents({
    fromMonth,
    toMonth: resolvedMonth,
    riderId: Number(riderId),
  });
  const { rows: payouts } = await sql.query(
    `SELECT month, status, total_incentive, paid_at
     FROM rider_incentive_payouts
     WHERE rider_id = $1 AND month BETWEEN $2 AND $3`,
    [Number(riderId), fromMonth, resolvedMonth],
  );
  const payoutByMonth = new Map(payouts.map((p) => [p.month, p]));

  const recentMonths = [];
  for (let i = 0; i < 6; i += 1) {
    const m = shiftMonth(resolvedMonth, -i);
    const payout = payoutByMonth.get(m);
    const monthLines = historyLines.filter((line) => line.month === m);
    const live = summarizeLines(monthLines);
    recentMonths.push({
      month: m,
      status: payout?.status === "paid" ? "paid" : "pending",
      pickup_count: live.pickup_count,
      delivery_count: live.delivery_count,
      total_incentive:
        payout?.status === "paid" ? Number(payout.total_incentive) : live.total_incentive,
      paid_at: payout?.paid_at || null,
    });
  }

  const rates = await getRiderIncentiveRates();
  return {
    month: detail.month,
    status: detail.status,
    pickup_count: detail.pickup_count,
    delivery_count: detail.delivery_count,
    pickup_amount: detail.pickup_amount,
    delivery_amount: detail.delivery_amount,
    total_incentive: detail.total_incentive,
    zones: detail.zones,
    payout: detail.payout,
    default_rates: rates.default,
    recent_months: recentMonths,
    lines: detail.lines,
  };
};
