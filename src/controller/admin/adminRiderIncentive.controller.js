import {
  getAdminRiderIncentiveDetail,
  getAdminRiderIncentives,
  getRiderIncentiveRates,
  markRiderIncentivePaid,
  updateRiderIncentiveRates,
} from "../../services/common/riderIncentive.service.js";

const sendError = (res, next, error) => {
  if (error.status) {
    return res.status(error.status).json({ success: false, message: error.message });
  }
  return next(error);
};

// GET /api/admin/rider-incentives/zone-rates
export const getZoneRates = async (req, res, next) => {
  try {
    const data = await getRiderIncentiveRates();
    return res.status(200).json({ success: true, data });
  } catch (error) {
    return sendError(res, next, error);
  }
};

// PUT /api/admin/rider-incentives/zone-rates
export const updateZoneRates = async (req, res, next) => {
  try {
    const data = await updateRiderIncentiveRates(req.body);
    return res
      .status(200)
      .json({ success: true, message: "Incentive rates updated", data });
  } catch (error) {
    return sendError(res, next, error);
  }
};

// GET /api/admin/rider-incentives?month=YYYY-MM&zone_id=&city_id=&status=&search=
export const listRiderIncentives = async (req, res, next) => {
  try {
    const data = await getAdminRiderIncentives(req.query);
    return res.status(200).json({ success: true, data });
  } catch (error) {
    return sendError(res, next, error);
  }
};

// GET /api/admin/rider-incentives/riders/:riderId?month=YYYY-MM
export const getRiderIncentiveDetail = async (req, res, next) => {
  try {
    const data = await getAdminRiderIncentiveDetail(req.params.riderId, {
      month: req.query.month,
    });
    return res.status(200).json({ success: true, data });
  } catch (error) {
    return sendError(res, next, error);
  }
};

// POST /api/admin/rider-incentives/riders/:riderId/pay  { month, payment_reference?, notes?, payment_proof? }
export const payRiderIncentive = async (req, res, next) => {
  try {
    const data = await markRiderIncentivePaid(
      req.params.riderId,
      req.body || {},
      req.user?.id ?? null,
      req.file?.path ?? null,
    );
    return res
      .status(200)
      .json({ success: true, message: "Incentive marked as paid", data });
  } catch (error) {
    return sendError(res, next, error);
  }
};
