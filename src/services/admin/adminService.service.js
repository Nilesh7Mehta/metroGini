import sql from '../../config/db.js';
import { deleteFile } from '../../utils/file.service.js';
import { seedZonePricesForService } from '../common/serviceZonePrice.service.js';

const parseBoolean = (value, fallback = true) => {
  if (value === undefined || value === null || value === '') return fallback;
  if (typeof value === 'boolean') return value;
  return ['true', '1', 'yes'].includes(String(value).trim().toLowerCase());
};

const getServiceById = async (id) => {
  const { rows } = await sql.query(`SELECT * FROM services WHERE id = $1`, [id]);

  if (rows.length === 0) {
    throw { status: 404, message: 'Service not found' };
  }

  return rows[0];
};

export const createService = async (body, files = {}) => {
  const {
    name,
    base_price_per_kg,
    image,
    secondary_image,
    button_text,
    description,
    notice,
    is_active,
  } = body;
  const imagePath = typeof files === 'string' ? files : files?.imagePath;
  const secondaryImagePath = typeof files === 'object' ? files?.secondaryImagePath : null;

  if (!name?.trim()) {
    throw { status: 400, message: 'name is required' };
  }

  if (base_price_per_kg === undefined || base_price_per_kg === null || base_price_per_kg === '') {
    throw { status: 400, message: 'base_price_per_kg is required' };
  }

  if (Number(base_price_per_kg) < 0) {
    throw { status: 400, message: 'base_price_per_kg must be a positive number' };
  }

  const resolvedImage = imagePath || image?.trim() || null;
  const resolvedSecondaryImage = secondaryImagePath || secondary_image?.trim() || null;
  const resolvedButtonText = button_text?.trim() || null;
  const resolvedDescription = description?.trim() || null;
  const resolvedNotice = notice?.trim() || null;
  const price = Number(base_price_per_kg);

  const client = await sql.connect();
  try {
    await client.query('BEGIN');
    const { rows } = await client.query(
      `
      INSERT INTO services (
        name, base_price_per_kg, image, secondary_image,
        button_text, description, notice, is_active
      )
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
      RETURNING *
      `,
      [
        name.trim(),
        price,
        resolvedImage,
        resolvedSecondaryImage,
        resolvedButtonText,
        resolvedDescription,
        resolvedNotice,
        parseBoolean(is_active, true),
      ],
    );
    await seedZonePricesForService(client, rows[0].id, price);
    await client.query('COMMIT');
    return rows[0];
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
};

export const updateService = async (id, body, files = {}) => {
  const existing = await getServiceById(id);
  const {
    name,
    base_price_per_kg,
    image,
    secondary_image,
    button_text,
    description,
    notice,
    is_active,
  } = body;
  const imagePath = typeof files === 'string' ? files : files?.imagePath;
  const secondaryImagePath = typeof files === 'object' ? files?.secondaryImagePath : null;

  if (base_price_per_kg !== undefined && Number(base_price_per_kg) < 0) {
    throw { status: 400, message: 'base_price_per_kg must be a positive number' };
  }

  let resolvedImage = existing.image;
  if (imagePath) {
    if (existing.image) {
      await deleteFile(existing.image);
    }
    resolvedImage = imagePath;
  } else if (image !== undefined) {
    resolvedImage = image?.trim() || null;
  }

  let resolvedSecondaryImage = existing.secondary_image;
  if (secondaryImagePath) {
    if (existing.secondary_image) {
      await deleteFile(existing.secondary_image);
    }
    resolvedSecondaryImage = secondaryImagePath;
  } else if (secondary_image !== undefined) {
    resolvedSecondaryImage = secondary_image?.trim() || null;
  }

  const { rows } = await sql.query(
    `
    UPDATE services
    SET name = $1,
        base_price_per_kg = $2,
        image = $3,
        secondary_image = $4,
        button_text = $5,
        description = $6,
        notice = $7,
        is_active = $8,
        updated_at = CURRENT_TIMESTAMP
    WHERE id = $9
    RETURNING *
    `,
    [
      name?.trim() || existing.name,
      base_price_per_kg !== undefined ? Number(base_price_per_kg) : existing.base_price_per_kg,
      resolvedImage,
      resolvedSecondaryImage,
      button_text !== undefined ? button_text?.trim() || null : existing.button_text,
      description !== undefined ? description?.trim() || null : existing.description,
      notice !== undefined ? notice?.trim() || null : existing.notice,
      is_active !== undefined ? parseBoolean(is_active, existing.is_active) : existing.is_active,
      id,
    ],
  );

  return rows[0];
};
