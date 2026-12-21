import { getRiderOwnIncentives } from "../../services/common/riderIncentive.service.js";

const sendError = (res, next, error) => {
  if (error.status) {
    return res.status(error.status).json({ success: false, message: error.message });
  }
  return next(error);
};

// GET /api/rider/incentives?month=YYYY-MM
export const getMyIncentives = async (req, res, next) => {
  try {
    const data = await getRiderOwnIncentives(req.user.rider_id, {
      month: req.query.month,
    });
    return res.status(200).json({ success: true, data });
  } catch (error) {
    return sendError(res, next, error);
  }
};
