import {
  createBucket,
  deleteBucket,
  getBucketById,
  listBuckets,
  updateBucket,
} from "../../services/admin/adminBucket.service.js";
import {
  getBucketZonePrices,
  upsertBucketZonePrices,
} from "../../services/common/bucketZonePrice.service.js";
import { getImageUrl } from "../../utils/getImageUrl.js";

const toResponse = (req, row) => {
  const imageUrl = getImageUrl(req, row.image);
  return {
    id: row.id,
    name: row.name,
    clothes_count: Number(row.clothes_count),
    price: Number(row.price),
    compare_at_price:
      row.compare_at_price == null ? null : Number(row.compare_at_price),
    image: imageUrl,
    image_url: imageUrl,
    description: row.description,
    sort_order: Number(row.sort_order ?? 0),
    status: row.status,
    service_id: row.service_id == null ? null : Number(row.service_id),
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
};

const handleError = (res, err, next) => {
  if (err.status) {
    return res.status(err.status).json({ success: false, message: err.message });
  }
  next(err);
};

export const getBucketList = async (req, res, next) => {
  try {
    const rows = await listBuckets();
    return res.status(200).json({
      success: true,
      message: "Buckets retrieved successfully",
      data: rows.map((row) => toResponse(req, row)),
    });
  } catch (err) {
    handleError(res, err, next);
  }
};

export const getBucketItem = async (req, res, next) => {
  try {
    const row = await getBucketById(req.params.id);
    return res.status(200).json({
      success: true,
      message: "Bucket retrieved successfully",
      data: toResponse(req, row),
    });
  } catch (err) {
    handleError(res, err, next);
  }
};

export const addBucket = async (req, res, next) => {
  try {
    const data = await createBucket(req.body, req.file?.path);
    return res.status(201).json({
      success: true,
      message: "Bucket added successfully",
      data: toResponse(req, data),
    });
  } catch (err) {
    handleError(res, err, next);
  }
};

export const updateBucketById = async (req, res, next) => {
  try {
    const data = await updateBucket(req.params.id, req.body, req.file?.path);
    return res.status(200).json({
      success: true,
      message: "Bucket updated successfully",
      data: toResponse(req, data),
    });
  } catch (err) {
    handleError(res, err, next);
  }
};

export const deleteBucketById = async (req, res, next) => {
  try {
    await deleteBucket(req.params.id);
    return res.status(200).json({
      success: true,
      message: "Bucket deleted successfully",
    });
  } catch (err) {
    handleError(res, err, next);
  }
};

export const getBucketZonePricesById = async (req, res, next) => {
  try {
    const data = await getBucketZonePrices(req.params.id);
    return res.status(200).json({
      success: true,
      message: "Bucket zone prices retrieved successfully",
      data,
    });
  } catch (err) {
    handleError(res, err, next);
  }
};

export const addBucketZonePrices = async (req, res, next) => {
  try {
    const bucketId = req.params.id ?? req.body?.bucket_id;
    const data = await upsertBucketZonePrices(bucketId, req.body);
    return res.status(201).json({
      success: true,
      message: "Bucket zone prices added successfully",
      data,
    });
  } catch (err) {
    handleError(res, err, next);
  }
};

export const updateBucketZonePricesById = async (req, res, next) => {
  try {
    const data = await upsertBucketZonePrices(req.params.id, req.body);
    return res.status(200).json({
      success: true,
      message: "Bucket zone prices updated successfully",
      data,
    });
  } catch (err) {
    handleError(res, err, next);
  }
};
