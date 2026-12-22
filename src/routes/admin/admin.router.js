import express from 'express';
import * as adminController from '../../controller/admin/admin.controller.js';
import * as bannerController from '../../controller/admin/banner.controller.js';
import * as adminvendorController from '../../controller/admin/adminVendor.controller.js';
import * as adminDashboardController from '../../controller/admin/adminDashboard.controller.js';
import * as adminOrderController from '../../controller/admin/adminOrder.controller.js';
import * as adminMerchantController from '../../controller/admin/adminMerchant.controller.js';
import * as adminRiderController from '../../controller/admin/adminRider.controller.js';
import * as adminRiderAttendanceController from '../../controller/admin/adminRiderAttendance.controller.js';
import * as adminRiderIncentiveController from '../../controller/admin/adminRiderIncentive.controller.js';
import * as adminPaymentController from '../../controller/admin/adminPayment.controller.js';
import * as adminInvoiceController from '../../controller/admin/adminInvoice.controller.js';
import * as adminVendorPayoutController from '../../controller/admin/adminVendorPayout.controller.js';
import * as adminIssueController from '../../controller/admin/adminIssue.controller.js';
import * as adminHelpSupportController from '../../controller/admin/adminHelpSupport.controller.js';
import * as adminPartnerLeadController from '../../controller/admin/adminPartnerLead.controller.js';
import * as adminReferralController from '../../controller/admin/adminReferral.controller.js';
import * as adminMarketingController from '../../controller/admin/adminMarketing.controller.js';
import * as adminCustomerController from '../../controller/admin/adminCustomer.controller.js';
import * as adminUserController from '../../controller/admin/adminUser.controller.js';
import * as adminCityController from '../../controller/admin/adminCity.controller.js';
import * as adminServiceController from '../../controller/admin/adminService.controller.js';
import * as adminServiceTypeController from '../../controller/admin/adminServiceType.controller.js';
import * as adminShiftController from '../../controller/admin/adminShift.controller.js';
import * as adminTimeSlotController from '../../controller/admin/adminTimeSlot.controller.js';
import * as adminKnowAboutUsController from '../../controller/admin/adminKnowAboutUs.controller.js';
import * as adminHowWeWorkController from '../../controller/admin/adminHowWeWork.controller.js';
import * as adminFaqController from '../../controller/admin/adminFaq.controller.js';
import * as adminClothesWeightTierController from '../../controller/admin/adminClothesWeightTier.controller.js';
import * as adminBucketController from '../../controller/admin/adminBucket.controller.js';
import * as adminTermsAndConditionsController from '../../controller/admin/adminTermsAndConditions.controller.js';
import * as adminPrivacyPolicyController from '../../controller/admin/adminPrivacyPolicy.controller.js';
import * as configController from '../../controller/common/config.controller.js';
import * as appVersionController from '../../controller/common/appVersion.controller.js';
import { createUploader } from "../../middleware/upload.js";
import { authenticate } from '../../middleware/auth.middleware.js';
import { isAdmin } from '../../middleware/checkRole.middleware.js';
const bannerUpload = createUploader("banners", 2 * 1024 * 1024);
const vendorUpload = createUploader("vendors", 2 * 1024 * 1024);
const cityUpload = createUploader("cities", 2 * 1024 * 1024);
const serviceUpload = createUploader("services", 2 * 1024 * 1024);
const knowAboutUsUpload = createUploader("know-about-us", 2 * 1024 * 1024);
const howWeWorkUpload = createUploader("how-we-work", 10 * 1024 * 1024);
const bucketUpload = createUploader("buckets", 2 * 1024 * 1024);
const riderIncentiveUpload = createUploader("rider-incentives", 5 * 1024 * 1024);
const router = express.Router();
router.post('/login', adminController.loginAdmin);

// Every admin route below requires an admin-panel login (admin, super_admin, manager, accountant).
router.use(authenticate, isAdmin);

