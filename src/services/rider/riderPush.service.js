import sql from "../../config/db.js";
import {
  registerDeviceToken,
  removeDeviceToken,
} from "../common/push.service.js";

const ALLOWED_PLATFORMS = new Set(["android", "ios", "web"]);

export const registerFcmToken = async ({ riderId, fcmToken, platform }) => {
  if (!riderId) {
    throw { status: 401, message: "Unauthorized" };
  }
  if (!fcmToken || typeof fcmToken !== "string" || !fcmToken.trim()) {
    throw { status: 400, message: "fcm_token is required" };
  }

  const token = fcmToken.trim();
  const normalizedPlatform = ALLOWED_PLATFORMS.has(platform) ? platform : null;

  const { rowCount } = await sql.query(
    `UPDATE riders
     SET fcm_token = $1,
         fcm_platform = $2,
         fcm_updated_at = NOW(),
         updated_at = NOW()
     WHERE id = $3`,
    [token, normalizedPlatform, riderId],
  );

  if (!rowCount) {
    throw { status: 404, message: "Rider not found" };
  }

  await registerDeviceToken({
    identityId: riderId,
    fcmToken: token,
    platform: normalizedPlatform,
    role: "rider",
  });

  return {
    statusCode: 200,
    body: {
      success: true,
      message: "FCM token registered successfully",
    },
  };
};

export const unregisterFcmToken = async ({ riderId, fcmToken }) => {
  if (!riderId) {
    throw { status: 401, message: "Unauthorized" };
  }
  if (!fcmToken || typeof fcmToken !== "string" || !fcmToken.trim()) {
    throw { status: 400, message: "fcm_token is required" };
  }

  const token = fcmToken.trim();

  await sql.query(
    `UPDATE riders
     SET fcm_token = NULL,
         fcm_platform = NULL,
         fcm_updated_at = NOW(),
         updated_at = NOW()
     WHERE id = $1 AND fcm_token = $2`,
    [riderId, token],
  );

  await removeDeviceToken(riderId, token, "rider");

  return {
    statusCode: 200,
    body: {
      success: true,
      message: "FCM token removed successfully",
    },
  };
};
