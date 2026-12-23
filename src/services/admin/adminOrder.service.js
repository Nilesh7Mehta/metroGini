import sql from '../../config/db.js';
import {
  ORDER_ZONE_JOINS,
  orderZoneCityFilterSql,
  resolveGeoFilters,
} from '../../utils/adminGeoFilter.util.js';
import { buildOrderTimestamps, formatDateTime } from '../../utils/datetime.util.js';
import { buildOrderBillingPayload } from '../../utils/orderBilling.util.js';
import { classifyAttention } from '../../utils/attention.util.js';
import { resolveOpsIssueType } from '../../utils/opsIssue.util.js';
import { paginateArray } from '../../utils/pagination.util.js';
import { getPickupShiftConfig } from '../common/pickupShiftSlots.service.js';

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const DAYS_WINDOW = 7;
const VALID_SHIFTS = ['morning', 'evening'];

const PICKUP_COMPLETED_STATUSES = [
  'picked_up',
  'in_process',
  'order_finalized',
  'ready_for_delivery',
  'out_for_delivery',
  'delivered',
];

const formatDate = (date) => date.toLocaleDateString('en-CA');

const addDays = (dateStr, days) => {
  const date = new Date(`${dateStr}T12:00:00`);
  date.setDate(date.getDate() + days);
  return formatDate(date);
};

const toDateStr = (value) => {
  if (value == null) return null;
  if (value instanceof Date) return formatDate(value);
  const raw = String(value);
  return /^\d{4}-\d{2}-\d{2}/.test(raw) ? raw.slice(0, 10) : null;
};

const parseOptionalDate = (value, fieldName) => {
  if (value == null || value === '') return null;
  if (!DATE_RE.test(String(value))) {
    throw { status: 400, message: `${fieldName} must be in YYYY-MM-DD format` };
  }
  return String(value);
};

const parseOptionalShift = (value) => {
  if (value == null || value === '') return null;
  const shift = String(value).trim().toLowerCase();
  if (!VALID_SHIFTS.includes(shift)) {
    throw { status: 400, message: 'shift must be morning or evening' };
  }
  return shift;
};

const resolveListFilters = (query = {}) => {
  const dateFrom = parseOptionalDate(query.date_from, 'date_from');
  const dateTo = parseOptionalDate(query.date_to, 'date_to');
  const hasFrom = dateFrom != null;
  const hasTo = dateTo != null;

  if (hasFrom !== hasTo) {
    throw {
      status: 400,
      message: 'date_from and date_to must be provided together',
    };
  }

  if (hasFrom && dateFrom > dateTo) {
    throw { status: 400, message: 'date_from must be on or before date_to' };
  }

  const weekStart = parseOptionalDate(query.week_start, 'week_start');
  const requestedDate = parseOptionalDate(query.date, 'date');
  const explicitDate = requestedDate || dateFrom;

  let selectedDate;
  let rangeStart;
  let rangeEnd;

  if (hasFrom) {
    rangeStart = dateFrom;
    rangeEnd = dateTo;
    if (requestedDate && requestedDate >= dateFrom && requestedDate <= dateTo) {
      selectedDate = requestedDate;
    } else {
      selectedDate = dateFrom;
    }
  } else {
    selectedDate = explicitDate || weekStart || formatDate(new Date());
    // Keep the ticker window anchored to week_start so changing the
    // selected day does not shift/drop other days in the strip.
    rangeStart = weekStart || selectedDate;
    rangeEnd = addDays(rangeStart, DAYS_WINDOW - 1);
  }

  return {
    selectedDate,
    hasExplicitDate: Boolean(explicitDate),
    weekStart,
    dateFrom,
    dateTo,
    rangeStart,
    rangeEnd,
    shift: parseOptionalShift(query.shift),
  };
};

const normalizeStainImages = (value) => {
  let list = value;

  if (typeof list === "string" && list.trim()) {
    try {
      const parsed = JSON.parse(list);
      list = Array.isArray(parsed) ? parsed : [list];
    } catch {
      list = [list];
    }
  }

  if (!Array.isArray(list)) return null;

  const images = list
    .map((item) => {
      if (typeof item === "string" && item.trim()) return item.trim();
      if (item && typeof item === "object") {
        const path = String(item.path || item.url || item.image || "").trim();
        return path || null;
      }
      return null;
    })
    .filter(Boolean);

  return images.length ? images : null;
};

const normalizeDamageImages = normalizeStainImages;

const getEstimatedKg = (min, max) => {
  const weightMin = Number(min || 0);
  const weightMax = Number(max || 0);
  if (weightMin && weightMax) {
    return parseFloat(((weightMin + weightMax) / 2).toFixed(1));
  }
  return parseFloat((weightMax || weightMin || 0).toFixed(1));
};

const getServiceKey = (order) =>
  (order?.service_code ? String(order.service_code).trim().toLowerCase() : null) ||
  'wash_by_kilo';

/** Pack info for bucket orders (name comes from `buckets`, so admin edits are reflected). */
const buildBucketInfo = (order) => {
  if (order.bucket_id == null || order.bucket_id === '') return null;
  return {
    id: Number(order.bucket_id),
    name: order.bucket_name || null,
    clothes_count:
      order.bucket_clothes_count != null ? Number(order.bucket_clothes_count) : null,
  };
};

const getAdminDisplayStatus = (status) => {
  if (status === 'in_process') return 'in_processing';
  return status;
};

const formatCustomerId = (userId) => `CUST${String(userId).padStart(3, '0')}`;

