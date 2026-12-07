import sql from "../../config/db.js";

const parsePrice = (value, fieldName = "price") => {
  if (value === undefined || value === null || value === "") {
    throw { status: 400, message: `${fieldName} is required` };
  }
  const price = Number(value);
  if (Number.isNaN(price) || price < 0) {
    throw { status: 400, message: `${fieldName} must be a non-negative number` };
  }
  return parseFloat(price.toFixed(2));
};

const parseOptionalCompareAt = (value) => {
  if (value === undefined || value === null || value === "") return null;
  const price = Number(value);
  if (Number.isNaN(price) || price < 0) {
    throw {
      status: 400,
      message: "compare_at_price must be a non-negative number",
    };
  }
  return parseFloat(price.toFixed(2));
};

const parseOptionalGroupId = (value) => {
  if (value === undefined || value === null || value === "") return null;
  const id = Number(value);
  if (!Number.isInteger(id) || id <= 0) {
    throw { status: 400, message: "pincode_group_id must be a positive integer" };
  }
  return id;
};

const parseOptionalPincode = (value) => {
  if (value === undefined || value === null || String(value).trim() === "") {
    return null;
  }
  return String(value).trim();
};

/**
 * Resolve flat bucket price for a zone.
 * Zone from pincode_group_id, else pincode.
 * Falls back to buckets.price / compare_at_price when no zone row exists.
 */
export const resolveBucketPrice = async (
  db,
  { bucketId, pincode = null, pincodeGroupId = null },
) => {
  const id = Number(bucketId);
  if (!Number.isInteger(id) || id <= 0) {
    throw { status: 400, message: "bucket_id is required to resolve price" };
  }

  const groupId = pincodeGroupId != null ? Number(pincodeGroupId) : null;
  const pincodeValue = parseOptionalPincode(pincode);

  const { rows } = await db.query(
    `SELECT
       COALESCE(bzp.price, b.price) AS price,
       COALESCE(bzp.compare_at_price, b.compare_at_price) AS compare_at_price
     FROM buckets b
     LEFT JOIN pincodes p
       ON $2::varchar IS NOT NULL AND p.pincode = $2
     LEFT JOIN bucket_zone_prices bzp
       ON bzp.bucket_id = b.id
      AND bzp.pincode_group_id = COALESCE($3::bigint, p.pincode_group_id)
     WHERE b.id = $1`,
    [
      id,
      pincodeValue,
      Number.isInteger(groupId) && groupId > 0 ? groupId : null,
    ],
  );

  if (rows.length === 0) {
    throw { status: 404, message: "Bucket not found" };
  }

  return {
    price: parseFloat(Number(rows[0].price).toFixed(2)),
    compare_at_price:
      rows[0].compare_at_price == null
        ? null
        : parseFloat(Number(rows[0].compare_at_price).toFixed(2)),
  };
};

export const listBucketsForCatalog = async ({
  serviceId = null,
  pincode = null,
  pincode_group_id = null,
} = {}) => {
  const pincodeValue = parseOptionalPincode(pincode);
  const groupId = parseOptionalGroupId(pincode_group_id);

  const { rows } = await sql.query(
    `SELECT
       b.id,
       b.name,
       b.clothes_count,
       b.image,
       b.description,
       b.sort_order,
       b.status,
       b.service_id,
       b.price AS default_price,
       b.compare_at_price AS default_compare_at_price,
       COALESCE(bzp.price, b.price) AS price,
       COALESCE(bzp.compare_at_price, b.compare_at_price) AS compare_at_price,
       pg.id AS zone_id,
       pg.group_code AS zone_code,
       pg.name AS zone_name
     FROM buckets b
     LEFT JOIN pincodes p
       ON $1::varchar IS NOT NULL AND p.pincode = $1
     LEFT JOIN pincode_groups pg
       ON pg.id = COALESCE($2::bigint, p.pincode_group_id)
     LEFT JOIN bucket_zone_prices bzp
       ON bzp.bucket_id = b.id
      AND bzp.pincode_group_id = COALESCE($2::bigint, p.pincode_group_id)
     WHERE b.status = true
       AND ($3::int IS NULL OR b.service_id IS NULL OR b.service_id = $3)
     ORDER BY b.sort_order ASC, b.clothes_count ASC, b.id ASC`,
    [pincodeValue, groupId, serviceId],
  );

  return rows;
};

export const seedZonePricesForBucket = async (
  db,
  bucketId,
  price,
  compareAtPrice = null,
) => {
  await db.query(
    `INSERT INTO bucket_zone_prices (bucket_id, pincode_group_id, price, compare_at_price)
     SELECT $1, pg.id, $2, $3
     FROM pincode_groups pg
     ON CONFLICT (bucket_id, pincode_group_id) DO NOTHING`,
    [bucketId, price, compareAtPrice],
  );
};