router.get('/profile', authenticate, isAdmin, adminController.getProfile);
router.post('/changePassword', authenticate, isAdmin, adminController.changePassword);
router.get('/users', authenticate, isAdmin, adminUserController.listAdminUsers);
router.post('/users', authenticate, isAdmin, adminUserController.createAdminUser);
router.put('/users/:id', authenticate, isAdmin, adminUserController.updateAdminUser);
router.delete('/users/:id', authenticate, isAdmin, adminUserController.deleteAdminUser);
router.get('/dashboard', authenticate, isAdmin, adminDashboardController.getAdminDashboard);
router.get('/payments', authenticate, adminPaymentController.getAdminPayments);
router.get('/invoices', authenticate, isAdmin, adminInvoiceController.listAdminInvoices);
router.get(
  '/invoices/:orderId/download',
  authenticate,
  isAdmin,
  adminInvoiceController.downloadAdminInvoice,
);
router.post(
  '/invoices/bulk-download',
  authenticate,
  isAdmin,
  adminInvoiceController.bulkDownloadAdminInvoices,
);
router.get('/vendor-payout/master', authenticate, isAdmin, adminVendorPayoutController.getVendorPayoutMaster);
router.get(
  '/vendor-payout/master/:vendorId/orders',
  authenticate,
  isAdmin,
  adminVendorPayoutController.getVendorPayoutMasterOrders,
);
router.get('/vendor-payout/pending', authenticate, isAdmin, adminVendorPayoutController.getVendorPayoutPending);
router.get('/vendor-payout/paid', authenticate, isAdmin, adminVendorPayoutController.getVendorPayoutPaid);
router.post(
  '/vendor-payout/:batchId/pay',
  authenticate,
  isAdmin,
  adminVendorPayoutController.payVendorPayoutBatch,
);
router.get('/issues', authenticate, adminIssueController.getAdminIssues);
router.get('/help-support', authenticate, adminHelpSupportController.getAdminHelpSupport);
router.put('/help-support/:id', authenticate, adminHelpSupportController.updateAdminHelpSupport);
router.get('/partner-leads', authenticate, isAdmin, adminPartnerLeadController.getAdminPartnerLeads);
router.get('/marketing', authenticate, adminMarketingController.getAdminMarketing);
router.get('/customers/:id', authenticate, isAdmin, adminCustomerController.getAdminCustomerDetails);
router.get('/customers/:id/orders', authenticate, isAdmin, adminCustomerController.getAdminCustomerOrders);
router.post('/addCity', authenticate, cityUpload.single('image'), adminCityController.addCity);
router.post('/updateCity/:id', authenticate, cityUpload.single('image'), adminCityController.updateCityById);
const serviceUploadFields = serviceUpload.fields([
  { name: 'image', maxCount: 1 },
  { name: 'secondary_image', maxCount: 1 },
]);
router.post('/addService', authenticate, serviceUploadFields, adminServiceController.addService);
router.put('/updateService/:id', authenticate, serviceUploadFields, adminServiceController.updateServiceById);
router.post('/addServiceZonePrice', authenticate, adminServiceController.addServiceZonePrices);
router.get('/services/:id/zone-prices', authenticate, adminServiceController.getServiceZonePricesById);
router.post('/services/:id/zone-prices', authenticate, adminServiceController.addServiceZonePrices);
router.put('/services/:id/zone-prices', authenticate, adminServiceController.updateServiceZonePricesById);
router.get('/service-types', authenticate, adminServiceTypeController.getServiceTypesList);
router.post('/addServiceType', authenticate, adminServiceTypeController.addServiceType);
router.put('/updateServiceType/:id', authenticate, adminServiceTypeController.updateServiceTypeById);
router.post('/addShift', authenticate, adminShiftController.addShift);
router.put('/updateShift/:id', authenticate, adminShiftController.updateShiftById);
router.get('/getTimeSlot', authenticate, adminTimeSlotController.getTimeSlot);
router.post('/addTimeSlot', authenticate, adminTimeSlotController.addTimeSlot);
router.put('/updateTimeSlot/:id', authenticate, adminTimeSlotController.updateTimeSlotById);
router.get('/orders', authenticate, adminOrderController.getAdminOrders);
router.get('/orders/:id', authenticate, adminOrderController.getAdminOrderDetails);
router.post('/orders/:id/cancel', authenticate, adminOrderController.cancelAdminOrder);
router.get('/order/:id/operations', authenticate, adminOrderController.getAdminOrderOperations);
router.post('/merchants', authenticate, adminMerchantController.createAdminMerchant);
router.get('/merchants', authenticate, adminMerchantController.getAdminMerchants);
router.get('/merchants/overview', authenticate, adminMerchantController.getAdminMerchantsOverview);
router.get('/merchants/:id/orders', authenticate, adminMerchantController.getAdminMerchantOrders);
router.put('/merchants/:id', authenticate, adminMerchantController.updateAdminMerchant);
router.get('/merchants/:id', authenticate, adminMerchantController.getAdminMerchantDetails);
router.get('/rider-attendance', adminRiderAttendanceController.getAttendanceByDate);
router.get('/rider-attendance/riders/:id', adminRiderAttendanceController.getAttendanceHistory);
// Rider monthly incentives (zone-wise rates)
router.get('/rider-incentives/zone-rates', adminRiderIncentiveController.getZoneRates);
router.put('/rider-incentives/zone-rates', adminRiderIncentiveController.updateZoneRates);
router.get('/rider-incentives', adminRiderIncentiveController.listRiderIncentives);
router.get('/rider-incentives/riders/:riderId', adminRiderIncentiveController.getRiderIncentiveDetail);
router.post(
  '/rider-incentives/riders/:riderId/pay',
  riderIncentiveUpload.single('payment_proof'),
  adminRiderIncentiveController.payRiderIncentive,
);
router.get('/riders', authenticate, adminRiderController.getAdminRiders);
router.post('/riders', authenticate, adminRiderController.createAdminRider);
router.get('/riders/overview', authenticate, adminRiderController.getAdminRidersOverview);
router.get('/riders/:id/orders', authenticate, adminRiderController.getAdminRiderOrders);
router.get('/riders/:id/order-history', authenticate, adminRiderController.getAdminRiderOrderHistory);
router.get('/riders/:id', authenticate, adminRiderController.getAdminRiderDetails);
router.put('/riders/:id', authenticate, adminRiderController.updateAdminRider);
router.post('/createCoupon',  authenticate,  adminController.createCoupon);
router.put('/updateCoupon/:id', authenticate,  adminController.updateCoupon);
// router.delete('/deleteCoupon/:id', adminController.deleteCoupon);
router.get('/getCoupon', authenticate,  adminController.getCoupons);
router.get('/getCoupon/:id' , authenticate,  adminController.getCouponById);

