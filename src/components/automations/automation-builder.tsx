"use client"

import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react"
import { useRouter } from "next/navigation"
import { useTranslations } from "next-intl"
import { toast } from "sonner"
import {
  ArrowLeft,
  ChevronDown,
  Plus,
  Trash2,
  GripVertical,
  MessageSquare,
  FileText,
  Tag,
  TagIcon,
  UserCheck,
  PencilLine,
  Briefcase,
  Hourglass,
  GitBranch,
  Webhook,
  CircleSlash,
  Zap,
  Loader2,
  ArrowDown,
  ArrowUp,
  MousePointerClick,
  List,
  Copy,
  RefreshCw,
} from "lucide-react"

import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Textarea } from "@/components/ui/textarea"
import { Switch } from "@/components/ui/switch"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import type {
  AccountMember,
  AutomationStepType,
  AutomationTriggerType,
  CustomField,
  InteractiveMessagePayload,
  KeywordMatchTriggerConfig,
  MessageTemplate,
  Tag as TagRecord,
  WebhookSample,
} from "@/types"
import {
  flattenPayloadKeys,
  type FlattenedField,
} from "@/lib/automations/webhook-fields"
import {
  InteractiveBuilder,
  blankButtonsPayload,
  blankListPayload,
} from "@/components/interactive/interactive-builder"
import { interactivePayloadPreviewText } from "@/lib/whatsapp/interactive"
import { createClient } from "@/lib/supabase/client"
import { extractVariableIndices } from "@/lib/whatsapp/template-validators"
import { isMediaHeaderKind } from "@/lib/whatsapp/media-header-types"
import {
  childPath,
  insertAt,
  mapAtPath,
  moveAt,
  removeAt,
  type ParentScope,
  type StepPath,
} from "@/lib/automations/builder-tree"
import { cn } from "@/lib/utils"

// ------------------------------------------------------------
// Types (builder-local — mirror the flattened rows we POST)
// ------------------------------------------------------------

export interface BuilderStep {
  /** Client id; the API assigns real UUIDs server-side. */
  cid: string
  step_type: AutomationStepType
  step_config: Record<string, unknown>
  branches?: { yes: BuilderStep[]; no: BuilderStep[] }
}

export interface BuilderInitial {
  id?: string
  name: string
  description: string
  trigger_type: AutomationTriggerType
  trigger_config: Record<string, unknown>
  is_active: boolean
  /** Skip contacts with subscription_status='opted_out' when this
   *  automation runs (migration 044). Defaults to true. */
  skip_opted_out?: boolean
  steps: BuilderStep[]
}

// ------------------------------------------------------------
// Step metadata — one source of truth for icon + label + border color
// ------------------------------------------------------------

interface StepMeta {
  label: string
  icon: typeof Zap
  /** Left-border accent color per spec. */
  border: string
}

const STEP_META: Record<AutomationStepType, StepMeta> = {
  send_message: { label: "send_message", icon: MessageSquare, border: "border-l-primary" },
  send_buttons: { label: "send_buttons", icon: MousePointerClick, border: "border-l-primary" },
  send_list: { label: "send_list", icon: List, border: "border-l-primary" },
  send_template: { label: "send_template", icon: FileText, border: "border-l-primary" },
  add_tag: { label: "add_tag", icon: Tag, border: "border-l-primary" },
  remove_tag: { label: "remove_tag", icon: TagIcon, border: "border-l-primary" },
  assign_conversation: { label: "assign_conversation", icon: UserCheck, border: "border-l-primary" },
  update_contact_field: { label: "update_contact_field", icon: PencilLine, border: "border-l-primary" },
  create_deal: { label: "create_deal", icon: Briefcase, border: "border-l-primary" },
  wait: { label: "wait", icon: Hourglass, border: "border-l-border" },
  condition: { label: "condition", icon: GitBranch, border: "border-l-amber-500" },
  send_webhook: { label: "send_webhook", icon: Webhook, border: "border-l-primary" },
  close_conversation: { label: "close_conversation", icon: CircleSlash, border: "border-l-primary" },
}

const ADDABLE_STEPS: AutomationStepType[] = [
  "send_message",
  "send_buttons",
  "send_list",
  "send_template",
  "add_tag",
  "remove_tag",
  "assign_conversation",
  "update_contact_field",
  "create_deal",
  "wait",
  "condition",
  "send_webhook",
  "close_conversation",
]

const TRIGGER_OPTIONS: { value: AutomationTriggerType }[] = [
  { value: "new_message_received" },
  { value: "first_inbound_message" },
  { value: "keyword_match" },
  { value: "interactive_reply" },
  { value: "new_contact_created" },
  { value: "conversation_assigned" },
  { value: "tag_added" },
  { value: "time_based" },
  { value: "incoming_webhook" },
]

function cid(): string {
  return (
    "c_" +
    (typeof crypto !== "undefined" && "randomUUID" in crypto
      ? crypto.randomUUID()
      : Math.random().toString(36).slice(2) + Date.now().toString(36))
  )
}

// The send_buttons / send_list step_config IS an InteractiveMessagePayload,
// but step_config is typed generically as Record<string, unknown>. These two
// helpers hold the single unavoidable structural cast in one place so a
// payload-shape change has one seam to update instead of four scattered
// `as unknown as` sites.
function toStepConfig(p: InteractiveMessagePayload): Record<string, unknown> {
  return p as unknown as Record<string, unknown>
}
function asInteractive(cfg: Record<string, unknown>): InteractiveMessagePayload {
  return cfg as unknown as InteractiveMessagePayload
}

function blankConfig(type: AutomationStepType): Record<string, unknown> {
  switch (type) {
    case "send_message":
      return { text: "" }
    case "send_buttons":
      return toStepConfig(blankButtonsPayload())
    case "send_list":
      return toStepConfig(blankListPayload())
    case "send_template":
      return { template_name: "", language: "en_US" }
    case "add_tag":
    case "remove_tag":
      return { tag_id: "" }
    case "assign_conversation":
      return { mode: "round_robin" }
    case "update_contact_field":
      return { field: "name", value: "" }
    case "create_deal":
      return { pipeline_id: "", stage_id: "", title: "", value: 0 }
    case "wait":
      return { amount: 1, unit: "hours" }
    case "condition":
      return { subject: "tag_presence", operand: "", value: "" }
    case "send_webhook":
      return { url: "", headers: {}, body_template: "" }
    case "close_conversation":
      return {}
    default:
      return {}
  }
}

// ------------------------------------------------------------
// Account resources (tags, members, approved templates, pipelines)
//
// Loaded once at the builder root and shared via context so the
// tag / agent / template pickers below can offer existing resources
// by name instead of asking the user to paste raw UUIDs. Every picker
// falls back to a raw input when its list is empty (fresh account or
// an older deployment), so an automation is always authorable.
// ------------------------------------------------------------

interface AutomationResources {
  tags: TagRecord[]
  members: AccountMember[]
  templates: MessageTemplate[]
  customFields: CustomField[]
  pipelines: PipelineOption[]
  stages: PipelineStageOption[]
}

interface PipelineOption {
  id: string
  name: string
}

interface PipelineStageOption {
  id: string
  name: string
  pipeline_id: string
  position: number
}

const ResourcesContext = createContext<AutomationResources>({
  tags: [],
  members: [],
  templates: [],
  customFields: [],
  pipelines: [],
  stages: [],
})

function useResources(): AutomationResources {
  return useContext(ResourcesContext)
}

/**
 * Variable names the automation's Incoming Webhook trigger maps
 * (`field_mapping.vars`), or `null` when the trigger isn't an incoming
 * webhook. The Send Template step reads this to offer them in its
 * "Insert field" dropdown as `{{ vars.<name> }}` tokens — the engine
 * already renders those per run; this only makes them discoverable.
 */
const TriggerVarsContext = createContext<string[] | null>(null)

/** Mapped webhook variable names that can be written as a
 *  `{{ vars.<name> }}` token (word characters only — the token grammar
 *  splits on dots). */
function webhookVarNames(
  triggerType: string,
  triggerConfig: Record<string, unknown>,
): string[] | null {
  if (triggerType !== "incoming_webhook") return null
  const mapping = (triggerConfig.field_mapping ?? {}) as { vars?: Record<string, string> }
  return Object.keys(mapping.vars ?? {}).filter((k) => /^\w+$/.test(k))
}

/** The webhook variable a value consists of, when it is exactly one
 *  `{{ vars.<name> }}` token (so the dropdown can show it as chosen). */
function varOf(value: string): string | null {
  const m = value.trim().match(/^\{\{\s*vars\.(\w+)\s*\}\}$/)
  return m ? m[1] : null
}

/** The custom field id a value consists of, when it is exactly one
 *  `{{ custom.<field id> }}` token (ids are UUIDs, hence the hyphen). */
function customOf(value: string): string | null {
  const m = value.trim().match(/^\{\{\s*custom\.([\w-]+)\s*\}\}$/)
  return m ? m[1] : null
}

/** True when a value is empty or made only of `{{ ... }}` tokens (known or
 *  not), so picking a field should replace it rather than append to it. */
function onlyTokens(value: string): boolean {
  return /^(\s*\{\{[^}]*\}\}\s*)*$/.test(value)
}

/** Tokens in a value the engine cannot resolve (they would render empty
 *  and silently trigger the fallback). */
function unknownTokens(value: string): string[] {
  const out: string[] = []
  for (const m of value.matchAll(/\{\{\s*([\w.-]+)\s*\}\}/g)) {
    const [ns, prop] = m[1].split(".")
    const ok =
      (ns === "contact" && TEMPLATE_VAR_FIELDS.includes(prop as never)) ||
      (ns === "vars" && !!prop) ||
      (ns === "custom" && !!prop) ||
      m[1] === "message.text"
    if (!ok) out.push(m[0])
  }
  return out
}

/** Dropdown value for whichever single token a template variable holds. */
function insertValueOf(value: string): string {
  const f = fieldOf(value)
  if (f) return f
  const v = varOf(value)
  if (v) return `vars:${v}`
  const c = customOf(value)
  return c ? `custom:${c}` : ""
}