const mapOrderAddress = (order) => {
  const snapshot =
    order.address_snapshot && typeof order.address_snapshot === 'object'
      ? order.address_snapshot
      : null;

  const completeAddress =
    snapshot?.complete_address || order.complete_address || null;
  const pincode = snapshot?.pincode || order.address_pincode || null;

  if (!order.address_id && !completeAddress && !pincode) return null;

  return {
    id: order.address_id != null ? Number(order.address_id) : null,
    address_type: snapshot?.address_type || order.address_type || null,
    complete_address: completeAddress,
    floor: snapshot?.floor || order.address_floor || null,
    landmark: snapshot?.landmark || order.address_landmark || null,
    receiver_name:
      snapshot?.receiver_name || order.address_receiver_name || null,
    contact_number:
      snapshot?.contact_number || order.address_contact_number || null,
    latitude:
      snapshot?.latitude != null
        ? Number(snapshot.latitude)
        : order.address_latitude != null
          ? Number(order.address_latitude)
          : null,
    longitude:
      snapshot?.longitude != null
        ? Number(snapshot.longitude)
        : order.address_longitude != null
          ? Number(order.address_longitude)
          : null,
    pincode,
    is_selected: Boolean(order.address_is_selected),
    from_snapshot: Boolean(snapshot),
  };
};

const resolveIssueType = (order) => {
  const opsIssue = resolveOpsIssueType(order);
  if (opsIssue) return opsIssue;

  // Default actual_clothes_count is 0 until the vendor confirms clothes.
  if (
    Number(order.actual_clothes_count) > 0 &&
    order.clothes_count != null &&
    Number(order.clothes_count) > 0 &&
    Math.abs(Number(order.actual_clothes_count) - Number(order.clothes_count)) >= 3
  ) {
    return 'count_mismatch';
  }

  return null;
};

const weightIsFinalized = (order) =>
  order.actual_weight != null && String(order.actual_weight).trim() !== '';

const isVendorConfirmed = (order) =>
  Number(order.service_id) === 2
    ? Number(order.actual_clothes_count) > 0
    : Number(order.actual_weight) > 0;

const buildEstFin = (order) => {
  const isWash = Number(order.service_id) === 1;

  if (isWash) {
    const est = getEstimatedKg(order.estimated_weight_min, order.estimated_weight_max);
    if (!weightIsFinalized(order)) return `${est}kg/—`;
    return `${est}kg/${Number(order.actual_weight)}kg`;
  }

  const est = Number(order.clothes_count || 0);
  if (!(Number(order.actual_clothes_count) > 0)) return `${est}/— Items`;
  return `${est}/${Number(order.actual_clothes_count)} Items`;
};

const getOrderTotal = (order) =>
  Math.round(Number(order.final_total ?? order.estimated_total ?? 0));

const getBalanceCollected = (order) =>
  Math.round(Number(order.amount_paid ?? order.paid_sum ?? 0));

const getBalancePayable = (order) => {
  if (order.remaining_amount != null) {
    return Math.max(0, Math.round(Number(order.remaining_amount)));
  }
  return Math.max(0, getOrderTotal(order) - getBalanceCollected(order));
};

const resolveShiftKey = (shiftName) => {
  if (!shiftName) return null;
  return String(shiftName).trim().toLowerCase().split(/\s+/)[0];
};

const resolvePickupStatus = (order) => {
  const issue = resolveOpsIssueType(order);
  if (issue === 'failed_pickup' || issue === 'missed_pickup') return 'failed';
  if (PICKUP_COMPLETED_STATUSES.includes(order.status)) return 'completed';
  return 'pending';
};

const resolveDeliveryStatus = (order) => {
  const issue = resolveOpsIssueType(order);
  if (issue === 'failed_drop' || issue === 'missed_drop') return 'failed';
  if (order.status === 'delivered') return 'completed';
  return 'pending';
};

const isPickupOnDate = (order, dateStr) => toDateStr(order.pickup_date) === dateStr;
const isDeliveryOnDate = (order, dateStr) =>
  toDateStr(order.delivery_date) === dateStr;

const bookedTime = (order) => {
  const t = new Date(order.booked_at || order.created_at).getTime();
  return Number.isFinite(t) ? t : 0;
};

const isActiveOnDate = (order, dateStr) =>
  isPickupOnDate(order, dateStr) || isDeliveryOnDate(order, dateStr);

/** Delivery or pickup day (past, today, or upcoming) on which the order needs attention. */
const resolveAttentionDate = (order, asOf) =>
  [toDateStr(order.delivery_date), toDateStr(order.pickup_date)]
    .filter(Boolean)
    .find((dateStr) => classifyAttention(order, dateStr, asOf)) ?? null;

const buildDays = (rangeStart, rangeEnd, orders) => {
  const days = [];
  let date = rangeStart;

  while (date <= rangeEnd) {
    const pickupToday = orders.filter((o) => isPickupOnDate(o, date)).length;
    const deliveryToday = orders.filter((o) => isDeliveryOnDate(o, date)).length;

    days.push({
      date,
      total_plan: pickupToday + deliveryToday,
      pickup_count: pickupToday,
      delivery_count: deliveryToday,
    });
    date = addDays(date, 1);
  }

  return days;
};

