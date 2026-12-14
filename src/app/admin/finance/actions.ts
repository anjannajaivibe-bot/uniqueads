"use server";

import { submitForm, ValidationError } from "@/lib/submit-form";
import { documentTotals, lineAmount } from "@/lib/pricing";


import { randomUUID } from "node:crypto";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { sql } from "@/lib/db";
import { ACCESS, requireRoles } from "@/lib/auth/permissions";

type InvoiceItemInput = {
  description: string;
  quantity: number;
  unit: string | null;
  rate: number;
};

function clean(value: FormDataEntryValue | null) {
  const text = String(value ?? "").trim();
  return text || null;
}

function money(value: unknown) {
  const text = String(value ?? "0").trim();
  if (!/^\d+(?:\.\d{1,2})?$/.test(text) || Number(text) >= 1e12) {
    throw new ValidationError("Enter a nonnegative amount with at most two decimal places.");
  }
  return Number(text);
}

function invoiceNo() {
  return `UA-INV-${new Date().getFullYear()}-${randomUUID().slice(0, 6).toUpperCase()}`;
}

function paymentNo() {
  return `UA-RCP-${new Date().getFullYear()}-${randomUUID().slice(0, 6).toUpperCase()}`;
}

function expenseNo() {
  return `UA-EXP-${new Date().getFullYear()}-${randomUUID().slice(0, 6).toUpperCase()}`;
}

function parseItems(raw: string | null): InvoiceItemInput[] {
  if (!raw) throw new ValidationError("At least one invoice item is required.");

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new ValidationError("Invoice items are invalid.");
  }

  if (!Array.isArray(parsed) || parsed.length < 1 || parsed.length > 50) {
    throw new ValidationError("Invoice must contain between 1 and 50 items.");
  }

  return parsed.map((item: any) => {
    const description = String(item?.description ?? "").trim();
    const quantity = money(item?.quantity);
    if (item?.rate == null) throw new ValidationError("Every item needs a rate.");
    const rate = money(item.rate);
    const unit = String(item?.unit ?? "").trim() || null;

    if (quantity >= 1e10 || rate >= 1e10) throw new ValidationError("Quantity or rate is too large.");
    if (!description) throw new ValidationError("Every invoice item needs a description.");
    if (quantity <= 0) throw new ValidationError("Every invoice item needs a quantity greater than zero.");

    return { description, quantity, rate, unit };
  });
}

async function logActivity(
  actorUserId: string,
  entityType: string,
  entityId: string,
  action: string,
  description: string,
  metadata: Record<string, unknown> = {}
) {
  await sql`
    INSERT INTO activity_logs (
      actor_user_id,
      action,
      entity_type,
      entity_id,
      description,
      metadata
    ) VALUES (
      ${actorUserId},
      ${action},
      ${entityType},
      ${entityId}::uuid,
      ${description},
      ${JSON.stringify(metadata)}
    )
  `;
}

export async function createInvoice(formData: FormData) {
  return submitForm(() => createInvoiceImpl(formData));
}

