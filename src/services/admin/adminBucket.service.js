import sql from "../../config/db.js";
import { deleteFile } from "../../utils/file.service.js";
import { seedZonePricesForBucket } from "../common/bucketZonePrice.service.js";

const parseBoolean = (value, fallback = true) => {
  if (value === undefined || value === null || value === "") return fallback;
  if (typeof value === "boolean") return value;
  return ["true", "1", "yes"].includes(String(value).trim().toLowerCase());
};

const parsePositiveInt = (value, field) => {
  const n = Number(value);
  if (
    value === undefined ||
    value === null ||
    value === "" ||
    !Number.isInteger(n) ||
    n <= 0
  ) {
    throw { status: 400, message: `${field} must be a positive integer` };
  }
  return n;
};

const parseMoney = (value, field, { required = true, allowNull = false } = {}) => {
  if (value === undefined || value === null || value === "") {
    if (allowNull || !required) return null;
    throw { status: 400, message: `${field} is required` };
  }
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0) {
    throw { status: 400, message: `${field} must be a valid non-negative number` };
  }
  return Math.round(n * 100) / 100;
};

const parseSortOrder = (value, fallback = 0) => {
  if (value === undefined || value === null || value === "") return fallback;
  const n = Number(value);
  if (!Number.isFinite(n)) {
    throw { status: 400, message: "sort_order must be a number" };
  }
  return Math.trunc(n);
};

const parseServiceId = (value) => {
  if (value === undefined || value === null || String(value).trim() === "") {
    return null;
  }
  const n = Number(value);
  if (!Number.isInteger(n) || n <= 0) {
    throw { status: 400, message: "service_id must be a positive integer" };
  }
  return n;
};

const getItemById = async (id) => {
  const { rows } = await sql.query(`SELECT * FROM buckets WHERE id = $1`, [id]);
  if (!rows[0]) throw { status: 404, message: "Bucket not found" };
  return rows[0];
};

const assertUniqueClothesCount = async (clothesCount, serviceId, excludeId = null) => {
  const { rows } = await sql.query(
    `
    SELECT id
    FROM buckets
    WHERE clothes_count = $1
      AND (
        ($2::int IS NULL AND service_id IS NULL)
        OR service_id = $2
      )
      AND ($3::int IS NULL OR id <> $3)
    LIMIT 1
    `,
    [clothesCount, serviceId, excludeId],
  );

  if (rows[0]) {
    throw {
      status: 409,
      message:
        "A bucket with this clothes count already exists for the selected service",
    };
  }
};

export const listBuckets = async () => {
  const { rows } = await sql.query(
    `
    SELECT *
    FROM buckets
    ORDER BY sort_order ASC, clothes_count ASC, id ASC
    `,
  );
  return rows;
};

export const getBucketById = async (id) => getItemById(id);

export const listActiveBuckets = async ({ serviceId = null } = {}) => {
  const { rows } = await sql.query(
    `
    SELECT *
    FROM buckets
    WHERE status = true
      AND ($1::int IS NULL OR service_id IS NULL OR service_id = $1)
    ORDER BY sort_order ASC, clothes_count ASC, id ASC
    `,
    [serviceId],
  );
  return rows;
};