export const seedBucketZonePricesForPincodeGroup = async (db, pincodeGroupId) => {
  await db.query(
    `INSERT INTO bucket_zone_prices (bucket_id, pincode_group_id, price, compare_at_price)
     SELECT b.id, $1, b.price, b.compare_at_price
     FROM buckets b
     ON CONFLICT (bucket_id, pincode_group_id) DO NOTHING`,
    [pincodeGroupId],
  );
};

export const getBucketZonePrices = async (bucketId) => {
  const id = Number(bucketId);
  if (!Number.isInteger(id) || id <= 0) {
    throw { status: 400, message: "Invalid bucket id" };
  }

  const bucketResult = await sql.query(
    `SELECT id, name, price, compare_at_price FROM buckets WHERE id = $1`,
    [id],
  );
  if (bucketResult.rows.length === 0) {
    throw { status: 404, message: "Bucket not found" };
  }

  const bucket = bucketResult.rows[0];
  const { rows } = await sql.query(
    `SELECT
       pg.id AS pincode_group_id,
       pg.group_code,
       pg.name AS zone_name,
       pg.city_id,
       c.city_name,
       pg.status AS zone_status,
       bzp.price AS zone_price,
       bzp.compare_at_price AS zone_compare_at_price,
       b.price AS default_price,
       b.compare_at_price AS default_compare_at_price,
       COALESCE(bzp.price, b.price) AS price,
       COALESCE(bzp.compare_at_price, b.compare_at_price) AS compare_at_price
     FROM pincode_groups pg
     CROSS JOIN buckets b
     LEFT JOIN cities c ON c.id = pg.city_id
     LEFT JOIN bucket_zone_prices bzp
       ON bzp.bucket_id = b.id AND bzp.pincode_group_id = pg.id
     WHERE b.id = $1
     ORDER BY pg.name ASC, pg.id ASC`,
    [id],
  );

  return {
    bucket_id: Number(bucket.id),
    bucket_name: bucket.name,
    default_price: parseFloat(Number(bucket.price).toFixed(2)),
    default_compare_at_price:
      bucket.compare_at_price == null
        ? null
        : parseFloat(Number(bucket.compare_at_price).toFixed(2)),
    zones: rows,
  };
};

export const upsertBucketZonePrices = async (bucketId, pricesInput) => {
  const id = Number(bucketId);
  if (!Number.isInteger(id) || id <= 0) {
    throw { status: 400, message: "Invalid bucket id" };
  }

  const { rows: bucketRows } = await sql.query(
    `SELECT id FROM buckets WHERE id = $1`,
    [id],
  );
  if (bucketRows.length === 0) {
    throw { status: 404, message: "Bucket not found" };
  }

  const raw =
    pricesInput?.prices ?? pricesInput?.zone_prices ?? pricesInput;
  const prices = Array.isArray(raw) ? raw : [raw];
  if (prices.length === 0 || prices[0] == null) {
    throw { status: 400, message: "prices must be a non-empty array" };
  }

  const client = await sql.connect();
  try {
    await client.query("BEGIN");

    for (const item of prices) {
      const groupId = parseOptionalGroupId(item?.pincode_group_id);
      if (groupId == null) {
        throw {
          status: 400,
          message: "pincode_group_id is required for each price",
        };
      }

      const groupCheck = await client.query(
        `SELECT id FROM pincode_groups WHERE id = $1`,
        [groupId],
      );
      if (groupCheck.rows.length === 0) {
        throw {
          status: 400,
          message: `pincode_group_id ${groupId} does not exist`,
        };
      }

      const price = parsePrice(item.price);
      const compareAt =
        item.compare_at_price !== undefined
          ? parseOptionalCompareAt(item.compare_at_price)
          : undefined;

      if (compareAt === undefined) {
        await client.query(
          `INSERT INTO bucket_zone_prices (bucket_id, pincode_group_id, price, compare_at_price)
           VALUES ($1, $2, $3, NULL)
           ON CONFLICT (bucket_id, pincode_group_id)
           DO UPDATE SET
             price = EXCLUDED.price,
             updated_at = CURRENT_TIMESTAMP`,
          [id, groupId, price],
        );
      } else {
        await client.query(
          `INSERT INTO bucket_zone_prices (bucket_id, pincode_group_id, price, compare_at_price)
           VALUES ($1, $2, $3, $4)
           ON CONFLICT (bucket_id, pincode_group_id)
           DO UPDATE SET
             price = EXCLUDED.price,
             compare_at_price = EXCLUDED.compare_at_price,
             updated_at = CURRENT_TIMESTAMP`,
          [id, groupId, price, compareAt],
        );
      }
    }

    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }

  return getBucketZonePrices(id);
};
