"use server";

import { submitForm, ValidationError } from "@/lib/submit-form";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { lineAmount } from "@/lib/pricing";
import { sql } from "@/lib/db";
import { ACCESS, requireRoles } from "@/lib/auth/permissions";

function clean(value: FormDataEntryValue | null) {
  const text = String(value ?? "").trim();
  return text || null;
}

function nonNegativeNumber(value: FormDataEntryValue | null) {
  const text = clean(value);
  if (!text) return null;
  const parsed = Number(text);
  return Number.isFinite(parsed) && parsed >= 0
    ? Math.round(parsed * 100) / 100
    : null;
}

function coordinate(value: FormDataEntryValue | null, limit: number) {
  const text = clean(value);
  if (!text) return null;
  const n = Number(text);
  if (!Number.isFinite(n) || Math.abs(n) > limit) throw new ValidationError("Check site latitude and longitude.");
  return n;
}

function nonNegativeInteger(value: FormDataEntryValue | null) {
  const text = clean(value);
  if (!text) return null;
  const parsed = Number.parseInt(text, 10);
  return Number.isSafeInteger(parsed) && parsed >= 0 && /^\d+$/.test(text) ? parsed : null;
}

async function logOrderActivity(
  actorUserId: string,
  orderId: string,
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
      'order',
      ${orderId}::uuid,
      ${description},
      ${JSON.stringify(metadata)}
    )
  `;
}

export async function updateOrder(formData: FormData) {
  return submitForm(() => updateOrderImpl(formData));
}

async function updateOrderImpl(formData: FormData) {
  const currentUser = await requireRoles(ACCESS.operations);
  const orderId = clean(formData.get("order_id"));
  const campaignName = clean(formData.get("campaign_name"));

  if (!orderId || !campaignName) {
    throw new ValidationError("Order ID and campaign name are required.");
  }

  const start = clean(formData.get("start_date"));
  const due = clean(formData.get("due_date"));
  if (start && due && start > due) throw new ValidationError("Due date cannot precede start date.");
  await sql`
    UPDATE orders
    SET
      campaign_name = ${campaignName},
      advertising_type = ${clean(formData.get("advertising_type"))},
      start_date = ${start},
      due_date = ${due},
      assigned_supervisor = ${clean(formData.get("assigned_supervisor"))},
      work_instructions = ${clean(formData.get("work_instructions"))},
      updated_at = now()
    WHERE id = ${orderId}::uuid
  `;

  await logOrderActivity(
    currentUser.id,
    orderId,
    "order_updated",
    "Order planning details updated."
  );

  revalidatePath("/admin");
  revalidatePath("/admin/orders");
  revalidatePath(`/admin/orders/${orderId}`);
}

export async function updateOrderStatus(formData: FormData) {
  return submitForm(() => updateOrderStatusImpl(formData));
}

async function updateOrderStatusImpl(formData: FormData) {
  const currentUser = await requireRoles(ACCESS.operations);
  const orderId = clean(formData.get("order_id"));
  const status = clean(formData.get("status"));

  const allowed = [
    "order_received",
    "planning",
    "team_assigned",
    "material_ready",
    "work_started",
    "in_progress",
    "quality_check",
    "customer_approval",
    "completed",
    "invoiced",
    "closed",
    "cancelled",
  ];

  if (!orderId || !status || !allowed.includes(status)) {
    throw new ValidationError("Invalid order status.");
  }

  if (["completed", "invoiced", "closed"].includes(status)) {
    const counts = await sql`
      SELECT (SELECT contract_area_sqft FROM orders WHERE id = ${orderId}::uuid) AS contracted,
        sum(area_sqft) FILTER (WHERE status <> 'cancelled') AS allocated,
        count(*) FILTER (WHERE status <> 'cancelled')::int AS total,
        count(*) FILTER (WHERE status = 'completed' AND verified_at IS NOT NULL)::int AS verified
      FROM order_locations WHERE order_id = ${orderId}::uuid
    `;
    if (Number(counts[0]?.contracted) > Number(counts[0]?.allocated)) {
      throw new ValidationError("Allocate the full contracted area before closing this work order.");
    }
    if (!Number(counts[0]?.total) || Number(counts[0]?.verified) !== Number(counts[0]?.total)) {
      throw new ValidationError("All active sites must have approved GPS completion evidence before closing this work order.");
    }
  }

  const updated = await sql`
    UPDATE orders
    SET
      status = ${status},
      completed_date = CASE
        WHEN ${status} IN ('completed', 'invoiced', 'closed')
          THEN COALESCE(completed_date, CURRENT_DATE)
        WHEN ${status} NOT IN ('completed', 'invoiced', 'closed')
          THEN NULL
        ELSE completed_date
      END,
      updated_at = now()
    WHERE id = ${orderId}::uuid
    RETURNING id
  `;
  if (!updated.length) throw new ValidationError("Work order not found.");

  await logOrderActivity(
    currentUser.id,
    orderId,
    "order_status_changed",
    `Order status changed to ${status.replaceAll("_", " ")}.`,
    { status }
  );

  revalidatePath("/admin");
  revalidatePath("/admin/orders");
  revalidatePath("/admin/work-progress");
  revalidatePath(`/admin/orders/${orderId}`);
}

export async function addOrderLocation(formData: FormData) {
  return submitForm(() => addOrderLocationImpl(formData));
}

async function addOrderLocationImpl(formData: FormData) {
  const currentUser = await requireRoles(ACCESS.operations);
  const orderId = clean(formData.get("order_id"));
  const locationName = clean(formData.get("location_name"));

  if (!orderId || !locationName) {
    throw new ValidationError("Work order and location name are required.");
  }
  const siteSqft = nonNegativeNumber(formData.get("area_sqft"));
  if (siteSqft === null || siteSqft <= 0) {
    throw new ValidationError("Enter the total allocated area for this site in sq.ft.");
  }
  const allocated = await sql`
    SELECT o.contract_area_sqft,
      COALESCE((SELECT sum(ol.area_sqft) FROM order_locations ol
        WHERE ol.order_id=o.id AND ol.status <> 'cancelled'),0) AS existing_area
    FROM orders o WHERE o.id=${orderId}::uuid AND o.status <> 'cancelled'
    LIMIT 1
  `;
  if (!allocated.length) throw new ValidationError("Work order not found or cancelled.");
  const contractSqft = allocated[0].contract_area_sqft === null ? null : Number(allocated[0].contract_area_sqft);
  if (contractSqft !== null && Number(allocated[0].existing_area) + siteSqft > contractSqft + 0.001) {
    throw new ValidationError("New site square feet exceed the remaining contracted work area.");
  }

  const rows = await sql`
    INSERT INTO order_locations (
      order_id,
      location_name,
      state,
      district,
      city,
      road,
      landmark,
      latitude,
      longitude,
      wall_size,
      area_sqft,
      quantity,
      planned_date,
      status,
      progress_percent,
      notes
    ) VALUES (
      ${orderId}::uuid,
      ${locationName},
      ${clean(formData.get("state"))},
      ${clean(formData.get("district"))},
      ${clean(formData.get("city"))},
      ${clean(formData.get("road"))},
      ${clean(formData.get("landmark"))},
      ${coordinate(formData.get("latitude"), 90)},
      ${coordinate(formData.get("longitude"), 180)},
      ${clean(formData.get("wall_size"))},
      ${siteSqft},
      ${nonNegativeInteger(formData.get("quantity")) ?? 1},
      ${clean(formData.get("planned_date"))},
      'pending',
      0,
      ${clean(formData.get("notes"))}
    )
    RETURNING id
  `;

  const locationId = String(rows[0].id);

  await logOrderActivity(
    currentUser.id,
    orderId,
    "order_location_added",
    `Location "${locationName}" added to the order.`,
    { order_location_id: locationId, location_name: locationName }
  );

  revalidatePath("/admin");
  revalidatePath("/admin/orders");
  revalidatePath("/admin/work-progress");
  revalidatePath(`/admin/orders/${orderId}`);
}

export async function updateOrderLocation(formData: FormData) {
  return submitForm(() => updateOrderLocationImpl(formData));
}

async function updateOrderLocationImpl(formData: FormData) {
  const currentUser = await requireRoles(ACCESS.operations);
  const orderId = clean(formData.get("order_id"));
  const locationId = clean(formData.get("location_id"));
  const status = clean(formData.get("status"));
  const progress = nonNegativeInteger(formData.get("progress_percent"));

  const allowed = [
    "pending",
    "assigned",
    "in_progress",
    "quality_check",
    "completed",
    "blocked",
    "cancelled",
  ];

  if (!orderId || !locationId || !status || !allowed.includes(status)) {
    throw new ValidationError("Invalid location update.");
  }

  if (status === "completed") {
    const evidence = await sql`
      SELECT id FROM work_photos
      WHERE order_id = ${orderId}::uuid
        AND order_location_id = ${locationId}::uuid
        AND photo_type = 'completed' AND is_live_capture = true
        AND capture_source = 'camera_live' AND device_captured_at IS NOT NULL
        AND uploaded_by IS NOT NULL AND NULLIF(trim(captured_by_username), '') IS NOT NULL
        AND latitude IS NOT NULL AND longitude IS NOT NULL AND gps_accuracy_m > 0
      LIMIT 1
    `;
    if (evidence.length === 0) {
      throw new ValidationError("Verified completion requires a live GPS completion photo. Ask the subcontractor to submit proof.");
    }
  }

  const safeProgress =
    status === "completed"
      ? 100
      : Math.min(100, Math.max(0, progress ?? 0));

  const rows = await sql`
    UPDATE order_locations
    SET
      status = ${status},
      progress_percent = ${safeProgress},
      completed_date = CASE
        WHEN ${status} = 'completed' THEN COALESCE(completed_date, CURRENT_DATE)
        ELSE NULL
      END,
      client_approved = ${clean(formData.get("client_approved")) === "true"},
      verified_at = CASE WHEN ${status} = 'completed' THEN now() ELSE NULL END,
      verified_by = CASE WHEN ${status} = 'completed' THEN ${currentUser.id}::uuid ELSE NULL END,
      notes = ${clean(formData.get("notes"))},
      updated_at = now()
    WHERE id = ${locationId}::uuid
      AND order_id = ${orderId}::uuid
    RETURNING location_name
  `;

  if (!rows.length) throw new ValidationError("Work location not found on this work order.");
  const locationName = String(rows[0].location_name);

  await logOrderActivity(
    currentUser.id,
    orderId,
    "order_location_updated",
    `${locationName} updated to ${status.replaceAll("_", " ")} (${safeProgress}%).`,
    {
      order_location_id: locationId,
      status,
      progress_percent: safeProgress,
    }
  );

  revalidatePath("/admin");
  revalidatePath("/admin/orders");
  revalidatePath("/admin/work-progress");
  revalidatePath(`/admin/orders/${orderId}`);
}

export async function assignWorkerToOrder(formData: FormData) {
  return submitForm(() => assignWorkerToOrderImpl(formData));
}

async function assignWorkerToOrderImpl(formData: FormData) {
  const currentUser = await requireRoles(ACCESS.operations);
  const orderId = clean(formData.get("order_id"));
  const workerId = clean(formData.get("worker_id"));
  const locationId = clean(formData.get("order_location_id"));

  if (!orderId || !workerId) {
    throw new ValidationError("Order and worker are required.");
  }

  // New subcontract allocations are strictly measured and priced in square feet.
  const paymentMode = "per_sqft";
  const rate = nonNegativeNumber(formData.get("agreed_rate"));
  if (rate === null) throw new ValidationError("Enter the agreed subcontract rate per sq.ft.");

  if (locationId) {
    const validSite = await sql`
      SELECT id FROM order_locations WHERE id = ${locationId}::uuid
        AND order_id = ${orderId}::uuid AND status <> 'cancelled' LIMIT 1
    `;
    if (!validSite.length) throw new ValidationError("Selected site does not belong to this work order.");
  }

  const areaRows = await sql`
    SELECT CASE WHEN ${locationId}::text IS NOT NULL
      THEN (SELECT ol.area_sqft FROM order_locations ol
        WHERE ol.id = ${locationId}::uuid AND ol.order_id = o.id)
      ELSE COALESCE(o.contract_area_sqft,
        (SELECT sum(ol.area_sqft) FROM order_locations ol
          WHERE ol.order_id=o.id AND ol.status <> 'cancelled'))
      END AS allocated_sqft
    FROM orders o WHERE o.id = ${orderId}::uuid AND o.status <> 'cancelled'
    LIMIT 1
  `;
  const allocatedSqft = Number(areaRows[0]?.allocated_sqft ?? 0);
  if (!Number.isFinite(allocatedSqft) || allocatedSqft <= 0) {
    throw new ValidationError("Record the allocated area in sq.ft before assigning this subcontractor.");
  }
  const agreedAmount = lineAmount(allocatedSqft, rate);
  if (!Number.isFinite(agreedAmount) || agreedAmount > 999999999999) {
    throw new ValidationError("Subcontract amount exceeds the supported range.");
  }

  const existing = await sql`
    SELECT id
    FROM order_worker_assignments
    WHERE order_id = ${orderId}::uuid
      AND worker_id = ${workerId}::uuid
      AND (
        (${locationId}::text IS NULL AND order_location_id IS NULL)
        OR order_location_id = ${locationId}::uuid
      )
    LIMIT 1
  `;

  if (existing.length > 0) {
    throw new ValidationError("This worker is already assigned to the selected order/location.");
  }

  const workerRows = await sql`
    SELECT name
    FROM workers
    WHERE id = ${workerId}::uuid
      AND is_active = true
    LIMIT 1
  `;

  if (workerRows.length === 0) {
    throw new ValidationError("Worker not found or inactive.");
  }

  await sql`
    INSERT INTO order_worker_assignments (
      order_id,
      order_location_id,
      worker_id,
      role_on_job,
      agreed_payment_mode,
      agreed_rate,
      agreed_amount,
      assigned_on,
      notes,
      created_by
    ) VALUES (
      ${orderId}::uuid,
      ${locationId},
      ${workerId}::uuid,
      ${clean(formData.get("role_on_job"))},
      ${paymentMode},
      ${rate},
      ${agreedAmount},
      CURRENT_DATE,
      ${clean(formData.get("notes"))},
      ${currentUser.id}
    )
  `;

  if (locationId) {
    await sql`
      UPDATE order_locations
      SET
        status = CASE WHEN status = 'pending' THEN 'assigned' ELSE status END,
        updated_at = now()
      WHERE id = ${locationId}::uuid
        AND order_id = ${orderId}::uuid
    `;
  }

  const workerName = String(workerRows[0].name);

  await logOrderActivity(
    currentUser.id,
    orderId,
    "worker_assigned",
    `${workerName} assigned to the order${locationId ? " location" : ""}.`,
    { worker_id: workerId, order_location_id: locationId, allocated_sqft: allocatedSqft, rate_per_sqft: rate, agreed_amount: agreedAmount }
  );

  revalidatePath("/admin/orders");
  revalidatePath("/admin/work-progress");
  revalidatePath(`/admin/orders/${orderId}`);
}


/** Incoming company work order. All pricing is based on agreed square feet. */
export async function createWorkOrder(formData: FormData) {
  return submitForm(() => createWorkOrderImpl(formData));
}

async function createWorkOrderImpl(formData: FormData) {
  const actor = await requireRoles(ACCESS.operations);
  const customerId = clean(formData.get("customer_id"));
  const campaignName = clean(formData.get("campaign_name"));
  const companyWorkOrderNo = clean(formData.get("client_work_order_no"));
  const companyInvoiceNo = clean(formData.get("client_invoice_no"));
  const entityCode = clean(formData.get("entity_code"));
  const decimal = /^\d+(?:\.\d{1,2})?$/;
  if (!["contract_area_sqft", "client_rate_per_sqft"].every(key => decimal.test(clean(formData.get(key)) ?? ""))) {
    throw new ValidationError("Enter area and rate with up to two decimal places.");
  }
  const area = Number(formData.get("contract_area_sqft"));
  const rate = Number(clean(formData.get("client_rate_per_sqft")));
  const startDate = clean(formData.get("start_date"));
  const dueDate = clean(formData.get("due_date"));

  if (!customerId || !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(customerId)) {
    throw new ValidationError("Select a valid company.");
  }
  if (!campaignName || (!companyWorkOrderNo && !companyInvoiceNo)) {
    throw new ValidationError("Work description and either company work order number or invoice reference are required.");
  }
  if (entityCode !== "unique_ads" && entityCode !== "unique_advertisers") {
    throw new ValidationError("Select the receiving business entity.");
  }
  if (!Number.isFinite(area) || area <= 0 || !Number.isFinite(rate) || rate < 0) {
    throw new ValidationError("Area in sq.ft must be positive and agreed rate must be nonnegative.");
  }
  if (area > 999999999 || rate > 999999999) throw new ValidationError("Area or rate is too large.");
  const amount = lineAmount(area, rate);
  if (!Number.isFinite(amount) || amount > 999999999999) throw new ValidationError("Invalid total value.");
  if (startDate && dueDate && dueDate < startDate) {
    throw new ValidationError("Due date cannot be earlier than start date.");
  }

  const requestId = clean(formData.get("request_id"));
  if (!requestId || !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(requestId)) {
    throw new ValidationError("Reload the form to start a new work order.");
  }
  const orderNo = `UA-ORD-${new Date().getFullYear()}-${requestId.slice(0, 8).toUpperCase()}`;
  const rows = await sql`
    WITH created_order AS (
      INSERT INTO orders (
        id, order_no, customer_id, campaign_name, advertising_type, start_date,
        due_date, status, total_order_amount, advance_received,
        work_instructions, created_by, entity_code,
        client_work_order_no, client_invoice_no, contract_area_sqft, client_rate_per_sqft
      )
      SELECT ${requestId}::uuid, ${orderNo}, c.id, ${campaignName}, ${clean(formData.get("advertising_type"))},
        ${startDate}, ${dueDate}, 'order_received', ${amount}, 0,
        ${clean(formData.get("work_instructions"))}, ${actor.id}::uuid,
        ${entityCode}, ${companyWorkOrderNo}, ${companyInvoiceNo}, ${area}, ${rate}
      FROM customers c
      WHERE c.id = ${customerId}::uuid AND c.is_active = true
      ON CONFLICT (id) DO NOTHING
      RETURNING id
    ),
    logged AS (
      INSERT INTO activity_logs(actor_user_id,action,entity_type,entity_id,description,metadata)
      SELECT ${actor.id}::uuid, 'order_created','order',co.id,
        ${'Company work received: ' + (companyWorkOrderNo || companyInvoiceNo)},
        jsonb_build_object('entity',${entityCode}::text,'sqft',${area}::numeric,'rate',${rate}::numeric,'value',${amount}::numeric)
      FROM created_order co RETURNING id
    )
    SELECT co.id FROM created_order co WHERE EXISTS (SELECT 1 FROM logged)
  `;

  if (!rows.length) {
    // Resolve a concurrent submission using a fresh database statement.
    const replay = await sql`
      SELECT o.id FROM orders o
      JOIN activity_logs a ON a.entity_id = o.id
        AND a.actor_user_id = o.created_by
        AND a.entity_type = 'order'
        AND a.action = 'order_created'
      WHERE o.id = ${requestId}::uuid
        AND o.created_by = ${actor.id}::uuid
        AND o.customer_id = ${customerId}::uuid
        AND o.entity_code = ${entityCode}
        AND o.campaign_name = ${campaignName}
        AND o.client_work_order_no IS NOT DISTINCT FROM ${companyWorkOrderNo}::text
        AND o.client_invoice_no IS NOT DISTINCT FROM ${companyInvoiceNo}::text
        AND o.contract_area_sqft = ${area}::numeric
        AND o.client_rate_per_sqft = ${rate}::numeric
        AND o.total_order_amount = ${amount}::numeric
        AND o.start_date IS NOT DISTINCT FROM ${startDate}::date
        AND o.due_date IS NOT DISTINCT FROM ${dueDate}::date
        AND o.advertising_type IS NOT DISTINCT FROM ${clean(formData.get("advertising_type"))}::text
        AND o.work_instructions IS NOT DISTINCT FROM ${clean(formData.get("work_instructions"))}::text
      LIMIT 1
    `;

    if (replay.length) {
      redirect(`/admin/orders/${replay[0].id}`);
    }

    throw new ValidationError(
      "Check the active company or reload the form to start a new order."
    );
  }
  revalidatePath("/admin");
  revalidatePath("/admin/orders");
  revalidatePath("/admin/finance");
  redirect(`/admin/orders/${rows[0].id}`);
}
