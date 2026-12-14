import sql from "../../src/config/db.js";
import {
  sendPushSafe,
  sendPushToRiderSafe,
} from "../services/common/push.service.js";
import { formatDate } from "../services/users/payment/razorpay.util.js";

/**
 * Insert notifications in batch.
 * Each notification must have:
 *   identity_id  — the id of the recipient (user.id, vendor.id, rider.id)
 *   role         — 'user' | 'vendor' | 'rider'
 *   title        — string
 *   message      — string
 *   reference_type (optional) — 'order' | 'rider' | etc.
 *   reference_id   (optional) — related record id
 *   data           (optional) — extra FCM data payload
 */
export const createNotificationsBatch = async (notifications) => {
  try {
    for (const n of notifications) {
      await sql.query(
        `INSERT INTO notifications
         (identity_id, role, title, message, reference_type, reference_id)
         VALUES ($1, $2, $3, $4, $5, $6)`,
        [
          n.identity_id,
          n.role,
          n.title,
          n.message,
          n.reference_type || null,
          n.reference_id || null,
        ]
      );

      if (n.role === "user") {
        // Await so finalize/payment flows finish the FCM attempt before returning
        await sendPushSafe(n.identity_id, {
          title: n.title,
          body: n.message,
          reference_type: n.reference_type,
          reference_id: n.reference_id,
          data: n.data,
        });
      } else if (n.role === "rider") {
        await sendPushToRiderSafe(n.identity_id, {
          title: n.title,
          body: n.message,
          reference_type: n.reference_type,
          reference_id: n.reference_id,
          data: n.data,
        });
      }
    }
  } catch (error) {
    console.error("Notification batch error:", error);
  }
};

const todayIstYmd = () =>
  new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });

/**
 * Notify assigned rider only when pickup_date is today (IST).
 * No-op for tomorrow/future pickups or missing rider.
 */
export const notifySameDayAssignedRider = async ({
  orderId,
  riderId,
  pickupDate,
}) => {
  if (!orderId || !riderId || pickupDate == null) return;

  const pickupYmd = formatDate(pickupDate);
  if (pickupYmd !== todayIstYmd()) return;

  await createNotificationsBatch([
    {
      identity_id: Number(riderId),
      role: "rider",
      title: "New same-day pickup",
      message: `Order #${orderId} has been assigned to you for pickup today.`,
      reference_type: "order",
      reference_id: Number(orderId),
      data: {
        type: "same_day_pickup",
        order_id: String(orderId),
      },
    },
  ]);
};