const buildKpis = (selectedDate, orders) => {
  const pickupOrders = orders.filter((o) => isPickupOnDate(o, selectedDate));
  const deliveryOrders = orders.filter((o) =>
    isDeliveryOnDate(o, selectedDate),
  );

  // Payment KPIs: distinct orders active on this day (pickup or delivery)
  const dayOrdersMap = new Map();
  for (const order of [...pickupOrders, ...deliveryOrders]) {
    dayOrdersMap.set(order.id, order);
  }
  const dayOrders = [...dayOrdersMap.values()];

  return {
    total_plan: pickupOrders.length + deliveryOrders.length,
    pickup_today: pickupOrders.length,
    pickup_completed: pickupOrders.filter(
      (o) => resolvePickupStatus(o) === 'completed',
    ).length,
    delivery_today: deliveryOrders.length,
    delivery_completed: deliveryOrders.filter(
      (o) => resolveDeliveryStatus(o) === 'completed',
    ).length,
    total_payable: dayOrders
      .filter(isVendorConfirmed)
      .reduce((sum, o) => sum + getOrderTotal(o), 0),
    balance_collected: dayOrders.reduce(
      (sum, o) => sum + getBalanceCollected(o),
      0,
    ),
    balance_pending: dayOrders
      .filter(isVendorConfirmed)
      .reduce((sum, o) => sum + getBalancePayable(o), 0),
    failed_pickup: pickupOrders.filter((o) => resolvePickupStatus(o) === 'failed')
      .length,
    failed_delivery: deliveryOrders.filter(
      (o) => resolveDeliveryStatus(o) === 'failed',
    ).length,
    attention_required: dayOrders.filter((o) => classifyAttention(o, selectedDate)).length,
    attention_rider: dayOrders.filter(
      (o) => classifyAttention(o, selectedDate)?.party === 'rider',
    ).length,
    attention_vendor: dayOrders.filter(
      (o) => classifyAttention(o, selectedDate)?.party === 'vendor',
    ).length,
  };
};

const toIsoDateTime = (value) => {
  if (value == null || value === '') return null;
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  return date.toISOString();
};

const mapAdminOrderRow = (order, selectedDate, shiftByPickupSlot) => {
  const shiftMeta = shiftByPickupSlot[order.pickup_slot_id];
  const shift = resolveShiftKey(shiftMeta?.shift_type || order.pickup_shift_name);
  const scheduledDate = isPickupOnDate(order, selectedDate)
    ? toDateStr(order.pickup_date)
    : toDateStr(order.delivery_date) || selectedDate;

  const attention = classifyAttention(order, selectedDate);
  const billing = buildOrderBillingPayload(order);
  // Amounts are only final once the vendor confirms weight (pieces for dry clean).
  const amountConfirmed = isVendorConfirmed(order);
  const totalAmount = amountConfirmed
    ? Math.round(Number(billing.total_amount || getOrderTotal(order)))
    : null;
  const gstAmount = amountConfirmed ? Math.round(Number(billing.gst || 0)) : null;
  const couponCode = order.coupon_code || null;
  const referralCode = order.referral_code || null;
  const referredByUserId =
    order.referred_by_user_id != null && order.referred_by_user_id !== ''
      ? Number(order.referred_by_user_id)
      : null;
  const isReferralApplied = Boolean(
    order.applied_referral_code_id ||
      (Number.isInteger(referredByUserId) && referredByUserId > 0),
  );
  const riderName = order.rider_name || null;
  const pickupCompleted = PICKUP_COMPLETED_STATUSES.includes(order.status);
  const deliveryCompleted = order.status === 'delivered';
  const pickupTs = toIsoDateTime(order.pickup_completed_at);
  const deliveryTs = toIsoDateTime(
    order.delivery_completed_at || order.delivered_at,
  );

  return {
    id: Number(order.id),
    order_id: order.order_code || `ORD-${String(order.id).padStart(3, '0')}`,
    customer_id: formatCustomerId(order.user_id),
    customer_name: order.customer_name || null,
    receiver_name: order.receiver_name || null,
    receiver_contact_number: order.receiver_contact_number || null,
    vendor_name: order.vendor_name || null,
    vendor_contact_number: order.vendor_contact_number || null,
    service_type: getServiceKey(order),
    service_name: order.service_name || null,
    bucket: buildBucketInfo(order),
    status: getAdminDisplayStatus(order.status),
    payment_status: order.payment_status || 'pending',
    shift,
    issue_type: resolveIssueType(order),
    attention_party: attention?.party || null,
    attention_code: attention?.code || null,
    attention_label: attention?.label || null,
    est_fin: buildEstFin(order),
    clothes_count: order.clothes_count != null ? Number(order.clothes_count) : null,
    actual_clothes_count:
      Number(order.actual_clothes_count) > 0 ? Number(order.actual_clothes_count) : null,
    amount_confirmed: amountConfirmed,
    charges: totalAmount,
    coupon_applied: couponCode,
    coupon_code: couponCode,
    is_referral_applied: isReferralApplied,
    referral_code: referralCode,
    referred_by_user_id:
      Number.isInteger(referredByUserId) && referredByUserId > 0
        ? referredByUserId
        : null,
    gst: gstAmount,
    gst_amount: gstAmount,
    total_amount: totalAmount,
    final_amount: totalAmount,
    pickup_status: resolvePickupStatus(order),
    delivery_status: resolveDeliveryStatus(order),
    total_payable: totalAmount,
    balance_collected: getBalanceCollected(order),
    balance_payable: amountConfirmed ? getBalancePayable(order) : null,
    scheduled_date: scheduledDate,
    order_date:
      toDateStr(order.booked_at || order.created_at) ||
      toDateStr(order.pickup_date),
    booked_at: toIsoDateTime(order.booked_at),
    created_at: toIsoDateTime(order.created_at),
    pickup_date: toDateStr(order.pickup_date),
    delivery_date: toDateStr(order.delivery_date),
    assigned_rider: riderName,
    rider_name: riderName,
    rider_contact_number: order.rider_contact_number || null,
    pickup: {
      rider: pickupCompleted || pickupTs ? riderName : null,
      timestamp: pickupTs,
    },
    delivery: {
      rider: deliveryCompleted || deliveryTs ? riderName : null,
      timestamp: deliveryTs,
    },
    special_instructions: {
      pickup: order.pickup_special_instruction ?? null,
      delivery: order.delivery_special_instruction ?? null,
    },
  };
};