export const createBucket = async (body, imagePath) => {
  const name = String(body.name ?? "").trim();
  if (!name) throw { status: 400, message: "name is required" };
  if (!imagePath) throw { status: 400, message: "image is required" };

  const clothesCount = parsePositiveInt(body.clothes_count, "clothes_count");
  const price = parseMoney(body.price, "price");
  const compareAtPrice = parseMoney(body.compare_at_price, "compare_at_price", {
    required: false,
    allowNull: true,
  });
  const description = String(body.description ?? "").trim() || null;
  const sortOrder = parseSortOrder(body.sort_order, 0);
  const status = parseBoolean(body.status, true);
  const serviceId = parseServiceId(body.service_id);

  await assertUniqueClothesCount(clothesCount, serviceId);

  const client = await sql.connect();
  try {
    await client.query("BEGIN");
    const { rows } = await client.query(
      `
      INSERT INTO buckets (
        name, clothes_count, price, compare_at_price, image,
        description, sort_order, status, service_id
      )
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
      RETURNING *
      `,
      [
        name,
        clothesCount,
        price,
        compareAtPrice,
        imagePath,
        description,
        sortOrder,
        status,
        serviceId,
      ],
    );
    await seedZonePricesForBucket(
      client,
      rows[0].id,
      price,
      compareAtPrice,
    );
    await client.query("COMMIT");
    return rows[0];
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
};

export const updateBucket = async (id, body, imagePath) => {
  const existing = await getItemById(id);

  let resolvedImage = existing.image;
  if (imagePath) {
    if (existing.image) await deleteFile(existing.image);
    resolvedImage = imagePath;
  }

  const name =
    body.name !== undefined ? String(body.name ?? "").trim() : existing.name;
  if (!name) throw { status: 400, message: "name is required" };

  const clothesCount =
    body.clothes_count !== undefined
      ? parsePositiveInt(body.clothes_count, "clothes_count")
      : Number(existing.clothes_count);

  const price =
    body.price !== undefined
      ? parseMoney(body.price, "price")
      : Number(existing.price);

  const compareAtPrice =
    body.compare_at_price !== undefined
      ? parseMoney(body.compare_at_price, "compare_at_price", {
          required: false,
          allowNull: true,
        })
      : existing.compare_at_price == null
        ? null
        : Number(existing.compare_at_price);

  const description =
    body.description !== undefined
      ? String(body.description ?? "").trim() || null
      : existing.description;

  const sortOrder =
    body.sort_order !== undefined
      ? parseSortOrder(body.sort_order, existing.sort_order)
      : Number(existing.sort_order ?? 0);

  const status =
    body.status !== undefined
      ? parseBoolean(body.status, existing.status)
      : existing.status;

  const serviceId =
    body.service_id !== undefined
      ? parseServiceId(body.service_id)
      : existing.service_id;

  await assertUniqueClothesCount(clothesCount, serviceId, Number(id));

  const oldPrice = Number(existing.price);
  const oldCompareAt =
    existing.compare_at_price == null
      ? null
      : Number(existing.compare_at_price);
  const priceChanged =
    price !== oldPrice ||
    (compareAtPrice == null && oldCompareAt != null) ||
    (compareAtPrice != null && oldCompareAt == null) ||
    (compareAtPrice != null &&
      oldCompareAt != null &&
      compareAtPrice !== oldCompareAt);

  const client = await sql.connect();
  try {
    await client.query("BEGIN");
    const { rows } = await client.query(
      `
      UPDATE buckets
      SET name = $1,
          clothes_count = $2,
          price = $3,
          compare_at_price = $4,
          image = $5,
          description = $6,
          sort_order = $7,
          status = $8,
          service_id = $9,
          updated_at = CURRENT_TIMESTAMP
      WHERE id = $10
      RETURNING *
      `,
      [
        name,
        clothesCount,
        price,
        compareAtPrice,
        resolvedImage,
        description,
        sortOrder,
        status,
        serviceId,
        id,
      ],
    );

    // Keep zone rows in sync when the bucket default price changes, so
    // customer-facing COALESCE(zone, default) actually reflects the edit.
    // Zones that were already customized away from the old default are left alone.
    if (priceChanged) {
      await client.query(
        `
        UPDATE bucket_zone_prices
        SET price = $1,
            compare_at_price = $2,
            updated_at = CURRENT_TIMESTAMP
        WHERE bucket_id = $3
          AND price = $4
          AND (
            ($5::numeric IS NULL AND compare_at_price IS NULL)
            OR compare_at_price IS NOT DISTINCT FROM $5::numeric
          )
        `,
        [price, compareAtPrice, id, oldPrice, oldCompareAt],
      );
    }

    await client.query("COMMIT");
    return rows[0];
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
};

export const deleteBucket = async (id) => {
  const existing = await getItemById(id);
  if (existing.image) await deleteFile(existing.image);
  await sql.query(`DELETE FROM buckets WHERE id = $1`, [id]);
};
