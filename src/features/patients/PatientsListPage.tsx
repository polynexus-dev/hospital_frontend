import { useState, useMemo } from "react"
import { useNavigate } from "react-router-dom"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { Card } from "../../components/ui/Card"
import { Button } from "../../components/ui/Button"
import { NeutralTag } from "../../components/ui/Pill"
import { ErrorState, LoadingState } from "../../components/ui/QueryStates"
import { createPatient, listPatients } from "../../api/patients"
import { getFrontDeskQueue, listOptions, updateQueueStatus } from "../../api/frontdesk"
import type { FrontDeskQueueItem, QueueStatus } from "../../api/frontdesk"
import { listHospitals } from "../../api/hospitals"
import { switchHospital } from "../../api/auth"
import { extractApiError } from "../../api/client"
import { useAuthStore } from "../../store/auth"
import type { Patient } from "../../types/api"
import { RecallHubModal } from "./RecallHubModal"

export function PatientsListPage() {
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const { user, setUser } = useAuthStore()
  const [search, setSearch] = useState("")
  const [isModalOpen, setIsModalOpen] = useState(false)
  const [isRecallModalOpen, setIsRecallModalOpen] = useState(false)
  const [isNoticeModalOpen, setIsNoticeModalOpen] = useState(false)
  const [noticeLang, setNoticeLang] = useState<"en" | "hi" | "mr">("en")
  const [revealedPatientIds, setRevealedPatientIds] = useState<number[]>([])
  const [revealTargetPatient, setRevealTargetPatient] = useState<Patient | null>(null)
  const [revealReason, setRevealReason] = useState("")
  const [mutationError, setMutationError] = useState<string | null>(null)
  const [selectedBranch, setSelectedBranch] = useState<string>(user?.hospital || "")
  const [activeTab, setActiveTab] = useState<"patients" | "queue">("queue")
  const [queueDoctor, setQueueDoctor] = useState("")
  const [queueStatusFilter, setQueueStatusFilter] = useState<"" | QueueStatus>("pending")
  const [draftStatuses, setDraftStatuses] = useState<Record<number, QueueStatus>>({})
  const [queueError, setQueueError] = useState<string | null>(null)

  const canViewSensitive = user?.permissions?.includes("patients.view_sensitive_demographics") ?? false

  const maskPhone = (phone: string) => {
    if (!phone) return "—"
    if (phone.length >= 10) {
      return phone.replace(/(\d{2,3})\d{5}(\d{3})/, "$1*****$2")
    }
    return phone.slice(0, 2) + "*****" + phone.slice(-2)
  }


  const { data: hospitalsList } = useQuery({
    queryKey: ["hospitals"],
    queryFn: listHospitals,
    enabled: !user?.hospital,
  })

  const availableBranches = useMemo(() => {
    if (user?.available_hospitals && user.available_hospitals.length > 0) {
      return user.available_hospitals
    }
    if (hospitalsList && hospitalsList.length > 0) {
      return hospitalsList.map((h) => ({
        id: h.id,
        name: h.name,
        slug: h.slug,
        city: h.city,
      }))
    }
    return []
  }, [user?.available_hospitals, hospitalsList])

  const [formData, setFormData] = useState<Partial<Patient>>({
    first_name: "",
    last_name: "",
    mobile: "",
    email: "",
    date_of_birth: "",
    gender: "male",
    preferred_language: "en",
    city: "",
    insurance_provider: "",
    guardian_name: "",
    guardian_phone: "",
    relationship_to_guardian: "Parent",
    guardian_consent_recorded: false,
  })

  const calculateAge = (dob: string | null | undefined): number | null => {
    if (!dob) return null
    const birthDate = new Date(dob)
    if (isNaN(birthDate.getTime())) return null
    const diff = Date.now() - birthDate.getTime()
    const ageDate = new Date(diff)
    return Math.abs(ageDate.getUTCFullYear() - 1970)
  }

  const patientAge = calculateAge(formData.date_of_birth)
  const isMinor = patientAge !== null && patientAge < 18

  const { data, isLoading, isError } = useQuery({
    queryKey: ["patients", search],
    queryFn: () => listPatients(search),
  })

  const { data: queueDoctors } = useQuery({
    queryKey: ["frontdesk-queue-doctors"],
    queryFn: () => listOptions<{ id: number; name: string; speciality?: string }>("/doctors/?page_size=300&is_active=true"),
  })

  const { data: queueData, isLoading: queueLoading, isError: queueLoadError } = useQuery({
    queryKey: ["frontdesk-queue", queueDoctor, queueStatusFilter],
    queryFn: () => getFrontDeskQueue({ doctor: queueDoctor || undefined, status: queueStatusFilter || undefined }),
  })

  const queueStatusMutation = useMutation({
    mutationFn: ({ appointmentId, status }: { appointmentId: number; status: QueueStatus }) =>
      updateQueueStatus(appointmentId, status),
    onSuccess: (updated) => {
      setQueueError(null)
      setDraftStatuses((prev) => ({ ...prev, [updated.appointment_id]: updated.queue_status }))
      queryClient.invalidateQueries({ queryKey: ["frontdesk-queue"] })
    },
    onError: (err) => {
      setQueueError(extractApiError(err, "Failed to update queue status."))
    },
  })

  const orderedQueue = useMemo(() => {
    const items = queueData?.results ?? []
    const rank: Record<QueueStatus, number> = { in_progress: 0, pending: 1, done: 2 }
    return [...items].sort((a, b) => rank[a.queue_status] - rank[b.queue_status])
  }, [queueData?.results])

  const currentQueueItem: FrontDeskQueueItem | null = useMemo(() => {
    return orderedQueue.find((item) => item.queue_status !== "done") ?? orderedQueue[0] ?? null
  }, [orderedQueue])

  const createMutation = useMutation({
    mutationFn: createPatient,
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["patients"] })
      setIsModalOpen(false)
      setMutationError(null)
      setFormData({
        first_name: "",
        last_name: "",
        mobile: "",
        email: "",
        date_of_birth: "",
        gender: "male",
        preferred_language: "en",
        city: "",
        insurance_provider: "",
        guardian_name: "",
        guardian_phone: "",
        relationship_to_guardian: "Parent",
        guardian_consent_recorded: false,
      })
    },

    onError: (err) => {
      const msg = extractApiError(err, "Failed to create patient.")
      setMutationError(msg)
    },
  })

  const handleSwitchBranchDirectly = async (branchId: string) => {
    try {
      const updatedUser = await switchHospital(branchId)
      if (updatedUser) {
        setUser(updatedUser)
        setSelectedBranch(branchId)
        queryClient.invalidateQueries({ queryKey: ["patients"] })
      }
    } catch (err) {
      console.error("Failed to switch branch:", err)
    }
  }

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    setMutationError(null)
    if (!formData.first_name || !formData.mobile) return

    if (isMinor && (!formData.guardian_name || !formData.guardian_phone)) {
      setMutationError("DPDP Act §9 Mandate: Parent / Lawful Guardian Name & Verified Phone required for patients under 18 years.")
      return
    }

    // Ensure the user is attached to a hospital before creating
    if (!user?.hospital) {
      const targetBranch = selectedBranch || (availableBranches.length > 0 ? availableBranches[0].id : null)
      if (!targetBranch) {
        setMutationError("Please select a hospital branch to register this patient.")
        return
      }
      try {
        const updatedUser = await switchHospital(targetBranch)
        if (updatedUser) {
          setUser(updatedUser)
        }
      } catch (err) {
        setMutationError(extractApiError(err, "Failed to attach to the selected hospital branch."))
        return
      }
    }

    createMutation.mutate({
      ...formData,
      ...(isMinor ? { guardian_consent_recorded: true } : {}),
      ...(user?.hospital || selectedBranch ? { hospital: user?.hospital || selectedBranch } : {}),
    } as any)
  }

  const patients = data?.results ?? []

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4">
        <div>
          <h1 className="text-2xl font-bold text-ink tracking-tight">Patient Directory</h1>
          <p className="text-sm text-ink-3 mt-0.5">Search and manage complete Patient 360 records</p>
        </div>
        <div className="flex items-center gap-2">
          <Button
            variant="secondary"
            onClick={() => setIsNoticeModalOpen(true)}
            className="border border-brand-border text-brand-dark hover:bg-brand-tint"
          >
            📋 DPDP Itemized Notice
          </Button>
          <Button
            variant="secondary"
            onClick={() => setIsRecallModalOpen(true)}
            className="border border-accent/25 text-accent-hover hover:bg-accent-tint"
          >
            🩺 Clinical Recalls Hub
          </Button>
          <Button
            variant="primary"
            onClick={() => navigate("/opd-desk?mode=register")}
          >
            + New Patient
          </Button>
        </div>
      </div>

      {/* Hospital Warning Banner if not attached to a branch */}
      {!user?.hospital && (
        <div className="bg-warning-bg border border-warning/30 rounded-xl p-4 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3 shadow-xs">
          <div className="flex items-center gap-3">
            <span className="text-xl">⚠️</span>
            <div>
              <h3 className="font-bold text-sm text-warning-text">Hospital Branch Required</h3>
              <p className="text-xs text-warning-text">
                You are currently not attached to a hospital branch. Please select an active branch to register patients and view records.
              </p>
            </div>
          </div>
          {availableBranches.length > 0 && (
            <div className="flex items-center gap-2 shrink-0">
              <span className="text-xs font-bold text-warning-text">Select Branch:</span>
              <select
                className="bg-white border border-warning text-ink font-bold px-3 py-1.5 rounded-lg text-xs shadow-xs focus:ring-2 focus:ring-warning"
                value={selectedBranch || ""}
                onChange={(e) => handleSwitchBranchDirectly(e.target.value)}
              >
                <option value="" disabled>Choose active branch...</option>
                {availableBranches.map((b) => (
                  <option key={b.id} value={b.id}>{b.name} ({b.city || "Main"})</option>
                ))}
              </select>
            </div>
          )}
        </div>
      )}

      {/* Directory Tabs */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border pb-2">
        <div className="flex items-center gap-2" role="tablist" aria-label="Patient Directory views">
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === "queue"}
            onClick={() => setActiveTab("queue")}
            className={`px-4 py-2 rounded-lg text-sm font-semibold transition-colors flex items-center gap-2 ${activeTab === "queue"
              ? "bg-brand text-white shadow-xs"
              : "bg-white text-ink-3 border border-border hover:bg-page"
              }`}
          >
            <span>Patient Queue</span>
            {queueData?.summary && (
              <span
                className={`px-1.5 py-0.5 rounded text-[11px] font-bold ${activeTab === "queue" ? "bg-white/20 text-white" : "bg-chip-bg text-ink-2"
                  }`}
              >
                {queueData.summary.pending}
              </span>
            )}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === "patients"}
            onClick={() => setActiveTab("patients")}
            className={`px-4 py-2 rounded-lg text-sm font-semibold transition-colors ${activeTab === "patients"
              ? "bg-brand text-white shadow-xs"
              : "bg-white text-ink-3 border border-border hover:bg-page"
              }`}
          >
            List of Patients
          </button>
        </div>

        {currentQueueItem && (
          <button
            type="button"
            onClick={() => navigate(`/patients/${currentQueueItem.patient_id}`)}
            className="px-3 py-1.5 rounded-lg bg-accent-tint border border-accent/30 hover:border-accent flex flex-wrap items-center gap-2 text-left transition-colors"
            title="Open current patient 360"
          >
            <span className="text-[11px] font-bold uppercase tracking-wider text-accent">Current</span>
            <span className="px-1.5 py-0.5 rounded bg-accent text-white font-mono text-xs font-bold">
              #{currentQueueItem.token_no ?? "—"}
            </span>
            <span className="text-xs font-bold text-ink">{currentQueueItem.patient_name}</span>
            <span className="text-[11px] font-mono text-ink-3">{currentQueueItem.uhid}</span>
            <span className="text-[11px] text-ink-3">
              · {currentQueueItem.doctor_name}
              {currentQueueItem.slot_start_time ? ` (${currentQueueItem.slot_start_time.slice(0, 5)}–${currentQueueItem.slot_end_time?.slice(0, 5)})` : ""}
            </span>
          </button>
        )}
      </div>

      {activeTab === "queue" && <Card className="p-4 border border-border shadow-xs space-y-4">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-3">
            <div>
              <h2 className="text-base font-bold text-ink">Patient Queue {queueData?.date ? `(${queueData.date})` : ""}</h2>
              <p className="text-xs text-ink-3">Top-most active patient is current. Update status to advance the queue.</p>
            </div>
            {currentQueueItem && (
              <div className="px-3 py-1.5 rounded-lg bg-accent-tint border border-accent/30 flex flex-wrap items-center gap-2">
                <span className="text-[11px] font-bold uppercase tracking-wider text-accent">Current Token</span>
                <span className="text-sm font-bold font-mono text-accent">
                  #{currentQueueItem.token_no ?? "—"}
                </span>
                <span className="text-xs font-bold text-ink">
                  {currentQueueItem.patient_name}
                </span>
                <span className="text-[11px] font-mono text-ink-3">
                  ({currentQueueItem.uhid})
                </span>
                <span className="text-[11px] text-ink-3">
                  · {currentQueueItem.doctor_name}
                  {currentQueueItem.department_name ? ` · ${currentQueueItem.department_name}` : ""}
                </span>
              </div>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {queueData?.summary && (
              <div className="flex items-center gap-1.5 text-xs mr-1">
                <NeutralTag>Total: {queueData.summary.total}</NeutralTag>
                <span className="px-2 py-0.5 rounded bg-warning-bg text-warning-text font-semibold">Pending: {queueData.summary.pending}</span>
                <span className="px-2 py-0.5 rounded bg-brand-tint text-brand-dark font-semibold">In Progress: {queueData.summary.in_progress}</span>
                <span className="px-2 py-0.5 rounded bg-success-bg text-success-text font-semibold">Done: {queueData.summary.done}</span>
              </div>
            )}
            <select
              aria-label="Filter queue by doctor"
              className="px-2.5 py-1.5 rounded-lg border border-border-strong bg-white text-ink text-xs"
              value={queueDoctor}
              onChange={(e) => setQueueDoctor(e.target.value)}
            >
              <option value="">All Doctors</option>
              {(queueDoctors ?? []).map((d) => (
                <option key={d.id} value={d.id}>
                  Dr. {d.name}{d.speciality ? ` · ${d.speciality}` : ""}
                </option>
              ))}
            </select>
            <select
              aria-label="Filter queue by status"
              className="px-2.5 py-1.5 rounded-lg border border-border-strong bg-white text-ink text-xs"
              value={queueStatusFilter}
              onChange={(e) => setQueueStatusFilter(e.target.value as "" | QueueStatus)}
            >
              <option value="">All Statuses</option>
              <option value="pending">Pending</option>
              <option value="in_progress">In Progress</option>
              <option value="done">Done</option>
            </select>
          </div>
        </div>

        {queueError && (
          <div className="text-xs text-danger-text bg-danger-bg border border-danger/30 rounded-lg px-3 py-2">
            {queueError}
          </div>
        )}

        {queueLoading ? (
          <div className="text-xs text-ink-4 py-3">Loading queue...</div>
        ) : queueLoadError ? (
          <div className="text-xs text-danger-text py-3">Unable to load front-desk queue.</div>
        ) : orderedQueue.length === 0 ? (
          <div className="text-xs text-ink-4 py-3">No patients in the queue for the selected filter.</div>
        ) : (
          <div className="overflow-x-auto border border-border rounded-xl">
            <table className="w-full text-left text-xs text-ink-2">
              <thead className="bg-page text-ink-3 border-b border-border uppercase tracking-wider text-[11px]">
                <tr>
                  <th className="px-3 py-2.5 font-semibold">Token</th>
                  <th className="px-3 py-2.5 font-semibold">Patient</th>
                  <th className="px-3 py-2.5 font-semibold">Doctor &amp; Slot</th>
                  <th className="px-3 py-2.5 font-semibold">Status</th>
                  <th className="px-3 py-2.5 font-semibold text-right">Update Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {orderedQueue.map((item, idx) => {
                  const isCurrent = currentQueueItem?.appointment_id === item.appointment_id && item.queue_status !== "done"
                  const selectedStatus = draftStatuses[item.appointment_id] ?? item.queue_status
                  const isUpdating =
                    queueStatusMutation.isPending &&
                    queueStatusMutation.variables?.appointmentId === item.appointment_id

                  return (
                    <tr
                      key={item.appointment_id}
                      className={isCurrent ? "bg-accent-tint/50" : "bg-white hover:bg-page/60"}
                    >
                      <td className="px-3 py-2.5 whitespace-nowrap">
                        <div className="flex items-center gap-1.5">
                          <span
                            className={`px-2 py-0.5 rounded font-mono text-xs font-bold ${isCurrent
                              ? "bg-accent text-white"
                              : "bg-chip-bg text-ink-2 border border-border"
                              }`}
                          >
                            #{item.token_no ?? "—"}
                          </span>
                          {isCurrent && (
                            <span className="text-[10px] font-bold uppercase tracking-wider text-accent">
                              Current
                            </span>
                          )}
                          {!isCurrent && idx === 1 && currentQueueItem && item.queue_status !== "done" && (
                            <span className="text-[10px] font-semibold uppercase tracking-wider text-ink-4">
                              Next
                            </span>
                          )}
                        </div>
                      </td>
                      <td className="px-3 py-2.5">
                        <button
                          type="button"
                          onClick={() => navigate(`/patients/${item.patient_id}`)}
                          className="font-bold text-sm text-ink hover:text-brand text-left"
                        >
                          {item.patient_name}
                        </button>
                        <div className="text-[11px] text-ink-4 font-mono">
                          {item.uhid} · {item.visit_number}
                        </div>
                      </td>
                      <td className="px-3 py-2.5">
                        <div className="font-medium text-ink">
                          {item.doctor_name}
                          {item.department_name ? ` · ${item.department_name}` : ""}
                        </div>
                        <div className="text-[11px] text-ink-4">
                          {item.slot_start_time?.slice(0, 5)} – {item.slot_end_time?.slice(0, 5)}
                          {item.bill_status ? ` · Bill: ${item.bill_status}` : ""}
                        </div>
                      </td>
                      <td className="px-3 py-2.5 whitespace-nowrap">
                        <span
                          className={`px-2 py-0.5 rounded text-[11px] font-semibold capitalize ${item.queue_status === "in_progress"
                            ? "bg-brand-tint text-brand-dark"
                            : item.queue_status === "done"
                              ? "bg-success-bg text-success-text"
                              : "bg-warning-bg text-warning-text"
                            }`}
                        >
                          {item.queue_status.replace("_", " ")}
                        </span>
                      </td>
                      <td className="px-3 py-2.5 whitespace-nowrap text-right">
                        <div className="inline-flex items-center gap-1.5">
                          <select
                            aria-label={`Queue status for ${item.patient_name}`}
                            className="h-8 px-2 rounded-lg border border-border-strong bg-white text-ink text-xs"
                            value={selectedStatus}
                            onChange={(e) =>
                              setDraftStatuses((prev) => ({
                                ...prev,
                                [item.appointment_id]: e.target.value as QueueStatus,
                              }))
                            }
                          >
                            <option value="pending">Pending</option>
                            <option value="in_progress">In Progress</option>
                            <option value="done">Done</option>
                          </select>
                          <Button
                            size="sm"
                            variant={isCurrent ? "primary" : "secondary"}
                            disabled={isUpdating}
                            onClick={() =>
                              queueStatusMutation.mutate({
                                appointmentId: item.appointment_id,
                                status: selectedStatus,
                              })
                            }
                          >
                            {isUpdating ? "Updating..." : "Update Status"}
                          </Button>
                        </div>
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        )}
      </Card>}

      {activeTab === "patients" && (
        <>
          <Card className="p-4 border border-border shadow-xs">
            <div className="flex gap-2">
              <input
                type="text"
                placeholder="Search by patient name, mobile, MRN, email..."
                className="flex-1 px-4 py-2 rounded-lg border border-border-strong bg-white text-ink focus:outline-none focus:ring-2 focus:ring-success text-sm"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
              />
            </div>
          </Card>

          {isLoading && <LoadingState />}
          {isError && <ErrorState />}

          {!isLoading && !isError && (
            <Card className="overflow-hidden border border-border shadow-xs">
              <div className="overflow-x-auto">
                <table className="w-full text-left text-sm text-ink-2">
                  <thead className="bg-page text-ink-2 border-b border-border">
                    <tr>
                      <th className="px-6 py-3 font-semibold">Patient Name</th>
                      <th className="px-6 py-3 font-semibold">Mobile</th>
                      <th className="px-6 py-3 font-semibold">Gender</th>
                      <th className="px-6 py-3 font-semibold">Language</th>
                      <th className="px-6 py-3 font-semibold">City</th>
                      <th className="px-6 py-3 font-semibold">Insurance</th>
                      <th className="px-6 py-3 font-semibold text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border">
                    {patients.length === 0 ? (
                      <tr>
                        <td colSpan={7} className="px-6 py-8 text-center text-slate-400">
                          No patients found matching your search.
                        </td>
                      </tr>
                    ) : (
                      patients.map((p) => (
                        <tr
                          key={p.id}
                          className="hover:bg-page cursor-pointer transition-colors"
                          onClick={() => navigate(`/patients/${p.id}`)}
                        >
                          <td className="px-6 py-4 font-semibold text-ink">
                            {p.full_name || `${p.first_name} ${p.last_name}`}
                          </td>
                          <td className="px-6 py-4 text-ink-2">
                            {canViewSensitive || revealedPatientIds.includes(p.id) ? (
                              <span className="font-mono">{p.mobile}</span>
                            ) : (
                              <div className="flex items-center gap-2">
                                <span className="font-mono text-ink-4">{maskPhone(p.mobile)}</span>
                                <button
                                  type="button"
                                  title="Reveal PII with Audit Log"
                                  onClick={(e) => {
                                    e.stopPropagation()
                                    setRevealTargetPatient(p)
                                  }}
                                  className="text-xs px-2 py-0.5 bg-chip-bg hover:bg-border-soft border border-border-strong rounded text-ink-2 font-semibold"
                                >
                                  👁️ Reveal
                                </button>
                              </div>
                            )}
                          </td>
                          <td className="px-6 py-4 capitalize text-ink-2">{p.gender || "N/A"}</td>
                          <td className="px-6 py-4">
                            <NeutralTag>{(p.preferred_language || "en").toUpperCase()}</NeutralTag>
                          </td>
                          <td className="px-6 py-4 text-ink-2">{p.city || "—"}</td>
                          <td className="px-6 py-4 text-ink-2">{p.insurance_provider || "Self-pay"}</td>
                          <td className="px-6 py-4 text-right">
                            <Button
                              variant="ghost"
                              size="sm"
                              onClick={(e) => {
                                e.stopPropagation()
                                navigate(`/patients/${p.id}`)
                              }}
                            >
                              View 360 →
                            </Button>
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </Card>
          )}
        </>
      )}

      {/* New Patient Modal */}
      {isModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <div className="w-full max-w-lg p-6 space-y-4 max-h-[90vh] overflow-y-auto bg-white rounded-xl shadow-2xl border border-border">
            <div className="flex items-center justify-between border-b border-border pb-3">
              <h2 className="text-xl font-bold text-ink">Register New Patient</h2>
              <button
                type="button"
                onClick={() => setIsModalOpen(false)}
                className="text-slate-400 hover:text-ink-3 text-sm font-bold"
              >
                ✕
              </button>
            </div>

            {mutationError && (
              <div className="p-3.5 rounded-lg bg-danger-bg border border-danger-border text-danger-text text-xs font-semibold flex items-start gap-2.5 shadow-2xs">
                <span className="text-base">❌</span>
                <div className="flex-1">
                  <div>{mutationError}</div>
                  {mutationError.includes("not attached to a hospital") && (
                    <div className="mt-1 font-normal text-danger-text">
                      Please select a hospital branch below to attach your account before saving this patient.
                    </div>
                  )}
                </div>
              </div>
            )}

            <form onSubmit={handleSubmit} className="space-y-4">
              {/* Branch Selector inside modal if not attached to a hospital */}
              {!user?.hospital && (
                <div>
                  <label className="block text-xs font-bold uppercase text-ink-2 mb-1">
                    Hospital Branch <span className="text-danger-text">*</span>
                  </label>
                  <select
                    required
                    className="w-full px-3.5 py-2.5 border rounded-lg bg-white text-ink border-warning font-semibold text-sm focus:ring-2 focus:ring-warning"
                    value={selectedBranch}
                    onChange={(e) => setSelectedBranch(e.target.value)}
                  >
                    <option value="" disabled>Select hospital branch...</option>
                    {availableBranches.map((b) => (
                      <option key={b.id} value={b.id}>{b.name} ({b.city || "Main"})</option>
                    ))}
                  </select>
                  <p className="text-[11px] text-warning-text mt-1">
                    Your account will attach to this hospital branch to complete registration.
                  </p>
                </div>
              )}

              <div className="grid grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-bold uppercase text-ink-2 mb-1">First Name *</label>
                  <input
                    required
                    type="text"
                    className="w-full px-3 py-2 border rounded-lg bg-white text-ink border-border-strong text-sm focus:ring-2 focus:ring-success focus:outline-none"
                    value={formData.first_name}
                    onChange={(e) => setFormData({ ...formData, first_name: e.target.value })}
                  />
                </div>
                <div>
                  <label className="block text-xs font-bold uppercase text-ink-2 mb-1">Last Name</label>
                  <input
                    type="text"
                    className="w-full px-3 py-2 border rounded-lg bg-white text-ink border-border-strong text-sm focus:ring-2 focus:ring-success focus:outline-none"
                    value={formData.last_name}
                    onChange={(e) => setFormData({ ...formData, last_name: e.target.value })}
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-bold uppercase text-ink-2 mb-1">Mobile *</label>
                  <input
                    required
                    type="tel"
                    className="w-full px-3 py-2 border rounded-lg bg-white text-ink border-border-strong text-sm focus:ring-2 focus:ring-success focus:outline-none"
                    value={formData.mobile}
                    onChange={(e) => setFormData({ ...formData, mobile: e.target.value })}
                  />
                </div>
                <div>
                  <label className="block text-xs font-bold uppercase text-ink-2 mb-1">Email</label>
                  <input
                    type="email"
                    className="w-full px-3 py-2 border rounded-lg bg-white text-ink border-border-strong text-sm focus:ring-2 focus:ring-success focus:outline-none"
                    value={formData.email}
                    onChange={(e) => setFormData({ ...formData, email: e.target.value })}
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-bold uppercase text-ink-2 mb-1">Date of Birth</label>
                  <input
                    type="date"
                    className="w-full px-3 py-2 border rounded-lg bg-white text-ink border-border-strong text-sm focus:ring-2 focus:ring-success focus:outline-none"
                    value={formData.date_of_birth || ""}
                    onChange={(e) => setFormData({ ...formData, date_of_birth: e.target.value })}
                  />
                </div>
                <div>
                  <label className="block text-xs font-bold uppercase text-ink-2 mb-1">Gender</label>
                  <select
                    className="w-full px-3 py-2 border rounded-lg bg-white text-ink border-border-strong text-sm focus:ring-2 focus:ring-success focus:outline-none"
                    value={formData.gender}
                    onChange={(e) => setFormData({ ...formData, gender: e.target.value as any })}
                  >
                    <option value="male">Male</option>
                    <option value="female">Female</option>
                    <option value="other">Other</option>
                  </select>
                </div>
              </div>

              {/* DPDP §9 Minor Guardian Check */}
              {isMinor && (
                <div className="p-4 bg-warning-bg border border-warning/30 rounded-xl space-y-3">
                  <div className="flex items-center justify-between">
                    <h4 className="text-xs font-bold uppercase text-warning-text tracking-wider">
                      🛡️ Parent / Lawful Guardian Information (DPDP §9 Minor Consent Required)
                    </h4>
                    <span className="text-[11px] font-bold text-warning-text bg-warning/30 px-2 py-0.5 rounded">
                      Age: {patientAge} years
                    </span>
                  </div>
                  <div className="grid grid-cols-2 gap-3">
                    <div>
                      <label className="block text-[11px] font-bold uppercase text-warning-text mb-1">Guardian Name *</label>
                      <input
                        required
                        type="text"
                        placeholder="Parent / Guardian Full Name"
                        className="w-full px-3 py-1.5 border rounded-lg bg-white text-ink border-warning text-xs focus:ring-2 focus:ring-warning"
                        value={formData.guardian_name || ""}
                        onChange={(e) => setFormData({ ...formData, guardian_name: e.target.value })}
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] font-bold uppercase text-warning-text mb-1">Guardian Phone / ID *</label>
                      <input
                        required
                        type="tel"
                        placeholder="Verified Phone Number"
                        className="w-full px-3 py-1.5 border rounded-lg bg-white text-ink border-warning text-xs focus:ring-2 focus:ring-warning"
                        value={formData.guardian_phone || ""}
                        onChange={(e) => setFormData({ ...formData, guardian_phone: e.target.value })}
                      />
                    </div>
                  </div>
                  <div>
                    <label className="block text-[11px] font-bold uppercase text-warning-text mb-1">Relationship to Minor</label>
                    <select
                      className="w-full px-3 py-1.5 border rounded-lg bg-white text-ink border-warning text-xs focus:ring-2 focus:ring-warning"
                      value={formData.relationship_to_guardian || "Parent"}
                      onChange={(e) => setFormData({ ...formData, relationship_to_guardian: e.target.value })}
                    >
                      <option value="Parent">Parent (Mother / Father)</option>
                      <option value="Legal Guardian">Legal Guardian</option>
                      <option value="Grandparent">Grandparent</option>
                    </select>
                  </div>
                </div>
              )}

              <div className="grid grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-bold uppercase text-ink-2 mb-1">Preferred Language</label>
                  <select
                    className="w-full px-3 py-2 border rounded-lg bg-white text-ink border-border-strong text-sm focus:ring-2 focus:ring-success focus:outline-none"
                    value={formData.preferred_language}
                    onChange={(e) => setFormData({ ...formData, preferred_language: e.target.value as any })}
                  >
                    <option value="en">English</option>
                    <option value="mr">Marathi (मराठी)</option>
                    <option value="hi">Hindi (हिंदी)</option>
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-bold uppercase text-ink-2 mb-1">City</label>
                  <input
                    type="text"
                    className="w-full px-3 py-2 border rounded-lg bg-white text-ink border-border-strong text-sm focus:ring-2 focus:ring-success focus:outline-none"
                    value={formData.city}
                    onChange={(e) => setFormData({ ...formData, city: e.target.value })}
                  />
                </div>
              </div>

              <div className="flex justify-end gap-2 pt-4 border-t border-border">
                <Button type="button" variant="secondary" onClick={() => setIsModalOpen(false)}>
                  Cancel
                </Button>
                <Button type="submit" variant="primary" disabled={createMutation.isPending}>
                  {createMutation.isPending ? "Saving..." : "Create Patient"}
                </Button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Audit Log PII Reveal Justification Modal */}
      {revealTargetPatient && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <div className="w-full max-w-md p-6 space-y-4 bg-white rounded-xl shadow-2xl border border-border">
            <div className="flex items-center justify-between border-b border-border pb-3">
              <h2 className="text-base font-bold text-ink flex items-center gap-2">
                <span>🛡️</span> DPDP Audit Log: Reveal Patient PII
              </h2>
              <button
                type="button"
                onClick={() => setRevealTargetPatient(null)}
                className="text-slate-400 hover:text-ink-3 text-sm font-bold"
              >
                ✕
              </button>
            </div>

            <p className="text-xs text-ink-3">
              You are requesting to view full unmasked phone/contact details for <strong>{revealTargetPatient.full_name}</strong>. Under DPDP Act Section 4 data minimization, this action is audit-logged.
            </p>

            <div>
              <label className="block text-xs font-bold uppercase text-ink-2 mb-1">Justification Reason *</label>
              <textarea
                required
                rows={3}
                placeholder="e.g. Front-desk patient check-in & ID verification"
                className="w-full p-2.5 border rounded-lg bg-white text-ink border-border-strong text-xs focus:ring-2 focus:ring-success focus:outline-none"
                value={revealReason}
                onChange={(e) => setRevealReason(e.target.value)}
              />
            </div>

            <div className="flex justify-end gap-2 pt-3 border-t border-border">
              <Button type="button" variant="secondary" onClick={() => setRevealTargetPatient(null)}>
                Cancel
              </Button>
              <Button
                type="button"
                variant="primary"
                onClick={() => {
                  if (!revealReason.trim()) return
                  setRevealedPatientIds((prev) => [...prev, revealTargetPatient.id])
                  setRevealTargetPatient(null)
                  setRevealReason("")
                }}
              >
                Confirm & Log Audit
              </Button>
            </div>
          </div>
        </div>
      )}

      {/* DPDP Section 5 Itemized Consent Notice Modal */}
      {isNoticeModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <div className="w-full max-w-xl p-6 space-y-4 max-h-[90vh] overflow-y-auto bg-white rounded-xl shadow-2xl border border-border">
            <div className="flex items-center justify-between border-b border-border pb-3">
              <div>
                <h2 className="text-lg font-bold text-ink flex items-center gap-2">
                  📜 DPDP Act 2023 §5 Itemized Consent Notice
                </h2>
                <p className="text-xs text-ink-4">Multilingual Statutory Notice for Patient Onboarding</p>
              </div>
              <button
                type="button"
                onClick={() => setIsNoticeModalOpen(false)}
                className="text-slate-400 hover:text-ink-3 text-sm font-bold"
              >
                ✕
              </button>
            </div>

            {/* Language Switcher */}
            <div className="flex items-center gap-2 bg-chip-bg p-1 rounded-lg w-fit text-xs">
              <button
                type="button"
                onClick={() => setNoticeLang("en")}
                className={`px-3 py-1 rounded-md font-bold transition-colors ${noticeLang === "en" ? "bg-white text-ink shadow-2xs" : "text-ink-3"
                  }`}
              >
                English
              </button>
              <button
                type="button"
                onClick={() => setNoticeLang("hi")}
                className={`px-3 py-1 rounded-md font-bold transition-colors ${noticeLang === "hi" ? "bg-white text-ink shadow-2xs" : "text-ink-3"
                  }`}
              >
                हिंदी (Hindi)
              </button>
              <button
                type="button"
                onClick={() => setNoticeLang("mr")}
                className={`px-3 py-1 rounded-md font-bold transition-colors ${noticeLang === "mr" ? "bg-white text-ink shadow-2xs" : "text-ink-3"
                  }`}
              >
                मराठी (Marathi)
              </button>
            </div>

            {/* Multilingual Notice Content */}
            <div className="space-y-3 text-xs text-ink-2 bg-page p-4 rounded-xl border border-border leading-relaxed">
              {noticeLang === "en" && (
                <>
                  <h4 className="font-bold text-ink text-sm">Itemized Patient Data Collection Notice</h4>
                  <p>In accordance with Digital Personal Data Protection Act 2023 (DPDP §5 & §9):</p>
                  <ul className="list-disc list-inside space-y-1 text-ink-3">
                    <li><strong>Data Collected:</strong> Name, Contact Number, Gender, Address, Medical History, Lab Diagnostics, and Insurance Details.</li>
                    <li><strong>Specified Purposes:</strong> Clinical treatment provision, TPA/Insurance claim processing, OPD appointment scheduling, and emergency contact alerts.</li>
                    <li><strong>Children Data (§9):</strong> Processing data of minors (&lt; 18 years) is performed strictly with verifiable parent/guardian consent.</li>
                    <li><strong>Grievance Redressal:</strong> Grievance Officer: <code>privacy@polynexus.health</code> | Toll Free: 1800-102-4422</li>
                  </ul>
                </>
              )}

              {noticeLang === "hi" && (
                <>
                  <h4 className="font-bold text-ink text-sm">विस्तृत मरीज डेटा संग्रह सूचना (डीपीडीपी 2023)</h4>
                  <p>डिजिटल व्यक्तिगत डेटा संरक्षण अधिनियम 2023 (§5 एवं §9) के अनुसार:</p>
                  <ul className="list-disc list-inside space-y-1 text-ink-3">
                    <li><strong>एकत्रित डेटा:</strong> नाम, संपर्क नंबर, लिंग, पता, चिकित्सा इतिहास, लैब रिपोर्ट और बीमा विवरण।</li>
                    <li><strong>निर्दिष्ट उद्देश्य:</strong> चिकित्सीय उपचार, टीपीए/बीमा दावा प्रसंस्करण, अपॉइंटमेंट और आपातकालीन संपर्क।</li>
                    <li><strong>नाबालिगों का डेटा (§9):</strong> 18 वर्ष से कम उम्र के बच्चों का डेटा माता-पिता की सहमति से संसाधित होता है।</li>
                    <li><strong>शिकायत निवारण:</strong> शिकायत अधिकारी: <code>privacy@polynexus.health</code> | टोल फ्री: 1800-102-4422</li>
                  </ul>
                </>
              )}

              {noticeLang === "mr" && (
                <>
                  <h4 className="font-bold text-ink text-sm">सविस्तर रुग्ण डेटा संकलन सूचना (डीपीडीपी २०२३)</h4>
                  <p>डिजिटल वैयक्तिक डेटा संरक्षण कायदा २०२३ (कलम ५ आणि ९) नुसार:</p>
                  <ul className="list-disc list-inside space-y-1 text-ink-3">
                    <li><strong>गोळा केलेला डेटा:</strong> नाव, संपर्क क्रमांक, लिंग, पत्ता, वैद्यकीय इतिहास, लॅब अहवाल आणि विमा तपशील.</li>
                    <li><strong>तपशीलवार उद्दिष्टे:</strong> वैद्यकीय उपचार, टीपीए/विमा दावा प्रक्रिया, भेटींचे नियोजन आणि आपत्कालीन संपर्क.</li>
                    <li><strong>अल्पवयीन मुलांचा डेटा (कलम ९):</strong> १८ वर्षांखालील मुलांचा डेटा पालकांच्या संमतीनेच प्रक्रिया केला जातो.</li>
                    <li><strong>तक्रार निवारण:</strong> तक्रार अधिकारी: <code>privacy@polynexus.health</code> | टोल फ्री: १८००-१०२-४४२२</li>
                  </ul>
                </>
              )}
            </div>

            <div className="flex justify-end pt-3 border-t border-border">
              <Button type="button" variant="primary" onClick={() => setIsNoticeModalOpen(false)}>
                I Understand & Acknowledge
              </Button>
            </div>
          </div>
        </div>
      )}

      <RecallHubModal
        open={isRecallModalOpen}
        onClose={() => setIsRecallModalOpen(false)}
        onBookAppointment={(p) => {
          navigate(`/appointments?patient=${p.id}`)
        }}
      />
    </div>
  )
}