const fetchOrdersForRange = async ({
  rangeStart,
  rangeEnd,
  pincodeGroupId,
  cityId,
  shiftSlotIds,
  excludeDelivered = false,
  orderIds = null,
}) => {
  const params = [rangeStart, rangeEnd, pincodeGroupId, cityId];
  let shiftClause = '';

  if (shiftSlotIds?.length) {
    params.push(shiftSlotIds);
    shiftClause = `AND o.pickup_slot_id = ANY($${params.length}::int[])`;
  }

  // Explicit ids (dashboard lists) replace the status/date window, incl. cancelled orders.
  // $1/$2 must still appear in the SQL so Postgres can type them; callers pass null.
  let scopeClause = `
      o.status NOT IN ('draft', 'cancelled')
      ${excludeDelivered ? `AND o.status <> 'delivered'` : ''}
      AND (
        $1::date IS NULL
        OR o.pickup_date BETWEEN $1::date AND $2::date
        OR o.delivery_date BETWEEN $1::date AND $2::date
      )`;
  if (orderIds) {
    params.push(orderIds);
    scopeClause = `o.id = ANY($${params.length}::int[]) AND $1::date IS NULL AND $2::date IS NULL`;
  }

  const { rows } = await sql.query(
    `
    SELECT
      o.id,
      o.order_code,
      o.user_id,
      u.full_name AS customer_name,
      COALESCE(o.address_snapshot->>'receiver_name', uad.receiver_name) AS receiver_name,
      COALESCE(o.address_snapshot->>'contact_number', uad.contact_number) AS receiver_contact_number,
      v.laundry_shop_name AS vendor_name,
      v.mobile_number AS vendor_contact_number,
      o.pickup_slot_id,
      o.pickup_date,
      o.delivery_date,
      o.created_at,
      o.booked_at,
      o.status,
      o.payment_status,
      o.estimated_weight_min,
      o.estimated_weight_max,
      o.actual_weight,
      o.actual_clothes_count,
      o.clothes_count,
      o.service_id,
      s.code AS service_code,
      s.name AS service_name,
      o.bucket_id,
      bk.name AS bucket_name,
      bk.clothes_count AS bucket_clothes_count,
      o.estimated_total,
      o.final_total,
      o.amount_paid,
      o.remaining_amount,
      o.base_price_per_kg,
      o.extra_price_per_kg,
      o.flat_fee,
      o.peak_extra_charge,
      o.is_stained,
      o.vendor_request_amount,
      o.vendor_request_markup,
      o.applied_coupon_id,
      c.coupon_code,
      c.discount_type,
      c.discount_value,
      c.minimum_amount_value,
      c.maximum_amount_value,
      o.referred_by_user_id,
      o.applied_referral_code_id,
      rc.code AS referral_code,
      o.assigned_rider_id,
      r.full_name AS rider_name,
      r.mobile_number AS rider_contact_number,
      o.out_for_pickup_at,
      o.pickup_started_at,
      o.pickup_completed_at,
      o.vendor_received_at,
      o.out_for_delivery_at,
      o.delivery_completed_at,
      o.delivered_at,
      o.pickup_special_instruction,
      o.delivery_special_instruction,
      pickup_ts.shift_name AS pickup_shift_name,
      COALESCE(ps.paid_sum, 0) AS paid_sum,
      ir.issue_type AS open_issue_type,
      oc.reason_type AS cancel_reason_type
    FROM orders o
    LEFT JOIN users u ON u.id = o.user_id
    LEFT JOIN services s ON s.id = o.service_id
    LEFT JOIN time_slots pickup_ts ON pickup_ts.id = o.pickup_slot_id
    LEFT JOIN riders r ON r.id = o.assigned_rider_id
    LEFT JOIN vendors v ON v.id = o.vendor_id
    LEFT JOIN coupons c ON c.id = o.applied_coupon_id
    LEFT JOIN referral_codes rc ON rc.id = o.applied_referral_code_id
    LEFT JOIN buckets bk ON bk.id = o.bucket_id
    ${ORDER_ZONE_JOINS}
    LEFT JOIN (
      SELECT
        order_id,
        SUM(amount) FILTER (WHERE status = 'success') AS paid_sum
      FROM payments
      GROUP BY order_id
    ) ps ON ps.order_id = o.id
    LEFT JOIN LATERAL (
      SELECT issue_type
      FROM order_reports
      WHERE order_id = o.id AND status = 'open'
      ORDER BY created_at DESC
      LIMIT 1
    ) ir ON TRUE
    LEFT JOIN LATERAL (
      SELECT reason_type
      FROM order_cancellations
      WHERE order_id = o.id
      ORDER BY cancelled_at DESC
      LIMIT 1
    ) oc ON TRUE
    WHERE ${scopeClause}
      AND ${orderZoneCityFilterSql(3, 4)}
      ${shiftClause}
    ORDER BY COALESCE(o.booked_at, o.created_at) DESC, o.id DESC
    `,
    params,
  );

  return rows;
};

/** Same row shape as GET /admin/orders, for an explicit list of order ids (kept in the given order). */
export const getAdminOrderListRowsByIds = async (orderIds = []) => {
  const ids = orderIds.map(Number).filter(Number.isInteger);
  if (ids.length === 0) return [];

  const { shiftByPickupSlot } = await getPickupShiftConfig();
  const orders = await fetchOrdersForRange({
    rangeStart: null,
    rangeEnd: null,
    pincodeGroupId: null,
    cityId: null,
    orderIds: ids,
  });

  const today = formatDate(new Date());
  const byId = new Map(
    orders.map((order) => [Number(order.id), mapAdminOrderRow(order, today, shiftByPickupSlot)]),
  );
  return ids.map((id) => byId.get(id)).filter(Boolean);
};

