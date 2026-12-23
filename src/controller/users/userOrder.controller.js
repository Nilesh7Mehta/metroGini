import { formatUserOrder } from "../../utils/userOrder.util.js";
import {
  createDraftOrderService,
  updateServiceTypeService,
  updatePickupService,
  updateDeliveryService,
  updateOrderInstructionsService,
  finalizeOrderService,
  completeOrderService,
  reviewOrderService,
  applyCouponService,
  applyReferralService,
  removeCouponService,
  removeReferralService,
  getUserOrdersService,
  getUserOrderByIdService,
  reschedulePickupService,
  rescheduleDeliveryService,
  cancelServiceService,
  reportOrderIssueService,
  verifyOrderByCodeService,
  submitOrderReviewService,
  updateOrderReviewService,
  getOrderReviewService,
} from "../../services/users/userOrder.service.js";

const handleError = (error, res, next) => {
  if (error.status)
    return res.status(error.status).json({ message: error.message, ...error });
  next(error);
};


export const createDraftOrder = async (req, res, next) => {
  try {
    const data = await createDraftOrderService({
      user_id: req.user.id,
      ...req.body,
    });
    return res
      .status(200)
      .json({ ...data, message: "Order created successfully" });
  } catch (error) {
    handleError(error, res, next);
  }
};

export const updateServiceType = async (req, res, next) => {
  try {
    const order_id = await updateServiceTypeService({
      order_id: req.params.id,
      user_id: req.user.id,
      ...req.body,
    });
    return res
      .status(200)
      .json({ order_id, message: "Service type updated successfully" });
  } catch (error) {
    handleError(error, res, next);
  }
};

export const updatePickup = async (req, res, next) => {
  try {
    const order_id = await updatePickupService({
      order_id: req.params.id,
      user_id: req.user.id,
      ...req.body,
    });
    return res
      .status(200)
      .json({
        message: "Pickup details updated successfully",
        order_id,
        ...req.body,
      });
  } catch (error) {
    handleError(error, res, next);
  }
};

export const updateDelivery = async (req, res, next) => {
  try {
    await updateDeliveryService({
      order_id: req.params.id,
      user_id: req.user.id,
      ...req.body,
    });
    return res
      .status(200)
      .json({
        message: "Delivery details updated successfully",
        order_id: req.params.id,
        ...req.body,
      });
  } catch (error) {
    if (error.status) return res.status(error.status).json(error);
    next(error);
  }
};

export const updateOrderInstructions = async (req, res, next) => {
  try {
    const data = await updateOrderInstructionsService({
      order_id: req.params.id,
      user_id: req.user.id,
      ...req.body,
    });
    return res.status(200).json({
      message: "Special instructions saved successfully",
      order_id: req.params.id,
      ...data,
    });
  } catch (error) {
    handleError(error, res, next);
  }
};

export const finalizeOrder = async (req, res, next) => {
  try {
    const {
      estimated_total,
      timestamps,
      booked_at,
      is_bucket_order,
      coupons_allowed,
    } = await finalizeOrderService({
      order_id: req.params.id,
      user_id: req.user.id,
    });
    return res
      .status(200)
      .json({
        message: "Order finalized successfully",
        order_id: req.params.id,
        estimated_total: Math.round(Number(estimated_total) || 0),
        is_bucket_order: Boolean(is_bucket_order),
        coupons_allowed: coupons_allowed !== false,
        timestamps,
        booked_at,
      });
  } catch (error) {
    handleError(error, res, next);
  }
};

export const completeOrderSetup = async (req, res, next) => {
  try {
    const {
      estimated_total,
      delivery_date,
      timestamps,
      booked_at,
      is_bucket_order,
      coupons_allowed,
    } = await completeOrderService({
      order_id: req.params.id,
      user_id: req.user.id,
      ...req.body,
    });

    return res.status(200).json({
      message: "Order completed successfully",
      order_id: req.params.id,
      delivery_date,
      estimated_total: Math.round(Number(estimated_total) || 0),
      is_bucket_order: Boolean(is_bucket_order),
      coupons_allowed: coupons_allowed !== false,
      timestamps,
      booked_at,
    });
  } catch (error) {
    handleError(error, res, next);
  }
};