async function createInvoiceImpl(formData: FormData) {
  const currentUser = await requireRoles(ACCESS.finance);

  const orderId = clean(formData.get("order_id"));
  if (!orderId) throw new ValidationError("Order is required.");

  const orderRows = await sql`
    SELECT
      o.id,
      o.order_no,
      o.customer_id,
      o.advance_received,
      (SELECT COALESCE(sum(amount),0) FROM customer_payments WHERE order_id=o.id AND invoice_id IS NULL) AS unallocated,
      EXISTS (SELECT 1 FROM customer_payments WHERE order_id=o.id) AS has_receipts
    FROM orders o
    WHERE o.id = ${orderId}::uuid
      AND o.status <> 'cancelled'
    LIMIT 1
  `;

  const order = orderRows[0] as any;
  if (!order) throw new ValidationError("Order not found.");

  const items = parseItems(clean(formData.get("items_json")));
  const discountAmount = money(clean(formData.get("discount_amount")));
  const taxMode = clean(formData.get("tax_mode")) ?? "none";

  if (!["intra_18", "inter_18", "none"].includes(taxMode)) throw new ValidationError("Invalid GST mode.");
  const { subtotal, safeDiscount, taxable: taxableAmount, cgst: cgstAmount,
    sgst: sgstAmount, igst: igstAmount, total: totalAmount } =
    documentTotals(items, discountAmount, taxMode);
  if (discountAmount > subtotal) throw new ValidationError("Discount exceeds subtotal.");
  if (subtotal >= 1e12 || totalAmount >= 1e12) throw new ValidationError("Document total is too large.");

  const credit = Number(order.has_receipts ? order.unallocated : order.advance_received);
  if (credit > totalAmount) throw new ValidationError("Invoice total is below existing unallocated receipts or advance. Reconcile them before invoicing.");
  const invoiceDate = clean(formData.get("invoice_date")) ?? new Date().toISOString().slice(0, 10);
  const due = clean(formData.get("due_date"));
  if (due && due < invoiceDate) throw new ValidationError("Due date cannot precede the invoice date.");
  const number = invoiceNo();

  const normalized = items.map((item, index) => ({
    sort_order: index,
    description: item.description,
    quantity: item.quantity,
    unit: item.unit,
    rate: item.rate,
    amount: lineAmount(item.quantity, item.rate),
  }));

  const rows = await sql`
    WITH created AS (
      INSERT INTO invoices (
        id,
        invoice_no,
        order_id,
        customer_id,
        invoice_date,
        due_date,
        status,
        subtotal,
        discount_amount,
        taxable_amount,
        cgst_amount,
        sgst_amount,
        igst_amount,
        total_amount,
        amount_paid,
        payment_terms,
        notes,
        created_by
      ) VALUES (
        ${formData.get("submission_id")}::uuid,
        ${number},
        ${orderId}::uuid,
        ${order.customer_id}::uuid,
        ${invoiceDate},
        ${due},
        ${credit === 0 ? "draft" : credit === totalAmount ? "paid" : "partially_paid"},
        ${subtotal},
        ${safeDiscount},
        ${taxableAmount},
        ${cgstAmount},
        ${sgstAmount},
        ${igstAmount},
        ${totalAmount},
        ${credit},
        ${clean(formData.get("payment_terms"))},
        ${clean(formData.get("notes"))},
        ${currentUser.id}
      )
      RETURNING id
    ), lines AS (
      INSERT INTO invoice_items (
        invoice_id,
        sort_order,
        description,
        quantity,
        unit,
        rate,
        amount
      )
      SELECT
        created.id,
        x.sort_order,
        x.description,
        x.quantity,
        x.unit,
        x.rate,
        x.amount
      FROM created CROSS JOIN jsonb_to_recordset(${JSON.stringify(normalized)}::jsonb)
        AS x(
          sort_order integer,
          description text,
          quantity numeric,
          unit text,
          rate numeric,
          amount numeric
        )
      RETURNING id
    ), applied AS (
      UPDATE customer_payments p SET invoice_id = created.id FROM created
      WHERE p.order_id = ${orderId}::uuid AND p.invoice_id IS NULL
    ), advance AS (
      INSERT INTO customer_payments (payment_no, customer_id, order_id, invoice_id, payment_date, amount, notes, received_by)
      SELECT ${paymentNo()}, ${order.customer_id}::uuid, ${orderId}::uuid, created.id, CURRENT_DATE,
        ${credit}, 'Advance carried forward from order confirmation', ${currentUser.id}::uuid
      FROM created WHERE ${!order.has_receipts && credit > 0}::boolean
    ), logged AS (
      INSERT INTO activity_logs (actor_user_id, entity_type, entity_id, action, description, metadata)
      SELECT ${currentUser.id}::uuid, 'invoice', created.id, 'invoice_created',
        ${"Invoice " + number + " created for order " + order.order_no},
        ${JSON.stringify({order_id:orderId, total_amount:totalAmount})}::jsonb
      FROM created
    )
    SELECT id FROM created WHERE EXISTS (SELECT 1 FROM lines)
  `;
  const invoiceId = String(rows[0].id);

  revalidatePath("/admin");
  revalidatePath("/admin/finance");
  revalidatePath("/admin/customers");
  revalidatePath(`/admin/orders/${orderId}`);
  redirect(`/admin/finance/invoices/${invoiceId}`);
}

export async function updateInvoiceStatus(formData: FormData) {
  return submitForm(() => updateInvoiceStatusImpl(formData));
}