/** Open attention counts across all dates — same rules as the attention list without a date. */
export const getAttentionCounts = async ({ pincodeGroupId = null, cityId = null } = {}) => {
  const today = formatDate(new Date());
  const orders = await fetchOrdersForRange({
    rangeStart: null,
    rangeEnd: null,
    pincodeGroupId,
    cityId,
    excludeDelivered: true,
  });

  const counts = {};
  let total = 0;
  for (const order of orders) {
    const attentionDate = resolveAttentionDate(order, today);
    if (!attentionDate) continue;
    const { code } = classifyAttention(order, attentionDate, today);
    counts[code] = (counts[code] || 0) + 1;
    total += 1;
  }

  return { total, counts };
};

export const getAdminOrdersService = async (query = {}) => {
  const {
    selectedDate,
    hasExplicitDate,
    dateFrom,
    dateTo,
    rangeStart,
    rangeEnd,
    shift,
  } = resolveListFilters(query);
  const attentionFilter = String(query.attention || '').trim().toLowerCase();
  // Attention without a date: check every open order against its own pickup/delivery day.
  const allDates = Boolean(attentionFilter) && !hasExplicitDate;
  const geoFilter = await resolveGeoFilters(query);
  const pincodeGroupId = geoFilter.pincode_group_id;
  const cityId = geoFilter.city_id;

  const { pickupShiftSlotIds, shiftByPickupSlot } = await getPickupShiftConfig();

  let shiftSlotIds = null;
  if (shift) {
    shiftSlotIds = pickupShiftSlotIds.filter((slotId) => {
      const meta = shiftByPickupSlot[slotId];
      return resolveShiftKey(meta?.shift_type) === shift;
    });
  }

  const orders = await fetchOrdersForRange({
    rangeStart: allDates ? null : rangeStart,
    rangeEnd: allDates ? null : rangeEnd,
    pincodeGroupId,
    cityId,
    shiftSlotIds,
    excludeDelivered: allDates,
  });

  const attentionDates = new Map();
  if (allDates) {
    for (const order of orders) {
      const attentionDate = resolveAttentionDate(order, selectedDate);
      if (attentionDate) attentionDates.set(order.id, attentionDate);
    }
  }
  const orderDateFor = (order) =>
    allDates ? attentionDates.get(order.id) : selectedDate;

  const selectedOrders = allDates
    ? orders
      .filter((order) => attentionDates.has(order.id))
      .sort((a, b) =>
        orderDateFor(b).localeCompare(orderDateFor(a)) ||
        bookedTime(b) - bookedTime(a) ||
        Number(b.id) - Number(a.id))
    : orders.filter((order) => isActiveOnDate(order, selectedDate));

  const paymentStatus = String(query.payment_status || '').trim().toLowerCase();
  const ticker = String(query.ticker || '').trim().toLowerCase();
  const issueType = String(query.issue_type || '').trim().toLowerCase();

  const listOrders = selectedOrders.filter((order) => {
    const orderDate = orderDateFor(order);
    const paid = String(order.payment_status || 'pending').toLowerCase() === 'paid';
    if (paymentStatus === 'paid' && !paid) return false;
    if (paymentStatus === 'unpaid' && paid) return false;

    if (ticker === 'pickup' && !isPickupOnDate(order, orderDate)) return false;
    if (ticker === 'delivery' && !isDeliveryOnDate(order, orderDate)) return false;
    if (
      ticker === 'failed_pickup' &&
      !(isPickupOnDate(order, orderDate) && resolvePickupStatus(order) === 'failed')
    ) {
      return false;
    }
    if (
      ticker === 'failed_delivery' &&
      !(isDeliveryOnDate(order, orderDate) && resolveDeliveryStatus(order) === 'failed')
    ) {
      return false;
    }
    const attention = classifyAttention(order, orderDate);
    if (ticker === 'attention_required' && !attention) return false;
    if (ticker === 'attention_rider' && attention?.party !== 'rider') return false;
    if (ticker === 'attention_vendor' && attention?.party !== 'vendor') return false;

    if (attentionFilter === 'any' && !attention) return false;
    if (
      attentionFilter
      && attentionFilter !== 'any'
      && attention?.code !== attentionFilter
    ) {
      return false;
    }

    const statusFilter = String(query.order_status || '').trim().toLowerCase();
    if (statusFilter) {
      const displayStatus = getAdminDisplayStatus(order.status);
      const statusAliases = {
        in_processing: ['in_process', 'in_processing'],
        in_progress: ['in_process', 'in_processing'],
        ready_for_dispatch: ['ready_for_delivery'],
      };
      const accepted = statusAliases[statusFilter] || [statusFilter];
      if (!accepted.includes(order.status) && !accepted.includes(displayStatus)) {
        return false;
      }
    }
    if (ticker === 'balance_collected' && getBalanceCollected(order) <= 0) return false;
    if (
      ticker === 'balance_pending'
      && (!isVendorConfirmed(order) || getBalancePayable(order) <= 0)
    ) {
      return false;
    }

    if (issueType && resolveIssueType(order) !== issueType) return false;
    return true;
  });

  const mappedOrders = listOrders.map((order) =>
    mapAdminOrderRow(order, orderDateFor(order), shiftByPickupSlot),
  );
  const { items: pageOrders, pagination } = paginateArray(mappedOrders, query);

  if (allDates) {
    return {
      filters: {
        date: null,
        date_from: dateFrom,
        date_to: dateTo,
        shift,
        pincode_group_id: pincodeGroupId,
        zone_group: geoFilter.zone_name,
        city_id: cityId,
        city_name: geoFilter.city_name,
      },
      days: [],
      selected_date: null,
      kpis: null,
      orders: pageOrders,
      pagination,
    };
  }

  return {
    filters: {
      date: selectedDate,
      date_from: dateFrom,
      date_to: dateTo,
      shift,
      pincode_group_id: pincodeGroupId,
      zone_group: geoFilter.zone_name,
      city_id: cityId,
      city_name: geoFilter.city_name,
    },
    days: buildDays(rangeStart, rangeEnd, orders),
    selected_date: selectedDate,
    kpis: buildKpis(selectedDate, orders),
    orders: pageOrders,
    pagination,
  };
};