export const reviewOrder = async (req, res, next) => {
  try {
    const { order, pricing } = await reviewOrderService({
      order_id: req.params.id,
      user_id: req.user.id,
    });
    const isBucketOrder = Boolean(pricing.is_bucket_order || order.bucket_id);
    return res.status(200).json({
      order_id: req.params.id,
      is_bucket_order: isBucketOrder,
      coupons_allowed: true,
      bucket: isBucketOrder
        ? {
            id: order.bucket_id != null ? Number(order.bucket_id) : null,
            name: order.bucket_name,
            clothes_count:
              order.bucket_clothes_count != null
                ? Number(order.bucket_clothes_count)
                : Number(order.clothes_count),
            price: Number(
              order.estimated_total != null
                ? order.estimated_total
                : order.bucket_price || 0,
            ),
          }
        : null,
      service_details: {
        service_id: order.service_id != null ? Number(order.service_id) : null,
        service_code: order.service_code || null,
        service_name: order.service_name,
        service_type: order.service_type_name,
        clothes_count: order.clothes_count,
        estimated_weight_range: `${order.estimated_weight_min} - ${order.estimated_weight_max} kg`,
      },
      schedule: {
        pickup: {
          date: order.pickup_date,
          slot: `${order.pickup_start} - ${order.pickup_end}`,
        },
        delivery: {
          date: order.delivery_date,
          slot: `${order.delivery_start} - ${order.delivery_end}`,
        },
      },
      address: order.full_address,
      pricing_breakdown: isBucketOrder
        ? {
            bucket_price: Math.round(
              Number(pricing.bucket_price || pricing.gross_total) || 0,
            ),
            subtotal_before_gst: Math.round(
              Number(pricing.subtotal_before_gst ?? pricing.gross_total) || 0,
            ),
            gst: Math.round(Number(pricing.gst || 0)),
            discount: Math.round(Number(pricing.discount) || 0),
            coupon:
              order.applied_referral_code_id || !order.coupon_code
                ? null
                : {
                    coupon_code: order.coupon_code,
                    discount_type: order.discount_type,
                    discount_value: order.discount_value,
                  },
            referral: order.applied_referral_code_id
              ? {
                  referral_code: order.coupon_code,
                  code: order.coupon_code,
                }
              : null,
            advance_payment: 0,
            remaining_payment: Math.round(Number(pricing.final_total) || 0),
            total_payable_now: 0,
            approx_total: Math.round(Number(pricing.final_total) || 0),
          }
        : {
            flat_fee: Math.round(Number(pricing.flat_fee) || 0),
            service_charge: Math.round(Number(pricing.service_charge) || 0),
            peak_charge: Math.round(Number(pricing.peak_charge) || 0),
            coupon:
              order.applied_referral_code_id || !order.coupon_code
                ? null
                : {
                    coupon_code: order.coupon_code,
                    discount_type: order.discount_type,
                    discount_value: order.discount_value,
                  },
            referral: order.applied_referral_code_id
              ? {
                  referral_code: order.coupon_code,
                  code: order.coupon_code,
                }
              : null,
            discount: Math.round(Number(pricing.discount) || 0),
            advance_payment: 0,
            remaining_payment: Math.round(Number(pricing.final_total) || 0),
            total_payable_now: 0,
            approx_total: Math.round(Number(pricing.final_total) || 0),
            base_price_per_kg: pricing.base_price_per_kg,
          },
    });
  } catch (error) {
    handleError(error, res, next);
  }
};

export const applyCoupon = async (req, res, next) => {
  try {
    const pricing = await applyCouponService({
      order_id: req.params.id,
      user_id: req.user.id,
      ...req.body,
    });
    return res.status(200).json({
      message: "Coupon applied successfully",
      discount_price: pricing.discount_price,
      discount: pricing.discount,
      approx_total: pricing.approx_total,
      ...(pricing.final_total != null
        ? {
            final_total: pricing.final_total,
            remaining_amount: pricing.remaining_amount,
          }
        : {}),
    });
  } catch (error) {
    handleError(error, res, next);
  }
};

export const applyReferral = async (req, res, next) => {
  try {
    const pricing = await applyReferralService({
      order_id: req.params.id,
      user_id: req.user.id,
      ...req.body,
    });
    return res.status(200).json({
      message: "Referral code applied successfully",
      referral_code: pricing.referral_code,
      referred: true,
      discount_price: pricing.discount_price,
      discount: pricing.discount,
      approx_total: pricing.approx_total,
      ...(pricing.final_total != null
        ? {
            final_total: pricing.final_total,
            remaining_amount: pricing.remaining_amount,
          }
        : {}),
    });
  } catch (error) {
    handleError(error, res, next);
  }
};

export const removeCoupon = async (req, res, next) => {
  try {
    const result = await removeCouponService({
      order_id: req.params.id,
      user_id: req.user.id,
    });
    return res.status(200).json({
      message: "Coupon removed successfully",
      ...(result?.final_total != null
        ? {
            final_total: result.final_total,
            remaining_amount: result.remaining_amount,
          }
        : {}),
    });
  } catch (error) {
    handleError(error, res, next);
  }
};

