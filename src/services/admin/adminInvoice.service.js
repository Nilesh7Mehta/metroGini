import { createRequire } from "module";
import { PassThrough } from "stream";

const require = createRequire(import.meta.url);
const archiver = require("archiver");

import sql from "../../config/db.js";
import {
  ORDER_ZONE_JOINS,
  orderZoneCityFilterSql,
  resolveGeoFilters,
} from "../../utils/adminGeoFilter.util.js";
import {
  buildPaginationMeta,
  parsePagination,
} from "../../utils/pagination.util.js";
import { ensureUserOrderInvoiceFile } from "../../utils/userOrderInvoice.util.js";

const VALID_PERIODS = ["today", "yesterday", "week", "month"];
const BULK_MAX = 100;

const formatDate = (date) => date.toLocaleDateString("en-CA");

const getDateRange = (period) => {
  const now = new Date();

  if (period === "yesterday") {
    const yesterday = new Date(now);
    yesterday.setDate(now.getDate() - 1);
    const day = formatDate(yesterday);
    return { start: day, end: day };
  }

  if (period === "week") {
    const day = now.getDay();
    const diffToMonday = (day + 6) % 7;
    const monday = new Date(now);
    monday.setDate(now.getDate() - diffToMonday);
    const sunday = new Date(monday);
    sunday.setDate(monday.getDate() + 6);
    return { start: formatDate(monday), end: formatDate(sunday) };
  }

  if (period === "month") {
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
      period: VALID_PERIODS.includes(query.period) ? query.period : "custom",
    };
  }

  const period = VALID_PERIODS.includes(query.period) ? query.period : "today";
  const { start, end } = getDateRange(period);
  return { start, end, period };
};

const mapInvoiceRow = (row) => {
  const orderId = Number(row.order_id);
  const invoiceId =
    (row.invoice_number && String(row.invoice_number).trim()) ||
    (String(row.payment_status || "").toLowerCase() === "paid"
      ? `INV-ORD-${orderId}`
      : null);

  const fileStem = invoiceId
    ? String(invoiceId).replace(/[^\w.-]+/g, "_")
    : `order-${orderId}`;

  return {
    order_id: orderId,
    order_code: row.order_code || null,
    invoice_id: invoiceId,
    invoice_url: `/uploads/order-invoices/${fileStem}.pdf`,
    customer_name: row.customer_name || "—",
    customer_mobile: row.customer_mobile || "—",
    customer_id: row.customer_id ?? null,
    order_status: row.order_status || "—",
    payment_status: row.payment_status || "—",
    final_total: row.final_total != null ? Number(row.final_total) : null,
    payment_completed_at: row.payment_completed_at || null,
    booked_at: row.booked_at || null,
    created_at: row.created_at || null,
    pickup_date: row.pickup_date || null,
  };
};

/**
 * Admin invoice list.
 * GET /admin/invoices?period=&date_from=&date_to=&payment_status=&order_status=&search=&city_id=&zone_id=&page=&limit=
 */