function ResourcesProvider({ children }: { children: ReactNode }) {
  const [tags, setTags] = useState<TagRecord[]>([])
  const [members, setMembers] = useState<AccountMember[]>([])
  const [templates, setTemplates] = useState<MessageTemplate[]>([])
  const [customFields, setCustomFields] = useState<CustomField[]>([])
  const [pipelines, setPipelines] = useState<PipelineOption[]>([])
  const [stages, setStages] = useState<PipelineStageOption[]>([])

  useEffect(() => {
    let cancelled = false
    const supabase = createClient()

    // Tags, templates and custom fields come straight from the DB — RLS
    // scopes them to the caller's account. Only APPROVED templates can
    // actually be sent (anything else 400s at send time), matching the
    // broadcast picker.
    void (async () => {
      const [tagsRes, templatesRes, customFieldsRes, pipelinesRes, stagesRes] =
        await Promise.all([
          supabase.from("tags").select("*").order("name"),
          supabase
            .from("message_templates")
            .select("*")
            .eq("status", "APPROVED")
            .order("name"),
          supabase.from("custom_fields").select("*").order("field_name"),
          supabase.from("pipelines").select("id, name").order("name"),
          supabase
            .from("pipeline_stages")
            .select("id, name, pipeline_id, position")
            .order("position"),
        ])
      if (cancelled) return
      setTags((tagsRes.data as TagRecord[] | null) ?? [])
      setTemplates((templatesRes.data as MessageTemplate[] | null) ?? [])
      setCustomFields((customFieldsRes.data as CustomField[] | null) ?? [])
      setPipelines((pipelinesRes.data as PipelineOption[] | null) ?? [])
      setStages((stagesRes.data as PipelineStageOption[] | null) ?? [])
    })()

    // Members go through the API so we inherit its email-visibility
    // rules (agents/viewers don't see emails). Unreachable on older
    // deployments → pickers fall back to a raw agent-id input.
    void (async () => {
      try {
        const res = await fetch("/api/account/members", { cache: "no-store" })
        if (!res.ok) return
        const json = (await res.json()) as { members?: AccountMember[] }
        if (!cancelled) setMembers(json.members ?? [])
      } catch {
        // Members endpoint absent — caller falls back to raw input.
      }
    })()

    return () => {
      cancelled = true
    }
  }, [])

  return (
    <ResourcesContext.Provider
      value={{ tags, members, templates, customFields, pipelines, stages }}
    >
      {children}
    </ResourcesContext.Provider>
  )
}

const SELECT_CLASS =
  "w-full rounded-md border border-border bg-muted px-2 py-1.5 text-sm text-foreground focus:border-primary focus:outline-none"

/** Tag dropdown by name + color, storing the tag's id. Falls back to a
 *  raw id input when no tags exist yet. */
function TagSelect({
  value,
  onChange,
  t,
}: {
  value: string
  onChange: (v: string) => void
  t: ReturnType<typeof useTranslations>
}) {
  const { tags } = useResources()
  if (tags.length === 0) {
    return (
      <Input
        placeholder={t("tags.placeholder")}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className="bg-muted text-foreground"
      />
    )
  }
  const selected = tags.find((t) => t.id === value)
  return (
    <div className="flex items-center gap-2">
      <span
        className="h-3 w-3 shrink-0 rounded-full border border-border"
        style={{ backgroundColor: selected?.color ?? "transparent" }}
        aria-hidden
      />
      <select
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className={SELECT_CLASS}
      >
        <option value="">{t("tags.select")}</option>
        {tags.map((tg) => (
          <option key={tg.id} value={tg.id}>
            {tg.name}
          </option>
        ))}
        {/* Preserve a saved tag that's since been deleted so editing an
            existing automation doesn't silently drop it. */}
        {value && !selected && (
          <option value={value}>{t("tags.unknown", { id: value })}</option>
        )}
      </select>
    </div>
  )
}

/** Contact-field dropdown for "Update Contact Field": built-in columns plus
 *  any account custom fields (stored as `custom:<id>`). A saved custom field
 *  that's since been deleted is preserved as a labelled option so editing an
 *  existing automation doesn't silently drop it. */
function ContactFieldSelect({
  value,
  onChange,
  t,
}: {
  value: string
  onChange: (v: string) => void
  t: ReturnType<typeof useTranslations>
}) {
  const { customFields } = useResources()
  const customValue = value.startsWith("custom:") ? value : ""
  const knownCustom =
    customValue && customFields.some((f) => `custom:${f.id}` === customValue)
  return (
    <select
      value={value || "name"}
      onChange={(e) => onChange(e.target.value)}
      className={SELECT_CLASS}
    >
      <option value="phone">{t("fields.phone")}</option>
      <option value="name">{t("fields.name")}</option>
      <option value="email">{t("fields.email")}</option>
      <option value="company">{t("fields.company")}</option>
      {customFields.length > 0 && (
        <optgroup label={t("fields.customFields")}>
          {customFields.map((f) => (
            <option key={f.id} value={`custom:${f.id}`}>
              {f.field_name}
            </option>
          ))}
        </optgroup>
      )}
      {customValue && !knownCustom && (
        <option value={customValue}>{t("fields.unknown", { id: customValue })}</option>
      )}
    </select>
  )
}

/** Agent dropdown by name, storing the member's user_id. Falls back to
 *  a raw id input when the member list is unavailable. */
function AgentSelect({
  value,
  onChange,
  t,
}: {
  value: string
  onChange: (v: string) => void
  t: ReturnType<typeof useTranslations>
}) {
  const { members } = useResources()
  if (members.length === 0) {
    return (
      <Input
        placeholder={t("agents.placeholder")}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className="bg-muted text-foreground"
      />
    )
  }
  const selected = members.find((m) => m.user_id === value)
  return (
    <select
      value={value}
      onChange={(e) => onChange(e.target.value)}
      className={SELECT_CLASS}
    >
      <option value="">{t("agents.select")}</option>
      {members.map((m) => (
        <option key={m.user_id} value={m.user_id}>
          {m.full_name || m.email || m.user_id}
        </option>
      ))}
      {value && !selected && (
        <option value={value}>{t("agents.unknown", { id: value })}</option>
      )}
    </select>
  )
}

/** Pipeline + stage picker for Create Deal. The automation stores ids because
 *  the engine writes directly to deals, but authors should choose by name. */
