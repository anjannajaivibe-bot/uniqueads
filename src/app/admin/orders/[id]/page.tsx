import { validRecordId } from "@/lib/format";
import { ActionForm } from "@/components/action-form";
import { ACCESS, requireRoles } from "@/lib/auth/permissions";
import Link from "next/link";
import { notFound } from "next/navigation";
import { PageHeader, Status } from "@/components/ui";
import {
  getActiveWorkers,
  getOrderActivity,
  getOrderAssignments,
  getOrderById,
  getOrderLocations,
  getOrderSupervisors,
} from "@/lib/order-queries";
import {
  addOrderLocation,
  assignWorkerToOrder,
  updateOrder,
  updateOrderLocation,
  updateOrderStatus,
} from "../actions";

export const dynamic = "force-dynamic";

function label(value: string | null | undefined) {
  return String(value ?? "")
    .replaceAll("_", " ")
    .replace(/\b\w/g, (c) => c.toUpperCase());
}

function date(value: any) {
  if (!value) return "Not set";
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return "Not set";
  return new Intl.DateTimeFormat("en-IN", {
    day: "2-digit",
    month: "short",
    year: "numeric",
  }).format(d);
}

function dateTime(value: any) {
  if (!value) return "";
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return "";
  return new Intl.DateTimeFormat("en-IN", {
    day: "2-digit",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  }).format(d);
}

function inputDate(value: any) {
  if (!value) return "";
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return "";
  return d.toISOString().slice(0, 10);
}

function currency(value: unknown) {
  return new Intl.NumberFormat("en-IN", {
    style: "currency",
    currency: "INR",
    maximumFractionDigits: 2,
  }).format(Number(value || 0));
}

function whatsappHref(raw: any, orderNo: string) {
  const digits = String(raw ?? "").replace(/\D/g, "");
  if (!digits) return null;
  const phone = digits.length === 10 ? `91${digits}` : digits;
  const text = encodeURIComponent(
    `Dear Customer, Unique Ads order ${orderNo} is under execution. We will keep you updated on campaign progress.`
  );
  return `https://wa.me/${phone}?text=${text}`;
}

