# Migrations

Run in order. Each file depends on the ones before it.

## Running migrations

Applied files are tracked in the `schema_migrations` table.

| Command | What it does |
|---------|--------------|
| `npm run migrate` | Applies every pending `migrations/*.sql` in filename order, stopping at the first failure |
| `npm run migrate:status` | Lists which files are applied and which are pending |
| `npm run migrate:baseline -- 065` | Marks files numbered up to `065` as applied **without running them** |
| `npm run migrate:baseline` | Marks **all** files as applied without running them |

First time on an existing database (migrations were applied by hand before):
baseline up to the last file you already ran, then run `npm run migrate` for the rest.

| File | Tables | Depends On |
|------|--------|------------|
| 001_users.sql | users, user_address_details, refresh_tokens | — |
| 002_vendors.sql | vendors | — |
| 003_riders.sql | shifts, riders, rider_helpline | — |
| 004_services.sql | services, service_types, time_slots, cities, banners | — |
| 005_coupons.sql | coupons, coupon_usages | 001 |
| 006_orders.sql | orders, payments, order_items | 001, 002, 003, 004, 005 |
| 007_order_events.sql | order_cancellations, order_reports | 006 |
| 008_notifications.sql | notifications | — (polymorphic) |
| 009_helpline.sql | helpline | 001 |
| 010_vendor_auth.sql | vendors (dob, password columns) | 002 |
| 011_support_requests.sql | support_requests (unified need-help) | 001, 002, 003 |
| 012_order_timestamps.sql | orders (lifecycle TIMESTAMP columns) | 006 |
| 014_vendor_merchant_profile.sql | vendors (merchant profile, equipment, capacity) | 002, 010 |
| 015_pincode_groups.sql | pincode_groups | 004 |
| 016_pincodes.sql | pincodes | 015 |
| 017_laundry_group_shift_schedule.sql | laundry_group_shift_schedule | 003, 015, laundries |
| 018_rider_group_shift_schedule.sql | rider_group_shift_schedule | 003, 015 |
| 019_laundry_slot_capacity.sql | laundry_slot_capacity | 003, laundries |
| 023_order_stain_columns.sql | orders (is_stained, stain_image, vendor_request_amount) | 006 |
| 026_order_vendor_revenue_columns.sql | orders (vendor_revenue, vendor_request_markup) | 023 |
| 027_order_stain_images.sql | orders (stain_image → stain_images JSONB) | 023 |
| 028_vendor_per_kg.sql | vendors (vendor_per_kg_amount) | 002 |
| 029_coupon_maximum_amount.sql | coupons (maximum_amount_value) | 005 |
| 031_order_vendor_amount_per_kg.sql | orders (vendor_amount_per_kg) | 028 |
| 032_vendor_payout_batches.sql | vendor_payout_batches; orders (vendor_payout_batch_id) | 031, 015 |
| 033_pincode_groups_city_id.sql | pincode_groups (city_id) | 004, 015 |
| 034_order_damage_columns.sql | orders (is_damaged, damage_count, damage_images) | 027 |
| 033_order_special_instructions.sql | orders (pickup_special_instruction, delivery_special_instruction) | 006 |
| 036_support_requests_resolution_note.sql | support_requests (resolution_note) | 011 |
| 037_partner_leads.sql | partner_leads | — |
| 044_banners_coupon_id.sql | banners (coupon_id) | 004, 005 |
| 045_banners_image_coupon_only.sql | banners (image + coupon only, max 2) | 044 |
| 054_vendor_coordinates.sql | vendors (latitude, longitude) | 002 |
| 063_clothes_weight_tiers.sql | clothes_weight_tiers (clothes count → estimated kg) | — |
| 064_incomplete_booking_reminders.sql | abandoned_cart_reminders (order_id nullable) | 062 |
| 065_incomplete_booking_email_reminders.sql | incomplete_booking_email_reminders | 001, 006 |
| 068_users_pincode.sql | users (pincode) | 001 |
| 069_reg_not_ordered_reminder_steps.sql | abandoned_cart_reminders (step 1–6) | 064 |
| 070_user_referrals.sql | users.referral_code, orders.referred_by, referral_rewards, coupon referral flags | 005, 001, 006 |
| 071_referral_code_name_random.sql | users.referral_code VARCHAR(40) for name+random codes | 070 |
| 072_referral_codes_name_random_backfill.sql | Marker; run `node scripts/migrate-referral-codes-name-random.mjs` to rewrite all personal codes | 071 |
| 073_referral_codes_prior_customers_backfill.sql | Marker; run `node scripts/backfill-referral-codes-prior-customers.mjs` so prior customers can share codes | 072 |
| 074_referral_codes_table.sql | Personal refer codes → `referral_codes` table; remove from `coupons` | 070, 071 |
| 075_buckets.sql | buckets (flat-price clothes packages) | 004 |
| 080_rider_incentives.sql | rider_zone_incentives (zone pickup/delivery rates + default), rider_incentive_payouts (monthly paid snapshots) | 003, 015 |
