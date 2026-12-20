import type { Profile } from "@/lib/types"

export type UserPermissions = {
  view_project_financials?: boolean  // project value, income, expenses
  view_global_finances?: boolean     // /finances section
  view_domains?: boolean             // /finances/domains section
  edit_projects?: boolean            // create, edit, archive projects
  manage_team?: boolean              // add/remove project members
  view_all_projects?: boolean        // see all projects vs only assigned ones
  manage_tasks?: boolean             // add, edit, delete tasks in projects
  request_sops?: boolean             // request SOPs for tasks
  assign_sops?: boolean              // assign SOPs to tasks/templates
  access_ad_lab?: boolean            // /ad-lab section
  access_brand_brains?: boolean      // /brand-brains section
  manage_customers?: boolean         // add/import customers from /customers
  view_service_deliverables?: boolean // see the "Alcance del servicio" card in a project's hub
  edit_cycle_dates?: boolean         // correct a paid media cycle's start/end date after creation
  mcp_meta_read?: boolean            // su IA (MCP) puede leer campañas de Meta (ver lib/mcp/meta-tools.ts)
  mcp_meta_write?: boolean           // su IA (MCP) puede modificar campañas de Meta (exige también mcp_meta_read)
  mcp_whatsapp?: boolean             // su IA (MCP) puede usar el Watcher de WhatsApp (Arturo). Solo subadmin; ver lib/mcp/watcher-tools.ts
  mcp_whatsapp_all_groups?: boolean  // …en todos los grupos (incluidos los nuevos); si no, solo los de whatsapp_chat_access
}

// Defaults per role (admin always returns true without checking)
const SUBADMIN_DEFAULTS: Required<UserPermissions> = {
  view_project_financials: true,
  view_global_finances: true,
  view_domains: true,
  edit_projects: true,
  manage_team: true,
  view_all_projects: true,
  manage_tasks: true,
  request_sops: true,
  assign_sops: true,
  access_ad_lab: true,
  access_brand_brains: true,
  manage_customers: false,
  view_service_deliverables: true,
  edit_cycle_dates: true,
  mcp_meta_read: true,
  mcp_meta_write: true,
  mcp_whatsapp: false,
  mcp_whatsapp_all_groups: false,
}

const EMPLOYEE_DEFAULTS: Required<UserPermissions> = {
  view_project_financials: false,
  view_global_finances: false,
  view_domains: false,
  edit_projects: false,
  manage_team: false,
  view_all_projects: false,
  manage_tasks: true,
  request_sops: false,
  assign_sops: false,
  access_ad_lab: false,
  access_brand_brains: false,
  manage_customers: false,
  view_service_deliverables: true,
  edit_cycle_dates: false,
  mcp_meta_read: false,
  mcp_meta_write: false,
  mcp_whatsapp: false,
  mcp_whatsapp_all_groups: false,
}

export function can(
  profile: Pick<Profile, "role" | "permissions"> | null | undefined,
  permission: keyof UserPermissions
): boolean {
  if (!profile) return false
  if (profile.role === "admin") return true

  const perms = (profile.permissions ?? {}) as UserPermissions

  // Explicit override takes priority
  if (perms[permission] !== undefined) return !!perms[permission]

  // Fall back to role defaults
  const defaults = profile.role === "subadmin" ? SUBADMIN_DEFAULTS : EMPLOYEE_DEFAULTS
  return defaults[permission]
}
