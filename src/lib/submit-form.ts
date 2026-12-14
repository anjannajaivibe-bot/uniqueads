export class ValidationError extends Error {}

const businessErrors = new Set([
  "Receipts changed. Reload the work order before invoicing.",
  "Multiple invoices are open. Record the receipt on the matching invoice in Finance.",
  "Receipt exceeds the open invoice balance. Check Finance.",
  "Site area exceeds the remaining contracted square feet.",
  "Receipt exceeds outstanding work order value.",
  "Work order not found or cancelled.",
  "Unsupported payment method.",
  "Unsupported payment type.",
  "Subcontractor not found or inactive.",
  "Allocate square feet and agreed subcontract value before payout.",
  "No Unique Ads-verified work is available for payment.",
  "Final settlement requires the full contracted area to be verified.",
  "Final settlement requires all allocated locations to be verified.",
  "Payment exceeds the agreed subcontract balance.",
  "Payment exceeds the value of verified completed square feet.",
]);

export async function submitForm(save: () => Promise<void>) {
  try {
    await save();
  } catch (cause) {
    if (cause instanceof ValidationError) return { error: cause.message };
    const db = cause as { code?: string; message?: string; constraint?: string };
    if (db?.code === "P0001" && db.message && businessErrors.has(db.message)) {
      return { error: db.message };
    }
    if (db?.code === "23505") {
      return { error: db.constraint === "uq_orders_company_work_ref"
        ? "This customer already has that work order number for the selected entity."
        : "This record already exists. Check the existing entry before retrying." };
    }
    if (["22007", "22008"].includes(db?.code ?? "")) return { error: "Enter a valid date." };
    if (db?.code === "22P02") return { error: "Check your selection and numeric values." };
    if (db?.code === "22003") return { error: "The amount or quantity is too large." };
    throw cause;
  }
}
