"use server";

import { submitForm, ValidationError } from "@/lib/submit-form";
import { documentTotals, lineAmount } from "@/lib/pricing";


import { randomUUID } from "node:crypto";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { sql } from "@/lib/db";
import { ACCESS, requireRoles } from "@/lib/auth/permissions";

type InputItem = {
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

function quotationNumber() {
  return `UA-QTN-${new Date().getFullYear()}-${randomUUID().slice(0, 6).toUpperCase()}`;
}

function orderNumber() {
  return `UA-ORD-${new Date().getFullYear()}-${randomUUID().slice(0, 6).toUpperCase()}`;
}

function customerCode() {
  return `UA-CUS-${new Date().getFullYear()}-${randomUUID().slice(0, 6).toUpperCase()}`;
}

function parseItems(raw: string | null): InputItem[] {
  if (!raw) throw new ValidationError("At least one quotation item is required.");

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new ValidationError("Quotation items are invalid.");
  }

  if (!Array.isArray(parsed) || parsed.length < 1 || parsed.length > 50) {
    throw new ValidationError("Quotation must contain between 1 and 50 items.");
  }

  return parsed.map((item: any) => {
    const description = String(item?.description ?? "").trim();
    const quantity = money(item?.quantity);
    if (item?.rate == null) throw new ValidationError("Every item needs a rate.");
    const rate = money(item.rate);
    const unit = String(item?.unit ?? "").trim() || null;

    if (quantity >= 1e10 || rate >= 1e10) throw new ValidationError("Quantity or rate is too large.");
    if (!description) throw new ValidationError("Every quotation item needs a description.");
    if (quantity <= 0) throw new ValidationError("Every quotation item needs a quantity greater than zero.");
    if (rate < 0) throw new ValidationError("Quotation item rate cannot be negative.");

    return { description, quantity, rate, unit };
  });
}