export const listAdminInvoicesService = async (query = {}) => {
  const { start, end, period } = resolveFilters(query);
  const { page, limit, offset } = parsePagination(query);
  const geo = await resolveGeoFilters(query);

  // Invoices are issued only after full payment.
  const orderStatus = String(query.order_status || "").trim().toLowerCase();
  const search = String(query.search || "").trim();

  const params = [start, end, geo.pincode_group_id, geo.city_id];
  let where = `
    WHERE o.status NOT IN ('draft', 'cancelled')
      AND LOWER(o.payment_status) = 'paid'
      AND COALESCE(
        o.payment_completed_at::date,
        o.booked_at::date,
        o.created_at::date
      ) BETWEEN $1::date AND $2::date
      AND ${orderZoneCityFilterSql(3, 4)}
  `;

  if (orderStatus) {
    params.push(orderStatus);
    where += ` AND LOWER(o.status) = $${params.length}`;
  }

  if (search) {
    params.push(`%${search}%`);
    const searchIdx = params.length;
    const digits = search.replace(/\D/g, "");
    let orderIdClause = "";
    if (digits) {
      params.push(digits);
      orderIdClause = ` OR o.id::text = $${params.length}`;
    }
    where += ` AND (
      u.full_name ILIKE $${searchIdx}
      OR u.mobile ILIKE $${searchIdx}
      OR o.order_code ILIKE $${searchIdx}
      OR o.invoice_number ILIKE $${searchIdx}
      OR o.id::text ILIKE $${searchIdx}
      ${orderIdClause}
    )`;
  }

  const fromSql = `
    FROM orders o
    LEFT JOIN users u ON u.id = o.user_id
    ${ORDER_ZONE_JOINS}
  `;

  const countResult = await sql.query(
    `SELECT COUNT(*)::int AS total ${fromSql} ${where}`,
    params,
  );
  const total = countResult.rows[0]?.total || 0;

  const listParams = [...params, limit, offset];
  const { rows } = await sql.query(
    `
    SELECT
      o.id AS order_id,
      o.order_code,
      o.invoice_number,
      o.status AS order_status,
      o.payment_status,
      o.final_total,
      o.payment_completed_at,
      o.booked_at,
      o.created_at,
      o.pickup_date,
      u.id AS customer_id,
      u.full_name AS customer_name,
      u.mobile AS customer_mobile
    ${fromSql}
    ${where}
    ORDER BY COALESCE(o.payment_completed_at, o.booked_at, o.created_at) DESC, o.id DESC
    LIMIT $${listParams.length - 1} OFFSET $${listParams.length}
    `,
    listParams,
  );

  return {
    invoices: rows.map(mapInvoiceRow),
    filters: {
      period,
      date_from: start,
      date_to: end,
      payment_status: "paid",
      order_status: orderStatus || null,
      search: search || null,
      city_id: geo.city_id,
      zone_id: geo.pincode_group_id,
    },
    pagination: buildPaginationMeta(total, page, limit),
  };
};

export const downloadAdminInvoiceService = async (orderId) => {
  const id = Number(orderId);
  if (!Number.isInteger(id) || id <= 0) {
    throw { status: 400, message: "Invalid order id" };
  }

  const { rows } = await sql.query(
    `SELECT id, payment_status FROM orders WHERE id = $1`,
    [id],
  );
  const order = rows[0];
  if (!order) {
    throw { status: 404, message: "Order not found" };
  }
  if (String(order.payment_status || "").toLowerCase() !== "paid") {
    throw {
      status: 400,
      message: "Invoice is available only after the order is fully paid",
    };
  }

  // Reuse cached PDF — do not force-regenerate (avoids rewriting historical amounts)
  const invoice = await ensureUserOrderInvoiceFile(id, { force: false });
  return {
    absPath: invoice.absPath,
    filename:
      invoice.filename ||
      `${String(invoice.invoice_id || `INV-ORD-${id}`).replace(/[^\w.-]+/g, "_")}.pdf`,
    invoice_id: invoice.invoice_id,
  };
};

/**
 * Build a ZIP stream of invoice PDFs for the given order ids.
 */
export const bulkDownloadAdminInvoicesService = async (orderIds = []) => {
  const ids = [
    ...new Set(
      (Array.isArray(orderIds) ? orderIds : [])
        .map((value) => Number(value))
        .filter((id) => Number.isInteger(id) && id > 0),
    ),
  ].slice(0, BULK_MAX);

  if (ids.length === 0) {
    throw { status: 400, message: "Select at least one order" };
  }

  const files = [];
  for (const id of ids) {
    try {
      const { rows } = await sql.query(
        `SELECT payment_status FROM orders WHERE id = $1`,
        [id],
      );
      if (String(rows[0]?.payment_status || "").toLowerCase() !== "paid") {
        continue;
      }
      // Reuse cached PDF — do not force-regenerate (avoids rewriting historical amounts)
      const invoice = await ensureUserOrderInvoiceFile(id, { force: false });
      const entryName =
        invoice.filename ||
        `${String(invoice.invoice_id || `INV-ORD-${id}`).replace(/[^\w.-]+/g, "_")}.pdf`;
      files.push({ absPath: invoice.absPath, entryName });
    } catch (error) {
      console.error(
        `[admin invoices] bulk skip order ${id}:`,
        error?.message || error,
      );
    }
  }

  if (files.length === 0) {
    throw {
      status: 404,
      message: "No invoices could be generated for the selection",
    };
  }

  const passThrough = new PassThrough();
  const archive = archiver("zip", { zlib: { level: 9 } });
  archive.on("error", (err) => {
    passThrough.destroy(err);
  });
  archive.pipe(passThrough);

  for (const file of files) {
    archive.file(file.absPath, { name: file.entryName });
  }

  await archive.finalize();

  return {
    stream: passThrough,
    filename: `invoices-${formatDate(new Date())}.zip`,
    count: files.length,
  };
};
