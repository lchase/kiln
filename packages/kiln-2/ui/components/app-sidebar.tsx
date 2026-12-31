import { ChartColumnIcon, FlameIcon, FlaskConicalIcon, InboxIcon, ListTodoIcon, StarIcon, WorkflowIcon, ZapIcon, type LucideIcon } from 'lucide-react'
import { ThemePicker } from '@/components/theme-picker'
import { Badge } from '@/components/ui/badge'
import {
  Sidebar, SidebarContent, SidebarFooter, SidebarGroup, SidebarGroupContent, SidebarHeader, SidebarMenu, SidebarMenuBadge, SidebarMenuButton, SidebarMenuItem, SidebarTrigger, useSidebar,
} from '@/components/ui/sidebar'
import { Link } from '@/lib/router'

interface AppSidebarProps {
  path: string
  /** How many tasks and plans need you. */
  waiting: number
  /** How many kinds of work have a problem. */
  troubled: number
}

export function AppSidebar({ path, waiting, troubled }: AppSidebarProps) {
  return (
    <Sidebar collapsible="icon">
      <SidebarHeader className="h-14 flex-row items-center justify-between px-4 group-data-[collapsible=icon]:justify-center group-data-[collapsible=icon]:px-2">
        <span className="flex items-center gap-2 font-semibold group-data-[collapsible=icon]:hidden">
          <FlameIcon aria-hidden className="size-4 text-primary" />
          Kiln 2.0
        </span>
        <SidebarTrigger />
      </SidebarHeader>
      <SidebarContent>
        <SidebarGroup>
          <SidebarGroupContent>
            <nav aria-label="Main">
              <SidebarMenu>
                <NavItem href="/inbox" icon={InboxIcon} label="Inbox" isActive={path === '/inbox'} count={waiting} tone="human" counted="waiting" />
                <NavItem href="/" icon={ListTodoIcon} label="Tasks" isActive={path === '/' || path.startsWith('/tasks') || path.startsWith('/plans')} />
                <NavItem href="/workflow" icon={WorkflowIcon} label="Workflow" isActive={path === '/workflow'} />
                <NavItem href="/automations" icon={ZapIcon} label="Automations" isActive={path === '/automations' || path === '/sources'} count={troubled} tone="destructive" counted="with a problem" />
                <NavItem href="/results" icon={ChartColumnIcon} label="Results" isActive={path.startsWith('/results')} />
                <NavItem href="/scores" icon={StarIcon} label="Scores" isActive={path === '/scores'} />
                <NavItem href="/sets" icon={FlaskConicalIcon} label="Task sets" isActive={path.startsWith('/sets') || path.startsWith('/reruns') || path.startsWith('/comparisons')} />
              </SidebarMenu>
            </nav>
          </SidebarGroupContent>
        </SidebarGroup>
      </SidebarContent>
      <SidebarFooter className="p-4 group-data-[collapsible=icon]:hidden">
        <ThemePicker />
      </SidebarFooter>
    </Sidebar>
  )
}

interface NavItemProps {
  href: string
  icon: LucideIcon
  label: string
  isActive: boolean
  count?: number
  tone?: 'human' | 'destructive'
  /** What `count` counts, for a screen reader. */
  counted?: string
}

function NavItem({ href, icon: Icon, label, isActive, count = 0, tone, counted }: NavItemProps) {
  const { setOpenMobile } = useSidebar()
  return (
    <SidebarMenuItem>
      <SidebarMenuButton asChild isActive={isActive} tooltip={count > 0 ? `${label}: ${count} ${counted}` : label}>
        <Link href={href} aria-current={isActive ? 'page' : undefined} onClick={() => setOpenMobile(false)}>
          <Icon aria-hidden />
          <span>{label}</span>
        </Link>
      </SidebarMenuButton>
      {count > 0 && (
        // Folded, the count moves onto the corner of the icon.
        <SidebarMenuBadge className="group-data-[collapsible=icon]:-top-1.5! group-data-[collapsible=icon]:-right-2 group-data-[collapsible=icon]:flex group-data-[collapsible=icon]:p-0">
          <Badge variant={tone} className="rounded-full group-data-[collapsible=icon]:h-4 group-data-[collapsible=icon]:min-w-4 group-data-[collapsible=icon]:bg-sidebar group-data-[collapsible=icon]:px-1 group-data-[collapsible=icon]:leading-none">
            {count} <span className="sr-only">{counted}</span>
          </Badge>
        </SidebarMenuBadge>
      )}
    </SidebarMenuItem>
  )
}
