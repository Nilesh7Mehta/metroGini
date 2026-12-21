import sql from '../../config/db.js';
import { getPickupShiftConfig } from '../common/pickupShiftSlots.service.js';
import {
  orderZoneCityFilterSql,
  resolveGeoFilters,
} from '../../utils/adminGeoFilter.util.js';
import { buildOrderBillingPayload } from '../../utils/orderBilling.util.js';
import { paginateArray } from '../../utils/pagination.util.js';

const VALID_PERIODS = ['today', 'yesterday', 'week', 'month'];
const VALID_PAYMENT_STATUSES = [
  'paid',
  'partially_paid',
  'pending',
  'failed',
  'refunded',
];
const GST_RATE = 0.18;

// Vendor has confirmed the order: weight for wash-by-kilo, piece count for dry clean (service 2).
const VENDOR_CONFIRMED_SQL = `(
  CASE
    WHEN o.service_id = 2 THEN COALESCE(o.actual_clothes_count, 0) > 0
    ELSE COALESCE(o.actual_weight, 0) > 0
  END
)`;

const formatDate = (date) => date.toLocaleDateString('en-CA');

const getDateRange = (period) => {
  const now = new Date();

  if (period === 'yesterday') {
    const yesterday = new Date(now);
    yesterday.setDate(now.getDate() - 1);
    const day = formatDate(yesterday);
    return { start: day, end: day };
  }

  if (period === 'week') {
    const day = now.getDay();
    const diffToMonday = (day + 6) % 7;
    const monday = new Date(now);
    monday.setDate(now.getDate() - diffToMonday);
    const sunday = new Date(monday);
    sunday.setDate(monday.getDate() + 6);
    return { start: formatDate(monday), end: formatDate(sunday) };
  }

  if (period === 'month') {
    const firstDay = new Date(now.getFullYear(), now.getMonth(), 1);
    const lastDay = new Date(now.getFullYear(), now.getMonth() + 1, 0);
    return { start: formatDate(firstDay), end: formatDate(lastDay) };
  }

  const today = formatDate(now);
  return { start: today, end: today };
};

const resolveFilters = (query = {}) => {
  const dateFrom = query.date_from;
  const dateTo = query.date_to;

  if (
    dateFrom &&
    dateTo &&
    /^\d{4}-\d{2}-\d{2}$/.test(dateFrom) &&
    /^\d{4}-\d{2}-\d{2}$/.test(dateTo)
  ) {
    return {
      start: dateFrom,
      end: dateTo,
      period: VALID_PERIODS.includes(query.period) ? query.period : 'custom',
      paymentStatus: query.payment_status || null,
      method: query.method || null,
    };
  }

  const period = VALID_PERIODS.includes(query.period) ? query.period : 'today';
  const { start, end } = getDateRange(period);

  return {
    start,
    end,
    period,
    paymentStatus: query.payment_status || null,
    method: query.method || null,
  };
};

const formatDateLabel = (start, end) => {
  const labelOptions = {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  };

  const startDate = new Date(`${start}T12:00:00`);

  if (start === end) {
    return startDate.toLocaleDateString('en-GB', labelOptions);
  }

  const endDate = new Date(`${end}T12:00:00`);
  const startPart = startDate.toLocaleDateString('en-GB', {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  });
  const endPart = endDate.toLocaleDateString('en-GB', labelOptions);
  return `${startPart} - ${endPart}`;
};

const isExpressOrder = (serviceTypeName) =>
  typeof serviceTypeName === 'string' &&
  serviceTypeName.toLowerCase().includes('express');

const getServiceKey = (order) =>
  (order?.service_code ? String(order.service_code).trim().toLowerCase() : null) ||
  'wash_by_kilo';

const formatCustomerId = (userId) => `CUST${String(userId).padStart(3, '0')}`;

const formatOrderId = (order) =>
  order.order_code || `ORD-${String(order.id).padStart(3, '0')}`;

const normalizeMethod = (method) => {
  if (!method) return null;
  return String(method).trim().toLowerCase().replace(/\s+/g, '_');
};