async function updateInvoiceStatusImpl(formData: FormData) {
  const currentUser = await requireRoles(ACCESS.finance);

  const invoiceId = clean(formData.get("invoice_id"));
  const status = clean(formData.get("status"));

  const allowed = ["draft", "issued", "cancelled"];
  if (!invoiceId || !status || !allowed.includes(status)) {
    throw new ValidationError("Invalid invoice status.");
  }

  const rows = await sql`
    SELECT invoice_no, order_id, amount_paid, total_amount, status
    FROM invoices
    WHERE id = ${invoiceId}::uuid
    LIMIT 1
  `;

  const invoice = rows[0] as any;
  if (!invoice) throw new ValidationError("Invoice not found.");
  if (Number(invoice.amount_paid) > 0) {
    throw new ValidationError("Reconcile recorded payments before changing invoice status.");
  }

  const changed = await sql`
    UPDATE invoices
    SET status = ${status}, updated_at = now()
    WHERE id = ${invoiceId}::uuid AND amount_paid = 0
    RETURNING id
  `;
  if (!changed.length) throw new ValidationError("Invoice changed. Reload before continuing.");

  if (status === "issued") {
    await sql`
      UPDATE orders
      SET status = 'invoiced', updated_at = now()
      WHERE id = ${invoice.order_id}::uuid
        AND status NOT IN ('closed', 'cancelled')
        AND EXISTS (SELECT 1 FROM order_locations WHERE order_id=orders.id AND status <> 'cancelled')
        AND NOT EXISTS (SELECT 1 FROM order_locations WHERE order_id=orders.id
          AND status <> 'cancelled' AND (status <> 'completed' OR verified_at IS NULL))
        AND COALESCE(contract_area_sqft,0) <= (SELECT COALESCE(sum(area_sqft),0)
          FROM order_locations WHERE order_id=orders.id AND status <> 'cancelled')
    `;
  }

  await logActivity(
    currentUser.id,
    "invoice",
    invoiceId,
    "invoice_status_changed",
    `Invoice status changed to ${status}.`,
    { status }
  );

  revalidatePath("/admin");
  revalidatePath("/admin/finance");
  revalidatePath(`/admin/finance/invoices/${invoiceId}`);
  revalidatePath(`/admin/orders/${invoice.order_id}`);
}

export async function recordCustomerPayment(formData: FormData) {
  return submitForm(() => recordCustomerPaymentImpl(formData));
}