const formatEntityId = (prefix, id) =>
  `${prefix}-${String(id).padStart(3, '0')}`;

const formatRiderLabel = (name, id) =>
  name ? `${name} | ${formatEntityId('RID', id)}` : null;

const formatMerchantLabel = (name, id) =>
  name ? `${name} | ${formatEntityId('MER', id)}` : null;

const formatServiceCategory = (serviceTypeName) => {
  if (!serviceTypeName) return null;
  return serviceTypeName.replace(/\s+Service$/i, '').trim();
};

const formatDisplayDate = (dateValue) => {
  if (!dateValue) return null;
  const date =
    dateValue instanceof Date
      ? dateValue
      : new Date(`${String(dateValue).slice(0, 10)}T12:00:00`);
  if (Number.isNaN(date.getTime())) return null;
  return date.toLocaleDateString('en-GB', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  });
};

const formatShiftLabel = (shiftName) => {
  if (!shiftName) return null;
  const normalized = String(shiftName).trim();
  if (/shift$/i.test(normalized)) return normalized;
  return `${normalized.charAt(0).toUpperCase()}${normalized.slice(1)} Shift`;
};

const formatShiftType = (shiftName) =>
  shiftName ? String(shiftName).trim().toLowerCase() : null;

const formatCountLabel = (count, unit = 'items') => {
  const value = Number(count || 0);
  return `${value} ${unit}`;
};

const formatWeightEstimate = (min, max) => {
  const estKg = getEstimatedKg(min, max);
  return `Est. ${estKg}kg`;
};

const formatCountDifference = (actualCount, declaredCount) => {
  if (actualCount == null) return '-';
  const diff = Number(actualCount) - Number(declaredCount || 0);
  if (diff === 0) return '0';
  return `${diff > 0 ? '+' : ''}${diff}`;
};

const formatOtpStatus = (verified) => (verified ? 'Verified' : 'Pending');

const resolveLotForPickupSlot = (pickupSlotId, pickupShiftSlotIds) => {
  const index = pickupShiftSlotIds.indexOf(Number(pickupSlotId));
  if (index === -1) return null;
  return `LOT-${String(index + 1).padStart(3, '0')}`;
};

const fetchAdminOrderById = async (orderId) => {
  const { rows } = await sql.query(
    `
    SELECT
      o.id,
      o.order_code,
      o.user_id,
      o.service_id,
      o.bucket_id,
      o.status,
      o.payment_status,
      o.pickup_slot_id,
      o.delivery_slot_id,
      o.pickup_date,
      o.delivery_date,
      o.clothes_count,
      o.estimated_weight_min,
      o.estimated_weight_max,
      o.actual_weight,
      o.actual_clothes_count,
      o.rider_weight,
      o.rider_clothes_count,
      o.base_price_per_kg,
      o.extra_price_per_kg,
      o.flat_fee,
      o.peak_extra_charge,
      o.estimated_total,
      o.final_total,
      o.is_stained,
      o.stain_images,
      o.is_damaged,
      o.damage_count,
      o.damage_images,
      o.vendor_request_amount,
      o.vendor_request_markup,
      o.vendor_revenue,
      o.vendor_amount_per_kg,
      o.applied_coupon_id,
      c.coupon_code,
      c.discount_type,
      c.discount_value,
      c.minimum_amount_value,
      c.maximum_amount_value,
      o.referred_by_user_id,
      o.applied_referral_code_id,
      rc.code AS referral_code,
      o.otp_verified,
      o.created_at,
      o.updated_at,
      o.otp_generated_at,
      o.booked_at,
      o.out_for_pickup_at,
      o.pickup_started_at,
      o.pickup_completed_at,
      o.vendor_received_at,
      o.order_finalized_at,
      o.ready_for_delivery_at,
      o.out_for_delivery_at,
      o.delivery_completed_at,
      o.cancelled_at,
      o.payment_completed_at,
      o.delivered_at,
      o.pickup_special_instruction,
      o.delivery_special_instruction,
      o.vendor_id,
      o.assigned_rider_id,
      o.address_id,
      o.address_snapshot,
      u.full_name AS customer_name,
      u.mobile AS customer_mobile,
      u.email AS customer_email,
      s.name AS service_name,
      st.name AS service_type_name,
      bk.name AS bucket_name,
      bk.clothes_count AS bucket_clothes_count,
      pickup_ts.shift_name AS pickup_shift_name,
      delivery_ts.shift_name AS delivery_shift_name,
      r.full_name AS rider_name,
      v.laundry_shop_name AS vendor_name,
      COALESCE(o.address_snapshot->>'address_type', uad.address_type) AS address_type,
      COALESCE(o.address_snapshot->>'complete_address', uad.complete_address) AS complete_address,
      COALESCE(o.address_snapshot->>'floor', uad.floor) AS address_floor,
      COALESCE(o.address_snapshot->>'landmark', uad.landmark) AS address_landmark,
      COALESCE(o.address_snapshot->>'receiver_name', uad.receiver_name) AS address_receiver_name,
      COALESCE(o.address_snapshot->>'contact_number', uad.contact_number) AS address_contact_number,
      COALESCE(
        NULLIF(o.address_snapshot->>'latitude', '')::double precision,
        uad.latitude
      ) AS address_latitude,
      COALESCE(
        NULLIF(o.address_snapshot->>'longitude', '')::double precision,
        uad.longitude
      ) AS address_longitude,
      COALESCE(o.address_snapshot->>'pincode', uad.pincode) AS address_pincode,
      uad.is_selected AS address_is_selected
    FROM orders o
    JOIN users u ON o.user_id = u.id
    JOIN services s ON o.service_id = s.id
    LEFT JOIN service_types st ON o.service_type_id = st.id
    LEFT JOIN buckets bk ON bk.id = o.bucket_id
    LEFT JOIN time_slots pickup_ts ON o.pickup_slot_id = pickup_ts.id
    LEFT JOIN time_slots delivery_ts ON o.delivery_slot_id = delivery_ts.id
    LEFT JOIN riders r ON o.assigned_rider_id = r.id
    LEFT JOIN vendors v ON o.vendor_id = v.id
    LEFT JOIN coupons c ON o.applied_coupon_id = c.id
    LEFT JOIN referral_codes rc ON rc.id = o.applied_referral_code_id
    LEFT JOIN user_address_details uad ON uad.id = o.address_id
    WHERE o.id = $1
      AND o.status <> 'draft'
  `,
    [orderId],
  );

  return rows[0] || null;
};

