import {
  bulkDownloadAdminInvoicesService,
  downloadAdminInvoiceService,
  listAdminInvoicesService,
} from "../../services/admin/adminInvoice.service.js";

export const listAdminInvoices = async (req, res, next) => {
  try {
    const data = await listAdminInvoicesService(req.query);
    return res.status(200).json({ success: true, data });
  } catch (err) {
    if (err.status) {
      return res
        .status(err.status)
        .json({ success: false, message: err.message });
    }
    next(err);
  }
};

export const downloadAdminInvoice = async (req, res, next) => {
  try {
    const file = await downloadAdminInvoiceService(req.params.orderId);
    res.setHeader("Content-Type", "application/pdf");
    res.setHeader(
      "Content-Disposition",
      `attachment; filename="${file.filename}"`,
    );
    return res.download(file.absPath, file.filename);
  } catch (err) {
    if (err.status) {
      return res
        .status(err.status)
        .json({ success: false, message: err.message });
    }
    next(err);
  }
};

export const bulkDownloadAdminInvoices = async (req, res, next) => {
  try {
    const orderIds = req.body?.order_ids ?? req.body?.orderIds ?? [];
    const { stream, filename } = await bulkDownloadAdminInvoicesService(orderIds);

    res.setHeader("Content-Type", "application/zip");
    res.setHeader(
      "Content-Disposition",
      `attachment; filename="${filename}"`,
    );
    stream.pipe(res);
  } catch (err) {
    if (err.status) {
      return res
        .status(err.status)
        .json({ success: false, message: err.message });
    }
    next(err);
  }
};
