import sql from "../../config/db.js";
import { fetchOrderTimestamps, formatDateTime } from "../../utils/datetime.util.js";
import {
  applyCouponDiscount,
  calculateOrderPricing,
} from "../../utils/price.util.js";
import { getEstimatedWeightRangeFromClothesCount } from "../../utils/clothesWeight.util.js";
import { createNotificationsBatch } from "../../utils/notificationHelper.js";
import { sendSmsToUserSafe } from "../common/sms.service.js";
import { sendUserEmailSafe, sendOrderCancelledEmail } from "../common/email.service.js";
import { assertPickupSlotAvailable } from "../common/timeSlotAvailability.service.js";
import { assertPickupDateBookable } from "../common/bookingWindow.service.js";
import { resolveBasePricePerKg } from "../common/serviceZonePrice.service.js";
import { resolveBucketPrice } from "../common/bucketZonePrice.service.js";
import { assertPincodeServiceable } from "../common/pincode.service.js";
import { SMS_TEMPLATE_KEYS } from "../../utils/smsTemplates.js";
import { orderReceivedTemplate, formatOrderDisplayId } from "../../utils/userNotificationTemplates.js";
import { normalizeOrderListFilter, USER_ORDER_FILTER_STATUSES } from "../../utils/userOrder.util.js";
import { PAYMENT_STATUS } from "../../utils/status.js";
import { computeFinalTotalsFromOrder } from "../../utils/orderFinalBilling.util.js";
import { syncPaymentStatusAfterFinalBill } from "../users/payment/paymentFulfillment.service.js";
import {
  assertLoyaltyCouponAllowedForCount,
  getCompletedOrderCount,
  resolveLoyaltyCoupon,
} from "../../utils/loyaltyCoupon.util.js";
import {
  fetchAddressSnapshotById,
  syncOrderAddressSnapshot,
} from "../../utils/orderAddressSnapshot.util.js";
import {
  getServiceById,
  isWashByBucketService,
} from "../../utils/serviceMode.util.js";