// Referrals (personal codes + who used them)
router.get('/referrals', authenticate, isAdmin, adminReferralController.listAdminReferrals);
router.get('/referrals/:userId', authenticate, isAdmin, adminReferralController.getAdminReferralDetail);

//Banners;
router.post("/addBanner", authenticate, bannerUpload.single("image"), bannerController.addBanner);
router.put("/updateBanner/:id",  authenticate,  bannerUpload.single("image"), bannerController.updateBanner);
router.delete("/deleteBanner/:id",  authenticate, bannerController.deleteBanner);

// Know About Us
router.get('/know-about-us', authenticate, isAdmin, adminKnowAboutUsController.getKnowAboutUsList);
router.get('/know-about-us/:id', authenticate, isAdmin, adminKnowAboutUsController.getKnowAboutUsItem);
router.post('/addKnowAboutUs', authenticate, isAdmin, knowAboutUsUpload.single('image'), adminKnowAboutUsController.addKnowAboutUs);
router.put('/updateKnowAboutUs/:id', authenticate, isAdmin, knowAboutUsUpload.single('image'), adminKnowAboutUsController.updateKnowAboutUsById);
router.delete('/deleteKnowAboutUs/:id', authenticate, isAdmin, adminKnowAboutUsController.deleteKnowAboutUsById);

// How We Work
router.get('/how-we-work', authenticate, isAdmin, adminHowWeWorkController.getHowWeWorkList);
router.get('/how-we-work/:id', authenticate, isAdmin, adminHowWeWorkController.getHowWeWorkItem);
router.post('/addHowWeWork', authenticate, isAdmin, howWeWorkUpload.single('image'), adminHowWeWorkController.addHowWeWork);
router.put('/updateHowWeWork/:id', authenticate, isAdmin, howWeWorkUpload.single('image'), adminHowWeWorkController.updateHowWeWorkById);
router.delete('/deleteHowWeWork/:id', authenticate, isAdmin, adminHowWeWorkController.deleteHowWeWorkById);

