import {
  loginOrVerifyService,
  verifyOtpService,
  chooseShiftService,
  goActiveService,
  acceptTermsService,
  updateProfileService,
  getProfileService,
  getRosterService,
  getTodayShiftsService,
} from "../../services/rider/rider.service.js";
import { closeOpenSession } from "../../services/rider/riderAttendance.service.js";
import * as riderPushService from "../../services/rider/riderPush.service.js";

export const loginOrVerify = async (req, res, next) => {
  try {
    const data = await loginOrVerifyService(req.body.mobile_number);
    res.json({ success: true, message: "OTP sent successfully", data });
  } catch (error) {
    if (error.status)
      return res
        .status(error.status)
        .json({ success: false, message: error.message });
    next(error);
  }
};

export const verifyOtp = async (req, res, next) => {
  try {
    const { mobile_number, otp } = req.body;
    if (!mobile_number || !otp) {
      return res.status(400).json({
        success: false,
        message: "Mobile number and OTP are required",
      });
    }
    const data = await verifyOtpService(mobile_number, otp);
    res
      .status(200)
      .json({ success: true, message: "OTP verified successfully", ...data });
  } catch (error) {
    if (error.status)
      return res
        .status(error.status)
        .json({ success: false, message: error.message });
    next(error);
  }
};

export const chooseShift = async (req, res, next) => {
  try {
    const { shift_id } = req.body;
    if (!shift_id)
      return res
        .status(400)
        .json({ success: false, message: "Shift is required" });
    const shiftName = await chooseShiftService(req.user.rider_id, shift_id);
    res.status(200).json({
      success: true,
      message: `Shift confirmed! You have selected ${shiftName}`,
    });
  } catch (error) {
    if (error.status)
      return res
        .status(error.status)
        .json({ success: false, message: error.message });
    next(error);
  }
};

export const goActive = async (req, res, next) => {
  try {
    const isOnline = await goActiveService(req.user.rider_id);
    res.status(200).json({
      success: true,
      message: isOnline ? "Rider is now online" : "Rider is now offline",
    });
  } catch (error) {
    if (error.status)
      return res
        .status(error.status)
        .json({ success: false, message: error.message });
    next(error);
  }
};

export const acceptTerms = async (req, res, next) => {
  try {
    const is_terms_and_condition_verified = await acceptTermsService(
      req.user.rider_id,
    );
    res.status(200).json({
      success: true,
      message: "Terms and Conditions accepted successfully",
      is_terms_and_condition_verified,
    });
  } catch (error) {
    if (error.status)
      return res
        .status(error.status)
        .json({ success: false, message: error.message });
    next(error);
  }
};

export const updateProfile = async (req, res, next) => {
  try {
    if (!req.user.rider_id)
      return res.status(401).json({ success: false, message: "Unauthorized" });
    await updateProfileService(req.user.rider_id, req.body, req.file);
    res
      .status(200)
      .json({ success: true, message: "Profile updated successfully" });
  } catch (error) {
    if (error.status)
      return res
        .status(error.status)
        .json({ success: false, message: error.message });
    next(error);
  }
};

export const getProfile = async (req, res, next) => {
  try {
    if (!req.user.rider_id)
      return res.status(401).json({ success: false, message: "Unauthorized" });
    const data = await getProfileService(req.user.rider_id, req);
    res
      .status(200)
      .json({ success: true, message: "Profile fetched successfully", data });
  } catch (error) {
    if (error.status)
      return res
        .status(error.status)
        .json({ success: false, message: error.message });
    next(error);
  }
};

export const getTodayShifts = async (req, res, next) => {
  try {
    if (!req.user.rider_id)
      return res.status(401).json({ success: false, message: "Unauthorized" });
    const data = await getTodayShiftsService(req.user.rider_id);
    res.status(200).json({
      success: true,
      message: "Today's shifts retrieved successfully",
      data,
    });
  } catch (error) {
    if (error.status)
      return res
        .status(error.status)
        .json({ success: false, message: error.message });
    next(error);
  }
};

/** Logout also checks the rider out; the app discards its token afterwards. */
export const logout = async (req, res, next) => {
  try {
    const session = await closeOpenSession(req.user.rider_id);
    res.status(200).json({
      success: true,
      message: session
        ? "Checked out and logged out successfully"
        : "Logged out successfully",
      data: {
        checked_out: Boolean(session),
        session,
      },
    });
  } catch (error) {
    if (error.status)
      return res
        .status(error.status)
        .json({ success: false, message: error.message });
    next(error);
  }
};

export const registerFcmToken = async (req, res, next) => {
  try {
    const { statusCode, body } = await riderPushService.registerFcmToken({
      riderId: req.user.rider_id,
      fcmToken: req.body.fcm_token,
      platform: req.body.platform,
    });
    return res.status(statusCode).json(body);
  } catch (error) {
    if (error.status) {
      return res
        .status(error.status)
        .json({ success: false, message: error.message });
    }
    next(error);
  }
};

export const unregisterFcmToken = async (req, res, next) => {
  try {
    const { statusCode, body } = await riderPushService.unregisterFcmToken({
      riderId: req.user.rider_id,
      fcmToken: req.body.fcm_token,
    });
    return res.status(statusCode).json(body);
  } catch (error) {
    if (error.status) {
      return res
        .status(error.status)
        .json({ success: false, message: error.message });
    }
    next(error);
  }
};

export const getRoster = async (req, res, next) => {
  try {
    if (!req.user.rider_id)
      return res.status(401).json({ success: false, message: "Unauthorized" });
    const data = await getRosterService(req.user.rider_id);
    res.status(200).json({
      success: true,
      message: "Roster retrieved successfully",
      data,
    });
  } catch (error) {
    if (error.status)
      return res
        .status(error.status)
        .json({ success: false, message: error.message });
    next(error);
  }
};