const formatPaymentDate = (paidAt) => {
  if (!paidAt) return null;
  const date = new Date(paidAt);
  return date.toLocaleDateString('en-GB', {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  });
};

const getOrderAmount = (order) =>
  Math.round(Number(order.final_total ?? order.estimated_total ?? 0));

const getAdvanceAmount = (order) =>
  Math.round(Number(order.advance_amount || 0));

const splitGrossNetGst = (grossAmount) => {
  const gross = Math.round(Number(grossAmount || 0));
  const gst = Math.round((gross * GST_RATE) / (1 + GST_RATE));
  return {
    gross_revenue: gross,
    gst_18: gst,
    net_revenue: gross - gst,
  };
};

const matchesPaymentStatusFilter = (order, paymentStatus) => {
  if (!paymentStatus) return true;
  return String(order.payment_status || 'pending').toLowerCase() === paymentStatus;
};

const fetchOrders = async (
  start,
  end,
  pickupShiftSlotIds,
  method,
  pincodeGroupId,
  cityId,
) => {
  const params = [start, end, pickupShiftSlotIds, pincodeGroupId, cityId];
  let methodClause = '';

  if (method) {
    params.push(normalizeMethod(method));
    methodClause = `
      AND EXISTS (
        SELECT 1
        FROM payments p
        WHERE p.order_id = o.id
          AND LOWER(REPLACE(COALESCE(p.payment_method, ''), ' ', '_')) = $${params.length}
      )
    `;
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
      o.service_id,
      s.code AS service_code,
      s.name AS service_name,
      o.payment_status,
      o.invoice_number,
      o.pickup_slot_id,
      o.pickup_date,
      o.created_at,
      o.final_total,
      o.estimated_total,
      o.actual_weight,
      o.actual_clothes_count,
      o.estimated_weight_min,
      o.estimated_weight_max,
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
      o.payment_completed_at,
      st.name AS service_type_name,
      lp.payment_method AS latest_payment_method,
      lp.paid_at AS latest_paid_at,
      lp.transaction_id AS latest_transaction_id,
      lp.payment_row_id AS latest_payment_row_id,
      COALESCE(ap.advance_amount, 0) AS advance_amount,
      pg.id AS zone_id,
      pg.group_code AS zone_code,
      pg.name AS zone_name
    FROM orders o
    LEFT JOIN users u ON u.id = o.user_id
    LEFT JOIN services s ON s.id = o.service_id
    LEFT JOIN service_types st ON st.id = o.service_type_id
    LEFT JOIN coupons c ON c.id = o.applied_coupon_id
    LEFT JOIN user_address_details uad ON uad.id = o.address_id
    LEFT JOIN pincodes p ON p.pincode = uad.pincode
    LEFT JOIN pincode_groups pg ON pg.id = p.pincode_group_id
    LEFT JOIN LATERAL (
      SELECT payment_method, paid_at, transaction_id, id AS payment_row_id
      FROM payments
      WHERE order_id = o.id
        AND status = 'success'
      ORDER BY paid_at DESC NULLS LAST, id DESC
      LIMIT 1
    ) lp ON TRUE
    LEFT JOIN LATERAL (
      SELECT COALESCE(SUM(amount), 0) AS advance_amount
      FROM payments
      WHERE order_id = o.id
        AND payment_type = 'advance'
        AND status = 'success'
    ) ap ON TRUE
    WHERE o.pickup_date BETWEEN $1::date AND $2::date
      AND o.pickup_slot_id = ANY($3::int[])
      AND o.status NOT IN ('draft', 'cancelled')
      AND ${orderZoneCityFilterSql(4, 5)}
      ${methodClause}
    ORDER BY COALESCE(o.booked_at, o.created_at) DESC, o.id DESC
    `,
    params,
  );

  return rows;
};

const fetchTopStats = async (start, end, pincodeGroupId, cityId) => {
  const { rows } = await sql.query(
    `
    WITH period_orders AS (
      SELECT
        o.id,
        o.final_total,
        o.estimated_total,
        o.status,
        o.payment_status,
        COALESCE(ps.advance_sum, 0) AS advance_sum,
        COALESCE(ps.refunded_sum, 0) AS refunded_sum
      FROM orders o
      LEFT JOIN user_address_details uad ON uad.id = o.address_id
      LEFT JOIN pincodes p ON p.pincode = uad.pincode
      LEFT JOIN pincode_groups pg ON pg.id = p.pincode_group_id
      LEFT JOIN (
        SELECT
          order_id,
          SUM(amount) FILTER (
            WHERE status = 'success' AND payment_type = 'advance'
          ) AS advance_sum,
          SUM(amount) FILTER (
            WHERE status = 'refunded' OR payment_type = 'refund'
          ) AS refunded_sum
        FROM payments
        GROUP BY order_id
      ) ps ON ps.order_id = o.id
      WHERE o.pickup_date BETWEEN $1::date AND $2::date
        AND o.status NOT IN ('draft', 'cancelled')
        AND ${orderZoneCityFilterSql(3, 4)}
        AND ${VENDOR_CONFIRMED_SQL}
    )
    SELECT
      COUNT(*)::int AS total_orders,

      COALESCE(SUM(COALESCE(final_total, estimated_total, 0)), 0) AS gross_revenue,

      COALESCE(SUM(
        CASE
          WHEN payment_status = 'paid' THEN COALESCE(final_total, estimated_total, 0)
          WHEN payment_status = 'partially_paid' THEN advance_sum
          ELSE 0
        END
      ), 0) AS payments_received,

      COALESCE(SUM(
        CASE
          WHEN payment_status = 'pending' THEN COALESCE(final_total, estimated_total, 0)
          WHEN payment_status = 'partially_paid' THEN GREATEST(
            0,
            COALESCE(final_total, estimated_total, 0) - advance_sum
          )
          ELSE 0
        END
      ), 0) AS pending_payments,

      COALESCE(SUM(
        CASE
          WHEN payment_status = 'refunded' THEN COALESCE(final_total, estimated_total, 0)
          ELSE refunded_sum
        END
      ), 0) AS refunds_adjustments
    FROM period_orders
    `,
    [start, end, pincodeGroupId, cityId],
  );

  const row = rows[0] || {};
  const { gross_revenue, gst_18, net_revenue } = splitGrossNetGst(row.gross_revenue);

  return [
    { key: 'total_orders', value: String(row.total_orders || 0) },
    { key: 'net_revenue', value: String(net_revenue) },
    { key: 'gross_revenue', value: String(gross_revenue) },
    { key: 'gst_18', value: String(gst_18) },
    {
      key: 'payments_received',
      value: String(Math.round(Number(row.payments_received || 0))),
    },
    {
      key: 'pending_payments',
      value: String(Math.round(Number(row.pending_payments || 0))),
    },
    {
      key: 'refunds_adjustments',
      value: String(Math.round(Number(row.refunds_adjustments || 0))),
    },
  ];
};

const toDateStr = (value) => {
  if (value == null) return null;
  if (value instanceof Date) return formatDate(value);
  const raw = String(value);
  return /^\d{4}-\d{2}-\d{2}/.test(raw) ? raw.slice(0, 10) : null;
};

const toIsoDateTime = (value) => {
  if (value == null || value === '') return null;
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  return date.toISOString();
};

const formatPaymentId = (order) => {
  const tx = String(order.latest_transaction_id || '').trim();
  if (tx) return tx;
  if (order.latest_payment_row_id != null) {
    return `PAY-${String(order.latest_payment_row_id).padStart(3, '0')}`;
  }
  return null;
};

const mapTransaction = (order) => {
  const paymentStatus = String(order.payment_status || 'pending').toLowerCase();
  const billing = buildOrderBillingPayload(order);
  const finalAmount = Math.round(Number(billing.total_amount || getOrderAmount(order)));
  const gstAmount = Math.round(Number(billing.gst || 0));
  const couponCode = order.coupon_code || null;
  const couponDiscount = Math.round(
    Number(billing.pricing_summary?.coupon_discount || 0),
  );
  const advanceAmount = getAdvanceAmount(order);
  const remainingAmount = Math.max(0, finalAmount - advanceAmount);
  const createdAt =
    order.payment_completed_at || order.latest_paid_at || order.created_at || order.pickup_date;

  return {
    id: Number(order.id),
    payment_id: formatPaymentId(order),
    invoice_id:
      paymentStatus === 'paid'
        ? order.invoice_number || `INV-ORD-${order.id}`
        : null,
    order_id: formatOrderId(order),
    order_ref: Number(order.id),
    order_db_id: Number(order.id),
    customer_id: formatCustomerId(order.user_id),
    customer_name: order.customer_name || null,
    clothes_confirmed: Number(order.actual_clothes_count) > 0,
    actual_clothes_count:
      order.actual_clothes_count != null
        ? Number(order.actual_clothes_count)
        : null,
    receiver_name: order.receiver_name || null,
    receiver_contact_number: order.receiver_contact_number || null,
    service_type: getServiceKey(order),
    service_name: order.service_name || null,
    service_category: isExpressOrder(order.service_type_name) ? 'express' : 'regular',
    amount: finalAmount,
    remaining:
      paymentStatus === 'partially_paid' || paymentStatus === 'pending'
        ? remainingAmount
        : paymentStatus === 'paid'
          ? 0
          : remainingAmount,
    payment_status: paymentStatus,
    method: normalizeMethod(order.latest_payment_method),
    date: toDateStr(createdAt) || formatPaymentDate(createdAt),
    created_at: toIsoDateTime(createdAt),
    confirmed_weight:
      order.actual_weight != null ? Number(order.actual_weight) : null,
    actual_weight:
      order.actual_weight != null ? Number(order.actual_weight) : null,
    coupon_applied: couponCode,
    coupon_code: couponCode,
    discount_type: couponCode ? order.discount_type || null : null,
    discount_value:
      couponCode && order.discount_value != null ? parseFloat(order.discount_value) : null,
    discounted_amount: couponDiscount,
    coupon_discount: couponDiscount,
    gst: gstAmount,
    gst_amount: gstAmount,
    final_amount: finalAmount,
    total_amount: finalAmount,
    zone_id: order.zone_id != null ? Number(order.zone_id) : null,
    zone_code: order.zone_code || null,
    zone_name: order.zone_name || null,
  };
};

export const getAdminPaymentsService = async (query = {}) => {
  const filters = resolveFilters(query);

  if (
    filters.paymentStatus &&
    !VALID_PAYMENT_STATUSES.includes(filters.paymentStatus)
  ) {
    throw { status: 400, message: 'Invalid payment_status filter' };
  }

  const geoFilter = await resolveGeoFilters(query);
  const { pickupShiftSlotIds } = await getPickupShiftConfig();

  const orders = await fetchOrders(
    filters.start,
    filters.end,
    pickupShiftSlotIds,
    filters.method,
    geoFilter.pincode_group_id,
    geoFilter.city_id,
  );

  const filteredOrders = orders.filter((row) =>
    matchesPaymentStatusFilter(row, filters.paymentStatus),
  );

  const topStats = await fetchTopStats(
    filters.start,
    filters.end,
    geoFilter.pincode_group_id,
    geoFilter.city_id,
  );

  const transactions = filteredOrders.map(mapTransaction);
  const { items: pageTransactions, pagination } = paginateArray(
    transactions,
    query,
  );

  return {
    period: filters.period === 'custom' ? 'today' : filters.period,
    date_label: formatDateLabel(filters.start, filters.end),
    filters: {
      period: filters.period === 'custom' ? 'today' : filters.period,
      date_from: filters.start,
      date_to: filters.end,
      payment_status: filters.paymentStatus,
      method: filters.method,
      pincode_group_id: geoFilter.pincode_group_id,
      zone_id: geoFilter.zone_id,
      zone_code: geoFilter.zone_code,
      zone_name: geoFilter.zone_name,
      city_id: geoFilter.city_id,
      city_name: geoFilter.city_name,
    },
    top_stats: topStats,
    transactions: pageTransactions,
    pagination,
  };
};