function DealPipelineFields({
  pipelineId,
  stageId,
  onChange,
  t,
}: {
  pipelineId: string
  stageId: string
  onChange: (patch: { pipeline_id: string; stage_id: string }) => void
  t: ReturnType<typeof useTranslations>
}) {
  const { pipelines, stages } = useResources()

  if (pipelines.length === 0) {
    return (
      <>
        <FieldBlock label={t("pipelines.pipelineIdLabel")}>
          <Input
            value={pipelineId}
            onChange={(e) =>
              onChange({ pipeline_id: e.target.value, stage_id: stageId })
            }
            className="bg-muted text-foreground"
          />
        </FieldBlock>
        <FieldBlock label={t("pipelines.stageIdLabel")}>
          <Input
            value={stageId}
            onChange={(e) =>
              onChange({ pipeline_id: pipelineId, stage_id: e.target.value })
            }
            className="bg-muted text-foreground"
          />
        </FieldBlock>
      </>
    )
  }

  const selectedPipeline = pipelines.find((p) => p.id === pipelineId)
  const stageOptions = stages.filter((s) => s.pipeline_id === pipelineId)
  const selectedStage = stageOptions.find((s) => s.id === stageId)

  return (
    <>
      <FieldBlock label={t("pipelines.pipelineLabel")}>
        <select
          value={pipelineId}
          onChange={(e) => {
            const nextPipelineId = e.target.value
            const firstStage = stages.find(
              (s) => s.pipeline_id === nextPipelineId
            )
            onChange({
              pipeline_id: nextPipelineId,
              stage_id: firstStage?.id ?? "",
            })
          }}
          className={SELECT_CLASS}
        >
          <option value="">{t("pipelines.selectPipeline")}</option>
          {pipelines.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
          {pipelineId && !selectedPipeline && (
            <option value={pipelineId}>{t("pipelines.unknownPipeline", { id: pipelineId })}</option>
          )}
        </select>
      </FieldBlock>
      <FieldBlock label={t("pipelines.stageLabel")}>
        <select
          value={stageId}
          onChange={(e) =>
            onChange({ pipeline_id: pipelineId, stage_id: e.target.value })
          }
          className={SELECT_CLASS}
          disabled={!pipelineId || stageOptions.length === 0}
        >
          <option value="">
            {pipelineId ? t("pipelines.selectStage") : t("pipelines.selectPipelineFirst")}
          </option>
          {stageOptions.map((s) => (
            <option key={s.id} value={s.id}>
              {s.name}
            </option>
          ))}
          {stageId && pipelineId && !selectedStage && (
            <option value={stageId}>{t("pipelines.unknownStage", { id: stageId })}</option>
          )}
        </select>
      </FieldBlock>
    </>
  )
}

/** Fields a template variable can pull from the contact. Inserted as
 *  `{{ contact.<field> }}` tokens; the engine renders them per contact
 *  (see `@/lib/automations/template-vars`). */
const TEMPLATE_VAR_FIELDS = ["name", "phone", "email", "company"] as const

/** The contact field a value consists of, when it is exactly one
 *  `{{ contact.<field> }}` token (so the dropdown can show it as chosen). */
function fieldOf(value: string): (typeof TEMPLATE_VAR_FIELDS)[number] | null {
  const m = value.trim().match(/^\{\{\s*contact\.(\w+)\s*\}\}$/)
  const f = m?.[1] as (typeof TEMPLATE_VAR_FIELDS)[number] | undefined
  return f && TEMPLATE_VAR_FIELDS.includes(f) ? f : null
}

/** Template dropdown showing approved templates by name + language,
 *  storing both template_name and language, plus one input per body
 *  variable ({{1}}, {{2}}, …) with an optional fallback. Falls back to
 *  manual name + language inputs when no approved templates are synced
 *  yet. */
function SendTemplateFields({
  templateName,
  language,
  variables,
  fallbacks,
  headerMediaUrl,
  onChange,
  t,
}: {
  templateName: string
  language: string
  variables: Record<string, string>
  fallbacks: Record<string, string>
  headerMediaUrl: string
  onChange: (patch: Record<string, unknown>) => void
  t: ReturnType<typeof useTranslations>
}) {
  const { templates, customFields } = useResources()
  const webhookVars = useContext(TriggerVarsContext)

  const selected = templates.find(
    (x) => x.name === templateName && (x.language ?? "en_US") === language,
  )
  const indices = selected ? extractVariableIndices(selected.body_text) : []
  const missingKey = indices.some((n) => variables[String(n)] === undefined)

  // A template with variables but no stored mapping (e.g. an automation
  // saved before variables were supported) gets sensible defaults: the
  // first variable is almost always the contact's name.
  useEffect(() => {
    if (!selected || indices.length === 0 || !missingKey) return
    const nextVars: Record<string, string> = {}
    const nextFallbacks: Record<string, string> = {}
    for (const n of indices) {
      const k = String(n)
      nextVars[k] = variables[k] ?? (n === 1 ? "{{ contact.name }}" : "")
      nextFallbacks[k] = fallbacks[k] ?? (n === 1 ? "there" : "")
    }
    onChange({ variables: nextVars, fallbacks: nextFallbacks })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selected?.id, missingKey])

  if (templates.length === 0) {
    return (
      <>
        <FieldBlock label={t("templates.templateNameLabel")}>
          <Input
            value={templateName}
            onChange={(e) =>
              onChange({ template_name: e.target.value, language })
            }
            className="bg-muted text-foreground"
          />
        </FieldBlock>
        <FieldBlock label={t("templates.languageLabel")}>
          <Input
            value={language}
            onChange={(e) =>
              onChange({ template_name: templateName, language: e.target.value })
            }
            className="bg-muted text-foreground"
          />
        </FieldBlock>
      </>
    )
  }

  // Encode name + language in the option value so two templates that
  // share a name across languages stay distinct.
  const toValue = (name: string, lang: string) => `${name}::${lang}`
  const current = templateName ? toValue(templateName, language) : ""
  const hasMatch = templates.some(
    (t) => toValue(t.name, t.language ?? "en_US") === current,
  )

  const setVar = (key: string, value: string) =>
    onChange({ variables: { ...variables, [key]: value } })
  const setFallback = (key: string, value: string) =>
    onChange({ fallbacks: { ...fallbacks, [key]: value } })

  return (
    <>
      <FieldBlock label={t("templates.templateLabel")}>
        <select
          value={current}
          onChange={(e) => {
            const [name, lang] = e.target.value.split("::")
            const picked = templates.find(
              (x) => x.name === name && (x.language ?? "en_US") === lang,
            )
            const idx = picked ? extractVariableIndices(picked.body_text) : []
            const nextVars: Record<string, string> = {}
            const nextFallbacks: Record<string, string> = {}
            for (const n of idx) {
              nextVars[String(n)] = n === 1 ? "{{ contact.name }}" : ""
              nextFallbacks[String(n)] = n === 1 ? "there" : ""
            }
            onChange({
              template_name: name ?? "",
              language: lang ?? "",
              variables: nextVars,
              fallbacks: nextFallbacks,
            })
          }}
          className={SELECT_CLASS}
        >
          <option value="">{t("templates.select")}</option>
          {templates.map((tmpl) => {
            const lang = tmpl.language ?? "en_US"
            return (
              <option key={tmpl.id} value={toValue(tmpl.name, lang)}>
                {tmpl.name} ({lang}) · {tmpl.category}
              </option>
            )
          })}
          {current && !hasMatch && (
            <option value={current}>
              {t("templates.unknown", { name: templateName, lang: language || t("templates.unknownLang") })}
            </option>
          )}
        </select>
      </FieldBlock>

      {selected && isMediaHeaderKind(selected.header_type) && (
        <FieldBlock label={t("templates.headerMediaLabel", { kind: selected.header_type })}>
          <Input
            type="url"
            value={headerMediaUrl}
            onChange={(e) => onChange({ header_media_url: e.target.value })}
            placeholder={selected.header_media_url || t("templates.headerMediaPlaceholder")}
            className="bg-muted text-foreground"
          />
          <p className="mt-1 text-xs text-muted-foreground">
            {selected.header_media_url
              ? t("templates.headerMediaHint")
              : t("templates.headerMediaMissing")}
          </p>
        </FieldBlock>
      )}

      {selected && indices.length > 0 && (
        <div className="mt-3 space-y-2 rounded-md border border-border p-2">
          <p className="text-xs font-medium text-foreground">
            {t("templates.variablesTitle")}
          </p>
          <p className="text-xs text-muted-foreground">{t("templates.variablesHint")}</p>
          {webhookVars && webhookVars.length === 0 && (
            <p className="text-xs text-muted-foreground">{t("templates.webhookVarsHint")}</p>
          )}
          <p className="whitespace-pre-wrap rounded bg-muted px-2 py-1 text-xs text-muted-foreground">
            {selected.body_text}
          </p>
          {indices.map((n) => {
            const key = String(n)
            return (
              <div key={key} className="space-y-1">
                <label className="block text-xs font-medium text-muted-foreground">
                  {"{{" + key + "}}"}
                </label>
                <Input
                  value={variables[key] ?? ""}
                  onChange={(e) => setVar(key, e.target.value)}
                  placeholder="{{ contact.name }}"
                  className="bg-muted text-foreground"
                />
                {customOf(variables[key] ?? "") && (
                  <p className="text-xs text-muted-foreground">
                    {t("templates.customFieldLabel", {
                      name:
                        customFields.find((cf) => cf.id === customOf(variables[key] ?? ""))
                          ?.field_name ?? "?",
                    })}
                  </p>
                )}
                {unknownTokens(variables[key] ?? "").length > 0 && (
                  <p className="text-xs text-amber-600">
                    {t("templates.unknownToken", {
                      tokens: unknownTokens(variables[key] ?? "").join(" "),
                    })}
                  </p>
                )}
                <select
                  value={insertValueOf(variables[key] ?? "")}
                  onChange={(e) => {
                    const f = e.target.value
                    if (!f) return
                    const cur = (variables[key] ?? "").trim()
                    // Empty or already a single field -> replace it;
                    // otherwise (custom text) append so nothing is lost.
                    const token = f.startsWith("vars:")
                      ? `{{ vars.${f.slice(5)} }}`
                      : f.startsWith("custom:")
                        ? `{{ custom.${f.slice(7)} }}`
                        : `{{ contact.${f} }}`
                    setVar(key, onlyTokens(cur) ? token : `${cur} ${token}`)
                  }}
                  className={SELECT_CLASS}
                  aria-label={t("templates.insertField")}
                >
                  <option value="">{t("templates.insertField")}</option>
                  {TEMPLATE_VAR_FIELDS.map((f) => (
                    <option key={f} value={f}>
                      {t(`templates.field.${f}`)}
                    </option>
                  ))}
                  {customFields.length > 0 && (
                    <optgroup label={t("templates.customFieldsGroup")}>
                      {customFields.map((f) => (
                        <option key={f.id} value={`custom:${f.id}`}>
                          {f.field_name}
                        </option>
                      ))}
                    </optgroup>
                  )}
                  {webhookVars && webhookVars.length > 0 && (
                    <optgroup label={t("templates.webhookVarsGroup")}>
                      {webhookVars.map((name) => (
                        <option key={name} value={`vars:${name}`}>
                          {name}
                        </option>
                      ))}
                    </optgroup>
                  )}
                </select>
                <Input
                  value={fallbacks[key] ?? ""}
                  onChange={(e) => setFallback(key, e.target.value)}
                  placeholder={t("templates.fallbackPlaceholder")}
                  className="bg-muted text-foreground"
                />
              </div>
            )
          })}
        </div>
      )}
    </>
  )
}

// ------------------------------------------------------------
// Main builder component
// ------------------------------------------------------------

export function AutomationBuilder({ initial }: { initial: BuilderInitial }) {
  const router = useRouter()
  const t = useTranslations("Automations.builder")
  const isEditing = !!initial.id
  const [state, setState] = useState<BuilderInitial>(initial)
  const [saving, setSaving] = useState(false)
  const [expandedId, setExpandedId] = useState<string | null>(null)

  function patchTop<K extends keyof BuilderInitial>(key: K, value: BuilderInitial[K]) {
    setState((s) => ({ ...s, [key]: value }))
  }

  // --- Step tree mutations (immutable) ---

  function updateStep(path: StepPath, updater: (s: BuilderStep) => BuilderStep) {
    setState((s) => ({ ...s, steps: mapAtPath(s.steps, path, updater) }))
  }

  function addStepAt(parent: ParentScope, index: number, type: AutomationStepType) {
    const node: BuilderStep = {
      cid: cid(),
      step_type: type,
      step_config: blankConfig(type),
      branches: type === "condition" ? { yes: [], no: [] } : undefined,
    }
    setState((s) => ({ ...s, steps: insertAt(s.steps, parent, index, node) }))
    setExpandedId(node.cid)
  }

  function deleteStepAt(path: StepPath) {
    setState((s) => ({ ...s, steps: removeAt(s.steps, path) }))
  }

  function moveStepAt(path: StepPath, direction: -1 | 1) {
    setState((s) => ({ ...s, steps: moveAt(s.steps, path, direction) }))
  }

  async function save() {
    setSaving(true)
    try {
      const payload = {
        name: state.name || t("untitled"),
        description: state.description || null,
        trigger_type: state.trigger_type,
        trigger_config: state.trigger_config,
        is_active: state.is_active,
        skip_opted_out: state.skip_opted_out ?? true,
        steps: toApiSteps(state.steps),
      }

      const res = isEditing
        ? await fetch(`/api/automations/${initial.id}`, {
            method: "PATCH",
            headers: { "content-type": "application/json" },
            body: JSON.stringify(payload),
          })
        : await fetch(`/api/automations`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify(payload),
          })

      const body = await res.json().catch(() => ({}))
      if (!res.ok) {
        // If the server blocked activation with validation issues,
        // surface the first concrete problem so the user can fix it
        // without opening DevTools for the full array.
        const firstIssue: { path?: string; message?: string } | undefined =
          body?.issues?.[0]
        if (firstIssue?.message) {
          toast.error(firstIssue.message, {
            description: firstIssue.path ? `at ${firstIssue.path}` : undefined,
          })
        } else {
          toast.error(body?.error ?? t("toasts.saveFailed"))
        }
        return
      }
      toast.success(isEditing ? t("toasts.saved") : t("toasts.created"))
      if (!isEditing && body?.automation?.id) {
        router.replace(`/automations/${body.automation.id}/edit`)
      }
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="fixed inset-0 flex flex-col bg-background">
      {/* Top bar. At sub-sm widths the "Active" label is hidden and the
          switch moves to the right of the save button, so the name input
          gets maximum width. */}
      <header className="flex flex-shrink-0 items-center gap-2 border-b border-border bg-card/80 px-3 py-3 sm:gap-3 sm:px-4">
        <button
          type="button"
          onClick={() => router.push("/automations")}
          className="flex h-9 w-9 flex-shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
          aria-label={t("backToAutomations")}
        >
          <ArrowLeft className="h-4 w-4" />
        </button>
        <input
          value={state.name}
          onChange={(e) => patchTop("name", e.target.value)}
          placeholder={t("untitled")}
          className="min-w-0 flex-1 rounded-md bg-transparent px-2 py-1 text-sm font-semibold text-foreground placeholder:text-muted-foreground focus:bg-muted focus:outline-none sm:text-base"
        />
        <div className="flex items-center gap-2 text-xs text-muted-foreground">
          <span className="hidden sm:inline">{t("active")}</span>
          <Switch
            checked={state.is_active}
            onCheckedChange={(v) => patchTop("is_active", !!v)}
            aria-label={t("activeAria")}
          />
        </div>
        <Button
          onClick={save}
          disabled={saving}
          className="bg-primary text-primary-foreground hover:bg-primary/90"
        >
          {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
          {isEditing ? t("save") : t("saveDraft")}
        </Button>
      </header>

      {/* Compliance settings strip — currently just the opt-out skip
          toggle; a small bar rather than a full settings panel, matching
          this builder's minimal chrome (name + active live in the header
          above). */}
      <div className="flex flex-shrink-0 items-center justify-between gap-2 border-b border-border bg-card/40 px-3 py-2 sm:px-4">
        <div className="min-w-0">
          <p className="text-xs font-medium text-foreground">{t("skipOptedOut.label")}</p>
          <p className="text-[11px] text-muted-foreground">{t("skipOptedOut.description")}</p>
        </div>
        <Switch
          checked={state.skip_opted_out ?? true}
          onCheckedChange={(v) => patchTop("skip_opted_out", !!v)}
          aria-label={t("skipOptedOut.aria")}
        />
      </div>

      {/* Canvas */}
      <div className="relative flex-1 overflow-y-auto">
        <div className="absolute inset-0 bg-[radial-gradient(circle,var(--border)_1px,transparent_1px)] [background-size:20px_20px] pointer-events-none" />
        <div className="relative mx-auto flex max-w-2xl flex-col items-center gap-0 px-4 py-10">
          <ResourcesProvider>
            <TriggerVarsContext.Provider
              value={webhookVarNames(state.trigger_type, state.trigger_config)}
            >
            <TriggerCard
              type={state.trigger_type}
              config={state.trigger_config}
              automationId={initial.id}
              onTypeChange={(tVal) => patchTop("trigger_type", tVal)}
              onConfigChange={(c) => patchTop("trigger_config", c)}
              t={t}
            />
            <StepList
              steps={state.steps}
              basePath={[]}
              scope={{ kind: "root" }}
              expandedId={expandedId}
              setExpandedId={setExpandedId}
              updateStep={updateStep}
              addStepAt={addStepAt}
              deleteStepAt={deleteStepAt}
              moveStepAt={moveStepAt}
            />
            </TriggerVarsContext.Provider>
          </ResourcesProvider>
        </div>
      </div>
    </div>
  )
}

// ------------------------------------------------------------
// Trigger card
// ------------------------------------------------------------

function TriggerCard({
  type,
  config,
  automationId,
  onTypeChange,
  onConfigChange,
  t,
}: {
  type: AutomationTriggerType
  config: Record<string, unknown>
  /** Undefined for a not-yet-saved automation — the webhook URL only
   *  exists once there's a row (and a server-generated token) to point
   *  it at, so the config panel below shows a "save first" hint until
   *  this is set. */
  automationId?: string
  onTypeChange: (t: AutomationTriggerType) => void
  onConfigChange: (c: Record<string, unknown>) => void
  t: ReturnType<typeof useTranslations>
}) {
  const [open, setOpen] = useState(false)
  return (
    // Card width: full on mobile, fixed 320px on sm+. The canvas wrapper
    // (max-w-2xl + px-4) keeps this tidy on tablet/desktop.
    <div className="z-10 w-full max-w-[320px] sm:w-80">
      <div className="rounded-lg border border-border border-l-4 border-l-blue-500 bg-card shadow-lg">
        <button
          type="button"
          onClick={() => setOpen((v) => !v)}
          className="flex w-full items-center gap-3 px-4 py-3 text-left"
        >
          <div className="flex h-8 w-8 items-center justify-center rounded-md bg-blue-500/10 text-blue-400">
            <Zap className="h-4 w-4" />
          </div>
          <div className="min-w-0 flex-1">
            <div className="text-[11px] uppercase tracking-wide text-blue-300">{t("trigger")}</div>
            <div className="truncate text-sm font-medium text-foreground">
              {t(`triggers.${type}.label`)}
            </div>
          </div>
          <ChevronDown
            className={cn("h-4 w-4 text-muted-foreground transition-transform", open && "rotate-180")}
          />
        </button>
        {open && (
          <div className="space-y-3 border-t border-border px-4 py-3">
            <div>
              <label className="mb-1 block text-xs font-medium text-muted-foreground">
                {t("triggerType")}
              </label>
              <select
                value={type}
                onChange={(e) => onTypeChange(e.target.value as AutomationTriggerType)}
                className="w-full rounded-md border border-border bg-muted px-2 py-1.5 text-sm text-foreground focus:border-primary focus:outline-none"
              >
                {TRIGGER_OPTIONS.map((o) => (
                  <option key={o.value} value={o.value}>
                    {t(`triggers.${o.value}.label`)}
                  </option>
                ))}
              </select>
              <p className="mt-1 text-[11px] text-muted-foreground">
                {t(`triggers.${type}.hint`)}
              </p>
            </div>
            {type === "keyword_match" && (
              <KeywordMatchConfig
                config={config as unknown as KeywordMatchTriggerConfig}
                onChange={onConfigChange}
                t={t}
              />
            )}
            {type === "interactive_reply" && (
              <InteractiveReplyConfig config={config} onChange={onConfigChange} t={t} />
            )}
            {type === "tag_added" && (
              <div>
                <label className="mb-1 block text-xs font-medium text-muted-foreground">
                  Tag
                </label>
                <TagSelect
                  value={(config.tag_id as string) ?? ""}
                  onChange={(v) => onConfigChange({ ...config, tag_id: v })}
                  t={t}
                />
              </div>
            )}
            {type === "time_based" && (
              <div>
                <label className="mb-1 block text-xs font-medium text-muted-foreground">
                  {t("schedule")}
                </label>
                <Input
                  placeholder={t("schedulePlaceholder")}
                  value={(config.schedule as string) ?? ""}
                  onChange={(e) =>
                    onConfigChange({ ...config, schedule: e.target.value })
                  }
                  className="bg-muted text-foreground"
                />
                <p className="mt-1 text-[11px] text-muted-foreground">
                  {t("scheduleHint")}
                </p>
              </div>
            )}
            {type === "incoming_webhook" && (
              <IncomingWebhookConfig
                config={config}
                automationId={automationId}
                onConfigChange={onConfigChange}
                t={t}
              />
            )}
          </div>
        )}
      </div>
    </div>
  )
}

/**
 * The full Incoming Webhook setup: (1) the automation's own receiving
 * URL with copy/regenerate, (2) a live view of real requests it has
 * received ("capture test data"), and (3) a field-mapping step built
 * from those captured payloads — the same three-step shape AiSensy,
 * Intercom and Zendesk use for this kind of trigger, because none of
 * them can assume what JSON shape the external system on the other end
 * will actually send. `token` lives in `trigger_config`, server-
 * generated (see `IncomingWebhookTriggerConfig`); a brand-new, unsaved
 * automation has none yet, so steps 2 and 3 only render once there's a
 * URL to receive against.
 */
function IncomingWebhookConfig({
  config,
  automationId,
  onConfigChange,
  t,
}: {
  config: Record<string, unknown>
  automationId?: string
  onConfigChange: (c: Record<string, unknown>) => void
  t: ReturnType<typeof useTranslations>
}) {
  const [regenerating, setRegenerating] = useState(false)
  const [samples, setSamples] = useState<WebhookSample[]>([])
  const [loadingSamples, setLoadingSamples] = useState(false)
  const token = typeof config.token === "string" ? config.token : ""
  // window.location.origin rather than an env var: this is a client
  // component, and the URL only needs to be correct for whatever host
  // the agent is looking at it from right now — no server round trip
  // needed just to render a copyable link.
  const url =
    token && typeof window !== "undefined"
      ? `${window.location.origin}/api/hooks/${token}`
      : ""

  async function loadSamples() {
    if (!automationId) return
    setLoadingSamples(true)
    try {
      const res = await fetch(`/api/automations/${automationId}/webhook-samples`)
      const body = await res.json().catch(() => ({}))
      if (res.ok) setSamples((body.samples as WebhookSample[]) ?? [])
    } finally {
      setLoadingSamples(false)
    }
  }

  async function clearSamples() {
    if (!automationId) return
    setLoadingSamples(true)
    try {
      const res = await fetch(`/api/automations/${automationId}/webhook-samples`, {
        method: "DELETE",
      })
      if (res.ok) {
        setSamples([])
        toast.success(t("incomingWebhook.captureClearSuccess"))
      } else {
        const body = await res.json().catch(() => ({}))
        toast.error(body?.error ?? t("incomingWebhook.captureClearFailed"))
      }
    } finally {
      setLoadingSamples(false)
    }
  }

  // Load once the URL exists. No polling loop here — "capture test
  // data" is something the user drives by clicking Refresh right after
  // firing a test request from their own system, not a background
  // process this panel needs to keep warm.
  useEffect(() => {
    if (automationId && token) void loadSamples()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [automationId, token])

  async function copy() {
    if (!url) return
    try {
      await navigator.clipboard.writeText(url)
      toast.success(t("incomingWebhook.copySuccess"))
    } catch {
      toast.error(t("incomingWebhook.copyFailed"))
    }
  }

  async function regenerate() {
    if (!automationId) return
    setRegenerating(true)
    try {
      const res = await fetch(`/api/automations/${automationId}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ regenerate_webhook_token: true }),
      })
      const body = await res.json().catch(() => ({}))
      if (!res.ok) {
        toast.error(body?.error ?? t("incomingWebhook.regenerateFailed"))
        return
      }
      onConfigChange(body.trigger_config as Record<string, unknown>)
      toast.success(t("incomingWebhook.regenerateSuccess"))
    } finally {
      setRegenerating(false)
    }
  }

  if (!token) {
    return (
      <p className="rounded-md border border-dashed border-border bg-muted/40 px-2.5 py-2 text-[11px] text-muted-foreground">
        {t("incomingWebhook.saveFirst")}
      </p>
    )
  }

  return (
    <div className="space-y-3">
      <div>
        <label className="mb-1 block text-xs font-medium text-muted-foreground">
          {t("incomingWebhook.urlLabel")}
        </label>
        <div className="flex items-center gap-1.5">
          <Input
            readOnly
            value={url}
            onFocus={(e) => e.currentTarget.select()}
            className="bg-muted font-mono text-[11px] text-foreground"
          />
          <Button type="button" variant="outline" size="icon" onClick={copy} title={t("incomingWebhook.copy")}>
            <Copy className="h-3.5 w-3.5" />
          </Button>
        </div>
        <p className="mt-1 text-[11px] text-muted-foreground">{t("incomingWebhook.hint")}</p>
        {automationId && (
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={regenerate}
            disabled={regenerating}
            className="mt-2 h-7 text-[11px]"
          >
            {regenerating ? <Loader2 className="h-3 w-3 animate-spin" /> : null}
            {t("incomingWebhook.regenerate")}
          </Button>
        )}
      </div>

      <WebhookCaptureStep
        samples={samples}
        loading={loadingSamples}
        onRefresh={loadSamples}
        onClear={clearSamples}
        t={t}
      />

      <WebhookFieldMappingStep
        samples={samples}
        config={config}
        onConfigChange={onConfigChange}
        t={t}
      />
    </div>
  )
}

/**
 * "Capture test data" — send a real request to the URL above from
 * whatever external system you're wiring up, then hit Refresh. Every
 * valid-token request is recorded server-side regardless of whether
 * this automation is active or mapped yet (see `POST /api/hooks/[token]`),
 * so this works before the integration is fully set up.
 */
function WebhookCaptureStep({
  samples,
  loading,
  onRefresh,
  onClear,
  t,
}: {
  samples: WebhookSample[]
  loading: boolean
  onRefresh: () => void
  onClear: () => void
  t: ReturnType<typeof useTranslations>
}) {
  return (
    <div className="rounded-md border border-border bg-muted/20 p-2.5">
      <div className="mb-1.5 flex items-center justify-between">
        <label className="text-xs font-medium text-muted-foreground">
          {t("incomingWebhook.captureLabel")}
        </label>
        <div className="flex items-center gap-1">
          {samples.length > 0 && (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={onClear}
              disabled={loading}
              className="h-6 gap-1 text-[11px] text-muted-foreground"
              title={t("incomingWebhook.captureClearHint")}
            >
              <Trash2 className="h-3 w-3" />
              {t("incomingWebhook.captureClear")}
            </Button>
          )}
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={onRefresh}
            disabled={loading}
            className="h-6 gap-1 text-[11px]"
          >
            <RefreshCw className={`h-3 w-3 ${loading ? "animate-spin" : ""}`} />
            {t("incomingWebhook.captureRefresh")}
          </Button>
        </div>
      </div>
      {samples.length === 0 ? (
        <p className="text-[11px] text-muted-foreground">{t("incomingWebhook.captureEmpty")}</p>
      ) : (
        <ul className="max-h-36 space-y-1 overflow-y-auto">
          {samples.map((s, i) => {
            const fieldCount = Object.keys(s.payload ?? {}).length
            return (
              <li
                key={`${s.received_at}-${i}`}
                className="flex items-center justify-between rounded border border-border/60 bg-background px-2 py-1 text-[11px] text-muted-foreground"
              >
                <span>{new Date(s.received_at).toLocaleString()}</span>
                <span>{t("incomingWebhook.captureFieldCount", { n: fieldCount })}</span>
              </li>
            )
          })}
        </ul>
      )}
      <p className="mt-1.5 text-[11px] text-muted-foreground">{t("incomingWebhook.captureHint")}</p>
    </div>
  )
}

type IncomingWebhookFieldMapping = {
  phone?: string
  name?: string
  tags?: string
  /** Written onto the contact record (`contacts.email`/`.company`) —
   *  unlike `vars` below, these show up in the Contacts list, not just
   *  inside a message template. */
  email?: string
  company?: string
  /** Destination `custom_fields.id` (this account's own user-defined
   *  fields) → source path. Like `email`/`company`, written onto the
   *  contact (via `contact_custom_values`), not just available inside
   *  a message the way `vars` are. */
  custom_fields?: Record<string, string>
  vars?: Record<string, string>
}

/**
 * Map whatever JSON keys actually showed up in the captured samples
 * onto the CRM's fields. Options in every picker come from
 * `flattenPayloadKeys` run across all captured samples (deduped by
 * path, first-seen preview wins) — never a hardcoded list, since the
 * whole point is that every integration's payload looks different.
 */
function WebhookFieldMappingStep({
  samples,
  config,
  onConfigChange,
  t,
}: {
  samples: WebhookSample[]
  config: Record<string, unknown>
  onConfigChange: (c: Record<string, unknown>) => void
  t: ReturnType<typeof useTranslations>
}) {
  const fieldMapping = (config.field_mapping ?? {}) as IncomingWebhookFieldMapping

  const fields = useMemo<FlattenedField[]>(() => {
    const seen = new Map<string, FlattenedField>()
    for (const s of samples) {
      for (const f of flattenPayloadKeys(s.payload ?? {})) {
        if (!seen.has(f.path)) seen.set(f.path, f)
      }
    }
    return Array.from(seen.values())
  }, [samples])

  function updateMapping(patch: Partial<IncomingWebhookFieldMapping>) {
    onConfigChange({ ...config, field_mapping: { ...fieldMapping, ...patch } })
  }

  // Custom-variable rows are tracked locally by a stable, locally
  // generated `id` — NOT by their `key` text. The persisted shape
  // (`field_mapping.vars`) is a plain `Record<string, string>`, which
  // can't hold two entries with the same key; a naive
  // `{ ...vars, "": "" }` on every "+ Add" therefore collapsed every
  // not-yet-named row onto the same "" slot, silently overwriting
  // whatever the user had just mapped (reported: "naya field add nahi
  // ho raha" — adding a second variable before naming the first wiped
  // it out instead of adding a new row). Keying by a local id lets any
  // number of still-unnamed rows coexist while being edited; only rows
  // that end up with a non-empty key are ever written back to
  // `field_mapping.vars` — an unnamed row is inert either way (it
  // couldn't be referenced as `{{vars.<name>}}` without a name), so
  // dropping it from the persisted object until it has one changes
  // nothing about what the automation actually does.
  const [varsRows, setVarsRows] = useState<{ id: number; key: string; sourcePath: string }[]>(
    () =>
      Object.entries(fieldMapping.vars ?? {}).map(([key, sourcePath], index) => ({
        id: index,
        key,
        sourcePath,
      })),
  )
  // Started from the initial row count (computed via plain array indices
  // above, not by reading the ref) rather than 0 — ref.current may only be
  // read/written outside of render (eslint: react-hooks/refs), so the
  // counter's starting value is derived from state we already have instead
  // of being incremented while building that same state.
  const nextVarId = useRef(varsRows.length)

  function syncVars(rows: { id: number; key: string; sourcePath: string }[]) {
    setVarsRows(rows)
    const vars = Object.fromEntries(
      rows.filter((r) => r.key.trim().length > 0).map((r) => [r.key, r.sourcePath]),
    )
    updateMapping({ vars })
  }
  function addVar() {
    syncVars([...varsRows, { id: nextVarId.current++, key: "", sourcePath: "" }])
  }
  function updateVar(id: number, key: string, sourcePath: string) {
    syncVars(varsRows.map((r) => (r.id === id ? { ...r, key, sourcePath } : r)))
  }
  function removeVar(id: number) {
    syncVars(varsRows.filter((r) => r.id !== id))
  }

  // Same local-id pattern as the vars rows above, and for the same
  // reason: the destination side here is a `custom_field_id` picked
  // from a dropdown rather than typed text, but an unpicked row is
  // still `""` underneath until one is chosen, and two `""` rows would
  // collide in a plain object exactly the way two blank var names did.
  const { customFields } = useResources()
  const [customFieldRows, setCustomFieldRows] = useState<
    { id: number; fieldId: string; sourcePath: string }[]
  >(() =>
    Object.entries(fieldMapping.custom_fields ?? {}).map(([fieldId, sourcePath], index) => ({
      id: index,
      fieldId,
      sourcePath,
    })),
  )
  const nextCustomFieldRowId = useRef(customFieldRows.length)

  function syncCustomFields(rows: typeof customFieldRows) {
    setCustomFieldRows(rows)
    const custom_fields = Object.fromEntries(
      rows.filter((r) => r.fieldId.trim().length > 0).map((r) => [r.fieldId, r.sourcePath]),
    )
    updateMapping({ custom_fields })
  }
  function addCustomFieldRow() {
    syncCustomFields([
      ...customFieldRows,
      { id: nextCustomFieldRowId.current++, fieldId: "", sourcePath: "" },
    ])
  }
  function updateCustomFieldRow(id: number, fieldId: string, sourcePath: string) {
    syncCustomFields(customFieldRows.map((r) => (r.id === id ? { ...r, fieldId, sourcePath } : r)))
  }
  function removeCustomFieldRow(id: number) {
    syncCustomFields(customFieldRows.filter((r) => r.id !== id))
  }

  if (samples.length === 0) {
    return (
      <div className="rounded-md border border-dashed border-border bg-muted/20 p-2.5">
        <label className="mb-1 block text-xs font-medium text-muted-foreground">
          {t("incomingWebhook.mapLabel")}
        </label>
        <p className="text-[11px] text-muted-foreground">{t("incomingWebhook.mapNeedsCapture")}</p>
      </div>
    )
  }

  return (
    <div className="space-y-2.5 rounded-md border border-border bg-muted/20 p-2.5">
      <label className="block text-xs font-medium text-muted-foreground">
        {t("incomingWebhook.mapLabel")}
      </label>

      <WebhookFieldPicker
        label={t("incomingWebhook.mapPhone")}
        required
        value={fieldMapping.phone ?? ""}
        fields={fields}
        placeholder={t("incomingWebhook.mapPickField")}
        onChange={(v) => updateMapping({ phone: v || undefined })}
      />
      <WebhookFieldPicker
        label={t("incomingWebhook.mapName")}
        value={fieldMapping.name ?? ""}
        fields={fields}
        placeholder={t("incomingWebhook.mapPickField")}
        onChange={(v) => updateMapping({ name: v || undefined })}
      />
      <WebhookFieldPicker
        label={t("incomingWebhook.mapTags")}
        value={fieldMapping.tags ?? ""}
        fields={fields}
        placeholder={t("incomingWebhook.mapPickField")}
        hint={t("incomingWebhook.mapTagsHint")}
        onChange={(v) => updateMapping({ tags: v || undefined })}
      />
      <WebhookFieldPicker
        label={t("incomingWebhook.mapEmail")}
        value={fieldMapping.email ?? ""}
        fields={fields}
        placeholder={t("incomingWebhook.mapPickField")}
        hint={t("incomingWebhook.mapEmailCompanyHint")}
        onChange={(v) => updateMapping({ email: v || undefined })}
      />
      <WebhookFieldPicker
        label={t("incomingWebhook.mapCompany")}
        value={fieldMapping.company ?? ""}
        fields={fields}
        placeholder={t("incomingWebhook.mapPickField")}
        onChange={(v) => updateMapping({ company: v || undefined })}
      />

      {customFields.length > 0 && (
        <div>
          <div className="mb-1 flex items-center justify-between">
            <span className="text-[11px] font-medium text-muted-foreground">
              {t("incomingWebhook.mapCustomFields")}
            </span>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={addCustomFieldRow}
              className="h-6 gap-1 text-[11px]"
            >
              <Plus className="h-3 w-3" />
              {t("incomingWebhook.mapCustomFieldsAdd")}
            </Button>
          </div>
          {customFieldRows.length === 0 ? (
            <p className="text-[11px] text-muted-foreground">
              {t("incomingWebhook.mapCustomFieldsEmpty")}
            </p>
          ) : (
            <div className="space-y-1.5">
              {customFieldRows.map((row) => (
                <div key={row.id} className="flex items-center gap-1.5">
                  <select
                    value={row.fieldId}
                    onChange={(e) => updateCustomFieldRow(row.id, e.target.value, row.sourcePath)}
                    className="h-7 w-24 shrink-0 rounded-md border border-border bg-background px-1.5 text-[11px] text-foreground"
                  >
                    <option value="">{t("incomingWebhook.mapCustomFieldsPick")}</option>
                    {customFields.map((f) => (
                      <option key={f.id} value={f.id}>
                        {f.field_name}
                      </option>
                    ))}
                  </select>
                  <span className="text-[11px] text-muted-foreground">&rarr;</span>
                  <select
                    value={row.sourcePath}
                    onChange={(e) => updateCustomFieldRow(row.id, row.fieldId, e.target.value)}
                    className="h-7 min-w-0 flex-1 rounded-md border border-border bg-background px-1.5 text-[11px] text-foreground"
                  >
                    <option value="">{t("incomingWebhook.mapPickField")}</option>
                    {fields.map((f) => (
                      <option key={f.path} value={f.path}>
                        {f.path} ({f.preview})
                      </option>
                    ))}
                  </select>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    onClick={() => removeCustomFieldRow(row.id)}
                    className="h-7 w-7 shrink-0"
                  >
                    <Trash2 className="h-3 w-3" />
                  </Button>
                </div>
              ))}
            </div>
          )}
          <p className="mt-1 text-[11px] text-muted-foreground">
            {t("incomingWebhook.mapCustomFieldsHint")}
          </p>
        </div>
      )}

      <div>
        <div className="mb-1 flex items-center justify-between">
          <span className="text-[11px] font-medium text-muted-foreground">
            {t("incomingWebhook.mapVars")}
          </span>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={addVar}
            className="h-6 gap-1 text-[11px]"
          >
            <Plus className="h-3 w-3" />
            {t("incomingWebhook.mapVarsAdd")}
          </Button>
        </div>
        {varsRows.length === 0 ? (
          <p className="text-[11px] text-muted-foreground">{t("incomingWebhook.mapVarsEmpty")}</p>
        ) : (
          <div className="space-y-1.5">
            {varsRows.map((row) => (
              <div key={row.id} className="flex items-center gap-1.5">
                <Input
                  placeholder={t("incomingWebhook.mapVarsKeyPlaceholder")}
                  value={row.key}
                  onChange={(e) => updateVar(row.id, e.target.value, row.sourcePath)}
                  // Fixed, non-shrinking width — this row's `select` (whose
                  // option text can run long, e.g. "contact.phone
                  // (+919999922222)") and the fixed-size arrow/delete button
                  // were leaving this `flex-1` input with no room in a
                  // narrow builder panel; combined with the base Input
                  // component's own `min-w-0`, it could be squeezed all the
                  // way down to just its rounded border — collapsing into
                  // what looked like a tiny circle and making it impossible
                  // to see (or click precisely into) what was typed.
                  className="h-7 w-20 shrink-0 bg-background text-[11px]"
                />
                <span className="text-[11px] text-muted-foreground">&rarr;</span>
                <select
                  value={row.sourcePath}
                  onChange={(e) => updateVar(row.id, row.key, e.target.value)}
                  className="h-7 min-w-0 flex-1 rounded-md border border-border bg-background px-1.5 text-[11px] text-foreground"
                >
                  <option value="">{t("incomingWebhook.mapPickField")}</option>
                  {fields.map((f) => (
                    <option key={f.path} value={f.path}>
                      {f.path} ({f.preview})
                    </option>
                  ))}
                </select>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  onClick={() => removeVar(row.id)}
                  className="h-7 w-7 shrink-0"
                >
                  <Trash2 className="h-3 w-3" />
                </Button>
              </div>
            ))}
          </div>
        )}
      </div>

      <p className="text-[11px] text-muted-foreground">{t("incomingWebhook.mapHint")}</p>
    </div>
  )
}

function WebhookFieldPicker({
  label,
  required,
  value,
  fields,
  placeholder,
  hint,
  onChange,
}: {
  label: string
  required?: boolean
  value: string
  fields: FlattenedField[]
  placeholder: string
  hint?: string
  onChange: (v: string) => void
}) {
  return (
    <div>
      <label className="mb-1 block text-[11px] font-medium text-muted-foreground">
        {label}
        {required && <span className="text-destructive"> *</span>}
      </label>
      <select
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className="h-7 w-full rounded-md border border-border bg-background px-1.5 text-[11px] text-foreground"
      >
        <option value="">{placeholder}</option>
        {fields.map((f) => (
          <option key={f.path} value={f.path}>
            {f.path} ({f.preview})
          </option>
        ))}
      </select>
      {hint && <p className="mt-1 text-[10px] text-muted-foreground">{hint}</p>}
    </div>
  )
}

function KeywordMatchConfig({
  config,
  onChange,
  t,
}: {
  config: KeywordMatchTriggerConfig
  onChange: (c: Record<string, unknown>) => void
  t: ReturnType<typeof useTranslations>
}) {
  const keywords = config?.keywords ?? []
  // Keep a local draft string so the comma and trailing space aren't
  // stripped on every keystroke (which made multi-word, comma-separated
  // entry like "SEO, search engine optimization" impossible to type).
  // We only parse into the keywords array on blur, then re-display the
  // cleaned, rejoined form. Seeded once on mount; this component remounts
  // when the trigger type changes, so the seed stays in sync.
  const [draft, setDraft] = useState(keywords.join(", "))

  // Persist the default the <select> displays. The dropdown falls back to
  // "contains" for display, but leaving it untouched would otherwise omit
  // match_type from the saved config — and activation validation then
  // rejected it (trigger.match_type). Seed once on mount; the component
  // remounts when the trigger type changes, matching the keywords draft.
  useEffect(() => {
    if (config?.match_type == null) {
      onChange({ ...config, match_type: "contains" })
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  function commit() {
    const parsed = draft
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean)
    setDraft(parsed.join(", "))
    onChange({ ...config, keywords: parsed })
  }

  return (
    <div className="space-y-2">
      <div>
        <label className="mb-1 block text-xs font-medium text-muted-foreground">
          {t("keywords")}
        </label>
        <Input
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onBlur={commit}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault()
              commit()
            }
          }}
          placeholder={t("keywordsHint")}
          className="bg-muted text-foreground"
        />
      </div>
      <div>
        <label className="mb-1 block text-xs font-medium text-muted-foreground">
          {t("config.matchType")}
        </label>
        <select
          value={config?.match_type ?? "contains"}
          onChange={(e) =>
            onChange({
              ...config,
              match_type: e.target.value as "exact" | "contains" | "word",
            })
          }
          className="w-full rounded-md border border-border bg-muted px-2 py-1.5 text-sm text-foreground focus:outline-none"
        >
          <option value="contains">{t("config.matchContains")}</option>
          <option value="word">{t("config.matchWord")}</option>
          <option value="exact">{t("config.matchExact")}</option>
        </select>
        {/* Only worth explaining for `word` — "contains" and "exact" read
            for themselves, and this is the one that changes which messages
            fire an automation in a way that isn't obvious. */}
        {config?.match_type === "word" && (
          <p className="mt-1 text-xs text-muted-foreground">
            {t("config.matchWordHint")}
          </p>
        )}
      </div>
    </div>
  )
}

function InteractiveReplyConfig({
  config,
  onChange,
  t,
}: {
  config: Record<string, unknown>
  onChange: (c: Record<string, unknown>) => void
  t: ReturnType<typeof useTranslations>
}) {
  const ids = (config?.reply_ids as string[] | undefined) ?? []
  // Same local-draft-then-commit pattern as KeywordMatchConfig so
  // commas + spaces survive keystrokes.
  const [draft, setDraft] = useState(ids.join(", "))

  function commit() {
    const parsed = draft
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean)
    setDraft(parsed.join(", "))
    onChange({ ...config, reply_ids: parsed })
  }

  return (
    <div>
      <label className="mb-1 block text-xs font-medium text-muted-foreground">
        {t("replyIds")}
      </label>
      <Input
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            e.preventDefault()
            commit()
          }
        }}
        placeholder={t("replyIdsHint")}
        className="bg-muted font-mono text-foreground"
      />
      <p className="mt-1 text-[11px] text-muted-foreground">{t("replyIdsHelp")}</p>
    </div>
  )
}

// ------------------------------------------------------------
// Step list + card + connectors
// ------------------------------------------------------------

interface StepListProps {
  steps: BuilderStep[]
  /**
   * Path of the step that owns this list — `[]` for the root canvas,
   * the condition's own path for a branch column. Combined with
   * `scope` by `childPath` to address each child.
   */
  basePath: StepPath
  /** Which bucket this list reads and writes. */
  scope: ParentScope
  expandedId: string | null
  setExpandedId: (id: string | null) => void
  updateStep: (path: StepPath, updater: (s: BuilderStep) => BuilderStep) => void
  addStepAt: (parent: ParentScope, index: number, type: AutomationStepType) => void
  deleteStepAt: (path: StepPath) => void
  moveStepAt: (path: StepPath, direction: -1 | 1) => void
}

function StepList(props: StepListProps) {
  const { steps, basePath, scope, ...rest } = props

  return (
    <div className="flex w-full flex-col items-center">
      <AddButton onPick={(t) => props.addStepAt(scope, 0, t)} />
      {steps.map((step, idx) => (
        <StepRenderer
          key={step.cid}
          step={step}
          index={idx}
          total={steps.length}
          basePath={basePath}
          scope={scope}
          {...rest}
        />
      ))}
    </div>
  )
}

function StepRenderer({
  step,
  index,
  total,
  scope,
  basePath,
  ...props
}: {
  step: BuilderStep
  index: number
  total: number
  scope: ParentScope
  basePath: StepPath
} & Omit<StepListProps, "steps" | "basePath" | "scope">) {
  const t = useTranslations("Automations.builder")
  const path = childPath(basePath, scope, index)
  const meta = STEP_META[step.step_type]
  const Icon = meta.icon
  const expanded = props.expandedId === step.cid
  const isCondition = step.step_type === "condition"
  const nested = basePath.length > 0
  // Card widths on mobile fill the full canvas column (max-w-2xl px-4
  // still keeps them reasonable). On sm+ fixed widths come back so the
  // flow visual stays recognisable — but only at the top level: a
  // branch column is a fraction of its condition's width, so a 320px
  // card inside one overflowed its own column and dragged the editor's
  // controls out of reach (issue #474). Nested cards fill the column
  // they were given instead.
  //
  // A condition is wider than a plain step because it has to hold two
  // branch columns side by side; 600px (the canvas is max-w-2xl, i.e.
  // 640px of content) leaves each branch ~294px — near enough to the
  // 320px a step gets at the top level for the same editors to fit.
  const width = nested
    ? "w-full"
    : isCondition
      ? "w-full max-w-[600px] sm:w-[600px]"
      : "w-full max-w-[320px] sm:w-80"

  return (
    <>
      <div className={cn("z-10 flex min-w-0 flex-col", width)}>
        <div
          className={cn(
            "rounded-lg border border-border border-l-4 bg-card shadow-lg",
            meta.border,
          )}
        >
          <button
            type="button"
            onClick={() => props.setExpandedId(expanded ? null : step.cid)}
            className="flex w-full items-center gap-3 px-4 py-3 text-left"
          >
            <GripVertical className="h-4 w-4 flex-shrink-0 text-muted-foreground" aria-hidden />
            <div className="flex h-8 w-8 items-center justify-center rounded-md bg-muted text-muted-foreground">
              <Icon className="h-4 w-4" />
            </div>
            <div className="min-w-0 flex-1">
              <div className="text-[11px] uppercase tracking-wide text-muted-foreground">
                {isCondition ? t("kindCondition") : step.step_type === "wait" ? t("kindWait") : t("kindAction")}
              </div>
              <div className="truncate text-sm font-medium text-foreground">{t(`steps.${meta.label}`)}</div>
              <div className="truncate text-[11px] text-muted-foreground">{previewFor(step)}</div>
            </div>
            <ChevronDown
              className={cn("h-4 w-4 text-muted-foreground transition-transform", expanded && "rotate-180")}
            />
          </button>
          {expanded && (
            <div className="border-t border-border px-4 py-3">
              <StepEditor
                step={step}
                onChange={(next) => props.updateStep(path, () => next)}
              />
              <div className="mt-3 flex items-center justify-between gap-2 border-t border-border pt-3">
                <div className="flex gap-1">
                  <Button
                    variant="ghost"
                    size="icon"
                    disabled={index === 0}
                    aria-label={t("moveUp")}
                    onClick={() => props.moveStepAt(path, -1)}
                  >
                    <ArrowUp className="h-4 w-4" />
                  </Button>
                  <Button
                    variant="ghost"
                    size="icon"
                    disabled={index === total - 1}
                    aria-label={t("moveDown")}
                    onClick={() => props.moveStepAt(path, 1)}
                  >
                    <ArrowDown className="h-4 w-4" />
                  </Button>
                </div>
                <Button
                  variant="destructive"
                  size="sm"
                  onClick={() => props.deleteStepAt(path)}
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  {t("delete")}
                </Button>
              </div>
            </div>
          )}
        </div>

        {isCondition && (
          <ConditionBranches step={step} path={path} {...props} />
        )}
      </div>

      {/* A condition branches into Yes/No (rendered above by
          ConditionBranches), so it has no linear "continue" path — adding
          the trailing connector here would produce a spurious third output. */}
      {!isCondition && (
        <AddButton onPick={(t) => props.addStepAt(scope, index + 1, t)} />
      )}
    </>
  )
}

function ConditionBranches({
  step,
  path,
  ...props
}: {
  step: BuilderStep
  /** The condition's OWN path. Children hang off it, one marker each. */
  path: StepPath
} & Omit<StepListProps, "steps" | "basePath" | "scope">) {
  const t = useTranslations("Automations.builder")
  const yes = step.branches?.yes ?? []
  const no = step.branches?.no ?? []
  return (
    // Stack Yes/No vertically until THIS CARD is wide enough for two
    // columns. A viewport breakpoint can't tell: a condition nested in
    // a branch is a fraction of the screen, and `sm:grid-cols-2` split
    // it anyway, leaving two columns too narrow to render a step in.
    <div className="@container mt-3 w-full">
      <div className="grid grid-cols-1 gap-3 @sm:grid-cols-2">
        <BranchColumn label={t("branches.yes")} color="text-primary">
          <StepList
            {...props}
            steps={yes}
            basePath={path}
            scope={{ kind: "branch", parentCid: step.cid, branch: "yes" }}
          />
        </BranchColumn>
        <BranchColumn label={t("branches.no")} color="text-rose-400">
          <StepList
            {...props}
            steps={no}
            basePath={path}
            scope={{ kind: "branch", parentCid: step.cid, branch: "no" }}
          />
        </BranchColumn>
      </div>
    </div>
  )
}

function BranchColumn({
  label,
  color,
  children,
}: {
  label: string
  color: string
  children: React.ReactNode
}) {
  return (
    <div className="flex min-w-0 flex-col items-center">
      <div className={cn("mb-2 text-[11px] font-semibold uppercase", color)}>{label}</div>
      {children}
    </div>
  )
}

function AddButton({ onPick }: { onPick: (t: AutomationStepType) => void }) {
  const t = useTranslations("Automations.builder")
  return (
    <div className="relative flex flex-col items-center">
      <div className="h-4 w-[2px] bg-border" aria-hidden />
      <DropdownMenu>
        <DropdownMenuTrigger
          className="flex h-8 w-8 items-center justify-center rounded-full border-2 border-dashed border-border bg-background text-muted-foreground transition-colors hover:border-primary hover:bg-primary/10 hover:text-primary data-[popup-open]:border-primary data-[popup-open]:bg-primary/20 data-[popup-open]:text-primary"
          aria-label={t("addStep")}
        >
          <Plus className="h-4 w-4" />
        </DropdownMenuTrigger>
        <DropdownMenuContent
          align="start"
          className="max-h-80 min-w-56 overflow-y-auto border-border bg-popover"
        >
          {ADDABLE_STEPS.map((tp) => {
            const Icon = STEP_META[tp].icon
            return (
              <DropdownMenuItem key={tp} onClick={() => onPick(tp)}>
                <Icon className="h-4 w-4" />
                {t(`steps.${STEP_META[tp].label}`)}
              </DropdownMenuItem>
            )
          })}
        </DropdownMenuContent>
      </DropdownMenu>
      <div className="h-4 w-[2px] bg-border" aria-hidden />
    </div>
  )
}

// ------------------------------------------------------------
// Per-step config editor
// ------------------------------------------------------------

function StepEditor({
  step,
  onChange,
}: {
  step: BuilderStep
  onChange: (s: BuilderStep) => void
}) {
  const t = useTranslations("Automations.builder")
  const cfg = step.step_config
  const set = (patch: Record<string, unknown>) =>
    onChange({ ...step, step_config: { ...cfg, ...patch } })

  switch (step.step_type) {
    case "send_message":
      return (
        <FieldBlock label={t("config.messageText")}>
          <Textarea
            value={(cfg.text as string) ?? ""}
            onChange={(e) => set({ text: e.target.value })}
            placeholder={t("config.placeholderMessageText")}
            className="min-h-24 bg-muted text-foreground"
          />
        </FieldBlock>
      )
    case "send_buttons":
    case "send_list":
      // The whole step_config IS the interactive payload; the shared
      // builder edits it in place (and enforces Meta's limits + preview).
      return (
        <InteractiveBuilder
          value={asInteractive(cfg)}
          onChange={(payload) =>
            onChange({ ...step, step_config: toStepConfig(payload) })
          }
        />
      )
    case "send_template":
      return (
        <SendTemplateFields
          templateName={(cfg.template_name as string) ?? ""}
          language={(cfg.language as string) ?? ""}
          variables={(cfg.variables as Record<string, string> | undefined) ?? {}}
          fallbacks={(cfg.fallbacks as Record<string, string> | undefined) ?? {}}
          headerMediaUrl={(cfg.header_media_url as string | undefined) ?? ""}
          onChange={(patch) => set(patch)}
          t={t}
        />
      )
    case "add_tag":
    case "remove_tag":
      return (
        <FieldBlock label={t("config.tagLabel")}>
          <TagSelect
            value={(cfg.tag_id as string) ?? ""}
            onChange={(v) => set({ tag_id: v })}
            t={t}
          />
        </FieldBlock>
      )
    case "assign_conversation":
      return (
        <>
          <FieldBlock label={t("config.modeLabel")}>
            <select
              value={(cfg.mode as string) ?? "round_robin"}
              onChange={(e) => set({ mode: e.target.value })}
              className="w-full rounded-md border border-border bg-muted px-2 py-1.5 text-sm text-foreground"
            >
              <option value="round_robin">{t("config.modes.round_robin")}</option>
              <option value="specific">{t("config.modes.specific")}</option>
            </select>
          </FieldBlock>
          {cfg.mode === "specific" && (
            <FieldBlock label={t("config.agentLabel")}>
              <AgentSelect
                value={(cfg.agent_id as string) ?? ""}
                onChange={(v) => set({ agent_id: v })}
                t={t}
              />
            </FieldBlock>
          )}
        </>
      )
    case "update_contact_field":
      return (
        <>
          <FieldBlock label={t("config.fieldLabel")}>
            <ContactFieldSelect
              value={(cfg.field as string) ?? "name"}
              onChange={(v) => set({ field: v })}
              t={t}
            />
          </FieldBlock>
          <FieldBlock label={t("config.valueLabel")}>
            <Input
              value={(cfg.value as string) ?? ""}
              onChange={(e) => set({ value: e.target.value })}
              placeholder={t.raw("config.placeholderValue")}
              className="bg-muted text-foreground"
            />
          </FieldBlock>
        </>
      )
    case "create_deal":
      return (
        <>
          <DealPipelineFields
            pipelineId={(cfg.pipeline_id as string) ?? ""}
            stageId={(cfg.stage_id as string) ?? ""}
            onChange={(patch) => set(patch)}
            t={t}
          />
          <FieldBlock label={t("config.titleLabel")}>
            <Input
              value={(cfg.title as string) ?? ""}
              onChange={(e) => set({ title: e.target.value })}
              className="bg-muted text-foreground"
            />
          </FieldBlock>
          <FieldBlock label={t("config.valueLabel")}>
            <Input
              type="number"
              value={(cfg.value as number) ?? 0}
              onChange={(e) => set({ value: Number(e.target.value) })}
              className="bg-muted text-foreground"
            />
          </FieldBlock>
        </>
      )
    case "wait":
      return (
        <div className="grid grid-cols-2 gap-2">
          <FieldBlock label={t("config.amountLabel")}>
            <Input
              type="number"
              min={1}
              value={(cfg.amount as number) ?? 1}
              onChange={(e) => set({ amount: Math.max(1, Number(e.target.value)) })}
              className="bg-muted text-foreground"
            />
          </FieldBlock>
          <FieldBlock label={t("config.unitLabel")}>
            <select
              value={(cfg.unit as string) ?? "hours"}
              onChange={(e) => set({ unit: e.target.value })}
              className="w-full rounded-md border border-border bg-muted px-2 py-1.5 text-sm text-foreground"
            >
              <option value="minutes">{t("config.units.minutes")}</option>
              <option value="hours">{t("config.units.hours")}</option>
              <option value="days">{t("config.units.days")}</option>
            </select>
          </FieldBlock>
        </div>
      )
    case "condition":
      return (
        <>
          <FieldBlock label={t("config.subjectLabel")}>
            <select
              value={(cfg.subject as string) ?? "tag_presence"}
              onChange={(e) => set({ subject: e.target.value })}
              className="w-full rounded-md border border-border bg-muted px-2 py-1.5 text-sm text-foreground"
            >
              <option value="tag_presence">{t("config.subjects.tag_presence")}</option>
              <option value="contact_field">{t("config.subjects.contact_field")}</option>
              <option value="message_content">{t("config.subjects.message_content")}</option>
              <option value="time_of_day">{t("config.subjects.time_of_day")}</option>
            </select>
          </FieldBlock>
          <FieldBlock label={t("config.operandLabel")}>
            <Input
              placeholder={
                cfg.subject === "time_of_day"
                  ? t("config.placeholderTime")
                  : cfg.subject === "contact_field"
                  ? t("config.placeholderContact")
                  : cfg.subject === "tag_presence"
                  ? t("config.placeholderTag")
                  : ""
              }
              value={(cfg.operand as string) ?? ""}
              onChange={(e) => set({ operand: e.target.value })}
              className="bg-muted text-foreground"
            />
          </FieldBlock>
          {(cfg.subject === "contact_field" || cfg.subject === "message_content") && (
            <FieldBlock label={t("config.valueLabel")}>
              <Input
                value={(cfg.value as string) ?? ""}
                onChange={(e) => set({ value: e.target.value })}
                className="bg-muted text-foreground"
              />
            </FieldBlock>
          )}
        </>
      )
    case "send_webhook":
      return (
        <>
          <FieldBlock label={t("config.urlLabel")}>
            <Input
              value={(cfg.url as string) ?? ""}
              onChange={(e) => set({ url: e.target.value })}
              className="bg-muted text-foreground"
            />
          </FieldBlock>
          <FieldBlock label={t("config.bodyTemplateLabel")}>
            <Textarea
              value={(cfg.body_template as string) ?? ""}
              onChange={(e) => set({ body_template: e.target.value })}
              className="min-h-20 bg-muted font-mono text-xs text-foreground"
            />
          </FieldBlock>
        </>
      )
    case "close_conversation":
      return (
        <p className="text-xs text-muted-foreground">
          {t("config.closeConversationHint", { defaultValue: "Sets the conversation status to \"closed\". No configuration needed." })}
        </p>
      )
    default:
      return null
  }
}

function FieldBlock({
  label,
  children,
}: {
  label: string
  children: React.ReactNode
}) {
  return (
    <div className="mb-2 last:mb-0">
      <label className="mb-1 block text-xs font-medium text-muted-foreground">{label}</label>
      {children}
    </div>
  )
}

function previewFor(step: BuilderStep): string {
  switch (step.step_type) {
    case "send_message":
      return (step.step_config.text as string) || "no text yet"
    case "send_buttons":
    case "send_list":
      return interactivePayloadPreviewText(asInteractive(step.step_config)) || "no body yet"
    case "send_template":
      return (step.step_config.template_name as string) || "pick a template"
    case "wait":
      return `${step.step_config.amount ?? "?"} ${step.step_config.unit ?? ""}`
    case "condition":
      return `when ${step.step_config.subject ?? "?"}`
    case "send_webhook":
      return (step.step_config.url as string) || "no url"
    default:
      return ""
  }
}

// ------------------------------------------------------------
// Serialize builder tree → API payload (flattened shape)
// ------------------------------------------------------------

interface ApiStep {
  step_type: string
  step_config: Record<string, unknown>
  branches?: { yes?: ApiStep[]; no?: ApiStep[] }
}

export function toApiSteps(steps: BuilderStep[]): ApiStep[] {
  return steps.map((s) => ({
    step_type: s.step_type,
    step_config: s.step_config,
    branches: s.branches
      ? { yes: toApiSteps(s.branches.yes), no: toApiSteps(s.branches.no) }
      : undefined,
  }))
}

/**
 * Convert server-returned step tree (from loadStepsTree) into the
 * builder-local shape with client ids.
 */
export interface ServerStepNode {
  id: string
  step_type: string
  step_config: Record<string, unknown>
  branches: { yes: ServerStepNode[]; no: ServerStepNode[] }
}

export function fromServerSteps(nodes: ServerStepNode[]): BuilderStep[] {
  return nodes.map((n) => ({
    cid: cid(),
    step_type: n.step_type as AutomationStepType,
    step_config: n.step_config ?? {},
    branches:
      n.step_type === "condition"
        ? {
            yes: fromServerSteps(n.branches?.yes ?? []),
            no: fromServerSteps(n.branches?.no ?? []),
          }
        : undefined,
  }))
}