export const removeReferral = async (req, res, next) => {
  try {
    const result = await removeReferralService({
      order_id: req.params.id,
      user_id: req.user.id,
    });
    return res.status(200).json({
      message: "Referral code removed successfully",
      referred: false,
      ...(result?.final_total != null
        ? {
            final_total: result.final_total,
            remaining_amount: result.remaining_amount,
          }
        : {}),
    });
  } catch (error) {
    handleError(error, res, next);
  }
};

export const getUserOrder = async (req, res, next) => {
  try {
    const page = parseInt(req.query.page) || 1;
    const limit = parseInt(req.query.limit) || 10;
    const { status, time } = req.query;

    const { rows, total } = await getUserOrdersService({
      user_id: req.user.id,
      page,
      limit,
      status,
      time,
    });

    const formattedOrders = rows.map(formatUserOrder);

    return res.status(200).json({
      status: 200,
      message:
        formattedOrders.length > 0
          ? "Orders fetched successfully"
          : "No orders found",
      data: formattedOrders,
      pagination: {
        total,
        current_page: page,
        total_pages: Math.ceil(total / limit),
        per_page: limit,
      },
    });
  } catch (error) {
    handleError(error, res, next);
  }
};

export const getUserOrderDetail = async (req, res, next) => {
  try {
    const order = await getUserOrderByIdService({
      user_id: req.user.id,
      order_id: req.params.id,
    });

    return res.status(200).json({
      status: 200,
      message: "Order fetched successfully",
      data: formatUserOrder(order),
    });
  } catch (error) {
    handleError(error, res, next);
  }
};

export const rescheduleOrderPickup = async (req, res, next) => {
  try {
    await reschedulePickupService({
      order_id: req.params.id,
      user_id: req.user.id,
      ...req.body,
    });
    return res.status(200).json({ message: "Pickup rescheduled successfully" });
  } catch (error) {
    handleError(error, res, next);
  }
};

export const rescheduleOrderDelivery = async (req, res, next) => {
  try {
    await rescheduleDeliveryService({
      order_id: req.params.id,
      user_id: req.user.id,
      ...req.body,
    });
    return res
      .status(200)
      .json({ message: "Delivery rescheduled successfully" });
  } catch (error) {
    handleError(error, res, next);
  }
};

export const cancelService = async (req, res, next) => {
  try {
    const data = await cancelServiceService({
      order_id: req.params.id,
      user_id: req.user.id,
      ...req.body,
    });
    return res.status(200).json({
      message: "Order cancelled successfully.",
      data,
    });
  } catch (error) {
    handleError(error, res, next);
  }
};

export const reportOrderIssue = async (req, res, next) => {
  try {
    const data = await reportOrderIssueService({
      user_id: req.user.id,
      ...req.body,
    });
    return res
      .status(201)
      .json({ success: true, message: "Issue reported successfully", data });
  } catch (error) {
    handleError(error, res, next);
  }
};

export const submitOrderReview = async (req, res, next) => {
  try {
    const data = await submitOrderReviewService({
      user_id: req.user.id,
      order_id: req.params.id,
      rating: req.body?.rating,
      review_text: req.body?.review_text,
    });
    return res
      .status(201)
      .json({ success: true, message: "Thank you for your review", data });
  } catch (error) {
    handleError(error, res, next);
  }
};

export const updateOrderReview = async (req, res, next) => {
  try {
    const data = await updateOrderReviewService({
      user_id: req.user.id,
      order_id: req.params.id,
      rating: req.body?.rating,
      review_text: req.body?.review_text,
    });
    return res
      .status(200)
      .json({ success: true, message: "Review updated successfully", data });
  } catch (error) {
    handleError(error, res, next);
  }
};

export const getOrderReview = async (req, res, next) => {
  try {
    const data = await getOrderReviewService({
      user_id: req.user.id,
      order_id: req.params.id,
    });
    return res.status(200).json({ success: true, data });
  } catch (error) {
    handleError(error, res, next);
  }
};

export const verifyOrderByCode = async (req, res, next) => {
  try {
    const order_id = req.body?.order_id ?? req.query?.order_id;
    const data = await verifyOrderByCodeService({
      user_id: req.user.id,
      order_id,
    });

    const message = data.belongs_to_user
      ? "Order belongs to this customer"
      : data.order_exists
        ? "Order does not belong to this customer"
        : "Order not found";

    return res.status(200).json({
      success: true,
      message,
      data,
    });
  } catch (error) {
    handleError(error, res, next);
  }
};