export const createDraftOrderService = async ({
  user_id,
  service_id,
  clothes_count,
  bucket_id,
}) => {
  const client = await sql.connect();
  try {
    await client.query("BEGIN");

    const serviceId = Number(service_id);
    if (!Number.isInteger(serviceId) || serviceId <= 0) {
      throw { status: 400, message: "service_id is required" };
    }

    const service = await getServiceById(serviceId, client);
    if (!service || service.is_active === false) {
      throw { status: 400, message: "Invalid or inactive service" };
    }

    const bucketMode = await isWashByBucketService(serviceId, client);

    let resolvedClothesCount;
    let resolvedBucketId = null;
    let estimatedTotal = null;
    let isBucketOrder = false;

    const addressResult = await client.query(
      `SELECT id, pincode, address_type, complete_address, floor, landmark,
              receiver_name, contact_number, latitude, longitude
       FROM user_address_details
       WHERE user_id = $1 AND is_selected = true
       LIMIT 1`,
      [user_id],
    );
    const address = addressResult.rows[0];
    if (!address?.id)
      throw { status: 400, message: "Please select a delivery address" };

    await assertPincodeServiceable(address.pincode);
    const addressId = address.id;
    const addressSnapshot = await fetchAddressSnapshotById(client, addressId);
    if (!addressSnapshot) {
      throw { status: 400, message: "Please select a valid delivery address" };
    }
    const snapshotJson = JSON.stringify(addressSnapshot);

    if (bucketMode) {
      const bucketId = Number(bucket_id);
      if (!Number.isInteger(bucketId) || bucketId <= 0) {
        throw {
          status: 400,
          message: "bucket_id is required for Wash by Bucket",
        };
      }

      const bucketResult = await client.query(
        `SELECT id, clothes_count, service_id, status
         FROM buckets
         WHERE id = $1`,
        [bucketId],
      );
      const bucket = bucketResult.rows[0];
      if (!bucket || bucket.status !== true) {
        throw { status: 400, message: "Invalid or inactive bucket" };
      }
      if (
        bucket.service_id != null &&
        Number(bucket.service_id) !== serviceId
      ) {
        throw {
          status: 400,
          message: "Bucket does not belong to the selected service",
        };
      }

      const zonePrice = await resolveBucketPrice(client, {
        bucketId: Number(bucket.id),
        pincode: address.pincode,
      });

      resolvedBucketId = Number(bucket.id);
      resolvedClothesCount = Number(bucket.clothes_count);
      estimatedTotal = Number(zonePrice.price);
      isBucketOrder = true;
    } else {
      if (bucket_id != null && String(bucket_id).trim() !== "") {
        throw {
          status: 400,
          message: "bucket_id is only allowed for Wash by Bucket",
        };
      }
      resolvedClothesCount = Number(clothes_count);
      if (!Number.isInteger(resolvedClothesCount) || resolvedClothesCount <= 0) {
        throw {
          status: 400,
          message: "clothes_count must be a positive integer",
        };
      }
    }

    // Bucket: pack clothes_count only — do not map via clothes_weight_tiers.
    // Kilo: estimate weight range from tiers.
    let min_weight = null;
    let max_weight = null;
    if (!isBucketOrder) {
      const range = await getEstimatedWeightRangeFromClothesCount(
        resolvedClothesCount,
        client,
      );
      min_weight = range.min;
      max_weight = range.max;
    }

    const existingDraft = await client.query(
      `SELECT id FROM orders WHERE user_id = $1 AND status = 'draft' LIMIT 1`,
      [user_id],
    );

    const order_code = `MG${Math.floor(100000 + Math.random() * 900000)}`;

    let orderId;
    if (existingDraft.rows.length > 0) {
      const updateResult = await client.query(
        `UPDATE orders
         SET service_id=$1,
             clothes_count=$2,
             estimated_weight_min=$3,
             estimated_weight_max=$4,
             address_id=$5,
             address_snapshot=$6::jsonb,
             bucket_id=$7,
             estimated_total=$8,
             updated_at=NOW()
         WHERE id=$9
         RETURNING id`,
        [
          serviceId,
          resolvedClothesCount,
          min_weight,
          max_weight,
          addressId,
          snapshotJson,
          resolvedBucketId,
          estimatedTotal,
          existingDraft.rows[0].id,
        ],
      );
      orderId = updateResult.rows[0].id;
    } else {
      const insertResult = await client.query(
        `INSERT INTO orders (
           user_id, service_id, clothes_count, estimated_weight_min,
           estimated_weight_max, address_id, address_snapshot, status, order_code,
           bucket_id, estimated_total
         )
         VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb,'draft',$8,$9,$10)
         RETURNING id`,
        [
          user_id,
          serviceId,
          resolvedClothesCount,
          min_weight,
          max_weight,
          addressId,
          snapshotJson,
          order_code,
          resolvedBucketId,
          estimatedTotal,
        ],
      );
      orderId = insertResult.rows[0].id;
    }

    await client.query("COMMIT");
    return {
      id: orderId,
      order_id: order_code,
      service_id: serviceId,
      service_code: service.code || null,
      bucket_id: resolvedBucketId,
      clothes_count: resolvedClothesCount,
      estimated_weight_min: min_weight,
      estimated_weight_max: max_weight,
      estimated_total: estimatedTotal,
      is_bucket_order: isBucketOrder,
      coupons_allowed: !isBucketOrder,
    };
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
};

export const updateServiceTypeService = async ({
  order_id,
  user_id,
  service_type_id,
}) => {
  if (!service_type_id)
    throw { status: 400, message: "service_type_id is required" };

  const result = await sql.query(
    `UPDATE orders SET service_type_id=$1, updated_at=NOW()
     WHERE id=$2 AND user_id=$3 AND status='draft' RETURNING id`,
    [service_type_id, order_id, user_id],
  );

  if (result.rows.length === 0)
    throw {
      status: 404,
      message: "Draft order not found or cannot be updated",
    };
  return result.rows[0].id;
};

export const updatePickupService = async ({
  order_id,
  user_id,
  pickup_date,
  pickup_slot_id,
}) => {
  if (!pickup_date || !pickup_slot_id)
    throw {
      status: 400,
      message: "pickup_date and pickup_slot_id are required",
    };
  if (isNaN(new Date(pickup_date).getTime()))
    throw { status: 400, message: "Invalid pickup date" };

  await assertPickupDateBookable(pickup_date, pickup_slot_id);

  const slot = await sql.query(
    `SELECT id FROM time_slots WHERE id=$1 AND is_active=TRUE`,
    [pickup_slot_id],
  );
  if (slot.rows.length === 0)
    throw { status: 400, message: "Invalid or inactive time slot" };

  await assertPickupSlotAvailable(pickup_date, pickup_slot_id, order_id);

  const result = await sql.query(
    `UPDATE orders SET pickup_date=$1, pickup_slot_id=$2, updated_at=NOW()
     WHERE id=$3 AND user_id=$4 AND status='draft' RETURNING id`,
    [pickup_date, pickup_slot_id, order_id, user_id],
  );

  if (result.rows.length === 0)
    throw { status: 404, message: "Draft order not found" };
  return result.rows[0].id;
};

export const updateDeliveryService = async ({
  order_id,
  user_id,
  delivery_date,
  delivery_slot_id,
}) => {
  if (!delivery_date || !delivery_slot_id)
    throw {
      status: 400,
      message: "delivery_date and delivery_slot_id are required",
    };

  const orderCheck = await sql.query(
    `SELECT o.pickup_date, ps.start_time AS pickup_start_time, st.delivery_hours
     FROM orders o
     JOIN time_slots ps ON o.pickup_slot_id = ps.id
     JOIN service_types st ON o.service_type_id = st.id
     WHERE o.id=$1 AND o.user_id=$2 AND o.status='draft'`,
    [order_id, user_id],
  );
  if (orderCheck.rows.length === 0)
    throw {
      status: 404,
      message: "Draft order not found or pickup not selected",
    };

  const { pickup_date, pickup_start_time, delivery_hours } = orderCheck.rows[0];
  const pickupDateStr =
    typeof pickup_date === "string"
      ? pickup_date
      : pickup_date.toLocaleDateString("en-CA");
  const pickupDateTime = new Date(`${pickupDateStr}T${pickup_start_time}`);

  const deliverySlot = await sql.query(
    `SELECT start_time FROM time_slots WHERE id=$1 AND is_active=TRUE`,
    [delivery_slot_id],
  );
  if (deliverySlot.rows.length === 0)
    throw { status: 400, message: "Invalid or inactive delivery time slot" };

  const deliveryDateTime = new Date(
    `${delivery_date}T${deliverySlot.rows[0].start_time}`,
  );
  const minDeliveryTime =
    pickupDateTime.getTime() + delivery_hours * 60 * 60 * 1000;

  if (deliveryDateTime.getTime() < minDeliveryTime) {
    throw {
      status: 400,
      message: `Delivery must be at least ${delivery_hours} hours after pickup`,
      pickup_date: pickupDateStr,
      minimum_allowed_delivery_date: new Date(
        minDeliveryTime,
      ).toLocaleDateString("en-CA"),
    };
  }

  await sql.query(
    `UPDATE orders SET delivery_date=$1, delivery_slot_id=$2, updated_at=NOW()
     WHERE id=$3 AND user_id=$4 AND status='draft'`,
    [delivery_date, delivery_slot_id, order_id, user_id],
  );
};

const MAX_INSTRUCTION_LENGTH = 500;

const normalizeInstruction = (value, fieldName) => {
  if (typeof value !== "string") {
    throw { status: 400, message: `${fieldName} must be a string` };
  }
  const trimmed = value.trim();
  if (trimmed.length > MAX_INSTRUCTION_LENGTH) {
    throw {
      status: 400,
      message: `${fieldName} must be at most ${MAX_INSTRUCTION_LENGTH} characters`,
    };
  }
  return trimmed.length === 0 ? null : trimmed;
};

export const updateOrderInstructionsService = async ({
  order_id,
  user_id,
  pickup_special_instruction,
  delivery_special_instruction,
}) => {
  const hasPickup = pickup_special_instruction !== undefined;
  const hasDelivery = delivery_special_instruction !== undefined;

  if (!hasPickup && !hasDelivery) {
    throw { status: 400, message: "At least one instruction is required" };
  }

  const setClauses = [];
  const values = [];
  let paramIndex = 1;

  if (hasPickup) {
    setClauses.push(`pickup_special_instruction=$${paramIndex}`);
    values.push(
      normalizeInstruction(
        pickup_special_instruction,
        "pickup_special_instruction",
      ),
    );
    paramIndex++;
  }

  if (hasDelivery) {
    setClauses.push(`delivery_special_instruction=$${paramIndex}`);
    values.push(
      normalizeInstruction(
        delivery_special_instruction,
        "delivery_special_instruction",
      ),
    );
    paramIndex++;
  }

  setClauses.push("updated_at=NOW()");

  values.push(order_id, user_id);

  const result = await sql.query(
    `UPDATE orders
     SET ${setClauses.join(", ")}
     WHERE id=$${paramIndex} AND user_id=$${paramIndex + 1}
     RETURNING pickup_special_instruction, delivery_special_instruction`,
    values,
  );

  if (result.rows.length === 0) {
    throw {
      status: 404,
      message: "Order not found or instructions can no longer be updated",
    };
  }

  return result.rows[0];
};

export const finalizeOrderService = async ({ order_id, user_id }) => {
  const orderResult = await sql.query(
    `SELECT o.*, st.extra_price_per_kg, st.flat_fee,
            ts.is_peak, ts.peak_extra_charge
     FROM orders o
     JOIN services s ON o.service_id = s.id
     JOIN service_types st ON o.service_type_id = st.id
     LEFT JOIN time_slots ts ON o.pickup_slot_id = ts.id
     WHERE o.id=$1 AND o.user_id=$2 AND o.status='draft'`,
    [order_id, user_id],
  );

  if (orderResult.rows.length === 0)
    throw { status: 404, message: "Draft order not found" };

  const order = orderResult.rows[0];
  if (
    !order.service_type_id ||
    !order.pickup_date ||
    !order.delivery_date ||
    !order.address_id
  ) {
    throw {
      status: 400,
      message: "Please complete all steps before finalizing",
    };
  }

  const addressPin = await sql.query(
    `SELECT pincode FROM user_address_details WHERE id = $1`,
    [order.address_id],
  );
  const pincode = addressPin.rows[0]?.pincode;
  await assertPincodeServiceable(pincode);

  const base_price_per_kg = await resolveBasePricePerKg(sql, {
    serviceId: order.service_id,
    addressId: order.address_id,
  });
  const extra_price_per_kg = Number(order.extra_price_per_kg);
  const flat_fee = Number(order.flat_fee);

  const avg_weight =
    (Number(order.estimated_weight_min) + Number(order.estimated_weight_max)) /
    2;
  const peak_charge = order.is_peak ? Number(order.peak_extra_charge) : 0;
  const bucketOrder = Boolean(order.bucket_id);
  let estimated_total;
  if (bucketOrder) {
    const zonePrice = await resolveBucketPrice(sql, {
      bucketId: order.bucket_id,
      pincode,
    });
    estimated_total = Number(zonePrice.price);
  } else {
    estimated_total =
      avg_weight * base_price_per_kg +
      avg_weight * extra_price_per_kg +
      flat_fee +
      peak_charge;
  }

  if (bucketOrder && !(estimated_total > 0)) {
    throw {
      status: 400,
      message: "Bucket order is missing a locked pack price",
    };
  }

  await sql.query(
    `UPDATE orders SET base_price_per_kg=$1, extra_price_per_kg=$2, flat_fee=$3,
     peak_extra_charge=$4, estimated_total=$5, status='booked', booked_at=NOW(), updated_at=NOW()
     WHERE id=$6`,
    [
      base_price_per_kg,
      bucketOrder ? 0 : extra_price_per_kg,
      bucketOrder ? 0 : flat_fee,
      bucketOrder ? 0 : peak_charge,
      estimated_total,
      order_id,
    ],
  );

  if (!bucketOrder) {
    await refreshAppliedCouponDiscount(sql, order_id, user_id);
  }

  const received = orderReceivedTemplate({ orderId: order_id });
  await createNotificationsBatch([
    {
      identity_id: user_id,
      role: "user",
      title: received.title,
      message: received.message,
      reference_type: "order",
      reference_id: order_id,
      data: received.data,
    },
  ]);

  sendSmsToUserSafe(user_id, SMS_TEMPLATE_KEYS.ORDER_RECEIVED, {}, {
    reference_type: "order",
    reference_id: order_id,
  });

  const timestamps = await fetchOrderTimestamps(sql, order_id);
  return {
    estimated_total,
    timestamps,
    booked_at: timestamps.booked_at,
    is_bucket_order: bucketOrder,
    coupons_allowed: !bucketOrder,
  };
};

export const completeOrderService = async ({
  order_id,
  user_id,
  service_type_id,
  pickup_date,
  pickup_slot_id,
  next_delivery_date,
}) => {
  if (!service_type_id || !pickup_date || !pickup_slot_id || !next_delivery_date)
    throw {
      status: 400,
      message:
        "service_type_id, pickup_date, pickup_slot_id and next_delivery_date are required",
    };
  if (isNaN(new Date(pickup_date).getTime()))
    throw { status: 400, message: "Invalid pickup date" };
  if (isNaN(new Date(next_delivery_date).getTime()))
    throw { status: 400, message: "Invalid delivery date" };

  await assertPickupDateBookable(pickup_date, pickup_slot_id);

  const selectedDate = new Date(pickup_date);
  selectedDate.setHours(0, 0, 0, 0);
  const selectedDeliveryDate = new Date(next_delivery_date);
  selectedDeliveryDate.setHours(0, 0, 0, 0);
  if (selectedDeliveryDate <= selectedDate)
    throw { status: 400, message: "Delivery date must be after pickup date" };

  const delivery_date = next_delivery_date;
  const delivery_slot_id = pickup_slot_id;

  const client = await sql.connect();
  try {
    await client.query("BEGIN");

    const slotCheck = await client.query(
      `SELECT id, start_time, is_peak, peak_extra_charge
       FROM time_slots
       WHERE id=$1 AND is_active=TRUE`,
      [pickup_slot_id],
    );
    if (slotCheck.rows.length === 0)
      throw { status: 400, message: "Invalid or inactive time slot" };

    await assertPickupSlotAvailable(pickup_date, pickup_slot_id, order_id);

    const orderResult = await client.query(
      `SELECT o.id, o.service_id, o.address_id, o.bucket_id, o.estimated_total,
              o.estimated_weight_min, o.estimated_weight_max,
              st.extra_price_per_kg, st.flat_fee, st.delivery_hours
       FROM orders o
       JOIN services s ON o.service_id = s.id
       JOIN service_types st
         ON st.id = $3 AND st.service_id = o.service_id AND st.is_active = TRUE
       WHERE o.id=$1 AND o.user_id=$2 AND o.status='draft'
       FOR UPDATE`,
      [order_id, user_id, service_type_id],
    );

    if (orderResult.rows.length === 0)
      throw {
        status: 404,
        message:
          "Draft order not found, or service_type_id is invalid for this service",
      };

    const order = orderResult.rows[0];

    if (!order.address_id) {
      throw {
        status: 400,
        message: "Please select a delivery address before completing order",
      };
    }

    const addressPin = await client.query(
      `SELECT pincode FROM user_address_details WHERE id = $1`,
      [order.address_id],
    );
    const pincode = addressPin.rows[0]?.pincode;
    await assertPincodeServiceable(pincode);

    const pickupDateTime = new Date(
      `${pickup_date}T${slotCheck.rows[0].start_time}`,
    );
    // const deliveryDateTime = new Date(
    //   `${delivery_date}T${slotCheck.rows[0].start_time}`,
    // );
    const minDeliveryTime =
      pickupDateTime.getTime() + Number(order.delivery_hours) * 60 * 60 * 1000;

    // if (deliveryDateTime.getTime() < minDeliveryTime) {
    //   throw {
    //     status: 400,
    //     message: `Delivery must be at least ${order.delivery_hours} hours after pickup`,
    //   };
    // }

    const avg_weight =
      (Number(order.estimated_weight_min) + Number(order.estimated_weight_max)) /
      2;
    const peak_charge = slotCheck.rows[0].is_peak
      ? Number(slotCheck.rows[0].peak_extra_charge)
      : 0;

    const base_price_per_kg = await resolveBasePricePerKg(client, {
      serviceId: order.service_id,
      addressId: order.address_id,
    });
    const extra_price_per_kg = Number(order.extra_price_per_kg);
    const flat_fee = Number(order.flat_fee);
    const bucketOrder = Boolean(order.bucket_id);

    let estimated_total;
    if (bucketOrder) {
      const zonePrice = await resolveBucketPrice(client, {
        bucketId: order.bucket_id,
        pincode,
      });
      estimated_total = Number(zonePrice.price);
    } else {
      estimated_total =
        avg_weight * base_price_per_kg +
        avg_weight * extra_price_per_kg +
        flat_fee +
        peak_charge;
    }

    if (bucketOrder && !(estimated_total > 0)) {
      throw {
        status: 400,
        message: "Bucket order is missing a locked pack price",
      };
    }

    await client.query(
      `UPDATE orders
       SET service_type_id=$1,
           pickup_date=$2,
           pickup_slot_id=$3,
           delivery_date=$4,
           delivery_slot_id=$5,
           base_price_per_kg=$6,
           extra_price_per_kg=$7,
           flat_fee=$8,
           peak_extra_charge=$9,
           estimated_total=$10,
           status='draft',
           booked_at=NOW(),
           updated_at=NOW()
       WHERE id=$11`,
      [
        service_type_id,
        pickup_date,
        pickup_slot_id,
        delivery_date,
        delivery_slot_id,
        base_price_per_kg,
        bucketOrder ? 0 : extra_price_per_kg,
        bucketOrder ? 0 : flat_fee,
        bucketOrder ? 0 : peak_charge,
        estimated_total,
        order_id,
      ],
    );

    if (!bucketOrder) {
      await refreshAppliedCouponDiscount(client, order_id, user_id);
    }

    await client.query("COMMIT");

    const timestamps = await fetchOrderTimestamps(sql, order_id);
    return {
      estimated_total,
      delivery_date,
      timestamps,
      booked_at: timestamps.booked_at,
      is_bucket_order: bucketOrder,
      coupons_allowed: !bucketOrder,
    };
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
};

const assertNotBucketCouponOrder = (order) => {
  if (order?.bucket_id) {
    throw {
      status: 400,
      message: "Coupons are not available on bucket orders",
    };
  }
};

const loadOrderForCouponMutation = async (client, orderId, userId) => {
  const { rows } = await client.query(
    `SELECT o.id, o.user_id, o.status, o.payment_status, o.service_id, o.address_id,
            o.bucket_id, o.applied_coupon_id, o.applied_referral_code_id, o.auto_coupon_dismissed,
            o.estimated_weight_min, o.estimated_weight_max, o.actual_weight,
            o.estimated_total, o.final_total, o.amount_paid, o.discount_price,
            o.base_price_per_kg, o.extra_price_per_kg, o.flat_fee, o.peak_extra_charge,
            o.is_stained, o.vendor_request_amount, o.vendor_request_markup,
            st.extra_price_per_kg AS service_type_extra_price_per_kg,
            st.flat_fee AS service_type_flat_fee,
            ts.is_peak AS slot_is_peak,
            ts.peak_extra_charge AS slot_peak_extra_charge,
            c.id AS coupon_id,
            COALESCE(rc.code, c.coupon_code) AS coupon_code,
            c.discount_type, c.discount_value,
            c.minimum_amount_value, c.maximum_amount_value,
            (o.applied_referral_code_id IS NOT NULL) AS is_referral_applied
     FROM orders o
     LEFT JOIN service_types st ON o.service_type_id = st.id
     LEFT JOIN time_slots ts ON o.pickup_slot_id = ts.id
     LEFT JOIN coupons c ON o.applied_coupon_id = c.id
     LEFT JOIN referral_codes rc ON rc.id = o.applied_referral_code_id
     WHERE o.id = $1 AND o.user_id = $2
     FOR UPDATE OF o`,
    [orderId, userId],
  );
  return rows[0] || null;
};

const assertCouponMutable = (order) => {
  if (!order) throw { status: 404, message: "Order not found" };
  if (order.status === "cancelled") {
    throw { status: 400, message: "Cannot modify coupon on a cancelled order" };
  }
  if (order.payment_status === PAYMENT_STATUS.PAID) {
    throw { status: 400, message: "Cannot modify coupon after payment is completed" };
  }

  const isDraft = order.status === "draft";
  const isPostWeigh =
    order.actual_weight != null && Number(order.actual_weight) > 0;

  if (!isDraft && !isPostWeigh) {
    throw {
      status: 400,
      message:
        "Coupon can be changed on draft orders or after final weight is confirmed",
    };
  }

  return { isDraft, isPostWeigh };
};

const resolveDraftGrossAmount = async (client, orderRow) => {
  const resolvedBasePrice =
    orderRow.base_price_per_kg != null
      ? Number(orderRow.base_price_per_kg)
      : await resolveBasePricePerKg(client, {
          serviceId: orderRow.service_id,
          addressId: orderRow.address_id,
        });

  const pricingOrder = {
    estimated_weight_min: orderRow.estimated_weight_min,
    estimated_weight_max: orderRow.estimated_weight_max,
    base_price_per_kg: resolvedBasePrice,
    extra_price_per_kg:
      orderRow.extra_price_per_kg ?? orderRow.service_type_extra_price_per_kg,
    flat_fee: orderRow.flat_fee ?? orderRow.service_type_flat_fee,
    is_peak: orderRow.slot_is_peak,
    peak_extra_charge:
      orderRow.peak_extra_charge ?? orderRow.slot_peak_extra_charge,
  };

  const { gross_total: calculatedAmount } = calculateOrderPricing(pricingOrder);
  // Use the live weight × rate total. A previously saved estimated_total can
  // belong to an older kg band and then cap a per-kg coupon (₹15/kg) too low.
  const storedEstimate = Number(orderRow.estimated_total);
  const orderAmount =
    Number.isFinite(calculatedAmount) && calculatedAmount > 0
      ? calculatedAmount
      : storedEstimate;

  if (!orderAmount || Number.isNaN(orderAmount) || orderAmount <= 0) {
    throw {
      status: 400,
      message:
        "Complete service type and pickup details before applying a coupon",
    };
  }

  return {
    orderAmount,
    pricingOrder: {
      ...pricingOrder,
      estimated_weight_min: orderRow.estimated_weight_min,
      estimated_weight_max: orderRow.estimated_weight_max,
    },
  };
};

const validateCouponForUser = async (
  client,
  coupon,
  userId,
  orderAmount,
  { orderId = null } = {},
) => {
  const minAmount = Number(coupon.minimum_amount_value || 0);
  if (orderAmount < minAmount) {
    throw {
      status: 400,
      message: `Coupon requires a minimum order amount of ₹${minAmount}`,
    };
  }

  if (coupon.is_referral_code_template) {
    throw { status: 400, message: "Invalid or expired coupon" };
  }

  if (coupon.coupon_code === "CANCEL500" || coupon.is_referral_reward) {
    const { assertReferralRewardEligible } = await import(
      "./referral.service.js"
    );
    if (coupon.is_referral_reward) {
      await assertReferralRewardEligible(client, userId, coupon.id);
    } else {
      const eligibilityCheck = await client.query(
        `SELECT id FROM coupon_usages WHERE coupon_id=$1 AND user_id=$2 AND is_used=FALSE AND expiry_date >= CURRENT_TIMESTAMP`,
        [coupon.id, userId],
      );
      if (eligibilityCheck.rows.length === 0) {
        throw {
          status: 400,
          message: "You are not eligible to use this coupon",
        };
      }
    }
  }

  if (coupon.is_referral_code) {
    const { assertCanApplyReferralCode } = await import(
      "./referral.service.js"
    );
    await assertCanApplyReferralCode(client, {
      coupon,
      userId,
      orderId,
    });
  }

  if (coupon.usage_limit !== null && coupon.used_count >= coupon.usage_limit) {
    throw { status: 400, message: "Coupon usage limit exceeded" };
  }

  // Referral reward uses grant rows; skip per_user_limit (unlimited earns)
  // Personal referral: one attribution per user (assertCanApplyReferralCode)
  if (
    coupon.per_user_limit !== null &&
    !coupon.is_referral_reward &&
    !coupon.is_referral_code
  ) {
    const usageCheck = await client.query(
      `SELECT COUNT(*) FROM coupon_usages WHERE coupon_id=$1 AND user_id=$2 AND is_used=TRUE`,
      [coupon.id, userId],
    );
    if (Number(usageCheck.rows[0].count) >= coupon.per_user_limit) {
      throw { status: 400, message: "You have already used this coupon" };
    }
  }
};

const applyReferralSideEffects = async (client, order, coupon) => {
  const {
    assertCanApplyReferralCode,
    setOrderReferredBy,
    clearOrderReferredBy,
    consumeReferralRewardGrant,
  } = await import("./referral.service.js");

  if (coupon.is_referral_code) {
    const attr = await assertCanApplyReferralCode(client, {
      coupon,
      userId: order.user_id,
      orderId: order.id,
    });
    if (attr?.referred_by_user_id) {
      await setOrderReferredBy(
        client,
        order.id,
        attr.referred_by_user_id,
        attr.referral_code_id,
      );
    }
    return;
  }

  // Normal / reward coupon replaces any referral on the order
  await clearOrderReferredBy(client, order.id);

  if (coupon.is_referral_reward) {
    await consumeReferralRewardGrant(client, order.user_id, coupon.id);
  }
};

const persistCouponOnOrder = async (
  client,
  { order, coupon, isPostWeigh },
) => {
  const { withLiveReferralCodeRates } = await import("./referral.service.js");
  const liveCoupon = await withLiveReferralCodeRates(coupon, client);

  if (isPostWeigh) {
    const totals = computeFinalTotalsFromOrder({
      ...order,
      applied_coupon_id: liveCoupon.id,
      coupon_id: liveCoupon.id,
      discount_type: liveCoupon.discount_type,
      discount_value: liveCoupon.discount_value,
      minimum_amount_value: liveCoupon.minimum_amount_value,
      maximum_amount_value: liveCoupon.maximum_amount_value,
    });

    await client.query(
      `UPDATE orders
       SET applied_coupon_id = $1,
           discount_price = $2,
           final_total = $3,
           remaining_amount = $4,
           auto_coupon_dismissed = false,
           updated_at = NOW()
       WHERE id = $5`,
      [
        liveCoupon.id,
        totals.discount,
        totals.final_total,
        totals.remaining_amount,
        order.id,
      ],
    );

    await applyReferralSideEffects(client, order, liveCoupon);

    const settlement = await syncPaymentStatusAfterFinalBill(client, {
      orderId: order.id,
      remainingAmount: totals.remaining_amount,
    });

    return {
      discount_price: totals.discount,
      discount: totals.discount,
      approx_total: totals.final_total,
      final_total: totals.final_total,
      remaining_amount: settlement.remaining_amount,
      payment_status: settlement.payment_status,
    };
  }

  const { orderAmount, pricingOrder } = await resolveDraftGrossAmount(
    client,
    order,
  );
  await validateCouponForUser(client, liveCoupon, order.user_id, orderAmount, {
    orderId: order.id,
  });

  const { discount, net_total } = applyCouponDiscount(orderAmount, {
    applied_coupon_id: liveCoupon.id,
    discount_type: liveCoupon.discount_type,
    discount_value: liveCoupon.discount_value,
    minimum_amount_value: liveCoupon.minimum_amount_value,
    maximum_amount_value: liveCoupon.maximum_amount_value,
    estimated_weight_min: pricingOrder.estimated_weight_min,
    estimated_weight_max: pricingOrder.estimated_weight_max,
    actual_weight: order.actual_weight,
  });

  await client.query(
    `UPDATE orders
     SET applied_coupon_id = $1,
         discount_price = $2,
         auto_coupon_dismissed = false,
         updated_at = NOW()
     WHERE id = $3`,
    [liveCoupon.id, discount, order.id],
  );

  await applyReferralSideEffects(client, order, liveCoupon);
  return {
    discount_price: discount,
    discount,
    approx_total: net_total,
  };
};

/** Rewrite discount_price from the current kg band and zone rate. */
const refreshAppliedCouponDiscount = async (client, orderId, userId) => {
  const order = await loadOrderForCouponMutation(client, orderId, userId);
  if (!order?.applied_coupon_id || !order.discount_type) return null;

  const isPostWeigh =
    order.actual_weight != null && Number(order.actual_weight) > 0;

  if (isPostWeigh) {
    const totals = computeFinalTotalsFromOrder(order);
    await client.query(
      `UPDATE orders
       SET discount_price = $1,
           final_total = $2,
           remaining_amount = $3,
           updated_at = NOW()
       WHERE id = $4`,
      [totals.discount, totals.final_total, totals.remaining_amount, orderId],
    );
    return totals.discount;
  }

  const { orderAmount, pricingOrder } = await resolveDraftGrossAmount(
    client,
    order,
  );
  const { discount } = applyCouponDiscount(orderAmount, {
    applied_coupon_id: order.applied_coupon_id,
    discount_type: order.discount_type,
    discount_value: order.discount_value,
    minimum_amount_value: order.minimum_amount_value,
    maximum_amount_value: order.maximum_amount_value,
    estimated_weight_min: pricingOrder.estimated_weight_min,
    estimated_weight_max: pricingOrder.estimated_weight_max,
  });

  await client.query(
    `UPDATE orders SET discount_price = $1, updated_at = NOW() WHERE id = $2`,
    [discount, orderId],
  );
  return discount;
};

const fetchReviewOrderRow = async (db, orderId, userId) => {
  const result = await db.query(
    `SELECT o.*, s.name AS service_name, s.code AS service_code,
            st.name AS service_type_name, st.extra_price_per_kg, st.flat_fee,
            pickup_slot.start_time AS pickup_start, pickup_slot.end_time AS pickup_end,
            TO_CHAR(o.pickup_date, 'YYYY-MM-DD') AS pickup_date,
            TO_CHAR(o.delivery_date, 'YYYY-MM-DD') AS delivery_date,
            delivery_slot.start_time AS delivery_start, delivery_slot.end_time AS delivery_end,
            COALESCE(
              o.address_snapshot->>'complete_address',
              ua.complete_address
            ) AS full_address,
            ts.is_peak, ts.peak_extra_charge,
            c.id AS coupon_id,
            COALESCE(rc.code, c.coupon_code) AS coupon_code,
            c.discount_type, c.discount_value,
            c.minimum_amount_value, c.maximum_amount_value,
            b.name AS bucket_name,
            b.clothes_count AS bucket_clothes_count,
            b.price AS bucket_price
     FROM orders o
     JOIN services s ON o.service_id = s.id
     JOIN service_types st ON o.service_type_id = st.id
     LEFT JOIN time_slots pickup_slot ON o.pickup_slot_id = pickup_slot.id
     LEFT JOIN time_slots delivery_slot ON o.delivery_slot_id = delivery_slot.id
     LEFT JOIN user_address_details ua ON o.address_id = ua.id
     LEFT JOIN time_slots ts ON o.pickup_slot_id = ts.id
     LEFT JOIN coupons c ON o.applied_coupon_id = c.id
     LEFT JOIN referral_codes rc ON rc.id = o.applied_referral_code_id
     LEFT JOIN buckets b ON b.id = o.bucket_id
     WHERE o.id=$1 AND o.user_id=$2 AND o.status='draft'`,
    [orderId, userId],
  );
  return result.rows[0] || null;
};

export const reviewOrderService = async ({ order_id, user_id }) => {
  const client = await sql.connect();
  try {
    await client.query("BEGIN");

    let order = await fetchReviewOrderRow(client, order_id, user_id);
    if (!order) throw { status: 404, message: "Created order not found" };

    const bucketOrder = Boolean(order.bucket_id);

    if (
      !bucketOrder &&
      !order.applied_coupon_id &&
      !order.auto_coupon_dismissed
    ) {
      const completedCount = await getCompletedOrderCount(
        client,
        user_id,
        order_id,
      );
      const loyaltyCoupon = await resolveLoyaltyCoupon(client, completedCount);

      if (loyaltyCoupon) {
        await client.query("SAVEPOINT loyalty_auto_apply");
        try {
          const { orderAmount } = await resolveDraftGrossAmount(client, {
            ...order,
            user_id,
          });
          await validateCouponForUser(
            client,
            loyaltyCoupon,
            user_id,
            orderAmount,
          );
          await persistCouponOnOrder(client, {
            order: { ...order, user_id },
            coupon: loyaltyCoupon,
            isPostWeigh: false,
          });
          order = await fetchReviewOrderRow(client, order_id, user_id);
          await client.query("RELEASE SAVEPOINT loyalty_auto_apply");
        } catch (autoErr) {
          await client.query("ROLLBACK TO SAVEPOINT loyalty_auto_apply");
          if (!autoErr?.status || autoErr.status >= 500) throw autoErr;
        }
      }
    }

    if (!bucketOrder && order.applied_coupon_id) {
      const discount = await refreshAppliedCouponDiscount(
        client,
        order.id,
        user_id,
      );
      if (discount != null) order.discount_price = discount;
    }

    await client.query("COMMIT");

    if (order.base_price_per_kg == null) {
      order.base_price_per_kg = await resolveBasePricePerKg(sql, {
        serviceId: order.service_id,
        addressId: order.address_id,
      });
    }
    const pricing = calculateOrderPricing(order);
    return { order, pricing };
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
};

/**
 * Promo / loyalty / REFERRALREWARD only — looks in `coupons`.
 * Clears any applied referral on the order. Use applyReferralService for friend codes.
 */
export const applyCouponService = async ({
  order_id,
  user_id,
  coupon_code,
}) => {
  const client = await sql.connect();
  try {
    await client.query("BEGIN");

    const order = await loadOrderForCouponMutation(client, order_id, user_id);
    assertNotBucketCouponOrder(order);
    const { isPostWeigh } = assertCouponMutable(order);
    const completedCount = await getCompletedOrderCount(
      client,
      user_id,
      order_id,
    );
    let coupon;
    const code =
    coupon_code != null && String(coupon_code).trim() !== ""
    ? String(coupon_code).trim()
    : null;

    if (!code) {
      coupon = await resolveLoyaltyCoupon(client, completedCount);
      if (!coupon) {
        throw {
          status: 400,
          message: "No loyalty coupon available for this order",
        };
      }
    } else {
      // Coupons table only — personal friend codes must use applyReferral
      const couponResult = await client.query(
        `SELECT * FROM coupons WHERE UPPER(coupon_code)=UPPER($1) AND is_active=true
         AND start_date <= CURRENT_TIMESTAMP AND end_date >= CURRENT_TIMESTAMP`,
        [code],
      );
      if (couponResult.rows.length === 0) {
        throw { status: 400, message: "Invalid or expired coupon" };
      }
      coupon = couponResult.rows[0];
      if (
        coupon.is_referral_code_template ||
        coupon.is_referral_code
      ) {
        throw { status: 400, message: "Invalid or expired coupon" };
      }
      assertLoyaltyCouponAllowedForCount(coupon, completedCount);
    }

    if (isPostWeigh) {
      const probe = computeFinalTotalsFromOrder({
        ...order,
        applied_coupon_id: coupon.id,
        coupon_id: coupon.id,
        discount_type: coupon.discount_type,
        discount_value: coupon.discount_value,
        minimum_amount_value: coupon.minimum_amount_value,
        maximum_amount_value: coupon.maximum_amount_value,
      });
      await validateCouponForUser(
        client,
        coupon,
        user_id,
        probe.gross_base_total,
        { orderId: order_id },
      );
    }

    // Promo replaces referral (clearOrderReferredBy inside side effects)
    const result = await persistCouponOnOrder(client, {
      order,
      coupon,
      isPostWeigh,
    });

    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
};

/**
 * Friend referral code only — looks in `referral_codes`.
 * Replaces any promo coupon on the order (mutually exclusive).
 * Body: { referral_code: "UZAIRUE9B" }
 */
export const applyReferralService = async ({
  order_id,
  user_id,
  referral_code,
  coupon_code, // alias accepted for convenience
}) => {
  const client = await sql.connect();
  try {
    await client.query("BEGIN");

    const order = await loadOrderForCouponMutation(client, order_id, user_id);
    assertNotBucketCouponOrder(order);
    const { isPostWeigh } = assertCouponMutable(order);

    const raw =
      referral_code != null && String(referral_code).trim() !== ""
        ? String(referral_code).trim()
        : coupon_code != null && String(coupon_code).trim() !== ""
          ? String(coupon_code).trim()
          : null;

    if (!raw) {
      throw { status: 400, message: "Referral code is required" };
    }

    const {
      buildReferralCouponFromCode,
      withLiveReferralCodeRates,
    } = await import("./referral.service.js");

    let coupon = await buildReferralCouponFromCode(raw, client);
    if (!coupon) {
      throw { status: 400, message: "Invalid or inactive referral code" };
    }
    coupon = await withLiveReferralCodeRates(coupon, client);

    if (isPostWeigh) {
      const probe = computeFinalTotalsFromOrder({
        ...order,
        applied_coupon_id: coupon.id,
        coupon_id: coupon.id,
        discount_type: coupon.discount_type,
        discount_value: coupon.discount_value,
        minimum_amount_value: coupon.minimum_amount_value,
        maximum_amount_value: coupon.maximum_amount_value,
      });
      await validateCouponForUser(
        client,
        coupon,
        user_id,
        probe.gross_base_total,
        { orderId: order_id },
      );
    }

    // Referral replaces promo coupon (new applied_coupon_id = template)
    const result = await persistCouponOnOrder(client, {
      order,
      coupon,
      isPostWeigh,
    });

    await client.query("COMMIT");
    return {
      ...result,
      referral_code: coupon.coupon_code,
      referred: true,
    };
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
};

/**
 * Promo / loyalty / REFERRALREWARD only.
 * Friend referral codes must use removeReferralService.
 */
export const removeCouponService = async ({ order_id, user_id }) => {
  const client = await sql.connect();
  try {
    await client.query("BEGIN");

    const order = await loadOrderForCouponMutation(client, order_id, user_id);
    assertNotBucketCouponOrder(order);
    const { isPostWeigh } = assertCouponMutable(order);

    if (order.applied_referral_code_id) {
      throw {
        status: 400,
        message: "Use removeReferral to remove a referral code from this order",
      };
    }

    if (!order.applied_coupon_id) {
      throw { status: 400, message: "No coupon applied to this order" };
    }

    if (isPostWeigh) {
      const totals = computeFinalTotalsFromOrder({
        ...order,
        applied_coupon_id: null,
        coupon_id: null,
        discount_type: null,
        discount_value: null,
      });

      const prevCouponId = order.applied_coupon_id;

      await client.query(
        `UPDATE orders
         SET applied_coupon_id = NULL,
             discount_price = NULL,
             referred_by_user_id = NULL,
             applied_referral_code_id = NULL,
             auto_coupon_dismissed = true,
             final_total = $1,
             remaining_amount = $2,
             updated_at = NOW()
         WHERE id = $3`,
        [totals.final_total, totals.remaining_amount, order_id],
      );

      await client.query(
        `UPDATE coupon_usages cu
         SET is_used = FALSE
         WHERE cu.id = (
           SELECT cu2.id
           FROM coupon_usages cu2
           JOIN coupons c ON c.id = cu2.coupon_id
           WHERE cu2.user_id = $1
             AND cu2.coupon_id = $2
             AND cu2.is_used = TRUE
             AND c.is_referral_reward = true
           ORDER BY cu2.created_at DESC, cu2.id DESC
           LIMIT 1
         )`,
        [user_id, prevCouponId],
      );

      const settlement = await syncPaymentStatusAfterFinalBill(client, {
        orderId: order_id,
        remainingAmount: totals.remaining_amount,
      });

      await client.query("COMMIT");
      return {
        final_total: totals.final_total,
        remaining_amount: settlement.remaining_amount,
        payment_status: settlement.payment_status,
      };
    }

    const prevCouponId = order.applied_coupon_id;

    await client.query(
      `UPDATE orders
       SET applied_coupon_id = NULL,
           discount_price = NULL,
           referred_by_user_id = NULL,
           applied_referral_code_id = NULL,
           auto_coupon_dismissed = true,
           updated_at = NOW()
       WHERE id = $1`,
      [order_id],
    );

    // Restore a referral-reward grant if they remove the coupon from a draft
    await client.query(
      `UPDATE coupon_usages cu
       SET is_used = FALSE
       WHERE cu.id = (
         SELECT cu2.id
         FROM coupon_usages cu2
         JOIN coupons c ON c.id = cu2.coupon_id
         WHERE cu2.user_id = $1
           AND cu2.coupon_id = $2
           AND cu2.is_used = TRUE
           AND c.is_referral_reward = true
         ORDER BY cu2.created_at DESC, cu2.id DESC
         LIMIT 1
       )`,
      [user_id, prevCouponId],
    );

    await client.query("COMMIT");
    return {};
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
};

/**
 * Friend referral code only — clears applied_referral_code_id / referred_by_user_id
 * and the referral template coupon on the order.
 */
export const removeReferralService = async ({ order_id, user_id }) => {
  const client = await sql.connect();
  try {
    await client.query("BEGIN");

    const order = await loadOrderForCouponMutation(client, order_id, user_id);
    const { isPostWeigh } = assertCouponMutable(order);

    if (!order.applied_referral_code_id) {
      throw { status: 400, message: "No referral code applied to this order" };
    }

    if (isPostWeigh) {
      const totals = computeFinalTotalsFromOrder({
        ...order,
        applied_coupon_id: null,
        coupon_id: null,
        discount_type: null,
        discount_value: null,
      });

      await client.query(
        `UPDATE orders
         SET applied_coupon_id = NULL,
             discount_price = NULL,
             referred_by_user_id = NULL,
             applied_referral_code_id = NULL,
             auto_coupon_dismissed = true,
             final_total = $1,
             remaining_amount = $2,
             updated_at = NOW()
         WHERE id = $3`,
        [totals.final_total, totals.remaining_amount, order_id],
      );

      const settlement = await syncPaymentStatusAfterFinalBill(client, {
        orderId: order_id,
        remainingAmount: totals.remaining_amount,
      });

      await client.query("COMMIT");
      return {
        referred: false,
        final_total: totals.final_total,
        remaining_amount: settlement.remaining_amount,
        payment_status: settlement.payment_status,
      };
    }

    await client.query(
      `UPDATE orders
       SET applied_coupon_id = NULL,
           discount_price = NULL,
           referred_by_user_id = NULL,
           applied_referral_code_id = NULL,
           auto_coupon_dismissed = true,
           updated_at = NOW()
       WHERE id = $1`,
      [order_id],
    );

    await client.query("COMMIT");
    return { referred: false };
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
};

export const getUserOrdersService = async ({
  user_id,
  page,
  limit,
  status,
  time,
}) => {
  const offset = (page - 1) * limit;
  const normalizedStatus = normalizeOrderListFilter(status);
  const normalizedTime = normalizeOrderListFilter(time);

  let whereConditions = [`o.user_id = $1 and o.status != 'draft'`];
  let values = [user_id];
  let paramIndex = 2;

  if (normalizedStatus && normalizedStatus !== "all") {
    if (USER_ORDER_FILTER_STATUSES.includes(normalizedStatus)) {
      whereConditions.push(`o.status = $${paramIndex}`);
      values.push(normalizedStatus);
      paramIndex++;
    }
  }

  if (normalizedTime && normalizedTime !== "anytime") {
    const intervalMap = {
      last_7_days: "7 days",
      last_30_days: "30 days",
      last_6_months: "6 months",
      last_year: "1 year",
    };
    if (intervalMap[normalizedTime]) {
      whereConditions.push(
        `COALESCE(o.booked_at, o.created_at) >= NOW() - INTERVAL '${intervalMap[normalizedTime]}'`,
      );
    }
  }

  const whereClause = whereConditions.join(" AND ");

  const countResult = await sql.query(
    `SELECT COUNT(*) FROM orders o WHERE ${whereClause}`,
    values,
  );

  const result = await sql.query(
    `SELECT o.id, o.status, o.payment_status, o.clothes_count, o.estimated_weight_min, o.estimated_weight_max,
            o.pickup_otp, o.delivery_otp,o.actual_weight,o.final_total,
            o.amount_paid, o.remaining_amount, o.discount_price,o.estimated_total,
            o.pickup_special_instruction, o.delivery_special_instruction,
            o.booked_at, o.out_for_pickup_at, o.pickup_started_at, o.pickup_completed_at,
            o.vendor_received_at, o.order_finalized_at, o.ready_for_delivery_at,
            o.out_for_delivery_at, o.delivery_completed_at, o.cancelled_at, o.payment_completed_at,
            o.created_at, o.updated_at, o.otp_generated_at,
            s.name AS service_name, s.image AS service_image,
            pickup_slot.start_time AS pickup_start, pickup_slot.end_time AS pickup_end,
            TO_CHAR(o.pickup_date, 'YYYY-MM-DD') AS pickup_date,
            delivery_slot.start_time AS delivery_start, delivery_slot.end_time AS delivery_end,
            TO_CHAR(o.delivery_date, 'YYYY-MM-DD') AS delivery_date
     FROM orders o
     JOIN services s ON o.service_id=s.id
     LEFT JOIN time_slots pickup_slot ON o.pickup_slot_id=pickup_slot.id
     LEFT JOIN time_slots delivery_slot ON o.delivery_slot_id=delivery_slot.id
     WHERE ${whereClause}
     ORDER BY COALESCE(o.booked_at, o.created_at) DESC, o.id DESC
     LIMIT $${paramIndex} OFFSET $${paramIndex + 1}`,
    [...values, limit, offset],
  );

  return { rows: result.rows, total: parseInt(countResult.rows[0].count) };
};

const CURRENT_ORDER_STATUSES = [
  "booked",
  "out_for_pickup",
  "pickup_in_progress",
  "picked_up",
  "in_process",
  "order_finalized",
  "ready_for_delivery",
  "out_for_delivery",
];

export const getCurrentUserOrdersService = async ({ user_id, limit = 3 }) => {
  const result = await sql.query(
    `SELECT o.id, o.status, o.payment_status, o.clothes_count, o.estimated_weight_min, o.estimated_weight_max,
            o.pickup_otp, o.delivery_otp, o.actual_weight,
            o.estimated_total, o.final_total, o.is_stained, o.vendor_request_amount, o.vendor_request_markup,
            o.is_damaged, o.damage_count, o.damage_images,
            o.amount_paid, o.remaining_amount, o.discount_price, o.extra_price_per_kg,
            o.booked_at, o.out_for_pickup_at, o.pickup_started_at, o.pickup_completed_at,
            o.vendor_received_at, o.order_finalized_at, o.ready_for_delivery_at,
            o.out_for_delivery_at, o.delivery_completed_at, o.cancelled_at, o.payment_completed_at,
            o.created_at, o.updated_at, o.otp_generated_at,
            s.name AS service_name, s.image AS service_image,
            pickup_slot.start_time AS pickup_start, pickup_slot.end_time AS pickup_end,
            TO_CHAR(o.pickup_date, 'YYYY-MM-DD') AS pickup_date,
            delivery_slot.start_time AS delivery_start, delivery_slot.end_time AS delivery_end,
            TO_CHAR(o.delivery_date, 'YYYY-MM-DD') AS delivery_date
     FROM orders o
     JOIN services s ON o.service_id = s.id
     LEFT JOIN time_slots pickup_slot ON o.pickup_slot_id = pickup_slot.id
     LEFT JOIN time_slots delivery_slot ON o.delivery_slot_id = delivery_slot.id
     WHERE o.user_id = $1
       AND o.status = ANY($2)
     ORDER BY COALESCE(o.booked_at, o.created_at) DESC, o.id DESC
     LIMIT $3`,
    [user_id, CURRENT_ORDER_STATUSES, limit],
  );

  return result.rows;
};

export const getUserOrderByIdService = async ({ user_id, order_id }) => {
  const result = await sql.query(
    `SELECT o.id, o.service_id, o.status, o.pickup_otp, o.delivery_otp, o.amount_paid, o.remaining_amount, o.discount_price ,o.payment_status, o.clothes_count, o.estimated_weight_min, o.estimated_weight_max, o.actual_weight, o.estimated_total, o.final_total, o.is_stained, o.vendor_request_amount, o.vendor_request_markup, o.vendor_revenue, o.vendor_amount_per_kg, o.base_price_per_kg, o.extra_price_per_kg,
            o.is_damaged, o.damage_count, o.damage_images, o.stain_images,
            o.pickup_special_instruction, o.delivery_special_instruction,
            o.applied_coupon_id,
            o.booked_at, o.out_for_pickup_at, o.pickup_started_at, o.pickup_completed_at,
            o.vendor_received_at, o.order_finalized_at, o.ready_for_delivery_at,
            o.out_for_delivery_at, o.delivery_completed_at, o.cancelled_at, o.payment_completed_at,
            o.created_at, o.updated_at, o.otp_generated_at,
            s.name AS service_name, s.image AS service_image,
            pickup_slot.start_time AS pickup_start, pickup_slot.end_time AS pickup_end,
            TO_CHAR(o.pickup_date, 'YYYY-MM-DD') AS pickup_date,
            delivery_slot.start_time AS delivery_start, delivery_slot.end_time AS delivery_end,
            TO_CHAR(o.delivery_date, 'YYYY-MM-DD') AS delivery_date,
            r.id AS rider_id,
            r.full_name AS rider_name,
            r.mobile_number AS rider_number,
            c.id AS coupon_id,
            COALESCE(rc.code, c.coupon_code) AS coupon_code,
            c.discount_type,
            c.discount_value,
            c.minimum_amount_value,
            c.maximum_amount_value
     FROM orders o
     JOIN services s ON o.service_id=s.id
     LEFT JOIN time_slots pickup_slot ON o.pickup_slot_id=pickup_slot.id
     LEFT JOIN time_slots delivery_slot ON o.delivery_slot_id=delivery_slot.id
     LEFT JOIN riders r ON r.id = o.assigned_rider_id
     LEFT JOIN coupons c ON c.id = o.applied_coupon_id
     LEFT JOIN referral_codes rc ON rc.id = o.applied_referral_code_id
     WHERE o.id = $1 AND o.user_id = $2`,
    [order_id, user_id],
  );

  if (result.rows.length === 0) {
    throw { status: 404, message: "Order not found" };
  }

  return result.rows[0];
};

export const reschedulePickupService = async ({
  order_id,
  user_id,
  pickup_date,
  pickup_slot_id,
}) => {
  if (!pickup_date || !pickup_slot_id)
    throw { status: 400, message: "Pickup date and slot are required" };

  const client = await sql.connect();
  try {
    await client.query("BEGIN");

    const orderCheck = await client.query(
      `SELECT o.pickup_date, ts.start_time FROM orders o
       JOIN time_slots ts ON o.pickup_slot_id=ts.id
       JOIN payments p ON p.order_id=o.id
       WHERE o.id=$1 AND o.user_id=$2 AND o.status='booked'
         AND p.payment_type='advance' AND p.status='success' FOR UPDATE`,
      [order_id, user_id],
    );
    if (orderCheck.rows.length === 0)
      throw {
        status: 400,
        message:
          "Order cannot be rescheduled. Either status invalid or advance payment not completed.",
      };

    const order = orderCheck.rows[0];
    const pickupDateTime = new Date(
      `${order.pickup_date.toISOString().split("T")[0]}T${order.start_time}`,
    );
    const diffInHours = (pickupDateTime - new Date()) / (1000 * 60 * 60);
    if (diffInHours < 12)
      throw {
        status: 400,
        message:
          "Pickup can only be rescheduled at least 12 hours before pickup time",
      };

    const slotCheck = await client.query(
      `SELECT id FROM time_slots WHERE id=$1 AND is_active=TRUE`,
      [pickup_slot_id],
    );
    if (slotCheck.rows.length === 0)
      throw { status: 400, message: "Invalid or inactive pickup slot" };

    await assertPickupDateBookable(pickup_date, pickup_slot_id, client);
    await assertPickupSlotAvailable(pickup_date, pickup_slot_id, order_id);

    await client.query(
      `UPDATE orders SET pickup_date=$1, pickup_slot_id=$2, updated_at=NOW() WHERE id=$3`,
      [pickup_date, pickup_slot_id, order_id],
    );

    await client.query("COMMIT");

    await createNotificationsBatch([{
      identity_id: user_id,
      role: 'user',
      title: 'Pickup Rescheduled',
      message: `Your pickup for order ${formatOrderDisplayId(order_id)} has been rescheduled to ${pickup_date}. We will send a rider at your selected slot.`,
      reference_type: 'order',
      reference_id: order_id,
    }]);
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
};

export const rescheduleDeliveryService = async ({
  order_id,
  user_id,
  delivery_date,
  delivery_slot_id,
}) => {
  if (!delivery_date || !delivery_slot_id)
    throw {
      status: 400,
      message: "delivery_date and delivery_slot_id are required",
    };

  const client = await sql.connect();
  try {
    await client.query("BEGIN");

    const orderCheck = await client.query(
      `SELECT o.pickup_date, ps.start_time AS pickup_start_time, o.delivery_date,
              ds.start_time AS current_delivery_start_time, st.delivery_hours
       FROM orders o
       JOIN time_slots ps ON o.pickup_slot_id=ps.id
       JOIN time_slots ds ON o.delivery_slot_id=ds.id
       JOIN service_types st ON o.service_type_id=st.id
       JOIN payments p ON p.order_id=o.id
       WHERE o.id=$1 AND o.user_id=$2 AND o.status='booked'
         AND p.payment_type='advance' AND p.status='success' FOR UPDATE`,
      [order_id, user_id],
    );
    if (orderCheck.rows.length === 0)
      throw {
        status: 400,
        message:
          "Order cannot be rescheduled. Invalid status or advance payment not completed.",
      };

    const {
      pickup_date,
      pickup_start_time,
      delivery_date: old_delivery_date,
      current_delivery_start_time,
      delivery_hours,
    } = orderCheck.rows[0];

    const pickupDateStr =
      typeof pickup_date === "string"
        ? pickup_date
        : pickup_date.toISOString().split("T")[0];
    const pickupDateTime = new Date(`${pickupDateStr}T${pickup_start_time}`);

    const slotCheck = await client.query(
      `SELECT start_time FROM time_slots WHERE id=$1 AND is_active=TRUE`,
      [delivery_slot_id],
    );
    if (slotCheck.rows.length === 0)
      throw { status: 400, message: "Invalid or inactive delivery slot" };

    const newDeliveryDateTime = new Date(
      `${delivery_date}T${slotCheck.rows[0].start_time}`,
    );

    if (newDeliveryDateTime <= pickupDateTime)
      throw { status: 400, message: "Delivery must be after pickup time" };

    const minDeliveryTime =
      pickupDateTime.getTime() + Number(delivery_hours) * 60 * 60 * 1000;
    if (newDeliveryDateTime.getTime() < minDeliveryTime)
      throw {
        status: 400,
        message: `Delivery must be at least ${delivery_hours} hours after pickup`,
      };

    const oldDeliveryDateStr =
      typeof old_delivery_date === "string"
        ? old_delivery_date
        : old_delivery_date.toISOString().split("T")[0];
    const oldDeliveryDateTime = new Date(
      `${oldDeliveryDateStr}T${current_delivery_start_time}`,
    );
    const diffInHours =
      (oldDeliveryDateTime.getTime() - new Date().getTime()) / (1000 * 60 * 60);
    if (diffInHours < 12)
      throw {
        status: 400,
        message:
          "Delivery can only be rescheduled at least 12 hours before delivery time",
      };

    await client.query(
      `UPDATE orders SET delivery_date=$1, delivery_slot_id=$2, updated_at=NOW() WHERE id=$3`,
      [delivery_date, delivery_slot_id, order_id],
    );

    await client.query("COMMIT");

    await createNotificationsBatch([{
      identity_id: user_id,
      role: 'user',
      title: 'Delivery Rescheduled',
      message: `Your delivery for order ${formatOrderDisplayId(order_id)} has been rescheduled to ${delivery_date}.`,
      reference_type: 'order',
      reference_id: order_id,
    }]);
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
};

export const cancelServiceService = async ({
  order_id,
  user_id,
  reason_type,
  reason_description,
}) => {
  const allowedReasons = [
    "pickup_schedule_issue",
    "modify_order",
    "service_charge_incorrect",
    "changed_mind",
    "other",
  ];
  if (!allowedReasons.includes(reason_type))
    throw { status: 400, message: "Invalid cancellation reason" };
  if (reason_type === "other" && !reason_description)
    throw { status: 400, message: "Please provide description" };

  const client = await sql.connect();
  try {
    await client.query("BEGIN");

    const orderCheck = await client.query(
      `SELECT o.order_code,
              (o.pickup_date + ts.start_time) AS pickup_datetime
       FROM orders o JOIN time_slots ts ON o.pickup_slot_id=ts.id
       WHERE o.id=$1 AND o.user_id=$2 AND o.status='booked' FOR UPDATE`,
      [order_id, user_id],
    );
    if (orderCheck.rows.length === 0)
      throw { status: 400, message: "Order cannot be cancelled" };

    const diffInHours =
      (new Date(orderCheck.rows[0].pickup_datetime) - new Date()) /
      (1000 * 60 * 60);
    if (diffInHours < 12)
      throw {
        status: 400,
        message: "Order can only be cancelled 12 hours before pickup",
      };

    await client.query(
      `UPDATE orders SET status='cancelled', cancelled_at=NOW(), updated_at=NOW() WHERE id=$1`,
      [order_id],
    );
    await client.query(
      `INSERT INTO order_cancellations (order_id, user_id, reason_type, reason_description) VALUES ($1,$2,$3,$4)`,
      [order_id, user_id, reason_type, reason_description || null],
    );

    const couponResult = await client.query(
      `SELECT id FROM coupons WHERE coupon_code='CANCEL500' AND is_active=true`,
    );
    if (couponResult.rows.length > 0) {
      const coupon_id = couponResult.rows[0].id;
      const existingCoupon = await client.query(
        `SELECT id FROM coupon_usages WHERE coupon_id=$1 AND user_id=$2 AND is_used=FALSE AND expiry_date >= CURRENT_TIMESTAMP`,
        [coupon_id, user_id],
      );
      if (existingCoupon.rows.length === 0) {
        await client.query(
          `INSERT INTO coupon_usages (coupon_id, user_id, is_used, expiry_date) VALUES ($1,$2,FALSE,NOW() + INTERVAL '30 days')`,
          [coupon_id, user_id],
        );
      }
    }

    await client.query("COMMIT");

    const timestamps = await fetchOrderTimestamps(sql, order_id);

    await createNotificationsBatch([{
      identity_id: user_id,
      role: 'user',
      title: 'Order Cancelled',
      message: `Your order ${formatOrderDisplayId(order_id)} has been cancelled.`,
      reference_type: 'order',
      reference_id: order_id,
    }]);

    const cancelledOrder = orderCheck.rows[0];
    sendUserEmailSafe(user_id, sendOrderCancelledEmail, {
      orderId: order_id,
      orderCode: cancelledOrder?.order_code,
    });

    return {
      order_id: parseInt(order_id, 10),
      status: 'cancelled',
      timestamps,
      cancelled_at: timestamps.cancelled_at,
    };
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
};

export const reportOrderIssueService = async ({
  user_id,
  order_id,
  issue_type,
  issue_reason,
  description,
}) => {
  if (!order_id || !issue_type || !issue_reason)
    throw {
      status: 400,
      message: "order_id, issue_type and issue_reason are required",
    };

  const { rows: orderRows } = await sql.query(
    `SELECT id FROM orders WHERE id=$1 AND user_id=$2 AND payment_status='partially_paid'`,
    [order_id, user_id],
  );
  if (orderRows.length === 0)
    throw { status: 404, message: "Order not found or does not belong to you" };

  const { rows: existingReport } = await sql.query(
    `SELECT id FROM order_reports WHERE order_id=$1 AND user_id=$2 AND status='open'`,
    [order_id, user_id],
  );
  if (existingReport.length > 0)
    throw { status: 400, message: "You have already reported this order" };

  const { rows } = await sql.query(
    `INSERT INTO order_reports (order_id, user_id, issue_type, issue_reason, description)
     VALUES ($1,$2,$3,$4,$5) RETURNING *`,
    [order_id, user_id, issue_type, issue_reason, description || null],
  );

  return rows[0];
};

const MAX_REVIEW_TEXT_LENGTH = 1000;

const parseReviewOrderId = (raw) => {
  const id = Number(raw);
  if (!Number.isInteger(id) || id <= 0) {
    throw { status: 400, message: "Invalid order id" };
  }
  return id;
};

const parseReviewRating = (rating) => {
  const parsed = Number(rating);
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > 5) {
    throw { status: 400, message: "rating must be a whole number between 1 and 5" };
  }
  return parsed;
};

const parseReviewText = (reviewText) => {
  const text = reviewText == null ? null : String(reviewText).trim() || null;
  if (text && text.length > MAX_REVIEW_TEXT_LENGTH) {
    throw {
      status: 400,
      message: `review_text must be at most ${MAX_REVIEW_TEXT_LENGTH} characters`,
    };
  }
  return text;
};

const mapOrderReview = (row) => ({
  id: row.id,
  order_id: row.order_id,
  rating: Number(row.rating),
  review_text: row.review_text,
  vendor_id: row.vendor_id,
  rider_id: row.rider_id,
  created_at: formatDateTime(row.created_at),
  updated_at: formatDateTime(row.updated_at),
});

export const submitOrderReviewService = async ({
  user_id,
  order_id,
  rating,
  review_text,
}) => {
  const orderId = parseReviewOrderId(order_id);
  const parsedRating = parseReviewRating(rating);
  const text = parseReviewText(review_text);

  const { rows: orderRows } = await sql.query(
    `SELECT id, status, vendor_id, assigned_rider_id
     FROM orders
     WHERE id = $1 AND user_id = $2`,
    [orderId, user_id],
  );
  if (orderRows.length === 0) throw { status: 404, message: "Order not found" };

  const order = orderRows[0];
  if (order.status !== "delivered") {
    throw { status: 400, message: "You can review an order only after it is delivered" };
  }

  const { rows } = await sql.query(
    `INSERT INTO order_reviews (order_id, user_id, vendor_id, rider_id, rating, review_text)
     VALUES ($1, $2, $3, $4, $5, $6)
     ON CONFLICT (order_id) DO NOTHING
     RETURNING *`,
    [order.id, user_id, order.vendor_id, order.assigned_rider_id, parsedRating, text],
  );
  if (rows.length === 0) {
    throw { status: 409, message: "You have already reviewed this order" };
  }

  return mapOrderReview(rows[0]);
};

export const updateOrderReviewService = async ({
  user_id,
  order_id,
  rating,
  review_text,
}) => {
  const orderId = parseReviewOrderId(order_id);

  const hasRating = rating !== undefined;
  const hasText = review_text !== undefined;
  if (!hasRating && !hasText) {
    throw { status: 400, message: "Provide rating and/or review_text to update" };
  }

  const sets = [];
  const params = [orderId, user_id];

  if (hasRating) {
    params.push(parseReviewRating(rating));
    sets.push(`rating = $${params.length}`);
  }
  if (hasText) {
    params.push(parseReviewText(review_text));
    sets.push(`review_text = $${params.length}`);
  }

  const { rows } = await sql.query(
    `UPDATE order_reviews
     SET ${sets.join(", ")}, updated_at = NOW()
     WHERE order_id = $1 AND user_id = $2
     RETURNING *`,
    params,
  );
  if (rows.length === 0) {
    throw { status: 404, message: "Review not found for this order" };
  }

  return mapOrderReview(rows[0]);
};

export const getOrderReviewService = async ({ user_id, order_id }) => {
  const orderId = parseReviewOrderId(order_id);

  const { rows } = await sql.query(
    `SELECT
       o.id AS order_id,
       o.order_code,
       o.status,
       o.delivery_completed_at,
       v.laundry_shop_name AS vendor_name,
       r.full_name AS rider_name,
       orv.id AS review_id,
       orv.rating,
       orv.review_text,
       orv.vendor_id AS review_vendor_id,
       orv.rider_id AS review_rider_id,
       orv.created_at AS review_created_at,
       orv.updated_at AS review_updated_at
     FROM orders o
     LEFT JOIN vendors v ON v.id = o.vendor_id
     LEFT JOIN riders r ON r.id = o.assigned_rider_id
     LEFT JOIN order_reviews orv ON orv.order_id = o.id
     WHERE o.id = $1 AND o.user_id = $2`,
    [orderId, user_id],
  );
  if (rows.length === 0) throw { status: 404, message: "Order not found" };

  const row = rows[0];
  const review = row.review_id
    ? mapOrderReview({
        id: row.review_id,
        order_id: row.order_id,
        rating: row.rating,
        review_text: row.review_text,
        vendor_id: row.review_vendor_id,
        rider_id: row.review_rider_id,
        created_at: row.review_created_at,
        updated_at: row.review_updated_at,
      })
    : null;

  return {
    order: {
      order_id: row.order_id,
      order_code: row.order_code,
      status: row.status,
      delivered_at: formatDateTime(row.delivery_completed_at),
      vendor_name: row.vendor_name,
      rider_name: row.rider_name,
    },
    is_reviewed: Boolean(review),
    can_review: row.status === "delivered" && !review,
    review,
  };
};

const parseOrderId = (raw) => {
  const value = String(raw || "").trim();
  if (!value) return null;

  const upper = value.toUpperCase();
  const ordMatch = upper.match(/^ORD-?0*(\d+)$/);
  if (ordMatch) {
    const id = Number(ordMatch[1]);
    return Number.isInteger(id) && id > 0 ? id : null;
  }

  if (/^\d+$/.test(value)) {
    const id = Number(value);
    return Number.isInteger(id) && id > 0 ? id : null;
  }

  return null;
};

export const verifyOrderByCodeService = async ({ user_id, order_id }) => {
  const id = parseOrderId(order_id);
  if (!id) {
    throw {
      status: 400,
      message: "order_id is required (e.g. ORD-001 or 1)",
    };
  }

  const { rows } = await sql.query(
    `SELECT o.id,
            o.user_id,
            o.status,
            o.payment_status,
            TO_CHAR(o.pickup_date, 'YYYY-MM-DD') AS pickup_date,
            TO_CHAR(o.delivery_date, 'YYYY-MM-DD') AS delivery_date
     FROM orders o
     WHERE o.id = $1
     LIMIT 1`,
    [id],
  );

  if (rows.length === 0) {
    return {
      belongs_to_user: false,
      order_exists: false,
    };
  }

  const order = rows[0];
  if (Number(order.user_id) !== Number(user_id)) {
    return {
      belongs_to_user: false,
      order_exists: true,
    };
  }

  return {
    belongs_to_user: true,
    order_exists: true,
    order_id: Number(order.id),
    display_order_id: `ORD-${String(order.id).padStart(3, "0")}`,
    status: order.status,
    payment_status: order.payment_status,
    pickup_date: order.pickup_date,
    delivery_date: order.delivery_date,
  };
};