async function logActivity(
  actorUserId: string,
  entityType: "quotation" | "order" | "lead",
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

export async function createQuotation(formData: FormData) {
  return submitForm(() => createQuotationImpl(formData));
}

async function createQuotationImpl(formData: FormData) {
  const currentUser = await requireRoles(ACCESS.operations);

  const customerId = clean(formData.get("customer_id"));
  if (!customerId) throw new ValidationError("Select a customer.");

  const customerRows = await sql`
    SELECT id FROM customers WHERE id = ${customerId}::uuid AND is_active = true LIMIT 1
  `;
  if (customerRows.length === 0) throw new ValidationError("Customer not found or inactive.");

  const items = parseItems(clean(formData.get("items_json")));
  const discountAmount = money(clean(formData.get("discount_amount")));
  const taxMode = clean(formData.get("tax_mode")) ?? "none";

  if (!["intra_18", "inter_18", "none"].includes(taxMode)) throw new ValidationError("Invalid GST mode.");
  const { subtotal, safeDiscount, taxable: taxableAmount, cgst: cgstAmount,
    sgst: sgstAmount, igst: igstAmount, total: grandTotal } =
    documentTotals(items, discountAmount, taxMode);
  if (discountAmount > subtotal) throw new ValidationError("Discount exceeds subtotal.");
  if (subtotal >= 1e12 || grandTotal >= 1e12) throw new ValidationError("Document total is too large.");

  const quotationNo = quotationNumber();

  const normalizedItems = items.map((item, index) => ({
    sort_order: index,
    description: item.description,
    quantity: item.quantity,
    unit: item.unit,
    rate: item.rate,
    amount: lineAmount(item.quantity, item.rate),
  }));

  const rows = await sql`
    WITH created AS (
      INSERT INTO quotations (
        id,
        quotation_no,
        lead_id,
        customer_id,
        quotation_date,
        valid_until,
        status,
        scope_of_work,
        subtotal,
        discount_amount,
        taxable_amount,
        cgst_amount,
        sgst_amount,
        igst_amount,
        grand_total,
        payment_terms,
        terms_and_conditions,
        notes,
        created_by
      ) VALUES (
        ${formData.get("submission_id")}::uuid,
        ${quotationNo},
        NULL,
        ${customerId},
        CURRENT_DATE,
        ${clean(formData.get("valid_until"))},
        'draft',
        ${clean(formData.get("scope_of_work"))},
        ${subtotal},
        ${safeDiscount},
        ${taxableAmount},
        ${cgstAmount},
        ${sgstAmount},
        ${igstAmount},
        ${grandTotal},
        ${clean(formData.get("payment_terms"))},
        ${clean(formData.get("terms_and_conditions"))},
        ${clean(formData.get("notes"))},
        ${currentUser.id}
      )
      RETURNING id
    ), lines AS (
      INSERT INTO quotation_items (
        quotation_id,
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
      FROM created CROSS JOIN jsonb_to_recordset(${JSON.stringify(normalizedItems)}::jsonb)
        AS x(
          sort_order integer,
          description text,
          quantity numeric,
          unit text,
          rate numeric,
          amount numeric
        )
      RETURNING id
    )
    SELECT id FROM created WHERE EXISTS (SELECT 1 FROM lines)
  `;

  const quotationId = String(rows[0].id);

  await logActivity(
    currentUser.id,
    "quotation",
    quotationId,
    "quotation_created",
    `Quotation ${quotationNo} created.`,
    { quotation_no: quotationNo, grand_total: grandTotal }
  );

  revalidatePath("/admin");
  revalidatePath("/admin/quotations");
  redirect(`/admin/quotations/${quotationId}`);
}

export async function updateQuotationStatus(formData: FormData) {
  return submitForm(() => updateQuotationStatusImpl(formData));
}

async function updateQuotationStatusImpl(formData: FormData) {
  const currentUser = await requireRoles(ACCESS.operations);
  const quotationId = clean(formData.get("quotation_id"));
  const status = clean(formData.get("status"));

  const allowed = ["draft", "sent", "accepted", "rejected", "expired"];

  if (!quotationId || !status || !allowed.includes(status)) {
    throw new ValidationError("Invalid quotation status.");
  }

  const currentRows = await sql`
    SELECT status, quotation_no
    FROM quotations
    WHERE id = ${quotationId}::uuid
    LIMIT 1
  `;

  const current = currentRows[0] as any;
  if (!current) throw new ValidationError("Quotation not found.");
  if (current.status === "converted") {
    throw new ValidationError("A converted quotation cannot be changed.");
  }

  await sql`
    UPDATE quotations
    SET status = ${status}, updated_at = now()
    WHERE id = ${quotationId}::uuid
  `;

  await logActivity(
    currentUser.id,
    "quotation",
    quotationId,
    "quotation_status_changed",
    `Quotation status changed to ${status}.`,
    { status }
  );

  revalidatePath("/admin");
  revalidatePath("/admin/quotations");
  revalidatePath(`/admin/quotations/${quotationId}`);
}

export async function convertQuotationToOrder(formData: FormData) {
  return submitForm(() => convertQuotationToOrderImpl(formData));
}

async function convertQuotationToOrderImpl(formData: FormData) {
  const currentUser = await requireRoles(ACCESS.operations);

  const quotationId = clean(formData.get("quotation_id"));
  const campaignName = clean(formData.get("campaign_name"));

  if (!quotationId || !campaignName) {
    throw new ValidationError("Quotation and campaign name are required.");
  }

  const orderNo = orderNumber();
  const newCustomerCode = customerCode();
  const advanceReceived = money(clean(formData.get("advance_received")));
  const advertisingType = clean(formData.get("advertising_type"));
  const startDate = clean(formData.get("start_date"));
  const dueDate = clean(formData.get("due_date"));
  const workInstructions = clean(formData.get("work_instructions"));

  if (startDate && dueDate && dueDate < startDate) throw new ValidationError("Due date cannot precede start date.");

  // The entire conversion is one PostgreSQL statement. The quotation row is
  // locked first, then customer creation, order creation, status changes and
  // activity logs are committed together. A double-click or concurrent request
  // cannot partially convert the same quotation.
  const rows = await sql`
    WITH quotation_data AS MATERIALIZED (
      SELECT
        q.id AS quotation_id,
        q.lead_id,
        q.customer_id,
        q.grand_total,
        l.customer_id AS lead_customer_id,
        l.company_name AS lead_company_name,
        l.contact_person AS lead_contact_person,
        l.phone AS lead_phone,
        l.whatsapp AS lead_whatsapp,
        l.email AS lead_email,
        l.remarks AS lead_remarks
      FROM quotations q
      LEFT JOIN leads l ON l.id = q.lead_id
      WHERE q.id = ${quotationId}::uuid
        AND q.status = 'accepted' AND q.grand_total >= ${advanceReceived}::numeric
      FOR UPDATE OF q
    ),
    created_customer AS (
      INSERT INTO customers (
        customer_code,
        company_name,
        contact_person,
        phone,
        whatsapp,
        email,
        notes,
        created_by
      )
      SELECT
        ${newCustomerCode},
        COALESCE(
          NULLIF(BTRIM(lead_company_name), ''),
          NULLIF(BTRIM(lead_contact_person), ''),
          'Customer'
        ),
        lead_contact_person,
        lead_phone,
        lead_whatsapp,
        lead_email,
        lead_remarks,
        ${currentUser.id}
      FROM quotation_data
      WHERE customer_id IS NULL
        AND lead_customer_id IS NULL
        AND lead_id IS NOT NULL
      RETURNING id
    ),
    resolved AS MATERIALIZED (
      SELECT
        qd.*,
        COALESCE(
          qd.customer_id,
          qd.lead_customer_id,
          (SELECT id FROM created_customer LIMIT 1)
        ) AS resolved_customer_id
      FROM quotation_data qd
    ),
    created_order AS (
      INSERT INTO orders (
        order_no,
        quotation_id,
        customer_id,
        campaign_name,
        advertising_type,
        start_date,
        due_date,
        status,
        total_order_amount,
        advance_received,
        work_instructions,
        created_by
      )
      SELECT
        ${orderNo},
        quotation_id,
        resolved_customer_id,
        ${campaignName},
        ${advertisingType},
        ${startDate},
        ${dueDate},
        'order_received',
        COALESCE(grand_total, 0),
        ${advanceReceived},
        ${workInstructions},
        ${currentUser.id}
      FROM resolved
      WHERE resolved_customer_id IS NOT NULL
      RETURNING id, order_no, quotation_id, customer_id
    ),
    updated_quotation AS (
      UPDATE quotations q
      SET
        customer_id = r.resolved_customer_id,
        status = 'converted',
        updated_at = now()
      FROM resolved r
      WHERE q.id = r.quotation_id
        AND EXISTS (SELECT 1 FROM created_order)
      RETURNING q.id
    ),
    updated_lead AS (
      UPDATE leads l
      SET
        status = 'won',
        customer_id = r.resolved_customer_id,
        updated_at = now()
      FROM resolved r
      WHERE l.id = r.lead_id
        AND r.lead_id IS NOT NULL
        AND EXISTS (SELECT 1 FROM created_order)
      RETURNING l.id
    ),
    quotation_activity AS (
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
        'quotation_converted',
        'quotation',
        co.quotation_id,
        'Quotation converted to order ' || co.order_no || '.',
        jsonb_build_object('order_id', co.id, 'order_no', co.order_no)
      FROM created_order co
      WHERE EXISTS (SELECT 1 FROM updated_quotation)
      RETURNING id
    ),
    order_activity AS (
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
        'order_created',
        'order',
        co.id,
        'Order ' || co.order_no || ' created from quotation.',
        jsonb_build_object('quotation_id', co.quotation_id)
      FROM created_order co
      WHERE EXISTS (SELECT 1 FROM updated_quotation)
      RETURNING id
    )
    SELECT
      co.id AS order_id,
      co.order_no,
      co.customer_id
    FROM created_order co
    WHERE EXISTS (SELECT 1 FROM updated_quotation)
      AND EXISTS (SELECT 1 FROM quotation_activity)
      AND EXISTS (SELECT 1 FROM order_activity)
  `;

  const order = rows[0] as any;

  if (!order) {
    const currentRows = await sql`
      SELECT
        q.status,
        q.grand_total,
        q.customer_id,
        q.lead_id,
        o.id AS existing_order_id
      FROM quotations q
      LEFT JOIN orders o ON o.quotation_id = q.id
      WHERE q.id = ${quotationId}::uuid
      ORDER BY o.created_at DESC NULLS LAST
      LIMIT 1
    `;

    const current = currentRows[0] as any;
    if (!current) throw new ValidationError("Quotation not found.");

    if (current.existing_order_id) {
      redirect(`/admin/orders/${current.existing_order_id}`);
    }

    if (advanceReceived > Number(current.grand_total)) throw new ValidationError("Advance exceeds quotation total.");
    if (current.status !== "accepted") {
      throw new ValidationError("Only an accepted quotation can be converted to an order.");
    }

    throw new ValidationError("A customer is required before converting the quotation.");
  }

  revalidatePath("/admin");
  revalidatePath("/admin/quotations");
  revalidatePath("/admin/orders");
  revalidatePath("/admin/leads");
  redirect(`/admin/orders/${order.order_id}`);
}


