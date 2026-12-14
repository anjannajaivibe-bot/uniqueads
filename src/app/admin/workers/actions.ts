"use server";

import { submitForm, ValidationError } from "@/lib/submit-form";

import { randomUUID } from "node:crypto";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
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

function workerCode() {
  return `UA-WRK-${new Date().getFullYear()}-${randomUUID().slice(0, 6).toUpperCase()}`;
}

async function logWorkerActivity(
  actorUserId: string,
  workerId: string,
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
      'worker',
      ${workerId}::uuid,
      ${description},
      ${JSON.stringify(metadata)}
    )
  `;
}

export async function createWorker(formData: FormData) {
  return submitForm(() => createWorkerImpl(formData));
}

async function createWorkerImpl(formData: FormData) {
  const currentUser = await requireRoles(ACCESS.operations);

  const name = clean(formData.get("name"));
  const skill = clean(formData.get("skill")) ?? "painter";
  const paymentMode = clean(formData.get("payment_mode")) ?? "daily";

  const allowedSkills = [
    "painter",
    "helper",
    "supervisor",
    "driver",
    "installer",
    "other",
  ];
  const allowedPaymentModes = [
    "daily",
    "per_wall",
    "per_sqft",
    "fixed",
    "milestone",
  ];

  if (!name) throw new ValidationError("Worker name is required.");
  if (!allowedSkills.includes(skill)) throw new ValidationError("Invalid worker skill.");
  if (!allowedPaymentModes.includes(paymentMode)) throw new ValidationError("Invalid payment mode.");

  const code = workerCode();

  const rows = await sql`
    INSERT INTO workers (
      worker_code,
      name,
      phone,
      address,
      skill,
      state,
      bank_account_name,
      bank_account_number,
      ifsc_code,
      upi_id,
      payment_mode,
      default_rate,
      joined_on,
      is_active
    ) VALUES (
      ${code},
      ${name},
      ${clean(formData.get("phone"))},
      ${clean(formData.get("address"))},
      ${skill},
      ${clean(formData.get("state"))},
      ${clean(formData.get("bank_account_name"))},
      ${clean(formData.get("bank_account_number"))},
      ${clean(formData.get("ifsc_code"))},
      ${clean(formData.get("upi_id"))},
      ${paymentMode},
      ${nonNegativeNumber(formData.get("default_rate"))},
      ${clean(formData.get("joined_on"))},
      true
    )
    RETURNING id
  `;

  const workerId = String(rows[0].id);

  await logWorkerActivity(
    currentUser.id,
    workerId,
    "worker_created",
    `Worker ${name} created.`,
    { worker_code: code, skill, payment_mode: paymentMode }
  );

  revalidatePath("/admin/workers");
  revalidatePath("/admin/orders");
  redirect(`/admin/workers/${workerId}`);
}

export async function updateWorker(formData: FormData) {
  return submitForm(() => updateWorkerImpl(formData));
}

async function updateWorkerImpl(formData: FormData) {
  const currentUser = await requireRoles(ACCESS.operations);

  const workerId = clean(formData.get("worker_id"));
  const name = clean(formData.get("name"));
  const skill = clean(formData.get("skill"));
  const paymentMode = clean(formData.get("payment_mode"));

  const allowedSkills = [
    "painter",
    "helper",
    "supervisor",
    "driver",
    "installer",
    "other",
  ];
  const allowedPaymentModes = [
    "daily",
    "per_wall",
    "per_sqft",
    "fixed",
    "milestone",
  ];

  if (!workerId || !name || !skill || !paymentMode) {
    throw new ValidationError("Worker ID, name, skill and payment mode are required.");
  }
  if (!allowedSkills.includes(skill)) throw new ValidationError("Invalid worker skill.");
  if (!allowedPaymentModes.includes(paymentMode)) throw new ValidationError("Invalid payment mode.");

  await sql`
    UPDATE workers
    SET
      name = ${name},
      phone = ${clean(formData.get("phone"))},
      address = ${clean(formData.get("address"))},
      skill = ${skill},
      state = ${clean(formData.get("state"))},
      bank_account_name = ${clean(formData.get("bank_account_name"))},
      bank_account_number = ${clean(formData.get("bank_account_number"))},
      ifsc_code = ${clean(formData.get("ifsc_code"))},
      upi_id = ${clean(formData.get("upi_id"))},
      payment_mode = ${paymentMode},
      default_rate = ${nonNegativeNumber(formData.get("default_rate"))},
      joined_on = ${clean(formData.get("joined_on"))},
      updated_at = now()
    WHERE id = ${workerId}::uuid
  `;

  await logWorkerActivity(
    currentUser.id,
    workerId,
    "worker_updated",
    "Worker details updated."
  );

  revalidatePath("/admin/workers");
  revalidatePath(`/admin/workers/${workerId}`);
  revalidatePath("/admin/orders");
}

export async function toggleWorkerActive(formData: FormData) {
  return submitForm(() => toggleWorkerActiveImpl(formData));
}

async function toggleWorkerActiveImpl(formData: FormData) {
  const currentUser = await requireRoles(ACCESS.operations);

  const workerId = clean(formData.get("worker_id"));
  const nextActive = clean(formData.get("next_active")) === "true";

  if (!workerId) throw new ValidationError("Worker ID is required.");

  const rows = await sql`
    UPDATE workers
    SET is_active = ${nextActive}, updated_at = now()
    WHERE id = ${workerId}::uuid
    RETURNING name
  `;

  const name = rows[0]?.name ? String(rows[0].name) : "Worker";

  await logWorkerActivity(
    currentUser.id,
    workerId,
    nextActive ? "worker_reactivated" : "worker_deactivated",
    `${name} ${nextActive ? "reactivated" : "deactivated"}.`
  );

  revalidatePath("/admin/workers");
  revalidatePath(`/admin/workers/${workerId}`);
  revalidatePath("/admin/orders");
}