const fetchOrderPayments = async (orderId) => {
  const { rows } = await sql.query(
    `
    SELECT amount, payment_type, payment_method, status
    FROM payments
    WHERE order_id = $1
    ORDER BY created_at ASC
  `,
    [orderId],
  );

  return rows;
};

const fetchOpenIssueCount = async (orderId) => {
  const { rows } = await sql.query(
    `
    SELECT COUNT(*)::int AS count
    FROM order_reports
    WHERE order_id = $1 AND status = 'open'
  `,
    [orderId],
  );

  return rows[0]?.count || 0;
};

const buildPickupSection = (
  shiftName,
  riderName,
  riderId,
  otpVerified,
  pickupCompletedAt,
) => {
  const pickupCompletedFormatted = formatDateTime(pickupCompletedAt);

  return {
    rider: formatRiderLabel(riderName, riderId),
    otp_status: formatOtpStatus(otpVerified),
    shift: formatShiftLabel(shiftName),
    shift_type: formatShiftType(shiftName),
    timestamp: pickupCompletedFormatted || 'Pending',
    pickup_completed_at: pickupCompletedFormatted,
  };
};

const buildDeliverySection = (
  shiftName,
  riderName,
  riderId,
  deliveryCompleted,
  deliveryCompletedAt,
) => {
  const deliveryCompletedFormatted = formatDateTime(deliveryCompletedAt);

  return {
    rider: formatRiderLabel(riderName, riderId),
    otp_status: deliveryCompleted ? 'Verified' : 'Pending',
    shift: formatShiftLabel(shiftName),
    shift_type: formatShiftType(shiftName),
    timestamp: deliveryCompletedFormatted || 'Pending',
    delivery_completed_at: deliveryCompletedFormatted,
  };
};

const buildBillingPayload = buildOrderBillingPayload;

const buildPaymentPayload = (order, billing, payments) => {
  const successfulPayments = payments.filter(
    (payment) => payment.status === 'success',
  );
  const advancePayments = successfulPayments.filter(
    (payment) => payment.payment_type === 'advance',
  );
  const remainingPayments = successfulPayments.filter(
    (payment) => payment.payment_type === 'remaining',
  );

  const preBookingPayment = advancePayments.reduce(
    (sum, payment) => sum + Number(payment.amount),
    0,
  );
  const remainingPaid = remainingPayments.reduce(
    (sum, payment) => sum + Number(payment.amount),
    0,
  );

  const paymentMethod = advancePayments[0]?.payment_method || null;
  const modeOfPayment = paymentMethod || 'N/A';

  const totalDue = Number(billing.total_amount);
  const outstanding = Math.max(
    0,
    Math.round(totalDue - preBookingPayment - remainingPaid),
  );

  return {
    pre_booking_payment: String(Math.round(preBookingPayment)),
    mode_of_payment: modeOfPayment,
    outstanding_amount: String(outstanding),
  };
};