// FAQs
router.get('/faqs', authenticate, isAdmin, adminFaqController.getFaqList);
router.get('/faqs/:id', authenticate, isAdmin, adminFaqController.getFaqItem);
router.post('/addFaq', authenticate, isAdmin, adminFaqController.addFaq);
router.put('/updateFaq/:id', authenticate, isAdmin, adminFaqController.updateFaqById);
router.delete('/deleteFaq/:id', authenticate, isAdmin, adminFaqController.deleteFaqById);

// Clothes Weight Tiers
router.get('/clothes-weight-tiers', authenticate, isAdmin, adminClothesWeightTierController.getClothesWeightTierList);
router.get('/clothes-weight-tiers/:id', authenticate, isAdmin, adminClothesWeightTierController.getClothesWeightTierItem);
router.post('/addClothesWeightTier', authenticate, isAdmin, adminClothesWeightTierController.addClothesWeightTier);
router.put('/updateClothesWeightTier/:id', authenticate, isAdmin, adminClothesWeightTierController.updateClothesWeightTierById);
router.delete('/deleteClothesWeightTier/:id', authenticate, isAdmin, adminClothesWeightTierController.deleteClothesWeightTierById);

// Buckets (flat-price clothes packages)
router.get('/buckets', authenticate, isAdmin, adminBucketController.getBucketList);
router.get('/buckets/:id/zone-prices', authenticate, isAdmin, adminBucketController.getBucketZonePricesById);
router.post('/buckets/:id/zone-prices', authenticate, isAdmin, adminBucketController.addBucketZonePrices);
router.put('/buckets/:id/zone-prices', authenticate, isAdmin, adminBucketController.updateBucketZonePricesById);
router.post('/addBucketZonePrice', authenticate, isAdmin, adminBucketController.addBucketZonePrices);
router.get('/buckets/:id', authenticate, isAdmin, adminBucketController.getBucketItem);
router.post('/addBucket', authenticate, isAdmin, bucketUpload.single('image'), adminBucketController.addBucket);
router.put('/updateBucket/:id', authenticate, isAdmin, bucketUpload.single('image'), adminBucketController.updateBucketById);
router.delete('/deleteBucket/:id', authenticate, isAdmin, adminBucketController.deleteBucketById);

// Terms & Conditions
router.get('/terms-and-conditions', authenticate, isAdmin, adminTermsAndConditionsController.getAdminTerms);
router.put('/updateTermsAndConditions', authenticate, isAdmin, adminTermsAndConditionsController.updateAdminTerms);
router.post('/addTermsSection', authenticate, isAdmin, adminTermsAndConditionsController.addTermsSection);
router.put('/updateTermsSection/:id', authenticate, isAdmin, adminTermsAndConditionsController.updateTermsSectionById);
router.delete('/deleteTermsSection/:id', authenticate, isAdmin, adminTermsAndConditionsController.deleteTermsSectionById);
router.post('/addTermsConsent', authenticate, isAdmin, adminTermsAndConditionsController.addTermsConsent);
router.put('/updateTermsConsent/:id', authenticate, isAdmin, adminTermsAndConditionsController.updateTermsConsentById);
router.delete('/deleteTermsConsent/:id', authenticate, isAdmin, adminTermsAndConditionsController.deleteTermsConsentById);

// Privacy Policy
router.get('/privacy-policy', authenticate, isAdmin, adminPrivacyPolicyController.getAdminPrivacy);
router.put('/updatePrivacyPolicy', authenticate, isAdmin, adminPrivacyPolicyController.updateAdminPrivacy);
router.post('/addPrivacySection', authenticate, isAdmin, adminPrivacyPolicyController.addPrivacySection);
router.put('/updatePrivacySection/:id', authenticate, isAdmin, adminPrivacyPolicyController.updatePrivacySectionById);
router.delete('/deletePrivacySection/:id', authenticate, isAdmin, adminPrivacyPolicyController.deletePrivacySectionById);


// Vendor
router.post('/addVendor', authenticate, vendorUpload.single('image'), adminvendorController.addVendor);
router.put('/updateVendor/:id', authenticate, vendorUpload.single('image'), adminvendorController.updateVendor);
router.put('/updateConfig/:id', authenticate, configController.updateConfig);
router.put('/app-versions', authenticate, isAdmin, appVersionController.updateAppVersionInfo);

export default router;