async function recordCustomerPaymentImpl(formData: FormData) {
  const currentUser = await requireRoles(ACCESS.finance);

  const invoiceId = clean(formData.get("invoice_id"));
  const amount = money(clean(formData.get("amount")));
  const method = clean(formData.get("payment_method"));

  const allowedMethods = [
    "cash",
    "bank_transfer",
    "upi",
    "cheque",
    "card",
    "other",
  ];

  if (!invoiceId || amount <= 0) {
    throw new ValidationError("Invoice and payment amount are required.");
  }
  if (method && !allowedMethods.includes(method)) {
    throw new ValidationError("Invalid payment method.");
  }

  const number = paymentNo();
  const paymentDate =
    clean(formData.get("payment_date")) ??
    new Date().toISOString().slice(0, 10);
  const referenceNo = clean(formData.get("reference_no"));
  const notes = clean(formData.get("notes"));

  // Keep the outstanding check, invoice balance update, payment insert and
  // activity log in one PostgreSQL statement. This prevents two simultaneous
  // submissions from both passing a stale outstanding-balance check.
  const recorded = await sql`
    WITH updated_invoice AS (
      UPDATE invoices
      SET
        amount_paid = amount_paid + ${amount},
        status = CASE
          WHEN amount_paid + ${amount} >= total_amount
            AND total_amount > 0
            THEN 'paid'
          ELSE 'partially_paid'
        END,
        updated_at = now()
      WHERE id = ${invoiceId}::uuid
        AND status <> 'cancelled'
        AND amount_paid + ${amount} <= total_amount + 0.009
      RETURNING
        id,
        invoice_no,
        customer_id,
        order_id,
        total_amount,
        amount_paid,
        status
    ),
    inserted_payment AS (
      INSERT INTO customer_payments (
        id,
        payment_no,
        customer_id,
        order_id,
        invoice_id,
        payment_date,
        amount,
        payment_method,
        reference_no,
        notes,
        received_by
      )
      SELECT
        ${formData.get("submission_id")}::uuid,
        ${number},
        customer_id,
        order_id,
        id,
        ${paymentDate},
        ${amount},
        ${method},
        ${referenceNo},
        ${notes},
        ${currentUser.id}
      FROM updated_invoice
      RETURNING id
    ),
    inserted_activity AS (
      INSERT INTO activity_logs (
        actor_user_id,
        action,
        entity_type,
        entity_id,
        description,
        metadata
      )
      SELECT
        ${currentUser.id},
        'customer_payment_recorded',
        'invoice',
        id,
        ${`Payment ${number} recorded.`},
        ${JSON.stringify({
          payment_no: number,
          amount,
          payment_method: method,
        })}
      FROM updated_invoice
      RETURNING id
    )
    SELECT
      ui.id,
      ui.invoice_no,
      ui.customer_id,
      ui.order_id,
      ui.total_amount,
      ui.amount_paid,
      ui.status,
      ip.id AS payment_id,
      ia.id AS activity_id
    FROM updated_invoice ui
    JOIN inserted_payment ip ON true
    JOIN inserted_activity ia ON true
  `;

  const invoice = recorded[0] as any;

  if (!invoice) {
    const rows = await sql`
      SELECT id, total_amount, amount_paid, status
      FROM invoices
      WHERE id = ${invoiceId}::uuid
      LIMIT 1
    `;

    const current = rows[0] as any;
    if (!current) throw new ValidationError("Invoice not found.");
    if (current.status === "cancelled") {
      throw new ValidationError("Payments cannot be recorded against a cancelled invoice.");
    }

    const remaining = Math.max(
      0,
      Number(current.total_amount) - Number(current.amount_paid)
    );

    throw new ValidationError(
      `Payment exceeds invoice outstanding of ₹${remaining.toFixed(2)}.`
    );
  }

  revalidatePath("/admin");
  revalidatePath("/admin/finance");
  revalidatePath("/admin/customers");
  revalidatePath(`/admin/customers/${invoice.customer_id}`);
  revalidatePath(`/admin/finance/invoices/${invoiceId}`);
}

export async function createExpense(formData: FormData) {
  return submitForm(() => createExpenseImpl(formData));
}

async function createExpenseImpl(formData: FormData) {
  const currentUser = await requireRoles(ACCESS.finance);

  const category = clean(formData.get("category"));
  const description = clean(formData.get("description"));
  const amount = money(clean(formData.get("amount")));
  const method = clean(formData.get("payment_method"));

  const allowedCategories = [
    "paint",
    "brushes_material",
    "printing",
    "vinyl",
    "transport",
    "fuel",
    "lodging",
    "food",
    "wall_owner_payment",
    "permissions",
    "contractor_payment",
    "office",
    "salary",
    "miscellaneous",
  ];

  const allowedMethods = [
    "cash",
    "bank_transfer",
    "upi",
    "cheque",
    "card",
    "other",
  ];

  if (!category || !allowedCategories.includes(category)) {
    throw new ValidationError("Valid expense category is required.");
  }
  if (!description || amount <= 0) {
    throw new ValidationError("Expense description and amount are required.");
  }
  if (method && !allowedMethods.includes(method)) {
    throw new ValidationError("Invalid payment method.");
  }

  const number = expenseNo();

  const rows = await sql`
    INSERT INTO expenses (
      id,
      expense_no,
      expense_date,
      order_id,
      category,
      vendor_name,
      description,
      amount,
      payment_method,
      bill_url,
      entered_by
    ) VALUES (
      ${formData.get("submission_id")}::uuid,
      ${number},
      ${clean(formData.get("expense_date")) ?? new Date().toISOString().slice(0, 10)},
      ${clean(formData.get("order_id"))},
      ${category},
      ${clean(formData.get("vendor_name"))},
      ${description},
      ${amount},
      ${method},
      ${clean(formData.get("bill_url"))},
      ${currentUser.id}
    )
    RETURNING id
  `;

  const expenseId = String(rows[0].id);

  await logActivity(
    currentUser.id,
    "expense",
    expenseId,
    "expense_created",
    `Expense ${number} recorded.`,
    { expense_no: number, amount, category }
  );

  revalidatePath("/admin");
  revalidatePath("/admin/finance");
}

