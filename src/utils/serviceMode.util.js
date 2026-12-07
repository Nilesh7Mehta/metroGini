import sql from "../config/db.js";

/** Canonical service codes stored in services.code */
export const SERVICE_CODES = {
  WASH_BY_KILO: "wash_by_kilo",
  DRY_CLEAN: "dry_clean",
  WASH_BY_BUCKET: "wash_by_bucket",
};

export const getServiceById = async (serviceId, db = sql) => {
  const id = Number(serviceId);
  if (!Number.isInteger(id) || id <= 0) return null;

  const { rows } = await db.query(
    `SELECT id, name, code, is_active, base_price_per_kg
     FROM services
     WHERE id = $1`,
    [id],
  );
  return rows[0] || null;
};

export const getServiceByCode = async (code, db = sql) => {
  const normalized = String(code || "")
    .trim()
    .toLowerCase();
  if (!normalized) return null;

  const { rows } = await db.query(
    `SELECT id, name, code, is_active, base_price_per_kg
     FROM services
     WHERE LOWER(code) = $1
     LIMIT 1`,
    [normalized],
  );
  return rows[0] || null;
};

export const getServiceCode = async (serviceId, db = sql) => {
  const service = await getServiceById(serviceId, db);
  return service?.code ? String(service.code).toLowerCase() : null;
};

export const isWashByBucketService = async (serviceId, db = sql) => {
  const code = await getServiceCode(serviceId, db);
  return code === SERVICE_CODES.WASH_BY_BUCKET;
};

export const isBucketOrder = async (order, db = sql) => {
  if (order?.bucket_id) return true;
  if (order?.service_id == null) return false;
  return isWashByBucketService(order.service_id, db);
};
