/** 100% (or more) percentage coupon: user pays nothing. */
export const isFullOffCoupon = (order = {}, grossTotal = null) => {
  const hasCoupon = Boolean(order.coupon_id || order.applied_coupon_id);
  if (!hasCoupon) return false;
  if (String(order.discount_type || '').toLowerCase() !== 'percentage') {
    return false;
  }
  if (Number(order.discount_value) < 100) return false;

  if (grossTotal == null) return true;

  const gross = Number(grossTotal);
  const minAmount = Number(order.minimum_amount_value || 0);
  const maxRaw = order.maximum_amount_value;
  const maxAmount = Number(maxRaw);
  // 0 / null / empty = no max (column is non-nullable; 0 means uncapped)
  const hasMax =
    maxRaw != null &&
    maxRaw !== '' &&
    !Number.isNaN(maxAmount) &&
    maxAmount > 0;
  const withinMin = gross >= minAmount;
  const withinMax = !hasMax || gross <= maxAmount;
  return withinMin && withinMax;
};

export const resolveCouponWeight = (order = {}) => {
  if (order.actual_weight != null && order.actual_weight !== '') {
    return Number(order.actual_weight);
  }
  const min = Number(order.estimated_weight_min || 0);
  const max = Number(order.estimated_weight_max || 0);
  if (min || max) {
    return (min + max) / 2;
  }
  return 0;
};

export const applyCouponDiscount = (grossTotal, order = {}) => {
  const gross = Number(grossTotal);
  let discount = 0;
  const hasCoupon = order.coupon_id || order.applied_coupon_id;
  const minAmount = Number(order.minimum_amount_value || 0);
  const maxRaw = order.maximum_amount_value;
  const maxAmount = Number(maxRaw);
  // 0 / null / empty = no max (column is non-nullable; 0 means uncapped)
  const hasMax =
    maxRaw != null &&
    maxRaw !== '' &&
    !Number.isNaN(maxAmount) &&
    maxAmount > 0;
  const withinMin = gross >= minAmount;

  if (hasCoupon && withinMin) {
    if (order.discount_type === 'percentage') {
      discount = (gross * Number(order.discount_value)) / 100;
    } else if (order.discount_type === 'flat') {
      discount = Number(order.discount_value);
    } else if (order.discount_type === 'per_kg') {
      discount = resolveCouponWeight(order) * Number(order.discount_value);
    }

    // maximum_amount_value = max discount in ₹, not a max bill amount
    if (hasMax && discount > maxAmount) {
      discount = maxAmount;
    }
  }

  let net_total = Math.round(gross - discount);
  if (net_total < 0) {
    discount = gross;
    net_total = 0;
  }

  return {
    gross_total: Math.round(gross),
    discount: Math.round(discount),
    net_total,
  };
};

export const applyGst = (subtotal) => {
  const amount = Math.round(Number(subtotal) || 0);
  const gst = Math.round(amount * 0.18);

  return {
    subtotal_before_gst: amount,
    gst,
    final_total: amount + gst,
  };
};

/** Split total GST into CGST + SGST (9% + 9%). */
export const splitGstComponents = (gstAmount, rate = 18) => {
  const gst = Math.round(Number(gstAmount) || 0);
  const halfRate = rate / 2;
  const cgst = Math.floor(gst / 2);
  const sgst = gst - cgst;
  return {
    gst,
    gst_rate: rate,
    cgst,
    sgst,
    cgst_rate: halfRate,
    sgst_rate: halfRate,
  };
};

export const calculateOrderPricing = (order) => {
  const isBucket = Boolean(order?.bucket_id);

  if (isBucket) {
    const gross_total = Math.round(Number(order.estimated_total || 0));
    const avg_weight =
      (Number(order.estimated_weight_min) + Number(order.estimated_weight_max)) /
      2;
    const { discount, net_total } = applyCouponDiscount(gross_total, order);
    const { gst, final_total } = applyGst(net_total);

    return {
      avg_weight,
      service_charge: gross_total,
      type_extra: 0,
      flat_fee: 0,
      peak_charge: 0,
      gross_total,
      bucket_price: gross_total,
      subtotal_before_gst: net_total,
      discount,
      gst,
      final_total,
      advance_payment: 0,
      remaining_payment: final_total,
      base_price_per_kg: order.base_price_per_kg,
      is_bucket_order: true,
    };
  }
 
  // 🧮 Weight calculation
  const avg_weight =
    (Number(order.estimated_weight_min) +
     Number(order.estimated_weight_max)) / 2;

  const service_charge = Math.round(
    avg_weight * Number(order.base_price_per_kg),
  );

  const type_extra = Math.round(
    avg_weight * Number(order.extra_price_per_kg),
  );

  const flat_fee = Math.round(Number(order.flat_fee) || 0);

  const peak_charge = order.is_peak
    ? Math.round(Number(order.peak_extra_charge) || 0)
    : 0;

  const gross_total = service_charge + type_extra + flat_fee + peak_charge;

  const { discount, net_total: final_total } = applyCouponDiscount(
    gross_total,
    order,
  );

  // No advance at booking — keys kept for API compatibility
  const advance_payment = 0;
  const remaining_payment = final_total;

  return {
    avg_weight,
    service_charge,
    type_extra,
    flat_fee,
    peak_charge,
    gross_total,
    discount,
    final_total,
    advance_payment,
    remaining_payment,
    base_price_per_kg: order.base_price_per_kg,
    is_bucket_order: false,
  };
};