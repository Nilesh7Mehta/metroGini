/**
 * Sequential user invoice numbers in payment-completion order.
 * Format: INV-ORD-{n} (same as legacy). Existing paid rows keep INV-ORD-{order.id}.
 */

const SERIES = "ORD";
const PREFIX = "INV-ORD-";

export const formatOrderInvoiceNumber = (seq) => `${PREFIX}${Number(seq)}`;

/**
 * Assign invoice_number once when an order becomes paid.
 * Safe under concurrency via counter row lock.
 * @returns {Promise<string|null>} assigned or existing invoice number
 */
export const allocateOrderInvoiceNumber = async (db, orderId) => {
  const id = Number(orderId);
  if (!Number.isInteger(id) || id <= 0) return null;

  const { rows: existing } = await db.query(
    `SELECT invoice_number, payment_status
     FROM orders
     WHERE id = $1
     FOR UPDATE`,
    [id],
  );

  const order = existing[0];
  if (!order) return null;

  if (order.invoice_number && String(order.invoice_number).trim()) {
    return String(order.invoice_number).trim();
  }

  // Only issue numbers for paid orders
  if (String(order.payment_status || "").toLowerCase() !== "paid") {
    return null;
  }

  // Seed from highest existing suffix so we never collide with legacy INV-ORD-{order.id}.
  await db.query(
    `INSERT INTO order_invoice_counters (series, last_value, updated_at)
     SELECT
       $1,
       COALESCE(
         (
           SELECT MAX(
             CASE
               WHEN invoice_number ~ '^INV-ORD-[0-9]+$'
                 THEN SUBSTRING(invoice_number FROM '([0-9]+)$')::bigint
               ELSE NULL
             END
           )
           FROM orders
           WHERE invoice_number IS NOT NULL
         ),
         0
       ),
       NOW()
     ON CONFLICT (series) DO NOTHING`,
    [SERIES],
  );

  const { rows: counterRows } = await db.query(
    `UPDATE order_invoice_counters
     SET last_value = last_value + 1,
         updated_at = NOW()
     WHERE series = $1
     RETURNING last_value`,
    [SERIES],
  );

  const seq = Number(counterRows[0]?.last_value);
  if (!Number.isFinite(seq) || seq <= 0) {
    throw { status: 500, message: "Failed to allocate invoice number" };
  }

  const invoiceNumber = formatOrderInvoiceNumber(seq);

  const { rows: updated } = await db.query(
    `UPDATE orders
     SET invoice_number = $2,
         updated_at = NOW()
     WHERE id = $1
       AND invoice_number IS NULL
     RETURNING invoice_number`,
    [id, invoiceNumber],
  );

  // Race: another txn assigned first
  if (!updated[0]?.invoice_number) {
    const { rows: again } = await db.query(
      `SELECT invoice_number FROM orders WHERE id = $1`,
      [id],
    );
    return again[0]?.invoice_number
      ? String(again[0].invoice_number).trim()
      : invoiceNumber;
  }

  return String(updated[0].invoice_number).trim();
};

/** Resolve display id: stored number, or legacy INV-ORD-{id} if missing. */
export const resolveOrderInvoiceId = (order) => {
  if (order?.invoice_number && String(order.invoice_number).trim()) {
    return String(order.invoice_number).trim();
  }
  if (order?.id != null) {
    return formatOrderInvoiceNumber(order.id);
  }
  return null;
};