export default async function OrderDetailPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const currentUser = await requireRoles(ACCESS.operations);
  const { id } = await params;
  if (!validRecordId(id)) notFound();

  const [order, locations, assignments, activity, supervisors, workers] =
    await Promise.all([
      getOrderById(id),
      getOrderLocations(id),
      getOrderAssignments(id),
      getOrderActivity(id),
      getOrderSupervisors(),
      getActiveWorkers(),
    ]);

  if (!order) notFound();
  const o = order as any;
  const received = Number(o.received);
  const balance = Math.max(0, Number(o.total_order_amount) - received);

  const activeLocations = locations.filter(location => location.status !== "cancelled");
  const locationCount = activeLocations.length;
  const assignedAreaSqft = activeLocations.reduce((sum:number,l:any)=>sum+Number(l.area_sqft || 0),0);
  const remainingAreaSqft = o.contract_area_sqft === null ? null : Math.max(0,Number(o.contract_area_sqft) - assignedAreaSqft);
  const completedLocations = locations.filter(
    (location: any) => location.status === "completed"
  ).length;
  const progress =
    locationCount === 0
      ? 0
      : Math.round(
          activeLocations.reduce(
            (sum: number, location: any) =>
              sum + Number(location.progress_percent || 0),
            0
          ) / locationCount
        );

  const overdue =
    o.due_date &&
    !["completed", "invoiced", "closed", "cancelled"].includes(o.status) &&
    new Date(o.due_date).getTime() < Date.now();

  const whatsapp = whatsappHref(o.whatsapp || o.phone, o.order_no);

  return (
    <>
      <PageHeader
        title={o.order_no}
        description={`${o.company_name} · ${o.campaign_name}`}
        action={
          <div className="header-actions">
            <Link href={`/admin/reports/work-photos?order=${o.id}`} className="button button-secondary">GPS Photo Report</Link>
            {currentUser.role === "super_admin" ? <Link href={`/admin/finance/collections?order=${o.id}`} className="button button-secondary">Company Collections</Link> : null}
            <Link href="/admin/orders" className="button button-secondary">
              Back to Orders
            </Link>
            {o.quotation_id ? (
              <Link
                href={`/admin/quotations/${o.quotation_id}`}
                className="button button-secondary"
              >
                View Quotation
              </Link>
            ) : null}
            {whatsapp ? (
              <a
                href={whatsapp}
                target="_blank"
                rel="noreferrer"
                className="button button-whatsapp"
              >
                WhatsApp
              </a>
            ) : null}
          </div>
        }
      />

      <section className="panel order-hero-card">
        <div className="order-hero-head">
          <div>
            <div className="lead-status-row">
              <Status value={o.status} />
              {overdue ? <span className="overdue-pill">Order overdue</span> : null}
            </div>
            <h2>{o.campaign_name}</h2>
            <p>{o.work_instructions || "No work instructions recorded yet."}</p>
          </div>
          <div className="order-value-block">
            <span>Order Value</span>
            <strong>{currency(o.total_order_amount)}</strong>
            <small>Received: {currency(received)} · Outstanding: {currency(balance)}</small>
          </div>
        </div>

        <div className="order-progress-overview">
          <div>
            <span>Overall Progress</span>
            <strong>{progress}%</strong>
          </div>
          <div className="order-progress-track">
            <span style={{ width: `${Math.max(0, Math.min(100, progress))}%` }} />
          </div>
          <small>{completedLocations} of {locationCount} locations completed</small>
        </div>

        <div className="lead-facts order-facts">
          <div><span>Customer Company</span><strong>{o.company_name}</strong></div>
          <div><span>Receiving Entity</span><strong>{o.entity_code === "unique_advertisers" ? "Unique Advertisers" : "Unique Ads"}</strong></div>
          <div><span>Company Work Order No.</span><strong>{o.client_work_order_no || "Legacy / not recorded"}</strong></div>
          <div><span>Company Invoice No.</span><strong>{o.client_invoice_no || "Not provided"}</strong></div>
          <div><span>Contract Area</span><strong>{o.contract_area_sqft ? `${Number(o.contract_area_sqft).toLocaleString("en-IN")} sq.ft` : "Not recorded"}</strong></div>
          <div><span>Company Rate / sq.ft</span><strong>{o.client_rate_per_sqft !== null ? currency(o.client_rate_per_sqft) : "Not recorded"}</strong></div>
          <div><span>Advertising Type</span><strong>{o.advertising_type || "Not set"}</strong></div>
          <div><span>Start Date</span><strong>{date(o.start_date)}</strong></div>
          <div><span>Due Date</span><strong className={overdue ? "followup-overdue" : ""}>{date(o.due_date)}</strong></div>
          <div><span>Supervisor</span><strong>{o.supervisor_name || "Unassigned"}</strong></div>
          <div><span>Quotation</span><strong>{o.quotation_no || "Direct order"}</strong></div>
          <div><span>Customer Phone</span><strong>{o.phone || "Not provided"}</strong></div>
          <div><span>Created By</span><strong>{o.created_by_name || "System"}</strong></div>
        </div>
      </section>

      <div className="order-detail-grid">
        <section className="order-main-column">
          <article className="form-card">
            <div className="form-section-title">
              <div>
                <h2>Order Planning</h2>
                <p>Dates, supervisor and field instructions for the confirmed campaign.</p>
              </div>
            </div>

            <ActionForm action={updateOrder}>
              <input type="hidden" name="order_id" value={o.id} />
              <div className="form-grid">
                <label>
                  <span>Campaign Name *</span>
                  <input name="campaign_name" required defaultValue={o.campaign_name} />
                </label>
                <label>
                  <span>Advertising Type</span>
                  <input name="advertising_type" defaultValue={o.advertising_type || ""} />
                </label>
                <label>
                  <span>Start Date</span>
                  <input name="start_date" type="date" defaultValue={inputDate(o.start_date)} />
                </label>
                <label>
                  <span>Due Date</span>
                  <input name="due_date" type="date" defaultValue={inputDate(o.due_date)} />
                </label>
                <label>
                  <span>Supervisor</span>
                  <select name="assigned_supervisor" defaultValue={o.assigned_supervisor || ""}>
                    <option value="">Unassigned</option>
                    {supervisors.map((user: any) => (
                      <option key={user.id} value={user.id}>
                        {user.full_name} · {label(user.role)}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="full">
                  <span>Work Instructions</span>
                  <textarea
                    name="work_instructions"
                    rows={4}
                    defaultValue={o.work_instructions || ""}
                  />
                </label>
              </div>
              <div className="form-actions">
                <button type="submit" className="button button-primary">
                  Save Planning
                </button>
              </div>
            </ActionForm>
          </article>

          <article className="form-card">
            <div className="form-section-title">
              <div>
                <h2>Campaign Locations</h2>
                <p>Allocate the company contract to individual wall and advertising sites in square feet. {remainingAreaSqft !== null ? `Remaining to allocate: ${remainingAreaSqft.toLocaleString("en-IN")} sq.ft.` : ""}</p>
              </div>
            </div>

            <ActionForm action={addOrderLocation}>
              <input type="hidden" name="order_id" value={o.id} />
              <div className="form-grid">
                <label>
                  <span>Location Name *</span>
                  <input
                    name="location_name"
                    required
                    placeholder="Example: Sangareddy Main Road - Wall 01"
                  />
                </label>
                <label>
                  <span>State</span>
                  <select name="state" defaultValue="">
                    <option value="">Select</option>
                    <option>Telangana</option>
                    <option>Andhra Pradesh</option>
                    <option>Karnataka</option>
                  </select>
                </label>
                <label>
                  <span>District</span>
                  <input name="district" placeholder="District" />
                </label>
                <label>
                  <span>City / Town</span>
                  <input name="city" placeholder="City / town" />
                </label>
                <label>
                  <span>Road</span>
                  <input name="road" placeholder="Road / highway" />
                </label>
                <label>
                  <span>Landmark</span>
                  <input name="landmark" placeholder="Nearby landmark" />
                </label>
                <label>
                  <span>Wall / Site Size</span>
                  <input name="wall_size" placeholder="Example: 20 ft × 10 ft" />
                </label>
                <label>
                  <span>Total Site Area (sq.ft) *</span>
                  <input name="area_sqft" type="number" min="0.01" step="0.01" required />
                </label>
                <label>
                  <span>Quantity</span>
                  <input name="quantity" type="number" min="1" step="1" defaultValue="1" />
                </label>
                <label>
                  <span>Planned Date</span>
                  <input name="planned_date" type="date" />
                </label>
                <label>
                  <span>Latitude</span>
                  <input name="latitude" type="number" step="0.0000001" />
                </label>
                <label>
                  <span>Longitude</span>
                  <input name="longitude" type="number" step="0.0000001" />
                </label>
                <label className="full">
                  <span>Notes</span>
                  <textarea name="notes" rows={2} />
                </label>
              </div>
              <div className="form-actions">
                <button type="submit" className="button button-primary">
                  Add Location
                </button>
              </div>
            </ActionForm>

            <div className="execution-location-list">
              {locations.length === 0 ? (
                <div className="empty-state">
                  No campaign locations yet. Add the first execution location above.
                </div>
              ) : (
                locations.map((location: any) => (
                  <details className="execution-location-card" key={location.id}>
                    <summary>
                      <div>
                        <strong>{location.location_name}</strong>
                        <span>
                          {[location.city, location.district, location.state]
                            .filter(Boolean)
                            .join(" · ") || "Location details not specified"}
                        </span>
                      </div>
                      <div className="execution-location-summary-right">
                        <span className={`status status-${location.status}`}>
                          {label(location.status)}
                        </span>
                        <strong>{Number(location.progress_percent || 0)}%</strong>
                      </div>
                    </summary>

                    <div className="execution-location-body">
                      <div className="location-meta-grid">
                        <div><span>Planned</span><strong>{date(location.planned_date)}</strong></div>
                        <div><span>Allocated Area</span><strong>{location.area_sqft ? `${location.area_sqft} sq.ft` : "Not set"}</strong></div>
                        <div><span>Reported Completed</span><strong>{location.completed_area_sqft ? `${location.completed_area_sqft} sq.ft` : "0 sq.ft"}</strong></div>
                        <div><span>Quantity</span><strong>{location.quantity}</strong></div>
                        <div><span>Workers</span><strong>{location.worker_count}</strong></div>
                        <div><span>Client Approved</span><strong>{location.client_approved ? "Yes" : "No"}</strong></div>
                        <div><span>Unique Ads Verified</span><strong>{location.verified_at ? dateTime(location.verified_at) : location.status === "quality_check" ? "Awaiting review" : "Not verified"}</strong></div>
                        <div><span>Completed</span><strong>{date(location.completed_date)}</strong></div>
                      </div>

                      <ActionForm action={updateOrderLocation}>
                        <input type="hidden" name="order_id" value={o.id} />
                        <input type="hidden" name="location_id" value={location.id} />
                        <div className="form-grid compact-grid">
                          <label>
                            <span>Status</span>
                            <select name="status" defaultValue={location.status}>
                              <option value="pending">Pending</option>
                              <option value="assigned">Assigned</option>
                              <option value="in_progress">In Progress</option>
                              <option value="quality_check">Quality Check</option>
                              <option value="completed">Verified Complete (requires live GPS photo)</option>
                              <option value="blocked">Blocked</option>
                              <option value="cancelled">Cancelled</option>
                            </select>
                          </label>
                          <label>
                            <span>Progress %</span>
                            <input
                              name="progress_percent"
                              type="number"
                              min="0"
                              max="100"
                              step="1"
                              defaultValue={location.progress_percent}
                            />
                          </label>
                          <label>
                            <span>Client Approved</span>
                            <select
                              name="client_approved"
                              defaultValue={location.client_approved ? "true" : "false"}
                            >
                              <option value="false">No</option>
                              <option value="true">Yes</option>
                            </select>
                          </label>
                          <label className="full">
                            <span>Execution Notes</span>
                            <textarea name="notes" rows={2} defaultValue={location.notes || ""} />
                          </label>
                        </div>
                        <div className="form-actions">
                          <button className="button button-secondary" type="submit">
                            Update Location
                          </button>
                        </div>
                      </ActionForm>
                    </div>
                  </details>
                ))
              )}
            </div>
          </article>

          <article className="form-card">
            <div className="form-section-title">
              <div>
                <h2>Subcontractor Work Allocation</h2>
                <p>Allocate the whole work order or individual wall locations. Each subcontractor needs a linked ERP login.</p>
              </div>
            </div>

            {workers.length === 0 ? (
              <div className="empty-state">
                No active subcontractors exist yet. Add a subcontractor and create a linked login in Settings → Users & Access.
              </div>
            ) : (
              <ActionForm action={assignWorkerToOrder}>
                <input type="hidden" name="order_id" value={o.id} />
                <div className="form-grid">
                  <label>
                    <span>Subcontractor / Field Team *</span>
                    <select name="worker_id" required defaultValue="">
                      <option value="">Select subcontractor</option>
                      {workers.map((worker: any) => (
                        <option key={worker.id} value={worker.id}>
                          {worker.name} · {label(worker.skill)}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label>
                    <span>Location</span>
                    <select name="order_location_id" defaultValue="">
                      <option value="">Whole order / general assignment</option>
                      {locations.map((location: any) => (
                        <option key={location.id} value={location.id}>
                          {location.location_name}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label>
                    <span>Role on Job</span>
                    <input name="role_on_job" placeholder="Painter / helper / team lead..." />
                  </label>
                  <label>
                    <span>Payment Basis</span>
                    <input value="Per sq.ft (required)" readOnly aria-label="Payment basis" />
                  </label>
                  <label>
                    <span>Agreed Subcontract Rate / sq.ft (₹) *</span>
                    <input name="agreed_rate" type="number" min="0" step="0.01" required />
                  </label>
                  <p className="full" style={{margin:0}}>
                    Subcontract value is calculated automatically from the allocated area × rate per sq.ft.
                    Enter the location area first for location-specific assignments.
                  </p>
                  <label className="full">
                    <span>Assignment Notes</span>
                    <textarea name="notes" rows={2} />
                  </label>
                </div>
                <div className="form-actions">
                  <button className="button button-primary" type="submit">
                    Allocate Work
                  </button>
                </div>
              </ActionForm>
            )}

            <div className="assignment-list">
              {assignments.length === 0 ? (
                <div className="empty-state">No workers assigned yet.</div>
              ) : (
                assignments.map((assignment: any) => (
                  <div className="assignment-row" key={assignment.id}>
                    <div>
                      <strong>{assignment.worker_name}</strong>
                      <span>
                        {label(assignment.worker_skill)}
                        {assignment.role_on_job ? ` · ${assignment.role_on_job}` : ""}
                      </span>
                    </div>
                    <div>
                      <span>{assignment.location_name || "Whole order"}</span>
                      <strong>
                        {assignment.agreed_amount
                          ? currency(assignment.agreed_amount)
                          : assignment.agreed_rate
                            ? `${currency(assignment.agreed_rate)} · ${label(assignment.agreed_payment_mode || "")}`
                            : "Payment not set"}
                      </strong>
                    </div>
                  </div>
                ))
              )}
            </div>
          </article>
        </section>

        <aside className="order-side-column">
          <article className="form-card sticky-card">
            <div className="form-section-title">
              <div>
                <h2>Order Status</h2>
                <p>Move the campaign through its operational stages.</p>
              </div>
            </div>

            <ActionForm action={updateOrderStatus}>
              <input type="hidden" name="order_id" value={o.id} />
              <label className="stacked-field">
                <span>Status</span>
                <select name="status" defaultValue={o.status}>
                  <option value="order_received">Order Received</option>
                  <option value="planning">Planning</option>
                  <option value="team_assigned">Team Assigned</option>
                  <option value="material_ready">Material Ready</option>
                  <option value="work_started">Work Started</option>
                  <option value="in_progress">In Progress</option>
                  <option value="quality_check">Quality Check</option>
                  <option value="customer_approval">Customer Approval</option>
                  <option value="completed">Completed</option>
                  <option value="invoiced">Invoiced</option>
                  <option value="closed">Closed</option>
                  <option value="cancelled">Cancelled</option>
                </select>
              </label>
              <button type="submit" className="button button-primary button-full">
                Update Status
              </button>
            </ActionForm>

            <div className="side-divider" />

            <div className="order-finance-mini">
              <div><span>Order Value</span><strong>{currency(o.total_order_amount)}</strong></div>
              <div><span>Advance</span><strong>{currency(o.advance_received)}</strong></div>
              <div><span>Order Balance</span><strong>{currency(Math.max(0, Number(o.total_order_amount) - Number(o.advance_received)))}</strong></div>
            </div>
          </article>

          <article className="panel activity-panel">
            <div className="panel-head">
              <div>
                <h2>Activity</h2>
                <p>Order audit trail.</p>
              </div>
            </div>
            <div className="activity-list">
              {activity.length === 0 ? (
                <div className="empty-state">No order activity yet.</div>
              ) : (
                activity.map((item: any) => (
                  <div className="activity-item" key={item.id}>
                    <span className="activity-dot" />
                    <div>
                      <strong>{item.description}</strong>
                      <span>
                        {item.actor_name || "System"} · {dateTime(item.created_at)}
                      </span>
                    </div>
                  </div>
                ))
              )}
            </div>
          </article>
        </aside>
      </div>
    </>
  );
}