export const getAdminOrderDetailsService = async (orderId) => {
  const order = await fetchAdminOrderById(orderId);

  if (!order) {
    throw { status: 404, message: 'Order not found' };
  }

  const { pickupShiftSlotIds } = await getPickupShiftConfig();
  const lot = resolveLotForPickupSlot(order.pickup_slot_id, pickupShiftSlotIds);
  const pickupVerified = Boolean(order.otp_verified);
  const deliveryCompleted = order.status === 'delivered';

  return {
    id: order.id,
    order_id: order.order_code || `ORD-${String(order.id).padStart(3, '0')}`,
    order_date:
      toDateStr(order.booked_at || order.created_at) ||
      toDateStr(order.pickup_date),
    booked_at: toIsoDateTime(order.booked_at),
    created_at: toIsoDateTime(order.created_at),
    status: getAdminDisplayStatus(order.status),
    payment_status: order.payment_status || 'pending',
    batch: {
      lot,
      shift: formatShiftLabel(order.pickup_shift_name),
      shift_type: formatShiftType(order.pickup_shift_name),
    },
    service: {
      name: order.service_name,
      category: formatServiceCategory(order.service_type_name),
      bucket: buildBucketInfo(order),
    },
    customer_booking: {
      customer_name: order.customer_name,
      customer_id: formatCustomerId(order.user_id),
      customer_mobile: order.customer_mobile || null,
      customer_email: order.customer_email || null,
      declared_count: formatCountLabel(order.clothes_count),
      estimated_weight: formatWeightEstimate(
        order.estimated_weight_min,
        order.estimated_weight_max,
      ),
      pickup_date: formatDisplayDate(order.pickup_date),
      pickup_shift: formatShiftLabel(order.pickup_shift_name),
      pickup_shift_type: formatShiftType(order.pickup_shift_name),
      special_instructions: {
        pickup: order.pickup_special_instruction ?? null,
        delivery: order.delivery_special_instruction ?? null,
      },
      address: mapOrderAddress(order),
    },
    pickup: buildPickupSection(
      order.pickup_shift_name,
      order.rider_name,
      order.assigned_rider_id,
      pickupVerified,
      order.pickup_completed_at,
    ),
    delivery: buildDeliverySection(
      order.delivery_shift_name,
      order.rider_name,
      order.assigned_rider_id,
      deliveryCompleted,
      order.delivery_completed_at,
    ),
    timestamps: buildOrderTimestamps(order),
  };
};

export const getAdminOrderOperationsService = async (orderId) => {
  const order = await fetchAdminOrderById(orderId);

  if (!order) {
    throw { status: 404, message: 'Order not found' };
  }

  const [payments, openIssueCount] = await Promise.all([
    fetchOrderPayments(orderId),
    fetchOpenIssueCount(orderId),
  ]);

  const billing = buildBillingPayload(order);
  const referredByUserId =
    order.referred_by_user_id != null && order.referred_by_user_id !== ''
      ? Number(order.referred_by_user_id)
      : null;
  const isReferralApplied = Boolean(
    order.applied_referral_code_id ||
      (Number.isInteger(referredByUserId) && referredByUserId > 0),
  );
  const verifiedCount =
    order.actual_clothes_count != null
      ? formatCountLabel(order.actual_clothes_count, 'Items')
      : 'N/A';
  const actualWeight =
    order.actual_weight != null
      ? `${parseFloat(Number(order.actual_weight).toFixed(1))}kg`
      : 'N/A';

  return {
    id: order.id,
    order_id: order.order_code || `ORD-${String(order.id).padStart(3, '0')}`,
    referral: isReferralApplied
      ? {
          applied: true,
          code: order.referral_code || null,
          referred_by_user_id:
            Number.isInteger(referredByUserId) && referredByUserId > 0
              ? referredByUserId
              : null,
        }
      : null,
    merchant_assessment: {
      merchant: formatMerchantLabel(order.vendor_name, order.vendor_id),
      verified_count: verifiedCount,
      actual_weight: actualWeight,
      rider_count:
        order.rider_clothes_count != null
          ? formatCountLabel(order.rider_clothes_count, 'Items')
          : 'N/A',
      rider_weight:
        order.rider_weight != null
          ? `${parseFloat(Number(order.rider_weight).toFixed(1))}kg`
          : 'N/A',
      count_difference: formatCountDifference(
        order.actual_clothes_count,
        order.clothes_count,
      ),
      is_stained: Number(order.is_stained) || 0,
      stain_images: normalizeStainImages(order.stain_images),
      is_damaged: Number(order.is_damaged) || 0,
      damage_count:
        order.damage_count != null ? Number(order.damage_count) : null,
      damage_images: normalizeDamageImages(order.damage_images),
      vendor_request_amount:
        order.vendor_request_amount != null
          ? parseFloat(order.vendor_request_amount)
          : null,
      vendor_request_markup:
        order.vendor_request_markup != null
          ? parseFloat(order.vendor_request_markup)
          : null,
      vendor_amount_per_kg:
        order.vendor_amount_per_kg != null
          ? parseFloat(order.vendor_amount_per_kg)
          : null,
      vendor_revenue:
        order.vendor_revenue != null ? parseFloat(order.vendor_revenue) : null,
      extra_care_items:
        Number(order.is_stained) === 1
          ? '1 Item Stained'
          : openIssueCount > 0
            ? `${openIssueCount} Item${openIssueCount === 1 ? '' : 's'} Flagged`
            : 'N/A',
      non_serviceable_items: 'N/A',
    },
    billing,
    payment: buildPaymentPayload(order, billing, payments),
    timestamps: buildOrderTimestamps(order),
  };
};

export const cancelAdminOrderService = async (orderId) => {
  const numericId = Number(orderId);
  if (!Number.isInteger(numericId) || numericId <= 0) {
    throw { status: 400, message: 'Invalid order id' };
  }

  const existing = await sql.query(
    `SELECT id, status FROM orders WHERE id = $1 AND status <> 'draft'`,
    [numericId],
  );

  if (existing.rows.length === 0) {
    throw { status: 404, message: 'Order not found' };
  }

  const currentStatus = existing.rows[0].status;
  if (currentStatus === 'cancelled') {
    throw { status: 400, message: 'Order is already cancelled' };
  }
  if (currentStatus === 'delivered') {
    throw { status: 400, message: 'Delivered orders cannot be cancelled' };
  }

  const { rows } = await sql.query(
    `
    UPDATE orders
    SET status = 'cancelled', cancelled_at = NOW(), updated_at = NOW()
    WHERE id = $1
    RETURNING id, status, cancelled_at, updated_at
    `,
    [numericId],
  );

  const order = rows[0];
  return {
    order_id: order.id,
    status: order.status,
    cancelled_at: order.cancelled_at,
    updated_at: order.updated_at,
  };
};
